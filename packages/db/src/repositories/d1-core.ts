import "server-only";
import type { D1PreparedStatement } from "@cloudflare/workers-types";
import { and, asc, desc, eq, isNull, lte, or, sql } from "drizzle-orm";
import type { ItemVisibility, Note as DomainNote, Todo as DomainTodo, WorkspaceRole } from "@hubly/domain";
import { ConcurrencyError, sortTodosForView } from "@hubly/domain";
import type { NoteFilter, NoteRepository, TodoFilter, TodoRepository, UserPreferencesRepository } from "@hubly/application";
import type { Workspace, WorkspaceMember } from "../schema";
import { notes, todos, user, userPreferences, userPresence, workspaceInvitations, workspaceMembers, workspaces } from "../schema-d1";
import { TENANT_EXEC, TenantAccessError, TenantDb, type TenantScope } from "../tenant-db";
import { escapeLikePattern, type NoteSearchFilter, type UserWorkspaceSummary, type WorkspaceInvitationRecord, type WorkspaceRepository } from "./index";

export type D1PresenceStatus = "online" | "away" | "dnd";
type StoredPreferences = Awaited<ReturnType<UserPreferencesRepository["get"]>> & object;

const nowIso = () => new Date().toISOString();
const toIso = (d: Date | string) => (d instanceof Date ? d.toISOString() : new Date(d).toISOString());
const canWriteShared = (role: WorkspaceRole) => role === "owner" || role === "admin" || role === "editor";
const canDeleteShared = (role: WorkspaceRole) => role === "owner" || role === "admin";
const isAdminManagedRole = (role: string) => role === "editor" || role === "viewer";

