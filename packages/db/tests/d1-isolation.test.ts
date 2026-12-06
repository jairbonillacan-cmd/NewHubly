import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { ConcurrencyError } from "@hubly/domain";
import {
  D1NoteRepository, D1TodoRepository, D1UserPreferencesRepository, D1UserPresenceRepository,
  D1WorkspaceRepository, TenantAccessError, TenantDb,
} from "../src/index";
import * as dbPublic from "../src/index";
import * as dbInternal from "../src/internal";

type TestEnv = { DB: D1Database; TEST_MIGRATIONS: D1Migration[] };
const testEnv = env as unknown as TestEnv;

const U_OWNER = "10000000-0000-4000-8000-000000000001";
const U_ADMIN = "10000000-0000-4000-8000-000000000002";
const U_EDITOR = "10000000-0000-4000-8000-000000000003";
const U_VIEWER = "10000000-0000-4000-8000-000000000004";
const U_OUTSIDER = "10000000-0000-4000-8000-000000000005";
const U_UNVERIFIED = "10000000-0000-4000-8000-000000000006";

async function sha256Hex(raw: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

const tenantOf = (userId: string, email?: string, emailVerified = true) =>
  new TenantDb(testEnv.DB, { userId, email: email ?? null, emailVerified });

describe("Frontera cerrada TenantDb y repositorios core sobre D1 local (ADR 0015)", () => {
  beforeAll(async () => {
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
    const seed = [
      [U_OWNER, "Owner", "owner@hubly.mx", 1],
      [U_ADMIN, "Admin", "admin@hubly.mx", 1],
      [U_EDITOR, "Editor", "editor@hubly.mx", 1],
      [U_VIEWER, "Viewer", "viewer@hubly.mx", 1],
      [U_OUTSIDER, "Outsider", "outsider@hubly.mx", 1],
      [U_UNVERIFIED, "Unverified", "unverified@hubly.mx", 0],
    ] as const;
    await testEnv.DB.batch(
      seed.map(([id, name, email, ver]) =>
        testEnv.DB.prepare("INSERT INTO user (id, name, email, email_verified) VALUES (?, ?, ?, ?)").bind(id, name, email, ver),
      ),
    );
  });

  it("rechaza sesión inválida y mantiene el cliente D1 crudo inaccesible fuera de packages/db", () => {
    expect(() => new TenantDb(testEnv.DB, { userId: "   " })).toThrow(TenantAccessError);
    // @ts-expect-error invalid session
    expect(() => new TenantDb(testEnv.DB, null)).toThrow(TenantAccessError);
    const t = tenantOf(U_OWNER);
    expect(Object.keys(t)).toEqual([]);
    expect("TENANT_EXEC" in dbPublic).toBe(false);
    expect("TENANT_EXEC" in dbInternal).toBe(false);
    expect("createRawD1Database" in dbPublic).toBe(false);
    expect("createRawD1Database" in dbInternal).toBe(false);
  });

  it("aísla completamente notas, pendientes, workspaces e invitaciones entre dos espacios (multi-tenant)", async () => {
    const wsOwnerRepo = new D1WorkspaceRepository(tenantOf(U_OWNER));
    const wsOutsiderRepo = new D1WorkspaceRepository(tenantOf(U_OUTSIDER));
    const wsA = await wsOwnerRepo.ensurePersonalWorkspace("Espacio A");
    const wsB = await wsOutsiderRepo.ensurePersonalWorkspace("Espacio B");
    expect(wsA).not.toBe(wsB);

    const now = new Date().toISOString();
    const noteAId = crypto.randomUUID();
    const todoAId = crypto.randomUUID();
    const noteOwner = new D1NoteRepository(tenantOf(U_OWNER), wsA);
    const todoOwner = new D1TodoRepository(tenantOf(U_OWNER), wsA);
    await noteOwner.save({
      id: noteAId, workspaceId: wsA, createdBy: U_OWNER, title: "Secreto 100%", content: "Dato_privado",
      isPinned: false, isArchived: false, visibility: "private", version: 1, createdAt: now, updatedAt: now,
    });
    await todoOwner.save({
      id: todoAId, workspaceId: wsA, createdBy: U_OWNER, noteId: noteAId, title: "Tarea A", detail: "",
      dueDate: "2026-12-05", priority: "high", visibility: "private", isDone: false, doneAt: null, createdAt: now, updatedAt: now,
    });

    // Búsqueda LIKE con comodines literales `%` y `_` escapados
    expect((await noteOwner.findByWorkspace(wsA, U_OWNER, { query: "100%" })).map((n) => n.id)).toEqual([noteAId]);
    expect(await noteOwner.findByWorkspace(wsA, U_OWNER, { query: "1000" })).toEqual([]);

    // Outsider no puede leer ni escribir ni listar nada de wsA
    expect(await wsOutsiderRepo.findById(wsA)).toBeNull();
    expect(await wsOutsiderRepo.findMember(wsA, U_OWNER)).toBeNull();
    const noteOutsider = new D1NoteRepository(tenantOf(U_OUTSIDER), wsA);
    const todoOutsider = new D1TodoRepository(tenantOf(U_OUTSIDER), wsA);
    await expect(noteOutsider.findById(noteAId)).rejects.toThrow(TenantAccessError);
    await expect(noteOutsider.findByWorkspace(wsA, U_OUTSIDER)).rejects.toThrow(TenantAccessError);
    await expect(todoOutsider.findById(todoAId)).rejects.toThrow(TenantAccessError);
    await expect(
      noteOutsider.save({
        id: crypto.randomUUID(), workspaceId: wsA, createdBy: U_OUTSIDER, title: "Intruso", content: "",
        isPinned: false, isArchived: false, visibility: "private", version: 1, createdAt: now, updatedAt: now,
      }),
    ).rejects.toThrow(TenantAccessError);
    // No se puede emitir invitación a espacio personal
    await expect(
      wsOwnerRepo.createInvitationWithTokenHash({ workspaceId: wsA, email: "x@hubly.mx", role: "editor", tokenHash: await sha256Hex("p-tok") }),
    ).rejects.toThrow(TenantAccessError);
  });

  it("aplica matriz de roles, visibilidad, concurrencia optimista, desvinculación atómica, último owner, invitaciones y reubicación de privados", async () => {
    const wsOwner = new D1WorkspaceRepository(tenantOf(U_OWNER, "owner@hubly.mx"));
    const agencyId = await wsOwner.createAgencyWorkspace("Agencia Alfa");

    // Invitaciones: tokenHash nunca se expone; un solo uso; correo verificado obligatorio
    const inviteAndAccept = async (email: string, role: "admin" | "editor" | "viewer", userId: string, rawToken: string) => {
      const inv = await wsOwner.createInvitationWithTokenHash({ workspaceId: agencyId, email, role, tokenHash: await sha256Hex(rawToken) });
      expect("tokenHash" in inv).toBe(false);
      const listed = await wsOwner.listPendingInvitations(agencyId);
      expect(listed.some((i) => i.id === inv.id)).toBe(true);
      expect(listed.every((i) => !("tokenHash" in i))).toBe(true);
      const joined = await new D1WorkspaceRepository(tenantOf(userId, email)).acceptInvitation(rawToken);
      expect(joined).toBe(agencyId);
      // Replay rechazado
      await expect(new D1WorkspaceRepository(tenantOf(userId, email)).acceptInvitation(rawToken)).rejects.toThrow();
    };

    await inviteAndAccept("admin@hubly.mx", "admin", U_ADMIN, "tok-admin");
    await inviteAndAccept("editor@hubly.mx", "editor", U_EDITOR, "tok-editor");
    await inviteAndAccept("viewer@hubly.mx", "viewer", U_VIEWER, "tok-viewer");

    // Correo sin verificar no puede aceptar ni consume el token
    const unvToken = "tok-unverified";
    await wsOwner.createInvitationWithTokenHash({ workspaceId: agencyId, email: "unverified@hubly.mx", role: "viewer", tokenHash: await sha256Hex(unvToken) });
    await expect(new D1WorkspaceRepository(tenantOf(U_UNVERIFIED, "unverified@hubly.mx", false)).acceptInvitation(unvToken)).rejects.toThrow(TenantAccessError);
    // Editor/viewer no pueden listar invitaciones; admin no puede invitar admin
    await expect(new D1WorkspaceRepository(tenantOf(U_EDITOR)).listPendingInvitations(agencyId)).rejects.toThrow(TenantAccessError);
    await expect(
      new D1WorkspaceRepository(tenantOf(U_ADMIN)).createInvitationWithTokenHash({ workspaceId: agencyId, email: "a2@hubly.mx", role: "admin", tokenHash: await sha256Hex("t-a2") }),
    ).rejects.toThrow(TenantAccessError);

    // Visibilidad y permisos sobre notas y pendientes
    const now = new Date().toISOString();
    const noteEditor = new D1NoteRepository(tenantOf(U_EDITOR), agencyId);
    const noteViewer = new D1NoteRepository(tenantOf(U_VIEWER), agencyId);
    const noteOwner = new D1NoteRepository(tenantOf(U_OWNER), agencyId);
    const todoEditor = new D1TodoRepository(tenantOf(U_EDITOR), agencyId);
    const todoOwner = new D1TodoRepository(tenantOf(U_OWNER), agencyId);

    const sharedNoteId = crypto.randomUUID();
    const privEditorNoteId = crypto.randomUUID();
    await noteEditor.save({
      id: sharedNoteId, workspaceId: agencyId, createdBy: U_EDITOR, title: "Compartida", content: "v1",
      isPinned: false, isArchived: false, visibility: "workspace", version: 1, createdAt: now, updatedAt: now,
    });
    await noteEditor.save({
      id: privEditorNoteId, workspaceId: agencyId, createdBy: U_EDITOR, title: "Privada editor", content: "borrador",
      isPinned: false, isArchived: false, visibility: "private", version: 1, createdAt: now, updatedAt: now,
    });

    // Ni el owner ve la nota privada del editor
    expect(await noteOwner.findById(privEditorNoteId)).toBeNull();
    // Viewer lee la compartida pero no puede crear ni editar compartidas
    expect((await noteViewer.findById(sharedNoteId))?.title).toBe("Compartida");
    await expect(noteViewer.save({
      id: crypto.randomUUID(), workspaceId: agencyId, createdBy: U_VIEWER, title: "No", content: "",
      isPinned: false, isArchived: false, visibility: "workspace", version: 1, createdAt: now, updatedAt: now,
    })).rejects.toThrow(TenantAccessError);

    // Concurrencia optimista + solo el autor cambia visibilidad
    await expect(noteOwner.updateVisibility(sharedNoteId, "private")).rejects.toThrow(TenantAccessError);
    await noteOwner.save({
      id: sharedNoteId, workspaceId: agencyId, createdBy: U_EDITOR, title: "Compartida", content: "v2-owner",
      isPinned: false, isArchived: false, visibility: "workspace", version: 2, createdAt: now, updatedAt: now,
    });
    await expect(noteEditor.save({
      id: sharedNoteId, workspaceId: agencyId, createdBy: U_EDITOR, title: "Stale", content: "stale",
      isPinned: false, isArchived: false, visibility: "workspace", version: 2, createdAt: now, updatedAt: now,
    })).rejects.toThrow(ConcurrencyError);

    // Al privatizar la nota compartida se desvincula el pendiente privado de otro miembro y el pendiente compartido,
    // pero se conserva el vínculo del pendiente privado del propio autor.
    const ownerPrivTodoOnShared = crypto.randomUUID();
    const editorSharedTodoOnShared = crypto.randomUUID();
    const editorPrivTodoOnShared = crypto.randomUUID();
    const editorPrivTodoOnPriv = crypto.randomUUID();
    await todoOwner.save({
      id: ownerPrivTodoOnShared, workspaceId: agencyId, createdBy: U_OWNER, noteId: sharedNoteId, title: "Owner priv", detail: "",
      dueDate: null, priority: "medium", visibility: "private", isDone: false, doneAt: null, createdAt: now, updatedAt: now,
    });
    await todoEditor.save({
      id: editorSharedTodoOnShared, workspaceId: agencyId, createdBy: U_EDITOR, noteId: sharedNoteId, title: "Shared todo", detail: "",
      dueDate: null, priority: "medium", visibility: "workspace", isDone: false, doneAt: null, createdAt: now, updatedAt: now,
    });
    await todoEditor.save({
      id: editorPrivTodoOnShared, workspaceId: agencyId, createdBy: U_EDITOR, noteId: sharedNoteId, title: "Editor priv on shared", detail: "",
      dueDate: null, priority: "medium", visibility: "private", isDone: false, doneAt: null, createdAt: now, updatedAt: now,
    });
    await todoEditor.save({
      id: editorPrivTodoOnPriv, workspaceId: agencyId, createdBy: U_EDITOR, noteId: privEditorNoteId, title: "Editor priv on priv", detail: "",
      dueDate: null, priority: "medium", visibility: "private", isDone: false, doneAt: null, createdAt: now, updatedAt: now,
    });

    await noteEditor.updateVisibility(sharedNoteId, "private");
    expect((await todoOwner.findById(ownerPrivTodoOnShared))?.noteId).toBeNull();
    expect((await todoEditor.findById(editorSharedTodoOnShared))?.noteId).toBeNull();
    expect((await todoEditor.findById(editorPrivTodoOnShared))?.noteId).toBe(sharedNoteId);

    // Roles: sin auto-escalado, admin solo gestiona editor/viewer, último owner protegido
    const wsAdmin = new D1WorkspaceRepository(tenantOf(U_ADMIN));
    await expect(wsAdmin.updateMemberRole(agencyId, U_ADMIN, "owner")).rejects.toThrow(TenantAccessError);
    await expect(wsAdmin.updateMemberRole(agencyId, U_OWNER, "viewer")).rejects.toThrow(TenantAccessError);
    await expect(wsAdmin.updateMemberRole(agencyId, U_EDITOR, "admin")).rejects.toThrow(TenantAccessError);
    await expect(wsOwner.updateMemberRole(agencyId, U_OWNER, "admin")).rejects.toThrow(/al menos un propietario/i);
    await expect(wsOwner.removeMember(agencyId, U_OWNER)).rejects.toThrow(/al menos un propietario/i);

    // Al degradar a viewer, ya no puede editar ni borrar una nota compartida aunque la haya creado antes
    const ownerSharedId = crypto.randomUUID();
    await noteOwner.save({
      id: ownerSharedId, workspaceId: agencyId, createdBy: U_OWNER, title: "De owner", content: "compartida",
      isPinned: false, isArchived: false, visibility: "workspace", version: 1, createdAt: now, updatedAt: now,
    });
    await noteEditor.delete(ownerSharedId);
    expect(await noteOwner.findById(ownerSharedId)).not.toBeNull();
    await wsAdmin.updateMemberRole(agencyId, U_EDITOR, "viewer");
    await expect(noteEditor.save({
      id: ownerSharedId, workspaceId: agencyId, createdBy: U_OWNER, title: "Hack", content: "x",
      isPinned: false, isArchived: false, visibility: "workspace", version: 2, createdAt: now, updatedAt: now,
    })).rejects.toThrow(TenantAccessError);

    // Al remover al editor (sin espacio personal previo), se aprovisiona su espacio personal (NV-1),
    // se reubican sus notas y pendientes privados conservando el enlace privado→privado y los compartidos quedan en la agencia.
    await wsAdmin.removeMember(agencyId, U_EDITOR);
    await expect(noteEditor.findByWorkspace(agencyId, U_EDITOR)).rejects.toThrow(TenantAccessError);
    expect((await todoOwner.findById(editorSharedTodoOnShared))?.title).toBe("Shared todo");
    const editorWorkspaces = await new D1WorkspaceRepository(tenantOf(U_EDITOR)).listUserWorkspaces();
    const editorPersonal = editorWorkspaces.find((w) => w.kind === "personal");
    expect(editorPersonal).toBeDefined();
    const relocatedNotes = await new D1NoteRepository(tenantOf(U_EDITOR), editorPersonal!.id).findByWorkspace(editorPersonal!.id, U_EDITOR);
    expect(relocatedNotes.map((n) => n.id)).toContain(privEditorNoteId);
    const relocatedTodo = await new D1TodoRepository(tenantOf(U_EDITOR), editorPersonal!.id).findById(editorPrivTodoOnPriv);
    expect(relocatedTodo?.workspaceId).toBe(editorPersonal!.id);
    expect(relocatedTodo?.noteId).toBe(privEditorNoteId);
  });

  it("aísla preferencias por persona y limita presencia a la propia persona o compañeros de espacio", async () => {
    const prefsOwner = new D1UserPreferencesRepository(tenantOf(U_OWNER));
    const prefsOutsider = new D1UserPreferencesRepository(tenantOf(U_OUTSIDER));
    await prefsOwner.upsert(U_OWNER, {
      wallpaper: "aurora", panelOpacity: 85, layoutMode: "focus", visiblePanels: ["today"], theme: "dark",
    });
    expect((await prefsOwner.get(U_OWNER))?.wallpaper).toBe("aurora");
    await expect(prefsOutsider.get(U_OWNER)).rejects.toThrow(TenantAccessError);
    await expect(
      prefsOutsider.upsert(U_OWNER, { wallpaper: "tinta", panelOpacity: 70, layoutMode: "free", visiblePanels: ["today"], theme: "light" }),
    ).rejects.toThrow(TenantAccessError);

    const presOwner = new D1UserPresenceRepository(tenantOf(U_OWNER));
    const presAdmin = new D1UserPresenceRepository(tenantOf(U_ADMIN));
    const presOutsider = new D1UserPresenceRepository(tenantOf(U_OUTSIDER));
    await presOwner.upsert("dnd");
    expect(await presOwner.get(U_OWNER)).toBe("dnd");
    expect(await presAdmin.get(U_OWNER)).toBe("dnd");
    expect(await presOutsider.get(U_OWNER)).toBeNull();
  });
});
