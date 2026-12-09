import "server-only";
import type { D1PreparedStatement } from "@cloudflare/workers-types";
import { and, asc, desc, eq, gt, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import type { ItemVisibility, Note as DomainNote, Todo as DomainTodo, WorkspaceKind, WorkspaceRole } from "@hubly/domain";
import {
  ConcurrencyError, DEFAULT_NOTES_PAGE_LIMIT, DEFAULT_TODOS_PAGE_LIMIT, MAX_NOTES_PAGE_LIMIT, MAX_TODOS_PAGE_LIMIT,
  NOTE_CONTENT_MAX, sortTodosForView,
} from "@hubly/domain";
import {
  DEFAULT_USER_PREFERENCES,
  type NoteFilter, type NoteRepository, type TodoFilter, type TodoRepository, type UserPreferencesRepository,
} from "@hubly/application";
import { notes, todos, userPreferences, userPresence, workspaceInvitations, workspaceMembers, workspaces } from "../schema-d1";
import { getTenantExecutor, TenantAccessError, TenantDb } from "../tenant-db";

export interface NoteSearchFilter extends NoteFilter { query?: string; }
export type UserWorkspaceSummary = { id: string; name: string; slug: string; kind: WorkspaceKind; role: WorkspaceRole };
export interface Workspace { id: string; name: string; slug: string; kind: WorkspaceKind; createdAt: Date; updatedAt: Date; }
export interface WorkspaceMember { workspaceId: string; userId: string; role: WorkspaceRole; createdAt: Date; }
export interface WorkspaceInvitationRecord {
  id: string; workspaceId: string; email: string; role: "admin" | "editor" | "viewer"; invitedBy: string;
  expiresAt: string; acceptedAt: string | null; acceptedBy: string | null; revokedAt: string | null; createdAt: string;
}
export interface WorkspaceRepository {
  findById(workspaceId: string): Promise<Workspace | null>;
  findMember(workspaceId: string, userId: string): Promise<WorkspaceMember | null>;
  createPersonalWorkspace(name: string, slug?: string | null): Promise<string>;
  ensurePersonalWorkspace(defaultName?: string): Promise<string>;
  listUserWorkspaces(): Promise<UserWorkspaceSummary[]>;
  createAgencyWorkspace(name: string, slug?: string | null): Promise<string>;
  listMembers(workspaceId: string): Promise<WorkspaceMember[]>;
  updateMemberRole(workspaceId: string, targetUserId: string, role: WorkspaceRole): Promise<void>;
  removeMember(workspaceId: string, targetUserId: string): Promise<void>;
  listPendingInvitations(workspaceId: string): Promise<WorkspaceInvitationRecord[]>;
  createInvitationWithTokenHash(input: { workspaceId: string; email: string; role: "admin" | "editor" | "viewer"; tokenHash: string; expiresAt?: Date | string }): Promise<WorkspaceInvitationRecord>;
  revokeInvitation(workspaceId: string, invitationId: string): Promise<void>;
  acceptInvitation(rawToken: string): Promise<string>;
}
export interface AuthorizedAvatarMeta {
  hasAvatar: boolean;
  avatarUpdatedAt: string | null;
}

/** Escapa comodines de LIKE (\, %, _) para buscar texto literal en SQLite/D1. */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

export type D1PresenceStatus = "online" | "away" | "dnd";
type StoredPreferences = Awaited<ReturnType<UserPreferencesRepository["get"]>> & object;

const nowIso = () => new Date().toISOString();
const toIso = (d: Date | string) => (d instanceof Date ? d.toISOString() : new Date(d).toISOString());
const canWriteShared = (role: WorkspaceRole) => role === "owner" || role === "admin" || role === "editor";
const isAdminManagedRole = (role: string) => role === "editor" || role === "viewer";
const clampLimit = (limit: number | undefined, fallback: number, max: number) =>
  typeof limit === "number" && Number.isFinite(limit) ? Math.min(max, Math.max(1, Math.trunc(limit))) : fallback;
const clampOffset = (offset: number | undefined) =>
  typeof offset === "number" && Number.isFinite(offset) ? Math.max(0, Math.trunc(offset)) : 0;

// Guarda SQL viva de permiso de remoción y protección del último owner (elimina TOCTOU en binding.batch).
// UUID v4 generado en SQL para filas creadas con INSERT … SELECT (mismo formato que crypto.randomUUID()).
const SQL_UUID_V4 = `lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' ||
  substr('89ab', 1 + (random() & 3), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))`;

const CAN_REMOVE_MEMBER_SQL = `EXISTS (
  SELECT 1 FROM workspace_members tm
  JOIN workspaces w ON w.id = tm.workspace_id
  WHERE tm.workspace_id = ? AND tm.user_id = ? AND w.kind = 'agency'
    AND (
      tm.user_id = ?
      OR EXISTS (SELECT 1 FROM workspace_members am WHERE am.workspace_id = tm.workspace_id AND am.user_id = ? AND am.role = 'owner')
      OR (tm.role IN ('editor', 'viewer') AND EXISTS (SELECT 1 FROM workspace_members am WHERE am.workspace_id = tm.workspace_id AND am.user_id = ? AND am.role = 'admin'))
    )
    AND (
      tm.role <> 'owner'
      OR EXISTS (SELECT 1 FROM workspace_members o WHERE o.workspace_id = tm.workspace_id AND o.role = 'owner' AND o.user_id <> tm.user_id)
    )
)`;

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
    return getTenantExecutor(this.tenant).forWorkspace(wsId, async (db, scope) => {
      const [row] = await db.select().from(notes)
        .where(and(eq(notes.id, id), eq(notes.workspaceId, scope.workspaceId), or(eq(notes.visibility, "workspace"), eq(notes.createdBy, scope.userId))))
        .limit(1);
      return row ? this.mapRow(row) : null;
    });
  }

  async findByWorkspace(workspaceId: string, _userId: string, filter?: NoteSearchFilter): Promise<DomainNote[]> {
    return getTenantExecutor(this.tenant).forWorkspace(workspaceId, async (db, scope) => {
      const limit = clampLimit(filter?.limit, DEFAULT_NOTES_PAGE_LIMIT, MAX_NOTES_PAGE_LIMIT);
      const offset = clampOffset(filter?.offset);
      const conds = [
        eq(notes.workspaceId, scope.workspaceId),
        filter?.onlyOwn ? eq(notes.createdBy, scope.userId) : or(eq(notes.visibility, "workspace"), eq(notes.createdBy, scope.userId)),
      ];
      if (filter?.isPinned !== undefined) conds.push(eq(notes.isPinned, filter.isPinned));
      if (filter?.isArchived !== undefined) conds.push(eq(notes.isArchived, filter.isArchived));
      if (filter?.visibility !== undefined) conds.push(eq(notes.visibility, filter.visibility));
      if (filter?.query?.trim()) {
        const pattern = `%${escapeLikePattern(filter.query.trim()).toLowerCase()}%`;
        conds.push(sql`(lower(${notes.title}) LIKE ${pattern} ESCAPE '\\' OR lower(${notes.content}) LIKE ${pattern} ESCAPE '\\')`);
      }
      const rows = await db
        .select()
        .from(notes)
        .where(and(...conds))
        .orderBy(desc(notes.isPinned), desc(notes.updatedAt), asc(notes.id))
        .limit(limit)
        .offset(offset);
      return rows.map((r) => this.mapRow(r));
    });
  }

  listByWorkspace(workspaceId: string, createdBy: string, filter?: NoteSearchFilter): Promise<DomainNote[]> {
    return this.findByWorkspace(workspaceId, createdBy, filter);
  }

  async save(note: DomainNote): Promise<void> {
    if (note.content.length > NOTE_CONTENT_MAX) {
      throw new RangeError(`El contenido no puede superar los ${NOTE_CONTENT_MAX} caracteres`);
    }
    await getTenantExecutor(this.tenant).forWorkspace(note.workspaceId, async (db, scope, binding) => {
      const [existing] = await db.select().from(notes).where(and(eq(notes.id, note.id), eq(notes.workspaceId, scope.workspaceId))).limit(1);
      const visibility: ItemVisibility = note.visibility ?? existing?.visibility ?? "private";
      if (!existing) {
        if (note.createdBy !== scope.userId) throw new TenantAccessError("No puedes crear notas a nombre de otra persona");
        if (visibility === "workspace" && !canWriteShared(scope.role)) throw new TenantAccessError("Un lector no puede crear notas compartidas");
        if (note.version !== 1) throw new ConcurrencyError(note.version - 1, 0);
        const ins = await binding.prepare(
          "INSERT INTO notes (id, workspace_id, created_by, visibility, title, content, is_pinned, is_archived, version, created_at, updated_at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = ? AND m.user_id = ? AND (? = 'private' OR m.role IN ('owner', 'admin', 'editor'))) RETURNING id",
        ).bind(
          note.id, scope.workspaceId, scope.userId, visibility, note.title, note.content,
          note.isPinned ? 1 : 0, note.isArchived ? 1 : 0, note.version, note.createdAt, note.updatedAt,
          scope.workspaceId, scope.userId, visibility,
        ).all<{ id: string }>();
        if (!ins.results.length) throw new TenantAccessError("Sin permisos para crear esta nota");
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
      const updateStmt = binding.prepare(
        `UPDATE notes SET title = ?, content = ?, is_pinned = ?, is_archived = ?, visibility = ?, version = ?, updated_at = ?
         WHERE id = ? AND workspace_id = ? AND version = ?
           AND (
             (visibility = 'private' AND created_by = ? AND EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = notes.workspace_id AND m.user_id = ?))
             OR (visibility = 'workspace' AND EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = notes.workspace_id AND m.user_id = ? AND m.role IN ('owner', 'admin', 'editor')))
           )
           AND (visibility = ? OR (created_by = ? AND EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = notes.workspace_id AND m.user_id = ? AND m.role IN ('owner', 'admin', 'editor'))))
         RETURNING version`,
      ).bind(
        note.title, note.content, note.isPinned ? 1 : 0, note.isArchived ? 1 : 0, visibility, note.version, note.updatedAt,
        note.id, scope.workspaceId, expectedVersion,
        scope.userId, scope.userId, scope.userId,
        visibility, scope.userId, scope.userId,
      );

      if (visibility === "private") {
        // Siempre desvincula pendientes incompatibles si la nota quedó privada (elimina carrera con cambio concurrente).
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
    return getTenantExecutor(this.tenant).forWorkspace(this.workspaceId, async (db, scope, binding) => {
      const [existing] = await db.select().from(notes).where(and(eq(notes.id, noteId), eq(notes.workspaceId, scope.workspaceId))).limit(1);
      if (!existing || (existing.visibility === "private" && existing.createdBy !== scope.userId)) return null;
      if (existing.createdBy !== scope.userId || !canWriteShared(scope.role)) {
        throw new TenantAccessError("Solo el autor con permisos de edición puede cambiar la visibilidad");
      }
      const ts = nowIso();
      const updateStmt = binding.prepare(
        "UPDATE notes SET visibility = ?, version = version + 1, updated_at = ? WHERE id = ? AND workspace_id = ? AND created_by = ? AND EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = notes.workspace_id AND m.user_id = ? AND m.role IN ('owner', 'admin', 'editor')) RETURNING id",
      ).bind(visibility, ts, noteId, scope.workspaceId, scope.userId, scope.userId);
      if (visibility === "private") {
        const unlinkStmt = binding.prepare(
          "UPDATE todos SET note_id = NULL WHERE workspace_id = ? AND note_id = ? AND (created_by <> ? OR visibility = 'workspace') AND EXISTS (SELECT 1 FROM notes n WHERE n.id = ? AND n.workspace_id = ? AND n.visibility = 'private')",
        ).bind(scope.workspaceId, noteId, existing.createdBy, noteId, scope.workspaceId);
        const [res] = await binding.batch([updateStmt, unlinkStmt]);
        if (!res?.results?.length) throw new TenantAccessError("Solo el autor con permisos de edición puede cambiar la visibilidad");
      } else {
        const res = await updateStmt.all<{ id: string }>();
        if (!res.results.length) throw new TenantAccessError("Solo el autor con permisos de edición puede cambiar la visibilidad");
      }
      const [updated] = await db.select().from(notes).where(and(eq(notes.id, noteId), eq(notes.workspaceId, scope.workspaceId))).limit(1);
      return updated ? this.mapRow(updated) : null;
    });
  }

  async delete(idOrWs: string, _createdBy?: string, noteId?: string): Promise<void> {
    const [wsId, id] = noteId !== undefined ? [idOrWs, noteId] : [this.workspaceId, idOrWs];
    await getTenantExecutor(this.tenant).forWorkspace(wsId, async (_db, scope, binding) => {
      await binding.prepare(
        `DELETE FROM notes WHERE id = ? AND workspace_id = ?
         AND (
           (visibility = 'private' AND created_by = ? AND EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = notes.workspace_id AND m.user_id = ?))
           OR (visibility = 'workspace' AND EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = notes.workspace_id AND m.user_id = ? AND (m.role IN ('owner', 'admin') OR (m.role = 'editor' AND notes.created_by = ?))))
         )`,
      ).bind(id, scope.workspaceId, scope.userId, scope.userId, scope.userId, scope.userId).run();
    });
  }
}

export class D1TodoRepository implements TodoRepository {
  constructor(private readonly tenant: TenantDb, private readonly workspaceId: string) {}

  private mapRow(r: typeof todos.$inferSelect): DomainTodo {
    return {
      id: r.id, workspaceId: r.workspaceId, createdBy: r.createdBy, noteId: r.noteId ?? null,
      brandId: r.brandId ?? null, pieceId: r.pieceId ?? null,
      title: r.title, detail: r.detail, dueDate: r.dueDate ?? null, priority: r.priority,
      visibility: r.visibility, isDone: r.isDone, doneAt: r.doneAt ?? null, createdAt: r.createdAt, updatedAt: r.updatedAt,
    };
  }

  async findById(idOrWs: string, _createdBy?: string, todoId?: string): Promise<DomainTodo | null> {
    const [wsId, id] = todoId !== undefined ? [idOrWs, todoId] : [this.workspaceId, idOrWs];
    return getTenantExecutor(this.tenant).forWorkspace(wsId, async (db, scope) => {
      const [row] = await db.select().from(todos)
        .where(and(eq(todos.id, id), eq(todos.workspaceId, scope.workspaceId), or(eq(todos.visibility, "workspace"), eq(todos.createdBy, scope.userId))))
        .limit(1);
      return row ? this.mapRow(row) : null;
    });
  }

  async findByWorkspace(workspaceId: string, _userId: string, filter?: TodoFilter): Promise<DomainTodo[]> {
    return getTenantExecutor(this.tenant).forWorkspace(workspaceId, async (db, scope) => {
      const limit = clampLimit(filter?.limit, DEFAULT_TODOS_PAGE_LIMIT, MAX_TODOS_PAGE_LIMIT);
      const offset = clampOffset(filter?.offset);
      const conds = [
        eq(todos.workspaceId, scope.workspaceId),
        filter?.onlyOwn ? eq(todos.createdBy, scope.userId) : or(eq(todos.visibility, "workspace"), eq(todos.createdBy, scope.userId)),
      ];
      if (filter?.noteId !== undefined) conds.push(filter.noteId === null ? isNull(todos.noteId) : eq(todos.noteId, filter.noteId));
      if (filter?.brandId !== undefined) conds.push(filter.brandId === null ? isNull(todos.brandId) : eq(todos.brandId, filter.brandId));
      if (filter?.pieceId !== undefined) conds.push(filter.pieceId === null ? isNull(todos.pieceId) : eq(todos.pieceId, filter.pieceId));
      if (filter?.isDone !== undefined) conds.push(eq(todos.isDone, filter.isDone));
      if (filter?.visibility !== undefined) conds.push(eq(todos.visibility, filter.visibility));
      if (filter?.hasDueDate !== undefined) conds.push(filter.hasDueDate ? isNotNull(todos.dueDate) : isNull(todos.dueDate));
      if (filter?.dueDateLte !== undefined) conds.push(and(isNotNull(todos.dueDate), lte(todos.dueDate, filter.dueDateLte))!);
      if (filter?.dueDateGt !== undefined) conds.push(and(isNotNull(todos.dueDate), gt(todos.dueDate, filter.dueDateGt))!);
      // En SQLite `NULL` ordena primero en `ASC`: colocar los pendientes activos con fecha antes que `NULL` y completados
      // evita que tareas sin fecha desplacen a los pendientes vencidos o de «Hoy» al aplicar `LIMIT`.
      const rows = await db
        .select()
        .from(todos)
        .where(and(...conds))
        .orderBy(
          asc(todos.isDone),
          sql`CASE WHEN ${todos.dueDate} IS NULL THEN 1 ELSE 0 END ASC`,
          asc(todos.dueDate),
          asc(todos.createdAt),
          asc(todos.id),
        )
        .limit(limit)
        .offset(offset);
      return rows.map((r) => this.mapRow(r));
    });
  }

  listByWorkspace(workspaceId: string, createdBy: string, filter?: TodoFilter): Promise<DomainTodo[]> {
    return this.findByWorkspace(workspaceId, createdBy, filter);
  }

  async findTodayAndOverdue(workspaceId: string, _userId: string, refDate: string): Promise<DomainTodo[]> {
    const rows = await getTenantExecutor(this.tenant).forWorkspace(workspaceId, async (db, scope) => {
      const res = await db.select().from(todos).where(and(
        eq(todos.workspaceId, scope.workspaceId),
        or(eq(todos.visibility, "workspace"), eq(todos.createdBy, scope.userId)),
        eq(todos.isDone, false),
        lte(todos.dueDate, refDate),
      )).orderBy(asc(todos.dueDate), asc(todos.createdAt), asc(todos.id)).limit(DEFAULT_TODOS_PAGE_LIMIT);
      return res.map((r) => this.mapRow(r));
    });
    return sortTodosForView(rows, "today", refDate);
  }

  listByNoteId(workspaceId: string, noteId: string): Promise<DomainTodo[]> {
    return this.findByWorkspace(workspaceId, this.tenant.userId, { noteId });
  }

  async save(todo: DomainTodo): Promise<void> {
    await getTenantExecutor(this.tenant).forWorkspace(todo.workspaceId, async (db, scope, binding) => {
      const [existing] = await db.select().from(todos).where(and(eq(todos.id, todo.id), eq(todos.workspaceId, scope.workspaceId))).limit(1);
      const visibility: ItemVisibility = todo.visibility ?? existing?.visibility ?? "private";
      const targetNoteId = todo.noteId ?? null;
      const targetBrandId = todo.brandId !== undefined ? todo.brandId : (existing?.brandId ?? null);
      const targetPieceId = todo.pieceId !== undefined ? todo.pieceId : (existing?.pieceId ?? null);
      const noteLinkGuard = "(? IS NULL OR EXISTS (SELECT 1 FROM notes n WHERE n.id = ? AND n.workspace_id = ? AND (n.visibility = 'workspace' OR (? = 'private' AND n.created_by = ?))))";
      const brandInsertGuard = "(? IS NULL OR EXISTS (SELECT 1 FROM brands b WHERE b.id = ? AND b.workspace_id = ? AND b.archived_at IS NULL AND (b.visibility = 'workspace' OR (? = 'private' AND b.created_by = ?))))";
      const pieceInsertGuard = "(? IS NULL OR EXISTS (SELECT 1 FROM content_pieces p WHERE p.id = ? AND p.workspace_id = ? AND p.archived_at IS NULL AND (p.visibility = 'workspace' OR (? = 'private' AND p.created_by = ?))))";
      const brandUpdateGuard = "(? IS NULL OR EXISTS (SELECT 1 FROM brands b WHERE b.id = ? AND b.workspace_id = ? AND (todos.brand_id IS ? OR b.archived_at IS NULL) AND (b.visibility = 'workspace' OR (? = 'private' AND b.created_by = ?))))";
      const pieceUpdateGuard = "(? IS NULL OR EXISTS (SELECT 1 FROM content_pieces p WHERE p.id = ? AND p.workspace_id = ? AND (todos.piece_id IS ? OR p.archived_at IS NULL) AND (p.visibility = 'workspace' OR (? = 'private' AND p.created_by = ?))))";

      if (!existing) {
        if (todo.createdBy !== scope.userId) throw new TenantAccessError("No puedes crear pendientes a nombre de otra persona");
        if (visibility === "workspace" && !canWriteShared(scope.role)) throw new TenantAccessError("Un lector no puede crear pendientes compartidos");
        const ins = await binding.prepare(
          `INSERT INTO todos (id, workspace_id, created_by, note_id, brand_id, piece_id, visibility, title, detail, due_date, priority, is_done, done_at, created_at, updated_at)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
           WHERE EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = ? AND m.user_id = ? AND (? = 'private' OR m.role IN ('owner', 'admin', 'editor')))
             AND ${noteLinkGuard}
             AND ${brandInsertGuard}
             AND ${pieceInsertGuard}
           RETURNING id`,
        ).bind(
          todo.id, scope.workspaceId, scope.userId, targetNoteId, targetBrandId, targetPieceId, visibility, todo.title, todo.detail,
          todo.dueDate ?? null, todo.priority, todo.isDone ? 1 : 0, todo.doneAt ?? null, todo.createdAt, todo.updatedAt,
          scope.workspaceId, scope.userId, visibility,
          targetNoteId, targetNoteId, scope.workspaceId, visibility, scope.userId,
          targetBrandId, targetBrandId, scope.workspaceId, visibility, scope.userId,
          targetPieceId, targetPieceId, scope.workspaceId, visibility, scope.userId,
        ).all<{ id: string }>();
        if (!ins.results.length) throw new TenantAccessError("No se puede vincular el pendiente al recurso indicado o sin permisos");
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
      const upd = await binding.prepare(
        `UPDATE todos SET title = ?, detail = ?, note_id = ?, brand_id = ?, piece_id = ?, due_date = ?, priority = ?, visibility = ?, is_done = ?, done_at = ?, updated_at = ?
         WHERE id = ? AND workspace_id = ?
           AND (
             (visibility = 'private' AND created_by = ? AND EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = todos.workspace_id AND m.user_id = ?))
             OR (visibility = 'workspace' AND EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = todos.workspace_id AND m.user_id = ? AND m.role IN ('owner', 'admin', 'editor')))
           )
           AND (visibility = ? OR (created_by = ? AND EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = todos.workspace_id AND m.user_id = ? AND m.role IN ('owner', 'admin', 'editor'))))
           AND ${noteLinkGuard}
           AND ${brandUpdateGuard}
           AND ${pieceUpdateGuard}
         RETURNING id`,
      ).bind(
        todo.title, todo.detail, targetNoteId, targetBrandId, targetPieceId, todo.dueDate ?? null, todo.priority, visibility, todo.isDone ? 1 : 0, todo.doneAt ?? null, todo.updatedAt,
        todo.id, scope.workspaceId,
        scope.userId, scope.userId, scope.userId,
        visibility, scope.userId, scope.userId,
        targetNoteId, targetNoteId, scope.workspaceId, visibility, existing.createdBy,
        targetBrandId, targetBrandId, scope.workspaceId, targetBrandId, visibility, existing.createdBy,
        targetPieceId, targetPieceId, scope.workspaceId, targetPieceId, visibility, existing.createdBy,
      ).all<{ id: string }>();
      if (!upd.results.length) throw new TenantAccessError("No se puede vincular el pendiente al recurso indicado o sin permisos");
    });
  }

  async updateVisibility(todoId: string, visibility: ItemVisibility): Promise<DomainTodo | null> {
    return getTenantExecutor(this.tenant).forWorkspace(this.workspaceId, async (db, scope, binding) => {
      const [existing] = await db.select().from(todos).where(and(eq(todos.id, todoId), eq(todos.workspaceId, scope.workspaceId))).limit(1);
      if (!existing || (existing.visibility === "private" && existing.createdBy !== scope.userId)) return null;
      if (existing.createdBy !== scope.userId || !canWriteShared(scope.role)) {
        throw new TenantAccessError("Solo el autor con permisos de edición puede cambiar la visibilidad");
      }
      const upd = await binding.prepare(
        `UPDATE todos SET visibility = ?, updated_at = ?
         WHERE id = ? AND workspace_id = ? AND created_by = ?
           AND EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = todos.workspace_id AND m.user_id = ? AND m.role IN ('owner', 'admin', 'editor'))
           AND (note_id IS NULL OR EXISTS (SELECT 1 FROM notes n WHERE n.id = todos.note_id AND n.workspace_id = todos.workspace_id AND (n.visibility = 'workspace' OR (? = 'private' AND n.created_by = todos.created_by))))
           AND (brand_id IS NULL OR EXISTS (SELECT 1 FROM brands b WHERE b.id = todos.brand_id AND b.workspace_id = todos.workspace_id AND (b.visibility = 'workspace' OR (? = 'private' AND b.created_by = todos.created_by))))
           AND (piece_id IS NULL OR EXISTS (SELECT 1 FROM content_pieces p WHERE p.id = todos.piece_id AND p.workspace_id = todos.workspace_id AND (p.visibility = 'workspace' OR (? = 'private' AND p.created_by = todos.created_by))))
         RETURNING id`,
      ).bind(visibility, nowIso(), todoId, scope.workspaceId, scope.userId, scope.userId, visibility, visibility, visibility).all<{ id: string }>();
      if (!upd.results.length) throw new TenantAccessError("No se puede cambiar la visibilidad del pendiente con los recursos vinculados");
      const [updated] = await db.select().from(todos).where(and(eq(todos.id, todoId), eq(todos.workspaceId, scope.workspaceId))).limit(1);
      return updated ? this.mapRow(updated) : null;
    });
  }

  async delete(idOrWs: string, _createdBy?: string, todoId?: string): Promise<void> {
    const [wsId, id] = todoId !== undefined ? [idOrWs, todoId] : [this.workspaceId, idOrWs];
    await getTenantExecutor(this.tenant).forWorkspace(wsId, async (_db, scope, binding) => {
      await binding.prepare(
        `DELETE FROM todos WHERE id = ? AND workspace_id = ?
         AND (
           (visibility = 'private' AND created_by = ? AND EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = todos.workspace_id AND m.user_id = ?))
           OR (visibility = 'workspace' AND EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = todos.workspace_id AND m.user_id = ? AND (m.role IN ('owner', 'admin') OR (m.role = 'editor' AND todos.created_by = ?))))
         )`,
      ).bind(id, scope.workspaceId, scope.userId, scope.userId, scope.userId, scope.userId).run();
    });
  }
}

export class D1WorkspaceRepository implements WorkspaceRepository {
  constructor(private readonly tenant: TenantDb) {}

  async findById(workspaceId: string): Promise<Workspace | null> {
    try {
      return await getTenantExecutor(this.tenant).forWorkspace(workspaceId, async (db, scope) => {
        const [row] = await db.select().from(workspaces).where(eq(workspaces.id, scope.workspaceId)).limit(1);
        if (!row) return null;
        return { id: row.id, name: row.name, slug: row.slug, kind: row.kind, createdAt: new Date(row.createdAt), updatedAt: new Date(row.updatedAt) };
      });
    } catch (err) {
      if (err instanceof TenantAccessError) return null;
      throw err;
    }
  }

  async findMember(workspaceId: string, userId: string): Promise<WorkspaceMember | null> {
    try {
      return await getTenantExecutor(this.tenant).forWorkspace(workspaceId, async (db, scope) => {
        const [row] = await db.select().from(workspaceMembers)
          .where(and(eq(workspaceMembers.workspaceId, scope.workspaceId), eq(workspaceMembers.userId, userId))).limit(1);
        return row ? { workspaceId: row.workspaceId, userId: row.userId, role: row.role, createdAt: new Date(row.createdAt) } : null;
      });
    } catch (err) {
      if (err instanceof TenantAccessError) return null;
      throw err;
    }
  }

  async createPersonalWorkspace(name: string, slug?: string | null): Promise<string> {
    return getTenantExecutor(this.tenant).forUser(async (_db, session, binding) => {
      const id = crypto.randomUUID(), ts = nowIso();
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
    return getTenantExecutor(this.tenant).forUser(async (_db, session, binding) => {
      const existing = await binding.prepare(
        "SELECT w.id FROM workspaces w JOIN workspace_members wm ON wm.workspace_id = w.id WHERE wm.user_id = ? AND w.kind = 'personal' ORDER BY w.created_at ASC LIMIT 1",
      ).bind(session.userId).first<{ id: string }>();
      if (existing?.id) return existing.id;

      const candidateId = crypto.randomUUID(), ts = nowIso();
      const cleanName = defaultName.trim() || "Mi Espacio";
      const cleanSlug = `workspace-${candidateId.replaceAll("-", "").slice(0, 12)}`;
      const [, , resolved] = await binding.batch([
        binding.prepare(
          "INSERT INTO workspaces (id, name, slug, kind, created_at, updated_at) SELECT ?, ?, ?, 'personal', ?, ? WHERE NOT EXISTS (SELECT 1 FROM workspaces w JOIN workspace_members wm ON wm.workspace_id = w.id WHERE wm.user_id = ? AND w.kind = 'personal')",
        ).bind(candidateId, cleanName, cleanSlug, ts, ts, session.userId),
        binding.prepare(
          "INSERT INTO workspace_members (workspace_id, user_id, role, created_at) SELECT id, ?, 'owner', ? FROM workspaces WHERE id = ?",
        ).bind(session.userId, ts, candidateId),
        binding.prepare(
          "SELECT w.id FROM workspaces w JOIN workspace_members wm ON wm.workspace_id = w.id WHERE wm.user_id = ? AND w.kind = 'personal' ORDER BY w.created_at ASC LIMIT 1",
        ).bind(session.userId),
      ]);
      const id = (resolved?.results?.[0] as { id?: string } | undefined)?.id;
      if (!id) throw new Error("No se pudo provisionar el espacio personal");
      return id;
    });
  }

  async listUserWorkspaces(): Promise<UserWorkspaceSummary[]> {
    return getTenantExecutor(this.tenant).forUser(async (_db, session, binding) => {
      const res = await binding.prepare(
        "SELECT w.id, w.name, w.slug, w.kind, m.role FROM workspaces w JOIN workspace_members m ON m.workspace_id = w.id WHERE m.user_id = ? ORDER BY CASE WHEN w.kind = 'personal' THEN 0 ELSE 1 END, w.created_at ASC",
      ).bind(session.userId).all<UserWorkspaceSummary>();
      return res.results;
    });
  }

  async createAgencyWorkspace(name: string, slug?: string | null): Promise<string> {
    const cleanName = name.trim();
    if (!cleanName) throw new Error("El nombre de la agencia es obligatorio");
    return getTenantExecutor(this.tenant).forUser(async (_db, session, binding) => {
      const id = crypto.randomUUID(), ts = nowIso();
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
    return getTenantExecutor(this.tenant).forWorkspace(workspaceId, async (db, scope) => {
      const rows = await db.select().from(workspaceMembers).where(eq(workspaceMembers.workspaceId, scope.workspaceId)).orderBy(asc(workspaceMembers.createdAt));
      return rows.map((r) => ({ workspaceId: r.workspaceId, userId: r.userId, role: r.role, createdAt: new Date(r.createdAt) }));
    });
  }

  async updateMemberRole(workspaceId: string, targetUserId: string, role: WorkspaceRole): Promise<void> {
    await getTenantExecutor(this.tenant).forAgency(workspaceId, async (db, scope, binding) => {
      const wsId = scope.workspaceId;
      const [target] = await db.select().from(workspaceMembers)
        .where(and(eq(workspaceMembers.workspaceId, wsId), eq(workspaceMembers.userId, targetUserId))).limit(1);
      if (!target) throw new TenantAccessError("No autorizado para cambiar el rol de este miembro");
      const isSelf = targetUserId === scope.userId;
      const allowed =
        (scope.role === "owner" && (!isSelf || target.role === "owner"))
        || (scope.role === "admin" && !isSelf && isAdminManagedRole(target.role) && isAdminManagedRole(role));
      if (!allowed) throw new TenantAccessError("No autorizado para cambiar el rol de este miembro");

      // Revalida en SQL vivo rol del actor, rol actual del objetivo, tipo 'agency' y último owner (sin TOCTOU).
      // Las invitaciones pendientes que el nuevo rol ya no autoriza las revoca el trigger
      // trg_workspace_members_revoke_invitations_on_role (0006, #353).
      const [res] = await binding.batch([
        binding.prepare(
          `UPDATE workspace_members SET role = ?
           WHERE workspace_id = ? AND user_id = ?
             AND EXISTS (SELECT 1 FROM workspaces w WHERE w.id = workspace_members.workspace_id AND w.kind = 'agency')
             AND (
               (EXISTS (SELECT 1 FROM workspace_members am WHERE am.workspace_id = workspace_members.workspace_id AND am.user_id = ? AND am.role = 'owner')
                 AND (workspace_members.user_id <> ? OR workspace_members.role = 'owner'))
               OR (EXISTS (SELECT 1 FROM workspace_members am WHERE am.workspace_id = workspace_members.workspace_id AND am.user_id = ? AND am.role = 'admin')
                 AND workspace_members.user_id <> ? AND workspace_members.role IN ('editor', 'viewer') AND ? IN ('editor', 'viewer'))
             )
             AND (workspace_members.role <> 'owner' OR ? = 'owner'
               OR EXISTS (SELECT 1 FROM workspace_members o WHERE o.workspace_id = workspace_members.workspace_id AND o.role = 'owner' AND o.user_id <> workspace_members.user_id))
           RETURNING user_id`,
        ).bind(role, wsId, targetUserId, scope.userId, scope.userId, scope.userId, scope.userId, role, role),
      ]);
      if (!res?.results?.length) throw new Error("El espacio de trabajo debe conservar al menos un propietario (owner)");
    });
  }

  async removeMember(workspaceId: string, targetUserId: string): Promise<void> {
    await getTenantExecutor(this.tenant).forAgency(workspaceId, async (db, scope, binding) => {
      const wsId = scope.workspaceId;
      const [target] = await db.select().from(workspaceMembers)
        .where(and(eq(workspaceMembers.workspaceId, wsId), eq(workspaceMembers.userId, targetUserId))).limit(1);
      if (!target) throw new TenantAccessError("No autorizado para remover a este miembro");
      const isSelf = targetUserId === scope.userId;
      const allowed = isSelf || scope.role === "owner" || (scope.role === "admin" && isAdminManagedRole(target.role));
      if (!allowed) throw new TenantAccessError("No autorizado para remover a este miembro");
      if (target.role === "owner") {
        const other = await binding.prepare(
          "SELECT 1 AS ok FROM workspace_members WHERE workspace_id = ? AND role = 'owner' AND user_id <> ? LIMIT 1",
        ).bind(wsId, targetUserId).first<{ ok: number }>();
        if (!other) throw new Error("El espacio de trabajo debe conservar al menos un propietario (owner)");
      }

      // Todo el aprovisionamiento defensivo NV-1, la reubicación de privados y la remoción corren en UN solo batch atómico
      // con guarda SQL viva (sin TOCTOU y sin borrar jamás borradores privados de un usuario existente).
      const guardBinds = [wsId, targetUserId, scope.userId, scope.userId, scope.userId] as const;
      const candidatePersonalId = crypto.randomUUID(), ts = nowIso();
      const personalWsSubquery = "(SELECT w.id FROM workspaces w JOIN workspace_members wm ON wm.workspace_id = w.id WHERE wm.user_id = ? AND wm.role = 'owner' AND w.kind = 'personal' AND w.id <> ? ORDER BY w.created_at ASC LIMIT 1)";
      const hasPersonalSubquery = `EXISTS (SELECT 1 FROM workspaces w JOIN workspace_members wm ON wm.workspace_id = w.id WHERE wm.user_id = ? AND wm.role = 'owner' AND w.kind = 'personal' AND w.id <> ?)`;
      const hasPrivateSubquery = `(EXISTS (SELECT 1 FROM notes WHERE workspace_id = ? AND created_by = ? AND visibility = 'private') OR EXISTS (SELECT 1 FROM todos WHERE workspace_id = ? AND created_by = ? AND visibility = 'private') OR EXISTS (SELECT 1 FROM brands WHERE workspace_id = ? AND created_by = ? AND visibility = 'private') OR EXISTS (SELECT 1 FROM content_pieces WHERE workspace_id = ? AND created_by = ? AND visibility = 'private') OR EXISTS (SELECT 1 FROM brand_media_assets WHERE workspace_id = ? AND created_by = ? AND visibility = 'private'))`;

      const stmts: D1PreparedStatement[] = [
        binding.prepare(
          `INSERT INTO workspaces (id, name, slug, kind, created_at, updated_at)
           SELECT ?, 'Mi Espacio', ?, 'personal', ?, ?
           WHERE ${CAN_REMOVE_MEMBER_SQL}
             AND EXISTS (SELECT 1 FROM user WHERE id = ?)
             AND NOT ${hasPersonalSubquery}
             AND ${hasPrivateSubquery}`,
        ).bind(
          candidatePersonalId, `workspace-${candidatePersonalId.replaceAll("-", "").slice(0, 12)}`, ts, ts,
          ...guardBinds, targetUserId, targetUserId, wsId,
          wsId, targetUserId, wsId, targetUserId, wsId, targetUserId, wsId, targetUserId, wsId, targetUserId,
        ),
        binding.prepare(
          "INSERT INTO workspace_members (workspace_id, user_id, role, created_at) SELECT id, ?, 'owner', ? FROM workspaces WHERE id = ?",
        ).bind(targetUserId, ts, candidatePersonalId),
        // NV-1 paso 1 (ADR 0017 §2.7): purga reservas temporales en cuarentena del miembro saliente para liberar cuota.
        binding.prepare(
          `DELETE FROM brand_media_reservations
           WHERE workspace_id = ? AND author_id = ? AND ${CAN_REMOVE_MEMBER_SQL}`,
        ).bind(wsId, targetUserId, ...guardBinds),
        // NV-1 paso 2: degrada a `borrador` las piezas `private` salientes ligadas a medios que bloquearían `content_piece_media`.
        binding.prepare(
          `INSERT INTO content_piece_events (id, workspace_id, piece_id, kind, from_value, to_value, actor_id, at)
           SELECT ${SQL_UUID_V4}, p.workspace_id, p.id, 'status', p.status, 'borrador', ?, ?
           FROM content_pieces p
           WHERE p.workspace_id = ? AND p.created_by = ? AND p.visibility = 'private'
             AND EXISTS (SELECT 1 FROM content_piece_media m WHERE m.workspace_id = p.workspace_id AND m.piece_id = p.id)
             AND (
               p.status IN ('aprobacion_cliente', 'programada')
               OR (p.status IN ('aprobada', 'publicada') AND length(trim(p.body, ' ' || char(9) || char(10) || char(13))) = 0)
             )
             AND ${hasPersonalSubquery} AND ${CAN_REMOVE_MEMBER_SQL}`,
        ).bind(scope.userId, ts, wsId, targetUserId, targetUserId, wsId, ...guardBinds),
        binding.prepare(
          `UPDATE content_pieces
           SET status = 'borrador', published_date = NULL, version = version + 1, updated_at = ?
           WHERE workspace_id = ? AND created_by = ? AND visibility = 'private'
             AND EXISTS (SELECT 1 FROM content_piece_media m WHERE m.workspace_id = content_pieces.workspace_id AND m.piece_id = content_pieces.id)
             AND (
               status IN ('aprobacion_cliente', 'programada')
               OR (status IN ('aprobada', 'publicada') AND length(trim(body, ' ' || char(9) || char(10) || char(13))) = 0)
             )
             AND ${hasPersonalSubquery} AND ${CAN_REMOVE_MEMBER_SQL}`,
        ).bind(ts, wsId, targetUserId, targetUserId, wsId, ...guardBinds),
        // NV-1 paso 3: limpia `content_piece_media` que toque piezas o activos privados salientes (sin transferir medios de agencia).
        binding.prepare(
          `DELETE FROM content_piece_media
           WHERE workspace_id = ?
             AND (
               EXISTS (SELECT 1 FROM content_pieces p WHERE p.workspace_id = content_piece_media.workspace_id AND p.id = content_piece_media.piece_id AND p.created_by = ? AND p.visibility = 'private')
               OR EXISTS (SELECT 1 FROM brand_media_assets a WHERE a.workspace_id = content_piece_media.workspace_id AND a.id = content_piece_media.asset_id AND a.created_by = ? AND a.visibility = 'private')
             )
             AND ${hasPersonalSubquery} AND ${CAN_REMOVE_MEMBER_SQL}`,
        ).bind(wsId, targetUserId, targetUserId, targetUserId, wsId, ...guardBinds),
        // NV-1 paso 4: desvincula activos `private` salientes ligados a marcas `workspace` (conserva vínculos con marcas `private` salientes).
        binding.prepare(
          `UPDATE brand_media_assets
           SET brand_id = NULL
           WHERE workspace_id = ? AND created_by = ? AND visibility = 'private' AND brand_id IS NOT NULL
             AND NOT EXISTS (
               SELECT 1 FROM brands b
               WHERE b.workspace_id = brand_media_assets.workspace_id AND b.id = brand_media_assets.brand_id
                 AND b.created_by = ? AND b.visibility = 'private'
             )
             AND ${hasPersonalSubquery} AND ${CAN_REMOVE_MEMBER_SQL}`,
        ).bind(wsId, targetUserId, targetUserId, targetUserId, wsId, ...guardBinds),
        binding.prepare(
          `UPDATE content_pieces
           SET brand_id = CASE
                 WHEN brand_id IS NOT NULL AND NOT EXISTS (
                   SELECT 1 FROM brands b
                   WHERE b.workspace_id = content_pieces.workspace_id AND b.id = content_pieces.brand_id
                     AND b.created_by = ? AND b.visibility = 'private'
                 ) THEN NULL ELSE brand_id END,
               assignee_id = CASE WHEN assignee_id IS NOT NULL AND assignee_id <> ? THEN NULL ELSE assignee_id END
           WHERE workspace_id = ? AND created_by = ? AND visibility = 'private'
             AND ${hasPersonalSubquery} AND ${CAN_REMOVE_MEMBER_SQL}`,
        ).bind(targetUserId, targetUserId, wsId, targetUserId, targetUserId, wsId, ...guardBinds),
        // NV-1 paso 5: limpia independientemente note_id, brand_id y piece_id en `todos` `private` salientes cuyo destino no sea `private` del saliente.
        binding.prepare(
          `UPDATE todos
           SET note_id = CASE
                 WHEN note_id IS NOT NULL AND NOT EXISTS (
                   SELECT 1 FROM notes n WHERE n.id = todos.note_id AND n.workspace_id = todos.workspace_id AND n.created_by = ? AND n.visibility = 'private'
                 ) THEN NULL ELSE note_id END,
               brand_id = CASE
                 WHEN brand_id IS NOT NULL AND NOT EXISTS (
                   SELECT 1 FROM brands b WHERE b.id = todos.brand_id AND b.workspace_id = todos.workspace_id AND b.created_by = ? AND b.visibility = 'private'
                 ) THEN NULL ELSE brand_id END,
               piece_id = CASE
                 WHEN piece_id IS NOT NULL AND NOT EXISTS (
                   SELECT 1 FROM content_pieces p WHERE p.id = todos.piece_id AND p.workspace_id = todos.workspace_id AND p.created_by = ? AND p.visibility = 'private'
                 ) THEN NULL ELSE piece_id END
           WHERE workspace_id = ? AND created_by = ? AND visibility = 'private'
             AND (note_id IS NOT NULL OR brand_id IS NOT NULL OR piece_id IS NOT NULL)
             AND ${hasPersonalSubquery} AND ${CAN_REMOVE_MEMBER_SQL}`,
        ).bind(targetUserId, targetUserId, targetUserId, wsId, targetUserId, targetUserId, wsId, ...guardBinds),
        // NV-1 paso 6: orden estricto de reubicación `brands -> brand_media_assets -> content_pieces -> notes -> todos`.
        binding.prepare(
          `UPDATE brands SET workspace_id = ${personalWsSubquery}
           WHERE workspace_id = ? AND created_by = ? AND visibility = 'private'
             AND ${hasPersonalSubquery} AND ${CAN_REMOVE_MEMBER_SQL}`,
        ).bind(targetUserId, wsId, wsId, targetUserId, targetUserId, wsId, ...guardBinds),
        binding.prepare(
          `UPDATE brand_media_assets SET workspace_id = ${personalWsSubquery}
           WHERE workspace_id = ? AND created_by = ? AND visibility = 'private'
             AND ${hasPersonalSubquery} AND ${CAN_REMOVE_MEMBER_SQL}`,
        ).bind(targetUserId, wsId, wsId, targetUserId, targetUserId, wsId, ...guardBinds),
        binding.prepare(
          `UPDATE content_pieces SET workspace_id = ${personalWsSubquery}
           WHERE workspace_id = ? AND created_by = ? AND visibility = 'private'
             AND ${hasPersonalSubquery} AND ${CAN_REMOVE_MEMBER_SQL}`,
        ).bind(targetUserId, wsId, wsId, targetUserId, targetUserId, wsId, ...guardBinds),
        binding.prepare(
          `UPDATE notes SET workspace_id = ${personalWsSubquery}
           WHERE workspace_id = ? AND created_by = ? AND visibility = 'private'
             AND ${hasPersonalSubquery} AND ${CAN_REMOVE_MEMBER_SQL}`,
        ).bind(targetUserId, wsId, wsId, targetUserId, targetUserId, wsId, ...guardBinds),
        binding.prepare(
          `UPDATE todos SET workspace_id = ${personalWsSubquery}
           WHERE workspace_id = ? AND created_by = ? AND visibility = 'private'
             AND ${hasPersonalSubquery} AND ${CAN_REMOVE_MEMBER_SQL}`,
        ).bind(targetUserId, wsId, wsId, targetUserId, targetUserId, wsId, ...guardBinds),
        // Rama defensiva cuando el usuario ya no existe (`todos -> notes -> content_pieces -> brand_media_assets -> brands`).
        binding.prepare(
          `DELETE FROM todos WHERE workspace_id = ? AND created_by = ? AND visibility = 'private'
             AND NOT EXISTS (SELECT 1 FROM user WHERE id = ?) AND ${CAN_REMOVE_MEMBER_SQL}`,
        ).bind(wsId, targetUserId, targetUserId, ...guardBinds),
        binding.prepare(
          `DELETE FROM notes WHERE workspace_id = ? AND created_by = ? AND visibility = 'private'
             AND NOT EXISTS (SELECT 1 FROM user WHERE id = ?) AND ${CAN_REMOVE_MEMBER_SQL}`,
        ).bind(wsId, targetUserId, targetUserId, ...guardBinds),
        binding.prepare(
          `DELETE FROM content_pieces WHERE workspace_id = ? AND created_by = ? AND visibility = 'private'
             AND NOT EXISTS (SELECT 1 FROM user WHERE id = ?) AND ${CAN_REMOVE_MEMBER_SQL}`,
        ).bind(wsId, targetUserId, targetUserId, ...guardBinds),
        binding.prepare(
          `DELETE FROM brand_media_assets WHERE workspace_id = ? AND created_by = ? AND visibility = 'private'
             AND NOT EXISTS (SELECT 1 FROM user WHERE id = ?) AND ${CAN_REMOVE_MEMBER_SQL}`,
        ).bind(wsId, targetUserId, targetUserId, ...guardBinds),
        binding.prepare(
          `DELETE FROM brands WHERE workspace_id = ? AND created_by = ? AND visibility = 'private'
             AND NOT EXISTS (SELECT 1 FROM user WHERE id = ?) AND ${CAN_REMOVE_MEMBER_SQL}`,
        ).bind(wsId, targetUserId, targetUserId, ...guardBinds),
        // Desasigna las piezas del miembro saliente dejando el evento a nombre de quien ejecuta la remoción (#354).
        // El trigger trg_workspace_members_clear_content_assignee (0005) solo cubre bajas fuera del repositorio.
        binding.prepare(
          `INSERT INTO content_piece_events (id, workspace_id, piece_id, kind, from_value, to_value, actor_id, at)
           SELECT ${SQL_UUID_V4}, workspace_id, id, 'assigned', assignee_id, NULL, ?, ?
           FROM content_pieces WHERE workspace_id = ? AND assignee_id = ? AND ${CAN_REMOVE_MEMBER_SQL}`,
        ).bind(scope.userId, ts, wsId, targetUserId, ...guardBinds),
        binding.prepare(
          `UPDATE content_pieces SET assignee_id = NULL WHERE workspace_id = ? AND assignee_id = ? AND ${CAN_REMOVE_MEMBER_SQL}`,
        ).bind(wsId, targetUserId, ...guardBinds),
        // Sus invitaciones pendientes las revoca el trigger trg_workspace_members_revoke_invitations_on_delete (0006).
        binding.prepare(
          `DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ? AND ${CAN_REMOVE_MEMBER_SQL} RETURNING user_id`,
        ).bind(wsId, targetUserId, ...guardBinds),
      ];
      const results = await binding.batch(stmts);
      if (!results[stmts.length - 1]?.results?.length) throw new Error("El espacio de trabajo debe conservar al menos un propietario (owner)");
    });
  }

  async listPendingInvitations(workspaceId: string): Promise<WorkspaceInvitationRecord[]> {
    return getTenantExecutor(this.tenant).forAgency(workspaceId, async (db, scope) => {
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
          eq(workspaceInvitations.workspaceId, scope.workspaceId),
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
    return getTenantExecutor(this.tenant).forAgency(input.workspaceId, async (_db, scope, binding) => {
      const wsId = scope.workspaceId;
      const allowed = scope.role === "owner" || (scope.role === "admin" && isAdminManagedRole(input.role));
      if (!allowed) throw new TenantAccessError("No autorizado para emitir invitaciones con este rol");
      const email = input.email.trim().toLowerCase();
      const tokenHash = input.tokenHash.trim().toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(tokenHash)) throw new Error("Hash de token de invitación inválido");
      const id = crypto.randomUUID(), nowMs = Date.now(), ts = new Date(nowMs).toISOString();
      const maxInvitationTtlMs = 7 * 86_400_000;
      const expDate = input.expiresAt !== undefined ? new Date(input.expiresAt) : new Date(nowMs + maxInvitationTtlMs);
      if (Number.isNaN(expDate.getTime())) throw new Error("Fecha de caducidad de invitación inválida");
      if (expDate.getTime() > nowMs + maxInvitationTtlMs) {
        throw new Error("La caducidad de la invitación no puede superar los 7 días");
      }
      const expIso = expDate.toISOString();

      // NV-6: cualquier emisor autorizado puede limpiar invitaciones YA vencidas (expires_at <= ts) del mismo correo
      // antes de emitir una nueva invitación válida para su rol, sin tocar jamás invitaciones activas de mayor privilegio.
      const actorAuthSql = `EXISTS (SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id WHERE m.workspace_id = ? AND m.user_id = ? AND w.kind = 'agency' AND (m.role = 'owner' OR (m.role = 'admin' AND ? IN ('editor', 'viewer'))))`;
      const [, insertRes] = await binding.batch([
        binding.prepare(
          `UPDATE workspace_invitations SET revoked_at = ?
           WHERE workspace_id = ? AND email = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at <= ?
             AND ${actorAuthSql}`,
        ).bind(ts, wsId, email, ts, wsId, scope.userId, input.role),
        binding.prepare(
          `INSERT INTO workspace_invitations (id, workspace_id, email, role, token_hash, invited_by, expires_at, created_at)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?
           WHERE ${actorAuthSql}
             AND ? <= strftime('%Y-%m-%dT%H:%M:%fZ', ?, '+7 days', '+1 second')
             AND (SELECT count(*) FROM workspace_invitations WHERE workspace_id = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?) < 20
           RETURNING id, workspace_id AS workspaceId, email, role, invited_by AS invitedBy, expires_at AS expiresAt, accepted_at AS acceptedAt, accepted_by AS acceptedBy, revoked_at AS revokedAt, created_at AS createdAt`,
        ).bind(id, wsId, email, input.role, tokenHash, scope.userId, expIso, ts, wsId, scope.userId, input.role, expIso, ts, wsId, ts),
      ]);
      const row = (insertRes?.results?.[0] ?? null) as Parameters<typeof mapInv>[0] | null;
      if (!row) throw new Error("Se alcanzó el límite máximo de 20 invitaciones pendientes activas por agencia");
      return mapInv(row);
    });
  }

  async revokeInvitation(workspaceId: string, invitationId: string): Promise<void> {
    await getTenantExecutor(this.tenant).forAgency(workspaceId, async (_db, scope, binding) => {
      if (scope.role !== "owner" && scope.role !== "admin") throw new TenantAccessError("No se pudo revocar la invitación");
      const res = await binding.prepare(
        `UPDATE workspace_invitations SET revoked_at = ?
         WHERE workspace_id = ? AND id = ? AND accepted_at IS NULL AND revoked_at IS NULL
           AND EXISTS (SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id WHERE m.workspace_id = workspace_invitations.workspace_id AND m.user_id = ? AND w.kind = 'agency' AND (m.role = 'owner' OR (m.role = 'admin' AND workspace_invitations.role IN ('editor', 'viewer'))))
         RETURNING id`,
      ).bind(nowIso(), scope.workspaceId, invitationId, scope.userId).all<{ id: string }>();
      if (!res.results.length) throw new TenantAccessError("No se pudo revocar la invitación");
    });
  }

  async acceptInvitation(rawToken: string): Promise<string> {
    const token = rawToken.trim();
    if (!token) throw new Error("Token de invitación requerido");
    const tokenHash = await sha256Hex(token);
    return getTenantExecutor(this.tenant).forUser(async (db, session, binding) => {
      const ts = nowIso();
      const [inv] = await db
        .select({
          id: workspaceInvitations.id, workspaceId: workspaceInvitations.workspaceId, email: workspaceInvitations.email,
          acceptedAt: workspaceInvitations.acceptedAt, revokedAt: workspaceInvitations.revokedAt,
          expiresAt: workspaceInvitations.expiresAt, kind: workspaces.kind,
        })
        .from(workspaceInvitations)
        .innerJoin(workspaces, eq(workspaces.id, workspaceInvitations.workspaceId))
        .where(eq(workspaceInvitations.tokenHash, tokenHash))
        .limit(1);
      if (!inv || inv.kind !== "agency" || inv.acceptedAt || inv.revokedAt || inv.expiresAt <= ts) {
        throw new Error("Invitación inválida, vencida o ya utilizada");
      }
      const userCheck = await binding.prepare(
        "SELECT 1 AS ok FROM user WHERE id = ? AND email_verified = 1 AND lower(trim(email)) = ? LIMIT 1",
      ).bind(session.userId, inv.email).first<{ ok: number }>();
      if (!userCheck) throw new TenantAccessError("El correo verificado de tu cuenta no coincide con el correo de la invitación");
      const [existingMember] = await db.select({ userId: workspaceMembers.userId }).from(workspaceMembers)
        .where(and(eq(workspaceMembers.workspaceId, inv.workspaceId), eq(workspaceMembers.userId, session.userId))).limit(1);
      if (existingMember) throw new Error("El usuario ya es miembro de esta agencia");

      const [acceptRes] = await binding.batch([
        binding.prepare(
          `UPDATE workspace_invitations SET accepted_at = ?, accepted_by = ?
           WHERE id = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?
             AND expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+7 days', '+1 second')
             AND EXISTS (SELECT 1 FROM workspaces w WHERE w.id = workspace_invitations.workspace_id AND w.kind = 'agency')
             AND EXISTS (
               SELECT 1 FROM workspace_members inviter
               WHERE inviter.workspace_id = workspace_invitations.workspace_id
                 AND inviter.user_id = workspace_invitations.invited_by
                 AND (inviter.role = 'owner' OR (inviter.role = 'admin' AND workspace_invitations.role IN ('editor', 'viewer')))
             )
             AND EXISTS (SELECT 1 FROM user u WHERE u.id = ? AND u.email_verified = 1 AND lower(trim(u.email)) = workspace_invitations.email)
             AND NOT EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = workspace_invitations.workspace_id AND m.user_id = ?)
           RETURNING id`,
        ).bind(ts, session.userId, inv.id, ts, session.userId, session.userId),
        binding.prepare(
          "INSERT OR IGNORE INTO workspace_members (workspace_id, user_id, role, created_at) SELECT workspace_id, ?, role, ? FROM workspace_invitations WHERE id = ? AND accepted_by = ? AND accepted_at = ?",
        ).bind(session.userId, ts, inv.id, session.userId, ts),
      ]);
      if (!acceptRes?.results?.length) throw new Error("Invitación inválida, vencida o ya utilizada");
      return inv.workspaceId;
    });
  }
}

const normalizeOnboardingAt = (value: string | null | undefined): string | null =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : null;

export class D1UserPreferencesRepository implements UserPreferencesRepository {
  constructor(private readonly tenant: TenantDb) {}

  async get(userId: string): Promise<StoredPreferences | null> {
    return getTenantExecutor(this.tenant).forUser(async (db, session) => {
      if (userId !== session.userId) throw new TenantAccessError("No autorizado para leer preferencias ajenas");
      const [row] = await db.select().from(userPreferences).where(eq(userPreferences.userId, session.userId)).limit(1);
      if (!row) return null;
      return {
        wallpaper: row.wallpaper, panelOpacity: row.panelOpacity, layoutMode: row.layoutMode,
        visiblePanels: JSON.parse(row.visiblePanels), theme: row.theme,
        onboardingCompletedAt: normalizeOnboardingAt(row.onboardingCompletedAt),
      } as StoredPreferences;
    });
  }

  async upsert(userId: string, prefs: StoredPreferences): Promise<StoredPreferences> {
    return getTenantExecutor(this.tenant).forUser(async (db, session) => {
      if (userId !== session.userId) throw new TenantAccessError("No autorizado para modificar preferencias ajenas");
      const panels = JSON.stringify(prefs.visiblePanels), ts = nowIso();
      const onboardingAt = normalizeOnboardingAt(prefs.onboardingCompletedAt);
      await db.insert(userPreferences).values({
        userId: session.userId, wallpaper: prefs.wallpaper, panelOpacity: prefs.panelOpacity,
        layoutMode: prefs.layoutMode, visiblePanels: panels, theme: prefs.theme,
        onboardingCompletedAt: onboardingAt, updatedAt: ts,
      }).onConflictDoUpdate({
        target: userPreferences.userId,
        set: {
          wallpaper: prefs.wallpaper, panelOpacity: prefs.panelOpacity, layoutMode: prefs.layoutMode,
          visiblePanels: panels, theme: prefs.theme,
          // Monotónico: una vez completado el onboarding, nunca vuelve a null por escrituras concurrentes.
          onboardingCompletedAt: sql`COALESCE(NULLIF(trim(${userPreferences.onboardingCompletedAt}), ''), ${onboardingAt})`,
          updatedAt: ts,
        },
      });
      const [saved] = await db.select({ onboardingCompletedAt: userPreferences.onboardingCompletedAt })
        .from(userPreferences).where(eq(userPreferences.userId, session.userId)).limit(1);
      return { ...prefs, onboardingCompletedAt: normalizeOnboardingAt(saved?.onboardingCompletedAt) ?? onboardingAt };
    });
  }

  /** Actualización atómica exclusiva de `onboarding_completed_at` sin sobrescribir preferencias visuales concurrentes (P1-2, #387). */
  async markOnboardingCompleted(userId: string, completedAt: string): Promise<StoredPreferences> {
    const cleanAt = normalizeOnboardingAt(completedAt);
    if (!cleanAt) throw new Error("Fecha de onboarding inválida");
    return getTenantExecutor(this.tenant).forUser(async (db, session) => {
      if (userId !== session.userId) throw new TenantAccessError("No autorizado para modificar preferencias ajenas");
      const ts = nowIso();
      const defaultPanels = JSON.stringify(DEFAULT_USER_PREFERENCES.visiblePanels);
      await db.insert(userPreferences).values({
        userId: session.userId,
        wallpaper: DEFAULT_USER_PREFERENCES.wallpaper,
        panelOpacity: DEFAULT_USER_PREFERENCES.panelOpacity,
        layoutMode: DEFAULT_USER_PREFERENCES.layoutMode,
        visiblePanels: defaultPanels,
        theme: DEFAULT_USER_PREFERENCES.theme,
        onboardingCompletedAt: cleanAt,
        updatedAt: ts,
      }).onConflictDoUpdate({
        target: userPreferences.userId,
        set: {
          onboardingCompletedAt: sql`COALESCE(NULLIF(trim(${userPreferences.onboardingCompletedAt}), ''), ${cleanAt})`,
          updatedAt: ts,
        },
      });
      const [row] = await db.select().from(userPreferences).where(eq(userPreferences.userId, session.userId)).limit(1);
      if (!row) {
        return {
          wallpaper: DEFAULT_USER_PREFERENCES.wallpaper,
          panelOpacity: DEFAULT_USER_PREFERENCES.panelOpacity,
          layoutMode: DEFAULT_USER_PREFERENCES.layoutMode,
          visiblePanels: [...DEFAULT_USER_PREFERENCES.visiblePanels],
          theme: DEFAULT_USER_PREFERENCES.theme,
          onboardingCompletedAt: cleanAt,
        };
      }
      return {
        wallpaper: row.wallpaper, panelOpacity: row.panelOpacity, layoutMode: row.layoutMode,
        visiblePanels: JSON.parse(row.visiblePanels), theme: row.theme,
        onboardingCompletedAt: normalizeOnboardingAt(row.onboardingCompletedAt) ?? cleanAt,
      } as StoredPreferences;
    });
  }
}

export class D1UserPresenceRepository {
  constructor(private readonly tenant: TenantDb) {}

  async get(targetUserId: string): Promise<D1PresenceStatus | null> {
    return getTenantExecutor(this.tenant).forUser(async (_db, session, binding) => {
      const row = await binding.prepare(
        `SELECT p.status FROM user_presence p
         WHERE p.user_id = ?
           AND (? = p.user_id OR EXISTS (
             SELECT 1 FROM workspace_members me
             JOIN workspace_members them ON them.workspace_id = me.workspace_id
             WHERE me.user_id = ? AND them.user_id = p.user_id
           ))
         LIMIT 1`,
      ).bind(targetUserId, session.userId, session.userId).first<{ status: D1PresenceStatus }>();
      return row?.status ?? null;
    });
  }

  async upsert(status: D1PresenceStatus): Promise<D1PresenceStatus> {
    return getTenantExecutor(this.tenant).forUser(async (db, session) => {
      const ts = nowIso();
      await db.insert(userPresence).values({ userId: session.userId, status, updatedAt: ts })
        .onConflictDoUpdate({ target: userPresence.userId, set: { status, updatedAt: ts } });
      return status;
    });
  }

  async setAvatarUpdatedAt(updatedAt: string | null): Promise<void> {
    const normalized = updatedAt === null ? null : toIso(updatedAt);
    await getTenantExecutor(this.tenant).forUser(async (_db, session, binding) => {
      await binding.prepare(
        "UPDATE user SET has_avatar = ?, avatar_updated_at = ? WHERE id = ?",
      ).bind(normalized !== null ? 1 : 0, normalized, session.userId).run();
    });
  }

  async sharesAgencyWith(targetUserId: string): Promise<boolean> {
    const target = typeof targetUserId === "string" ? targetUserId.trim() : "";
    if (!target) return false;
    return getTenantExecutor(this.tenant).forUser(async (_db, session, binding) => {
      const row = await binding.prepare(
        `SELECT 1 AS ok
         WHERE ? = ?
            OR EXISTS (
              SELECT 1 FROM workspace_members me
              JOIN workspace_members them ON them.workspace_id = me.workspace_id
              JOIN workspaces w ON w.id = me.workspace_id
              WHERE me.user_id = ? AND them.user_id = ? AND w.kind = 'agency'
            )
         LIMIT 1`,
      ).bind(session.userId, target, session.userId, target).first<{ ok: number }>();
      return Boolean(row);
    });
  }

  async getAvatarUpdatedAt(targetUserId: string): Promise<string | null> {
    const target = typeof targetUserId === "string" ? targetUserId.trim() : "";
    if (!target) return null;
    return getTenantExecutor(this.tenant).forUser(async (_db, session, binding) => {
      const row = await binding.prepare(
        `SELECT u.avatar_updated_at AS avatarUpdatedAt
         FROM user u
         WHERE u.id = ?
           AND (? = u.id OR EXISTS (
             SELECT 1 FROM workspace_members me
             JOIN workspace_members them ON them.workspace_id = me.workspace_id
             JOIN workspaces w ON w.id = me.workspace_id
             WHERE me.user_id = ? AND them.user_id = u.id AND w.kind = 'agency'
           ))
         LIMIT 1`,
      ).bind(target, session.userId, session.userId).first<{ avatarUpdatedAt: string | null }>();
      return row?.avatarUpdatedAt ?? null;
    });
  }

  async getAuthorizedAvatarMeta(targetUserIds: readonly string[]): Promise<Map<string, AuthorizedAvatarMeta>> {
    const uniqueIds = [...new Set(targetUserIds.map((id) => id.trim()).filter(Boolean))];
    const out = new Map<string, AuthorizedAvatarMeta>();
    if (uniqueIds.length === 0) return out;
    return getTenantExecutor(this.tenant).forUser(async (_db, session, binding) => {
      const chunkSize = 50;
      const stmts: D1PreparedStatement[] = [];
      for (let offset = 0; offset < uniqueIds.length; offset += chunkSize) {
        const chunk = uniqueIds.slice(offset, offset + chunkSize);
        const ph = chunk.map(() => "?").join(", ");
        stmts.push(
          binding.prepare(
            `SELECT u.id, COALESCE(u.has_avatar, 0) AS hasAvatar, u.avatar_updated_at AS avatarUpdatedAt
             FROM user u
             WHERE u.id IN (${ph})
               AND (? = u.id OR EXISTS (
                 SELECT 1 FROM workspace_members me
                 JOIN workspace_members them ON them.workspace_id = me.workspace_id
                 JOIN workspaces w ON w.id = me.workspace_id
                 WHERE me.user_id = ? AND them.user_id = u.id AND w.kind = 'agency'
               ))`,
          ).bind(...chunk, session.userId, session.userId),
        );
      }
      const results = await binding.batch(stmts);
      for (const res of results) {
        for (const row of (res?.results ?? []) as Array<{ id: string; hasAvatar: number; avatarUpdatedAt: string | null }>) {
          out.set(row.id, { hasAvatar: Boolean(row.hasAvatar), avatarUpdatedAt: row.avatarUpdatedAt ?? null });
        }
      }
      return out;
    });
  }
}

export type { NoteFilter, TodoFilter };