async function sha256Hex(raw: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function mapInv(r: {
  id: string; workspaceId: string; email: string; role: "admin" | "editor" | "viewer";
  invitedBy: string; expiresAt: string; acceptedAt: string | null; acceptedBy: string | null; revokedAt: string | null; createdAt: string;
}): WorkspaceInvitationRecord {
  return {
    id: r.id, workspaceId: r.workspaceId, email: r.email, role: r.role, invitedBy: r.invitedBy,
    expiresAt: r.expiresAt, acceptedAt: r.acceptedAt, acceptedBy: r.acceptedBy, revokedAt: r.revokedAt, createdAt: r.createdAt,
  };
}

export class D1NoteRepository implements NoteRepository {
  private readVersions = new Map<string, number>();
  constructor(private readonly tenant: TenantDb, private readonly workspaceId: string) {}

  private mapRow(r: typeof notes.$inferSelect): DomainNote {
    this.readVersions.set(r.id, r.version);
    return {
      id: r.id, workspaceId: r.workspaceId, createdBy: r.createdBy, title: r.title, content: r.content,
      isPinned: r.isPinned, isArchived: r.isArchived, visibility: r.visibility, version: r.version,
      createdAt: r.createdAt, updatedAt: r.updatedAt,
    };
  }

  async findById(idOrWs: string, _createdBy?: string, noteId?: string): Promise<DomainNote | null> {
    const [wsId, id] = noteId !== undefined ? [idOrWs, noteId] : [this.workspaceId, idOrWs];
    return this.tenant[TENANT_EXEC].forWorkspace(wsId, async (db, scope) => {
      const [row] = await db.select().from(notes)
        .where(and(eq(notes.id, id), eq(notes.workspaceId, scope.workspaceId), or(eq(notes.visibility, "workspace"), eq(notes.createdBy, scope.userId))))
        .limit(1);
      return row ? this.mapRow(row) : null;
    });
  }

  async findByWorkspace(workspaceId: string, _userId: string, filter?: NoteSearchFilter): Promise<DomainNote[]> {
    return this.tenant[TENANT_EXEC].forWorkspace(workspaceId, async (db, scope) => {
      const conds = [eq(notes.workspaceId, scope.workspaceId), or(eq(notes.visibility, "workspace"), eq(notes.createdBy, scope.userId))];
      if (filter?.isPinned !== undefined) conds.push(eq(notes.isPinned, filter.isPinned));
      if (filter?.isArchived !== undefined) conds.push(eq(notes.isArchived, filter.isArchived));
      if (filter?.visibility !== undefined) conds.push(eq(notes.visibility, filter.visibility));
      if (filter?.query?.trim()) {
        const pattern = `%${escapeLikePattern(filter.query.trim()).toLowerCase()}%`;
        conds.push(sql`(lower(${notes.title}) LIKE ${pattern} ESCAPE '\\' OR lower(${notes.content}) LIKE ${pattern} ESCAPE '\\')`);
      }
      const rows = await db.select().from(notes).where(and(...conds)).orderBy(desc(notes.isPinned), desc(notes.updatedAt));
      return rows.map((r) => this.mapRow(r));
    });
  }

  listByWorkspace(workspaceId: string, createdBy: string, filter?: NoteSearchFilter): Promise<DomainNote[]> {
    return this.findByWorkspace(workspaceId, createdBy, filter);
  }

  async save(note: DomainNote): Promise<void> {
    await this.tenant[TENANT_EXEC].forWorkspace(note.workspaceId, async (db, scope, binding) => {
      const [existing] = await db.select().from(notes).where(and(eq(notes.id, note.id), eq(notes.workspaceId, scope.workspaceId))).limit(1);
      const visibility: ItemVisibility = note.visibility ?? existing?.visibility ?? "private";
      if (!existing) {
        if (note.createdBy !== scope.userId) throw new TenantAccessError("No puedes crear notas a nombre de otra persona");
        if (visibility === "workspace" && !canWriteShared(scope.role)) throw new TenantAccessError("Un lector no puede crear notas compartidas");
        if (note.version !== 1) throw new ConcurrencyError(note.version - 1, 0);
        await db.insert(notes).values({
          id: note.id, workspaceId: scope.workspaceId, createdBy: scope.userId, visibility,
          title: note.title, content: note.content, isPinned: note.isPinned, isArchived: note.isArchived,
          version: note.version, createdAt: note.createdAt, updatedAt: note.updatedAt,
        });
        this.readVersions.set(note.id, note.version);
        return;
      }
      if (note.createdBy !== existing.createdBy || note.workspaceId !== existing.workspaceId) {
        throw new TenantAccessError("No se permite cambiar el autor ni el espacio de una nota");
      }
      const canEdit = (existing.visibility === "private" && existing.createdBy === scope.userId)
        || (existing.visibility === "workspace" && canWriteShared(scope.role));
      if (!canEdit || (visibility === "workspace" && !canWriteShared(scope.role))) {
        throw new TenantAccessError("Sin permisos para editar esta nota");
      }
      if (visibility !== existing.visibility && (existing.createdBy !== scope.userId || !canWriteShared(scope.role))) {
        throw new TenantAccessError("Solo el autor con permisos de edición puede cambiar la visibilidad");
      }
      const expectedVersion = this.readVersions.get(note.id) ?? (note.version > 1 ? note.version - 1 : existing.version);
      const privatizing = existing.visibility === "workspace" && visibility === "private";
      const updateStmt = binding.prepare(
        "UPDATE notes SET title = ?, content = ?, is_pinned = ?, is_archived = ?, visibility = ?, version = ?, updated_at = ? WHERE id = ? AND workspace_id = ? AND version = ? RETURNING version",
      ).bind(note.title, note.content, note.isPinned ? 1 : 0, note.isArchived ? 1 : 0, visibility, note.version, note.updatedAt, note.id, scope.workspaceId, expectedVersion);

      if (privatizing) {
        const unlinkStmt = binding.prepare(
          "UPDATE todos SET note_id = NULL WHERE workspace_id = ? AND note_id = ? AND (created_by <> ? OR visibility = 'workspace') AND EXISTS (SELECT 1 FROM notes n WHERE n.id = ? AND n.workspace_id = ? AND n.visibility = 'private')",
        ).bind(scope.workspaceId, note.id, existing.createdBy, note.id, scope.workspaceId);
        const [updateRes] = await binding.batch([updateStmt, unlinkStmt]);
        if (!updateRes?.results?.length) throw new ConcurrencyError(expectedVersion, existing.version);
      } else {
        const updateRes = await updateStmt.all<{ version: number }>();
        if (!updateRes.results.length) throw new ConcurrencyError(expectedVersion, existing.version);
      }
      this.readVersions.set(note.id, note.version);
    });
  }

  async updateVisibility(noteId: string, visibility: ItemVisibility): Promise<DomainNote | null> {
    return this.tenant[TENANT_EXEC].forWorkspace(this.workspaceId, async (db, scope, binding) => {
      const [existing] = await db.select().from(notes).where(and(eq(notes.id, noteId), eq(notes.workspaceId, scope.workspaceId))).limit(1);
      if (!existing || (existing.visibility === "private" && existing.createdBy !== scope.userId)) return null;
      if (existing.createdBy !== scope.userId || !canWriteShared(scope.role)) {
        throw new TenantAccessError("Solo el autor con permisos de edición puede cambiar la visibilidad");
      }
      const ts = nowIso();
      const updateStmt = binding.prepare(
        "UPDATE notes SET visibility = ?, updated_at = ? WHERE id = ? AND workspace_id = ? AND created_by = ?",
      ).bind(visibility, ts, noteId, scope.workspaceId, scope.userId);
      if (existing.visibility === "workspace" && visibility === "private") {
        const unlinkStmt = binding.prepare(
          "UPDATE todos SET note_id = NULL WHERE workspace_id = ? AND note_id = ? AND (created_by <> ? OR visibility = 'workspace') AND EXISTS (SELECT 1 FROM notes n WHERE n.id = ? AND n.workspace_id = ? AND n.visibility = 'private')",
        ).bind(scope.workspaceId, noteId, existing.createdBy, noteId, scope.workspaceId);
        await binding.batch([updateStmt, unlinkStmt]);
      } else {
        await updateStmt.run();
      }
      const [updated] = await db.select().from(notes).where(and(eq(notes.id, noteId), eq(notes.workspaceId, scope.workspaceId))).limit(1);
      return updated ? this.mapRow(updated) : null;
    });
  }

  async delete(idOrWs: string, _createdBy?: string, noteId?: string): Promise<void> {
    const [wsId, id] = noteId !== undefined ? [idOrWs, noteId] : [this.workspaceId, idOrWs];
    await this.tenant[TENANT_EXEC].forWorkspace(wsId, async (db, scope) => {
      const canDel = canDeleteShared(scope.role)
        ? or(eq(notes.createdBy, scope.userId), eq(notes.visibility, "workspace"))
        : scope.role === "viewer"
          ? and(eq(notes.createdBy, scope.userId), eq(notes.visibility, "private"))
          : eq(notes.createdBy, scope.userId);
      await db.delete(notes).where(and(eq(notes.id, id), eq(notes.workspaceId, scope.workspaceId), canDel));
    });
  }
}

export class D1TodoRepository implements TodoRepository {
  constructor(private readonly tenant: TenantDb, private readonly workspaceId: string) {}

  private mapRow(r: typeof todos.$inferSelect): DomainTodo {
    return {
      id: r.id, workspaceId: r.workspaceId, createdBy: r.createdBy, noteId: r.noteId ?? null,
      title: r.title, detail: r.detail, dueDate: r.dueDate ?? null, priority: r.priority,
      visibility: r.visibility, isDone: r.isDone, doneAt: r.doneAt ?? null, createdAt: r.createdAt, updatedAt: r.updatedAt,
    };
  }

  private async assertValidNoteLink(
    db: Parameters<Parameters<TenantDb[typeof TENANT_EXEC]["forWorkspace"]>[1]>[0],
    scope: TenantScope,
    todoVisibility: ItemVisibility,
    todoAuthorId: string,
    noteId: string | null,
  ): Promise<void> {
    if (!noteId) return;
    const [note] = await db.select({ visibility: notes.visibility, createdBy: notes.createdBy })
      .from(notes).where(and(eq(notes.id, noteId), eq(notes.workspaceId, scope.workspaceId))).limit(1);
    const allowed = Boolean(note && (note.visibility === "workspace" || (todoVisibility === "private" && note.createdBy === todoAuthorId)));
    if (!allowed) throw new TenantAccessError("No se puede vincular el pendiente a esa nota");
  }

  async findById(idOrWs: string, _createdBy?: string, todoId?: string): Promise<DomainTodo | null> {
    const [wsId, id] = todoId !== undefined ? [idOrWs, todoId] : [this.workspaceId, idOrWs];
    return this.tenant[TENANT_EXEC].forWorkspace(wsId, async (db, scope) => {
      const [row] = await db.select().from(todos)
        .where(and(eq(todos.id, id), eq(todos.workspaceId, scope.workspaceId), or(eq(todos.visibility, "workspace"), eq(todos.createdBy, scope.userId))))
        .limit(1);
      return row ? this.mapRow(row) : null;
    });
  }

  async findByWorkspace(workspaceId: string, _userId: string, filter?: TodoFilter): Promise<DomainTodo[]> {
    return this.tenant[TENANT_EXEC].forWorkspace(workspaceId, async (db, scope) => {
      const conds = [eq(todos.workspaceId, scope.workspaceId), or(eq(todos.visibility, "workspace"), eq(todos.createdBy, scope.userId))];
      if (filter?.noteId !== undefined) conds.push(filter.noteId === null ? isNull(todos.noteId) : eq(todos.noteId, filter.noteId));
      if (filter?.isDone !== undefined) conds.push(eq(todos.isDone, filter.isDone));
      if (filter?.visibility !== undefined) conds.push(eq(todos.visibility, filter.visibility));
      const rows = await db.select().from(todos).where(and(...conds)).orderBy(asc(todos.dueDate), asc(todos.createdAt));
      return rows.map((r) => this.mapRow(r));
    });
  }

  listByWorkspace(workspaceId: string, createdBy: string, filter?: TodoFilter): Promise<DomainTodo[]> {
    return this.findByWorkspace(workspaceId, createdBy, filter);
  }

  async findTodayAndOverdue(workspaceId: string, _userId: string, refDate: string): Promise<DomainTodo[]> {
    const rows = await this.tenant[TENANT_EXEC].forWorkspace(workspaceId, async (db, scope) => {
      const res = await db.select().from(todos).where(and(
        eq(todos.workspaceId, scope.workspaceId),
        or(eq(todos.visibility, "workspace"), eq(todos.createdBy, scope.userId)),
        eq(todos.isDone, false),
        lte(todos.dueDate, refDate),
      ));
      return res.map((r) => this.mapRow(r));
    });
    return sortTodosForView(rows, "today", refDate);
  }

  listByNoteId(workspaceId: string, noteId: string): Promise<DomainTodo[]> {
    return this.findByWorkspace(workspaceId, this.tenant.userId, { noteId });
  }

  async save(todo: DomainTodo): Promise<void> {
    await this.tenant[TENANT_EXEC].forWorkspace(todo.workspaceId, async (db, scope) => {
      const [existing] = await db.select().from(todos).where(and(eq(todos.id, todo.id), eq(todos.workspaceId, scope.workspaceId))).limit(1);
      const visibility: ItemVisibility = todo.visibility ?? existing?.visibility ?? "private";
      if (!existing) {
        if (todo.createdBy !== scope.userId) throw new TenantAccessError("No puedes crear pendientes a nombre de otra persona");
        if (visibility === "workspace" && !canWriteShared(scope.role)) throw new TenantAccessError("Un lector no puede crear pendientes compartidos");
        await this.assertValidNoteLink(db, scope, visibility, scope.userId, todo.noteId ?? null);
        await db.insert(todos).values({
          id: todo.id, workspaceId: scope.workspaceId, createdBy: scope.userId, noteId: todo.noteId ?? null,
          visibility, title: todo.title, detail: todo.detail, dueDate: todo.dueDate ?? null,
          priority: todo.priority, isDone: todo.isDone, doneAt: todo.doneAt ?? null,
          createdAt: todo.createdAt, updatedAt: todo.updatedAt,
        });
        return;
      }
      if (todo.createdBy !== existing.createdBy || todo.workspaceId !== existing.workspaceId) {
        throw new TenantAccessError("No se permite cambiar el autor ni el espacio de un pendiente");
      }
      const canEdit = (existing.visibility === "private" && existing.createdBy === scope.userId)
        || (existing.visibility === "workspace" && canWriteShared(scope.role));
      if (!canEdit || (visibility === "workspace" && !canWriteShared(scope.role))) {
        throw new TenantAccessError("Sin permisos para editar este pendiente");
      }
      if (visibility !== existing.visibility && (existing.createdBy !== scope.userId || !canWriteShared(scope.role))) {
        throw new TenantAccessError("Solo el autor con permisos de edición puede cambiar la visibilidad");
      }
      await this.assertValidNoteLink(db, scope, visibility, existing.createdBy, todo.noteId ?? null);
      await db.update(todos).set({
        title: todo.title, detail: todo.detail, noteId: todo.noteId ?? null, dueDate: todo.dueDate ?? null,
        priority: todo.priority, visibility, isDone: todo.isDone, doneAt: todo.doneAt ?? null, updatedAt: todo.updatedAt,
      }).where(and(eq(todos.id, todo.id), eq(todos.workspaceId, scope.workspaceId)));
    });
  }

  async updateVisibility(todoId: string, visibility: ItemVisibility): Promise<DomainTodo | null> {
    return this.tenant[TENANT_EXEC].forWorkspace(this.workspaceId, async (db, scope) => {
      const [existing] = await db.select().from(todos).where(and(eq(todos.id, todoId), eq(todos.workspaceId, scope.workspaceId))).limit(1);
      if (!existing || (existing.visibility === "private" && existing.createdBy !== scope.userId)) return null;
      if (existing.createdBy !== scope.userId || !canWriteShared(scope.role)) {
        throw new TenantAccessError("Solo el autor con permisos de edición puede cambiar la visibilidad");
      }
      await this.assertValidNoteLink(db, scope, visibility, existing.createdBy, existing.noteId);
      await db.update(todos).set({ visibility, updatedAt: nowIso() })
        .where(and(eq(todos.id, todoId), eq(todos.workspaceId, scope.workspaceId), eq(todos.createdBy, scope.userId)));
      const [updated] = await db.select().from(todos).where(and(eq(todos.id, todoId), eq(todos.workspaceId, scope.workspaceId))).limit(1);
      return updated ? this.mapRow(updated) : null;
    });
  }

  async delete(idOrWs: string, _createdBy?: string, todoId?: string): Promise<void> {
    const [wsId, id] = todoId !== undefined ? [idOrWs, todoId] : [this.workspaceId, idOrWs];
    await this.tenant[TENANT_EXEC].forWorkspace(wsId, async (db, scope) => {
      const canDel = canDeleteShared(scope.role)
        ? or(eq(todos.createdBy, scope.userId), eq(todos.visibility, "workspace"))
        : scope.role === "viewer"
          ? and(eq(todos.createdBy, scope.userId), eq(todos.visibility, "private"))
          : eq(todos.createdBy, scope.userId);
      await db.delete(todos).where(and(eq(todos.id, id), eq(todos.workspaceId, scope.workspaceId), canDel));
    });
  }
}

export class D1WorkspaceRepository implements WorkspaceRepository {
  constructor(private readonly tenant: TenantDb) {}

  async findById(workspaceId: string): Promise<Workspace | null> {
    const scope = await this.tenant.resolveScope(workspaceId);
    if (!scope) return null;
    return this.tenant[TENANT_EXEC].forWorkspace(workspaceId, async (db) => {
      const [row] = await db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
      if (!row) return null;
      return { id: row.id, name: row.name, slug: row.slug, kind: row.kind, createdAt: new Date(row.createdAt), updatedAt: new Date(row.updatedAt) };
    });
  }

  async findMember(workspaceId: string, userId: string): Promise<WorkspaceMember | null> {
    const scope = await this.tenant.resolveScope(workspaceId);
    if (!scope) return null;
    return this.tenant[TENANT_EXEC].forWorkspace(workspaceId, async (db) => {
      const [row] = await db.select().from(workspaceMembers)
        .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId))).limit(1);
      return row ? { workspaceId: row.workspaceId, userId: row.userId, role: row.role, createdAt: new Date(row.createdAt) } : null;
    });
  }

  async createPersonalWorkspace(name: string, slug?: string | null): Promise<string> {
    return this.tenant[TENANT_EXEC].forUser(async (_db, session, binding) => {
      const id = crypto.randomUUID();
      const ts = nowIso();
      const cleanName = name.trim() || "Mi Espacio";
      const cleanSlug = slug?.trim() || `workspace-${id.slice(0, 8)}`;
      await binding.batch([
        binding.prepare("INSERT INTO workspaces (id, name, slug, kind, created_at, updated_at) VALUES (?, ?, ?, 'personal', ?, ?)").bind(id, cleanName, cleanSlug, ts, ts),
        binding.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)").bind(id, session.userId, ts),
      ]);
      return id;
    });
  }

  async ensurePersonalWorkspace(defaultName = "Mi Espacio"): Promise<string> {
    return this.tenant[TENANT_EXEC].forUser(async (db, session) => {
      const rows = await db
        .select({ id: workspaces.id, kind: workspaces.kind })
        .from(workspaceMembers)
        .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
        .where(eq(workspaceMembers.userId, session.userId))
        .orderBy(asc(workspaces.createdAt))
        .limit(20);
      const personal = rows.find((r) => r.kind === "personal");
      if (personal) return personal.id;
      return this.createPersonalWorkspace(defaultName, null);
    });
  }

  async listUserWorkspaces(): Promise<UserWorkspaceSummary[]> {
    return this.tenant[TENANT_EXEC].forUser(async (_db, session, binding) => {
      const res = await binding.prepare(
        "SELECT w.id, w.name, w.slug, w.kind, m.role FROM workspaces w JOIN workspace_members m ON m.workspace_id = w.id WHERE m.user_id = ? ORDER BY CASE WHEN w.kind = 'personal' THEN 0 ELSE 1 END, w.created_at ASC",
      ).bind(session.userId).all<UserWorkspaceSummary>();
      return res.results;
    });
  }

  async createAgencyWorkspace(name: string, slug?: string | null): Promise<string> {
    const cleanName = name.trim();
    if (!cleanName) throw new Error("El nombre de la agencia es obligatorio");
    return this.tenant[TENANT_EXEC].forUser(async (_db, session, binding) => {
      const id = crypto.randomUUID();
      const ts = nowIso();
      const cleanSlug = slug?.trim() || `agency-${id.slice(0, 8)}`;
      const [wsRes] = await binding.batch([
        binding.prepare(
          "INSERT INTO workspaces (id, name, slug, kind, created_at, updated_at) SELECT ?, ?, ?, 'agency', ?, ? WHERE (SELECT count(*) FROM workspace_members wm JOIN workspaces w ON w.id = wm.workspace_id WHERE wm.user_id = ? AND wm.role = 'owner' AND w.kind = 'agency') < 10 RETURNING id",
        ).bind(id, cleanName, cleanSlug, ts, ts, session.userId),
        binding.prepare(
          "INSERT INTO workspace_members (workspace_id, user_id, role, created_at) SELECT id, ?, 'owner', ? FROM workspaces WHERE id = ?",
        ).bind(session.userId, ts, id),
      ]);
      if (!wsRes?.results?.length) throw new Error("Límite máximo de 10 agencias como propietario alcanzado");
      return id;
    });
  }

  async listMembers(workspaceId: string): Promise<WorkspaceMember[]> {
    return this.tenant[TENANT_EXEC].forWorkspace(workspaceId, async (db) => {
      const rows = await db.select().from(workspaceMembers).where(eq(workspaceMembers.workspaceId, workspaceId)).orderBy(asc(workspaceMembers.createdAt));
      return rows.map((r) => ({ workspaceId: r.workspaceId, userId: r.userId, role: r.role, createdAt: new Date(r.createdAt) }));
    });
  }

  async updateMemberRole(workspaceId: string, targetUserId: string, role: WorkspaceRole): Promise<void> {
    await this.tenant[TENANT_EXEC].forAgency(workspaceId, async (db, scope, binding) => {
      const [target] = await db.select().from(workspaceMembers)
        .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, targetUserId))).limit(1);
      if (!target) throw new TenantAccessError("No autorizado para cambiar el rol de este miembro");
      const isSelf = targetUserId === scope.userId;
      const allowed =
        (scope.role === "owner" && (!isSelf || target.role === "owner"))
        || (scope.role === "admin" && !isSelf && isAdminManagedRole(target.role) && isAdminManagedRole(role));
      if (!allowed) throw new TenantAccessError("No autorizado para cambiar el rol de este miembro");

      const res = await binding.prepare(
        "UPDATE workspace_members SET role = ? WHERE workspace_id = ? AND user_id = ? AND (role <> 'owner' OR ? = 'owner' OR EXISTS (SELECT 1 FROM workspace_members o WHERE o.workspace_id = workspace_members.workspace_id AND o.role = 'owner' AND o.user_id <> workspace_members.user_id)) RETURNING user_id",
      ).bind(role, workspaceId, targetUserId, role).all<{ user_id: string }>();
      if (!res.results.length) throw new Error("El espacio de trabajo debe conservar al menos un propietario (owner)");
    });
  }

  async removeMember(workspaceId: string, targetUserId: string): Promise<void> {
    await this.tenant[TENANT_EXEC].forAgency(workspaceId, async (db, scope, binding) => {
      const [target] = await db.select().from(workspaceMembers)
        .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, targetUserId))).limit(1);
      if (!target) throw new TenantAccessError("No autorizado para remover a este miembro");
      const isSelf = targetUserId === scope.userId;
      const allowed = isSelf || scope.role === "owner" || (scope.role === "admin" && isAdminManagedRole(target.role));
      if (!allowed) throw new TenantAccessError("No autorizado para remover a este miembro");

      // Protección previa y atómica del último owner + preservación/reubicación de elementos privados (ADR 0007, NV-1 #295).
      if (target.role === "owner") {
        const other = await binding.prepare(
          "SELECT 1 AS ok FROM workspace_members WHERE workspace_id = ? AND role = 'owner' AND user_id <> ? LIMIT 1",
        ).bind(workspaceId, targetUserId).first<{ ok: number }>();
        if (!other) throw new Error("El espacio de trabajo debe conservar al menos un propietario (owner)");
      }

      let personalWs = (await binding.prepare(
        "SELECT w.id FROM workspaces w JOIN workspace_members wm ON wm.workspace_id = w.id WHERE wm.user_id = ? AND wm.role = 'owner' AND w.kind = 'personal' AND w.id <> ? ORDER BY w.created_at ASC LIMIT 1",
      ).bind(targetUserId, workspaceId).first<{ id: string }>())?.id ?? null;

      if (!personalWs) {
        const hasPriv = await binding.prepare(
          "SELECT 1 AS ok FROM notes WHERE workspace_id = ? AND created_by = ? AND visibility = 'private' UNION ALL SELECT 1 AS ok FROM todos WHERE workspace_id = ? AND created_by = ? AND visibility = 'private' LIMIT 1",
        ).bind(workspaceId, targetUserId, workspaceId, targetUserId).first<{ ok: number }>();
        const userExists = hasPriv
          ? await binding.prepare("SELECT 1 AS ok FROM user WHERE id = ? LIMIT 1").bind(targetUserId).first<{ ok: number }>()
          : null;
        if (hasPriv && userExists) {
          personalWs = crypto.randomUUID();
          const ts = nowIso();
          await binding.batch([
            binding.prepare("INSERT INTO workspaces (id, name, slug, kind, created_at, updated_at) VALUES (?, 'Mi Espacio', ?, 'personal', ?, ?)").bind(personalWs, `workspace-${personalWs.replaceAll("-", "").slice(0, 12)}`, ts, ts),
            binding.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)").bind(personalWs, targetUserId, ts),
          ]);
        }
      }

      const ownerGuard = "AND (? <> 'owner' OR EXISTS (SELECT 1 FROM workspace_members o WHERE o.workspace_id = ? AND o.role = 'owner' AND o.user_id <> ?))";
      const stmts: D1PreparedStatement[] = personalWs
        ? [
            binding.prepare(
              `UPDATE todos SET note_id = NULL WHERE workspace_id = ? AND created_by = ? AND visibility = 'private' AND note_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM notes n WHERE n.id = todos.note_id AND n.workspace_id = todos.workspace_id AND n.created_by = ? AND n.visibility = 'private') ${ownerGuard}`,
            ).bind(workspaceId, targetUserId, targetUserId, target.role, workspaceId, targetUserId),
            binding.prepare(`UPDATE notes SET workspace_id = ? WHERE workspace_id = ? AND created_by = ? AND visibility = 'private' ${ownerGuard}`)
              .bind(personalWs, workspaceId, targetUserId, target.role, workspaceId, targetUserId),
            binding.prepare(`UPDATE todos SET workspace_id = ? WHERE workspace_id = ? AND created_by = ? AND visibility = 'private' ${ownerGuard}`)
              .bind(personalWs, workspaceId, targetUserId, target.role, workspaceId, targetUserId),
          ]
        : [
            binding.prepare(`DELETE FROM todos WHERE workspace_id = ? AND created_by = ? AND visibility = 'private' ${ownerGuard}`)
              .bind(workspaceId, targetUserId, target.role, workspaceId, targetUserId),
            binding.prepare(`DELETE FROM notes WHERE workspace_id = ? AND created_by = ? AND visibility = 'private' ${ownerGuard}`)
              .bind(workspaceId, targetUserId, target.role, workspaceId, targetUserId),
          ];
      stmts.push(
        binding.prepare(`DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ? ${ownerGuard} RETURNING user_id`)
          .bind(workspaceId, targetUserId, target.role, workspaceId, targetUserId),
      );
      const results = await binding.batch(stmts);
      if (!results.at(-1)?.results?.length) throw new Error("El espacio de trabajo debe conservar al menos un propietario (owner)");
    });
  }

  async listPendingInvitations(workspaceId: string): Promise<WorkspaceInvitationRecord[]> {
    return this.tenant[TENANT_EXEC].forAgency(workspaceId, async (db, scope) => {
      if (scope.role !== "owner" && scope.role !== "admin") throw new TenantAccessError("No autorizado para listar invitaciones");
      const now = nowIso();
      const rows = await db
        .select({
          id: workspaceInvitations.id, workspaceId: workspaceInvitations.workspaceId, email: workspaceInvitations.email,
          role: workspaceInvitations.role, invitedBy: workspaceInvitations.invitedBy, expiresAt: workspaceInvitations.expiresAt,
          acceptedAt: workspaceInvitations.acceptedAt, acceptedBy: workspaceInvitations.acceptedBy,
          revokedAt: workspaceInvitations.revokedAt, createdAt: workspaceInvitations.createdAt,
        })
        .from(workspaceInvitations)
        .where(and(
          eq(workspaceInvitations.workspaceId, workspaceId),
          isNull(workspaceInvitations.acceptedAt),
          isNull(workspaceInvitations.revokedAt),
          sql`${workspaceInvitations.expiresAt} > ${now}`,
        ))
        .orderBy(desc(workspaceInvitations.createdAt));
      return rows.map(mapInv);
    });
  }

  async createInvitationWithTokenHash(input: {
    workspaceId: string; email: string; role: "admin" | "editor" | "viewer"; tokenHash: string; expiresAt?: Date | string;
  }): Promise<WorkspaceInvitationRecord> {
    return this.tenant[TENANT_EXEC].forAgency(input.workspaceId, async (_db, scope, binding) => {
      const allowed = scope.role === "owner" || (scope.role === "admin" && isAdminManagedRole(input.role));
      if (!allowed) throw new TenantAccessError("No autorizado para emitir invitaciones con este rol");
      const email = input.email.trim().toLowerCase();
      const tokenHash = input.tokenHash.trim().toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(tokenHash)) throw new Error("Hash de token de invitación inválido");
      const id = crypto.randomUUID(), ts = nowIso();
      const expIso = input.expiresAt ? toIso(input.expiresAt) : new Date(Date.now() + 7 * 86400_000).toISOString();

      const expRoleFilter = scope.role === "owner" ? "" : " AND role IN ('editor', 'viewer')";
      const [, insertRes] = await binding.batch([
        binding.prepare(
          `UPDATE workspace_invitations SET revoked_at = ? WHERE workspace_id = ? AND email = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at <= ?${expRoleFilter}`,
        ).bind(ts, input.workspaceId, email, ts),
        binding.prepare(
          "INSERT INTO workspace_invitations (id, workspace_id, email, role, token_hash, invited_by, expires_at, created_at) SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE (SELECT count(*) FROM workspace_invitations WHERE workspace_id = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?) < 20 RETURNING id, workspace_id AS workspaceId, email, role, invited_by AS invitedBy, expires_at AS expiresAt, accepted_at AS acceptedAt, accepted_by AS acceptedBy, revoked_at AS revokedAt, created_at AS createdAt",
        ).bind(id, input.workspaceId, email, input.role, tokenHash, scope.userId, expIso, ts, input.workspaceId, ts),
      ]);
      const row = (insertRes?.results?.[0] ?? null) as Parameters<typeof mapInv>[0] | null;
      if (!row) throw new Error("Se alcanzó el límite máximo de 20 invitaciones pendientes activas por agencia");
      return mapInv(row);
    });
  }

  async revokeInvitation(workspaceId: string, invitationId: string): Promise<void> {
    await this.tenant[TENANT_EXEC].forAgency(workspaceId, async (_db, scope, binding) => {
      if (scope.role !== "owner" && scope.role !== "admin") throw new TenantAccessError("No se pudo revocar la invitación");
      const roleFilter = scope.role === "owner" ? "" : " AND role IN ('editor', 'viewer')";
      const res = await binding.prepare(
        `UPDATE workspace_invitations SET revoked_at = ? WHERE workspace_id = ? AND id = ? AND accepted_at IS NULL AND revoked_at IS NULL${roleFilter} RETURNING id`,
      ).bind(nowIso(), workspaceId, invitationId).all<{ id: string }>();
      if (!res.results.length) throw new TenantAccessError("No se pudo revocar la invitación");
    });
  }

  async acceptInvitation(rawToken: string): Promise<string> {
    const token = rawToken.trim();
    if (!token) throw new Error("Token de invitación requerido");
    const tokenHash = await sha256Hex(token);
    return this.tenant[TENANT_EXEC].forUser(async (db, session, binding) => {
      const ts = nowIso();
      const [inv] = await db
        .select({
          id: workspaceInvitations.id, workspaceId: workspaceInvitations.workspaceId, email: workspaceInvitations.email,
          role: workspaceInvitations.role, acceptedAt: workspaceInvitations.acceptedAt, revokedAt: workspaceInvitations.revokedAt,
          expiresAt: workspaceInvitations.expiresAt, kind: workspaces.kind,
        })
        .from(workspaceInvitations)
        .innerJoin(workspaces, eq(workspaces.id, workspaceInvitations.workspaceId))
        .where(eq(workspaceInvitations.tokenHash, tokenHash))
        .limit(1);
      if (!inv || inv.kind !== "agency" || inv.acceptedAt || inv.revokedAt || inv.expiresAt <= ts) {
        throw new Error("Invitación inválida, vencida o ya utilizada");
      }
      const [u] = await db.select({ email: user.email, emailVerified: user.emailVerified }).from(user).where(eq(user.id, session.userId)).limit(1);
      if (!u || !u.emailVerified || u.email.trim().toLowerCase() !== inv.email) {
        throw new TenantAccessError("El correo verificado de tu cuenta no coincide con el correo de la invitación");
      }
      const [existingMember] = await db.select({ userId: workspaceMembers.userId }).from(workspaceMembers)
        .where(and(eq(workspaceMembers.workspaceId, inv.workspaceId), eq(workspaceMembers.userId, session.userId))).limit(1);
      if (existingMember) throw new Error("El usuario ya es miembro de esta agencia");

      const [acceptRes] = await binding.batch([
        binding.prepare(
          "UPDATE workspace_invitations SET accepted_at = ?, accepted_by = ? WHERE id = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ? RETURNING id",
        ).bind(ts, session.userId, inv.id, ts),
        binding.prepare(
          "INSERT INTO workspace_members (workspace_id, user_id, role, created_at) SELECT workspace_id, ?, role, ? FROM workspace_invitations WHERE id = ? AND accepted_by = ? AND accepted_at = ?",
        ).bind(session.userId, ts, inv.id, session.userId, ts),
      ]);
      if (!acceptRes?.results?.length) throw new Error("Invitación inválida, vencida o ya utilizada");
      return inv.workspaceId;
    });
  }
}

export class D1UserPreferencesRepository implements UserPreferencesRepository {
  constructor(private readonly tenant: TenantDb) {}

  async get(userId: string): Promise<StoredPreferences | null> {
    if (userId !== this.tenant.userId) throw new TenantAccessError("No autorizado para leer preferencias ajenas");
    return this.tenant[TENANT_EXEC].forUser(async (db, session) => {
      const [row] = await db.select().from(userPreferences).where(eq(userPreferences.userId, session.userId)).limit(1);
      if (!row) return null;
      return {
        wallpaper: row.wallpaper, panelOpacity: row.panelOpacity, layoutMode: row.layoutMode,
        visiblePanels: JSON.parse(row.visiblePanels), theme: row.theme,
      } as StoredPreferences;
    });
  }

  async upsert(userId: string, prefs: StoredPreferences): Promise<StoredPreferences> {
    if (userId !== this.tenant.userId) throw new TenantAccessError("No autorizado para modificar preferencias ajenas");
    return this.tenant[TENANT_EXEC].forUser(async (db, session) => {
      const panels = JSON.stringify(prefs.visiblePanels);
      const ts = nowIso();
      await db.insert(userPreferences).values({
        userId: session.userId, wallpaper: prefs.wallpaper, panelOpacity: prefs.panelOpacity,
        layoutMode: prefs.layoutMode, visiblePanels: panels, theme: prefs.theme, updatedAt: ts,
      }).onConflictDoUpdate({
        target: userPreferences.userId,
        set: { wallpaper: prefs.wallpaper, panelOpacity: prefs.panelOpacity, layoutMode: prefs.layoutMode, visiblePanels: panels, theme: prefs.theme, updatedAt: ts },
      });
      return prefs;
    });
  }
}

export class D1UserPresenceRepository {
  constructor(private readonly tenant: TenantDb) {}

  async get(targetUserId: string): Promise<D1PresenceStatus | null> {
    return this.tenant[TENANT_EXEC].forUser(async (db, session, binding) => {
      if (targetUserId !== session.userId) {
        const shared = await binding.prepare(
          "SELECT 1 AS ok FROM workspace_members me JOIN workspace_members them ON them.workspace_id = me.workspace_id WHERE me.user_id = ? AND them.user_id = ? LIMIT 1",
        ).bind(session.userId, targetUserId).first<{ ok: number }>();
        if (!shared) return null;
      }
      const [row] = await db.select({ status: userPresence.status }).from(userPresence).where(eq(userPresence.userId, targetUserId)).limit(1);
      return row?.status ?? null;
    });
  }

  async upsert(status: D1PresenceStatus): Promise<D1PresenceStatus> {
    return this.tenant[TENANT_EXEC].forUser(async (db, session) => {
      const ts = nowIso();
      await db.insert(userPresence).values({ userId: session.userId, status, updatedAt: ts })
        .onConflictDoUpdate({ target: userPresence.userId, set: { status, updatedAt: ts } });
      return status;
    });
  }
}

export type { NoteFilter, TodoFilter };
