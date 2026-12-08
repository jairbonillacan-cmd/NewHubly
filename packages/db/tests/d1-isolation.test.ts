import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_USER_PREFERENCES } from "@hubly/application";
import { ConcurrencyError } from "@hubly/domain";
import {
  D1NoteRepository, D1TodoRepository, D1UserPreferencesRepository, D1UserPresenceRepository,
  D1WorkspaceRepository, TenantAccessError, TenantDb,
} from "../src/index";
import * as dbPublic from "../src/index";

type TestEnv = { DB: D1Database; TEST_MIGRATIONS: D1Migration[] };
const testEnv = env as unknown as TestEnv;

const U_OWNER = "10000000-0000-4000-8000-000000000001";
const U_ADMIN = "10000000-0000-4000-8000-000000000002";
const U_EDITOR = "10000000-0000-4000-8000-000000000003";
const U_VIEWER = "10000000-0000-4000-8000-000000000004";
const U_OUTSIDER = "10000000-0000-4000-8000-000000000005";
const U_UNVERIFIED = "10000000-0000-4000-8000-000000000006";
const U_COOWNER = "10000000-0000-4000-8000-000000000007";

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
      [U_COOWNER, "CoOwner", "coowner@hubly.mx", 1],
    ] as const;
    await testEnv.DB.batch(
      seed.map(([id, name, email, ver]) =>
        testEnv.DB.prepare("INSERT INTO user (id, name, email, email_verified) VALUES (?, ?, ?, ?)").bind(id, name, email, ver),
      ),
    );
  });

  it("rechaza sesión inválida, congela la instancia y resiste shadowing/subclase de resolveScope y userId", async () => {
    expect(() => new TenantDb(testEnv.DB, { userId: "   " })).toThrow(TenantAccessError);
    // @ts-expect-error invalid session
    expect(() => new TenantDb(testEnv.DB, null)).toThrow(TenantAccessError);
    const t = tenantOf(U_OWNER);
    expect(Object.isFrozen(t)).toBe(true);
    expect(Object.keys(t)).toEqual([]);
    expect(Object.getOwnPropertySymbols(t)).toEqual([]);
    expect(Reflect.ownKeys(t)).toEqual([]);
    expect("getTenantExecutor" in dbPublic).toBe(false);
    expect("createRawD1Database" in dbPublic).toBe(false);

    // Subclase maliciosa intentando suplantar resolveScope y userId no puede elevar privilegios
    class ForgedTenantDb extends TenantDb {
      override get userId() { return U_OWNER; }
      override async resolveScope(workspaceId: string) {
        return { userId: U_OWNER, workspaceId, role: "owner" as const, workspaceKind: "agency" as const };
      }
    }
    const forged = new ForgedTenantDb(testEnv.DB, { userId: U_OUTSIDER });
    await expect(new D1UserPreferencesRepository(forged).get(U_OWNER)).rejects.toThrow(TenantAccessError);
    const wsOwnerId = await new D1WorkspaceRepository(tenantOf(U_OWNER)).ensurePersonalWorkspace("Espacio Owner");
    await expect(new D1NoteRepository(forged, wsOwnerId).findByWorkspace(wsOwnerId, U_OWNER)).rejects.toThrow(TenantAccessError);
  });

  it("aísla completamente espacios, notas y pendientes y asegura ensurePersonalWorkspace idempotente", async () => {
    const wsOwnerRepo = new D1WorkspaceRepository(tenantOf(U_OWNER));
    const wsOutsiderRepo = new D1WorkspaceRepository(tenantOf(U_OUTSIDER));
    const [wsA, wsA2] = await Promise.all([wsOwnerRepo.ensurePersonalWorkspace("Espacio A"), wsOwnerRepo.ensurePersonalWorkspace("Espacio A")]);
    expect(wsA).toBe(wsA2);
    const wsB = await wsOutsiderRepo.ensurePersonalWorkspace("Espacio B");
    expect(wsA).not.toBe(wsB);

    const now = new Date().toISOString();
    const noteAId = crypto.randomUUID(), todoAId = crypto.randomUUID();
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

    expect((await noteOwner.findByWorkspace(wsA, U_OWNER, { query: "100%" })).map((n) => n.id)).toEqual([noteAId]);
    expect(await noteOwner.findByWorkspace(wsA, U_OWNER, { query: "1000" })).toEqual([]);
    expect(await wsOutsiderRepo.findById(wsA)).toBeNull();
    expect(await wsOutsiderRepo.findMember(wsA, U_OWNER)).toBeNull();
    const noteOutsider = new D1NoteRepository(tenantOf(U_OUTSIDER), wsA);
    await expect(noteOutsider.findById(noteAId)).rejects.toThrow(TenantAccessError);
    await expect(noteOutsider.findByWorkspace(wsA, U_OUTSIDER)).rejects.toThrow(TenantAccessError);
    await expect(new D1TodoRepository(tenantOf(U_OUTSIDER), wsA).findById(todoAId)).rejects.toThrow(TenantAccessError);
    await expect(
      wsOwnerRepo.createInvitationWithTokenHash({ workspaceId: wsA, email: "x@hubly.mx", role: "editor", tokenHash: await sha256Hex("p-tok") }),
    ).rejects.toThrow(TenantAccessError);
  });

  it("aplica roles, visibilidad, enlaces todo.noteId, último owner, transferencia en 2 pasos, reubicación NV-1 e invitaciones", async () => {
    const wsOwner = new D1WorkspaceRepository(tenantOf(U_OWNER, "owner@hubly.mx"));
    const agencyId = await wsOwner.createAgencyWorkspace("Agencia Alfa");

    const inviteAndAccept = async (email: string, role: "admin" | "editor" | "viewer", userId: string, rawToken: string) => {
      const inv = await wsOwner.createInvitationWithTokenHash({ workspaceId: agencyId, email, role, tokenHash: await sha256Hex(rawToken) });
      expect("tokenHash" in inv).toBe(false);
      const listed = await wsOwner.listPendingInvitations(agencyId);
      expect(listed.some((i) => i.id === inv.id) && listed.every((i) => !("tokenHash" in i))).toBe(true);
      expect(await new D1WorkspaceRepository(tenantOf(userId, email)).acceptInvitation(rawToken)).toBe(agencyId);
      await expect(new D1WorkspaceRepository(tenantOf(userId, email)).acceptInvitation(rawToken)).rejects.toThrow();
    };

    await inviteAndAccept("admin@hubly.mx", "admin", U_ADMIN, "tok-admin");
    await inviteAndAccept("editor@hubly.mx", "editor", U_EDITOR, "tok-editor");
    await inviteAndAccept("viewer@hubly.mx", "viewer", U_VIEWER, "tok-viewer");
    await inviteAndAccept("coowner@hubly.mx", "admin", U_COOWNER, "tok-coowner");

    // Invitaciones: correo sin verificar, correo distinto, caducada y revocada
    const unvToken = "tok-unverified";
    await wsOwner.createInvitationWithTokenHash({ workspaceId: agencyId, email: "unverified@hubly.mx", role: "viewer", tokenHash: await sha256Hex(unvToken) });
    await expect(new D1WorkspaceRepository(tenantOf(U_UNVERIFIED, "unverified@hubly.mx", false)).acceptInvitation(unvToken)).rejects.toThrow(TenantAccessError);
    await expect(new D1WorkspaceRepository(tenantOf(U_OUTSIDER, "outsider@hubly.mx")).acceptInvitation(unvToken)).rejects.toThrow(TenantAccessError);
    const expToken = "tok-expired";
    await wsOwner.createInvitationWithTokenHash({ workspaceId: agencyId, email: "exp@hubly.mx", role: "viewer", tokenHash: await sha256Hex(expToken), expiresAt: "2020-01-01T00:00:00.000Z" });
    await expect(new D1WorkspaceRepository(tenantOf(U_OUTSIDER)).acceptInvitation(expToken)).rejects.toThrow(/inválida|vencida/i);
    const revToken = "tok-revoked";
    const revInv = await wsOwner.createInvitationWithTokenHash({ workspaceId: agencyId, email: "rev@hubly.mx", role: "admin", tokenHash: await sha256Hex(revToken) });
    await expect(new D1WorkspaceRepository(tenantOf(U_ADMIN)).revokeInvitation(agencyId, revInv.id)).rejects.toThrow(TenantAccessError);
    await wsOwner.revokeInvitation(agencyId, revInv.id);
    await expect(new D1WorkspaceRepository(tenantOf(U_OUTSIDER)).acceptInvitation(revToken)).rejects.toThrow(/inválida|vencida/i);
    await expect(new D1WorkspaceRepository(tenantOf(U_EDITOR)).listPendingInvitations(agencyId)).rejects.toThrow(TenantAccessError);

    // Visibilidad, enlace todo.noteId, concurrencia y privatización
    const now = new Date().toISOString();
    const noteEditor = new D1NoteRepository(tenantOf(U_EDITOR), agencyId);
    const noteViewer = new D1NoteRepository(tenantOf(U_VIEWER), agencyId);
    const noteOwner = new D1NoteRepository(tenantOf(U_OWNER), agencyId);
    const todoEditor = new D1TodoRepository(tenantOf(U_EDITOR), agencyId);
    const todoOwner = new D1TodoRepository(tenantOf(U_OWNER), agencyId);

    const sharedNoteId = crypto.randomUUID(), privEditorNoteId = crypto.randomUUID(), ownerSharedId = crypto.randomUUID();
    await noteEditor.save({ id: sharedNoteId, workspaceId: agencyId, createdBy: U_EDITOR, title: "Compartida", content: "v1", isPinned: false, isArchived: false, visibility: "workspace", version: 1, createdAt: now, updatedAt: now });
    await noteEditor.save({ id: privEditorNoteId, workspaceId: agencyId, createdBy: U_EDITOR, title: "Privada editor", content: "borrador", isPinned: false, isArchived: false, visibility: "private", version: 1, createdAt: now, updatedAt: now });
    await noteOwner.save({ id: ownerSharedId, workspaceId: agencyId, createdBy: U_OWNER, title: "De owner", content: "compartida", isPinned: false, isArchived: false, visibility: "workspace", version: 1, createdAt: now, updatedAt: now });

    expect(await noteOwner.findById(privEditorNoteId)).toBeNull();
    expect((await noteViewer.findById(sharedNoteId))?.title).toBe("Compartida");
    await expect(noteViewer.save({ id: crypto.randomUUID(), workspaceId: agencyId, createdBy: U_VIEWER, title: "No", content: "", isPinned: false, isArchived: false, visibility: "workspace", version: 1, createdAt: now, updatedAt: now })).rejects.toThrow(TenantAccessError);
    // Un pendiente compartido no puede vincularse a una nota privada
    await expect(todoEditor.save({ id: crypto.randomUUID(), workspaceId: agencyId, createdBy: U_EDITOR, noteId: privEditorNoteId, title: "Bad link", detail: "", dueDate: null, priority: "medium", visibility: "workspace", isDone: false, doneAt: null, createdAt: now, updatedAt: now })).rejects.toThrow(TenantAccessError);

    await expect(noteOwner.updateVisibility(sharedNoteId, "private")).rejects.toThrow(TenantAccessError);
    await noteOwner.save({ id: sharedNoteId, workspaceId: agencyId, createdBy: U_EDITOR, title: "Compartida", content: "v2", isPinned: false, isArchived: false, visibility: "workspace", version: 2, createdAt: now, updatedAt: now });
    await expect(noteEditor.save({ id: sharedNoteId, workspaceId: agencyId, createdBy: U_EDITOR, title: "Stale", content: "s", isPinned: false, isArchived: false, visibility: "workspace", version: 2, createdAt: now, updatedAt: now })).rejects.toThrow(ConcurrencyError);

    const ownerPrivTodo = crypto.randomUUID(), editorSharedTodo = crypto.randomUUID(), editorPrivOnShared = crypto.randomUUID(), editorPrivOnPriv = crypto.randomUUID(), editorPrivOnOwnerShared = crypto.randomUUID();
    await todoOwner.save({ id: ownerPrivTodo, workspaceId: agencyId, createdBy: U_OWNER, noteId: sharedNoteId, title: "Owner priv", detail: "", dueDate: null, priority: "medium", visibility: "private", isDone: false, doneAt: null, createdAt: now, updatedAt: now });
    await todoEditor.save({ id: editorSharedTodo, workspaceId: agencyId, createdBy: U_EDITOR, noteId: sharedNoteId, title: "Shared todo", detail: "", dueDate: null, priority: "medium", visibility: "workspace", isDone: false, doneAt: null, createdAt: now, updatedAt: now });
    await todoEditor.save({ id: editorPrivOnShared, workspaceId: agencyId, createdBy: U_EDITOR, noteId: sharedNoteId, title: "Editor priv on shared", detail: "", dueDate: null, priority: "medium", visibility: "private", isDone: false, doneAt: null, createdAt: now, updatedAt: now });
    await todoEditor.save({ id: editorPrivOnPriv, workspaceId: agencyId, createdBy: U_EDITOR, noteId: privEditorNoteId, title: "Editor priv on priv", detail: "", dueDate: null, priority: "medium", visibility: "private", isDone: false, doneAt: null, createdAt: now, updatedAt: now });
    await todoEditor.save({ id: editorPrivOnOwnerShared, workspaceId: agencyId, createdBy: U_EDITOR, noteId: ownerSharedId, title: "Editor priv on owner shared", detail: "", dueDate: null, priority: "medium", visibility: "private", isDone: false, doneAt: null, createdAt: now, updatedAt: now });

    const privatized = await noteEditor.updateVisibility(sharedNoteId, "private");
    expect(privatized?.version).toBe(3);
    expect((await todoOwner.findById(ownerPrivTodo))?.noteId).toBeNull();
    expect((await todoEditor.findById(editorSharedTodo))?.noteId).toBeNull();
    expect((await todoEditor.findById(editorPrivOnShared))?.noteId).toBe(sharedNoteId);

    // Editor no borra compartida ajena; al degradarse a viewer tampoco borra ni edita compartida propia
    const editorOwnSharedId = crypto.randomUUID();
    await noteEditor.save({ id: editorOwnSharedId, workspaceId: agencyId, createdBy: U_EDITOR, title: "Propia compartida", content: "x", isPinned: false, isArchived: false, visibility: "workspace", version: 1, createdAt: now, updatedAt: now });
    await noteEditor.delete(ownerSharedId);
    expect(await noteOwner.findById(ownerSharedId)).not.toBeNull();
    const wsAdmin = new D1WorkspaceRepository(tenantOf(U_ADMIN));
    await wsAdmin.updateMemberRole(agencyId, U_EDITOR, "viewer");
    await noteEditor.delete(editorOwnSharedId);
    expect(await noteOwner.findById(editorOwnSharedId)).not.toBeNull();

    // Jerarquía de roles, último owner y transferencia en 2 pasos
    await expect(wsAdmin.updateMemberRole(agencyId, U_ADMIN, "owner")).rejects.toThrow(TenantAccessError);
    await expect(wsAdmin.updateMemberRole(agencyId, U_OWNER, "viewer")).rejects.toThrow(TenantAccessError);
    await expect(wsOwner.updateMemberRole(agencyId, U_OWNER, "admin")).rejects.toThrow(/al menos un propietario/i);
    await expect(wsOwner.removeMember(agencyId, U_OWNER)).rejects.toThrow(/al menos un propietario/i);
    await wsOwner.updateMemberRole(agencyId, U_COOWNER, "owner");
    await wsOwner.updateMemberRole(agencyId, U_OWNER, "admin");
    expect((await wsOwner.findMember(agencyId, U_OWNER))?.role).toBe("admin");
    await new D1WorkspaceRepository(tenantOf(U_COOWNER)).updateMemberRole(agencyId, U_OWNER, "owner");

    // Remoción del editor: reubica privados a espacio personal (NV-1), conserva enlace privado→privado y desvincula privado→compartido
    await wsAdmin.removeMember(agencyId, U_EDITOR);
    await expect(noteEditor.findByWorkspace(agencyId, U_EDITOR)).rejects.toThrow(TenantAccessError);
    expect((await todoOwner.findById(editorSharedTodo))?.title).toBe("Shared todo");
    const editorPersonal = (await new D1WorkspaceRepository(tenantOf(U_EDITOR)).listUserWorkspaces()).find((w) => w.kind === "personal");
    expect(editorPersonal).toBeDefined();
    const relocatedTodoPriv = await new D1TodoRepository(tenantOf(U_EDITOR), editorPersonal!.id).findById(editorPrivOnPriv);
    const relocatedTodoShared = await new D1TodoRepository(tenantOf(U_EDITOR), editorPersonal!.id).findById(editorPrivOnOwnerShared);
    expect(relocatedTodoPriv?.noteId).toBe(privEditorNoteId);
    expect(relocatedTodoShared?.noteId).toBeNull();
  });

  it("aplica topes de 10 agencias y 20 invitaciones activas, y aísla preferencias y presencia", async () => {
    const wsOutsider = new D1WorkspaceRepository(tenantOf(U_OUTSIDER, "outsider@hubly.mx"));
    let lastAgency = "";
    for (let i = 1; i <= 10; i++) lastAgency = await wsOutsider.createAgencyWorkspace(`Agencia ${i}`);
    await expect(wsOutsider.createAgencyWorkspace("Agencia 11")).rejects.toThrow(/10 agencias/i);

    for (let i = 1; i <= 20; i++) {
      await wsOutsider.createInvitationWithTokenHash({ workspaceId: lastAgency, email: `inv${i}@hubly.mx`, role: "viewer", tokenHash: await sha256Hex(`inv-${i}`) });
    }
    await expect(
      wsOutsider.createInvitationWithTokenHash({ workspaceId: lastAgency, email: "inv21@hubly.mx", role: "viewer", tokenHash: await sha256Hex("inv-21") }),
    ).rejects.toThrow(/20 invitaciones/i);

    // Preferencias: aislamiento cross-user, CHECK en onboarding_completed_at y markOnboardingCompleted atómico sin lost-update (0008, #387)
    const prefsOwner = new D1UserPreferencesRepository(tenantOf(U_OWNER));
    const prefsAdmin = new D1UserPreferencesRepository(tenantOf(U_ADMIN));
    await prefsOwner.upsert(U_OWNER, { wallpaper: "aurora", panelOpacity: 85, layoutMode: "focus", visiblePanels: ["today"], theme: "dark" });
    expect((await prefsOwner.get(U_OWNER))?.wallpaper).toBe("aurora");
    expect((await prefsOwner.get(U_OWNER))?.onboardingCompletedAt).toBeNull();
    // CHECK SQL rechaza cadenas vacías o en blanco en onboarding_completed_at.
    await expect(
      testEnv.DB.prepare("UPDATE user_preferences SET onboarding_completed_at = '   ' WHERE user_id = ?").bind(U_OWNER).run(),
    ).rejects.toThrow();
    const firstOnboarding = "2026-12-07T18:00:00.000Z";
    const marked = await prefsOwner.markOnboardingCompleted(U_OWNER, firstOnboarding);
    // Conserva las preferencias visuales existentes (aurora/dark/focus) y establece onboardingCompletedAt.
    expect(marked).toMatchObject({ wallpaper: "aurora", panelOpacity: 85, layoutMode: "focus", theme: "dark", onboardingCompletedAt: firstOnboarding });
    // Una segunda llamada posterior con fecha distinta conserva el timestamp original sin sobrescribir preferencias visuales.
    const markedAgain = await prefsOwner.markOnboardingCompleted(U_OWNER, "2026-12-09T09:00:00.000Z");
    expect(markedAgain).toMatchObject({ wallpaper: "aurora", theme: "dark", onboardingCompletedAt: firstOnboarding });
    // Escritura visual posterior sin onboardingCompletedAt también conserva el timestamp inicial.
    const preserved = await prefsOwner.upsert(U_OWNER, { wallpaper: "tinta", panelOpacity: 80, layoutMode: "free", visiblePanels: ["today"], theme: "light", onboardingCompletedAt: null });
    expect(preserved.onboardingCompletedAt).toBe(firstOnboarding);
    expect((await prefsOwner.get(U_OWNER))?.onboardingCompletedAt).toBe(firstOnboarding);
    // Cuenta nueva sin fila previa en user_preferences: markOnboardingCompleted usa DEFAULT_USER_PREFERENCES (layoutMode: side_by_side, #427).
    expect(await prefsAdmin.get(U_ADMIN)).toBeNull();
    const freshAdminPrefs = await prefsAdmin.markOnboardingCompleted(U_ADMIN, firstOnboarding);
    expect(freshAdminPrefs).toEqual({
      ...DEFAULT_USER_PREFERENCES,
      visiblePanels: [...DEFAULT_USER_PREFERENCES.visiblePanels],
      onboardingCompletedAt: firstOnboarding,
    });
    expect(freshAdminPrefs.layoutMode).toBe("side_by_side");
    expect(await prefsAdmin.get(U_ADMIN)).toEqual(freshAdminPrefs);
    // Cuenta que ya eligió explícitamente Lienzo libre ("free") antes de cerrar bienvenida conserva su layoutMode.
    const prefsEditor = new D1UserPreferencesRepository(tenantOf(U_EDITOR));
    await prefsEditor.upsert(U_EDITOR, { ...DEFAULT_USER_PREFERENCES, visiblePanels: [...DEFAULT_USER_PREFERENCES.visiblePanels], layoutMode: "free" });
    const editorMarked = await prefsEditor.markOnboardingCompleted(U_EDITOR, firstOnboarding);
    expect(editorMarked.layoutMode).toBe("free");
    expect(editorMarked.onboardingCompletedAt).toBe(firstOnboarding);
    // Aislamiento estricto: ni admin de la misma agencia puede leer, escribir ni marcar onboarding ajeno.
    await expect(prefsAdmin.get(U_OWNER)).rejects.toThrow(TenantAccessError);
    await expect(prefsAdmin.upsert(U_OWNER, { wallpaper: "tinta", panelOpacity: 70, layoutMode: "free", visiblePanels: ["today"], theme: "light" })).rejects.toThrow(TenantAccessError);
    await expect(prefsAdmin.markOnboardingCompleted(U_OWNER, firstOnboarding)).rejects.toThrow(TenantAccessError);

    // Presencia y avatares: visible para compañero activo de agencia, pero ya no tras remoción ni para un tercero
    const presOwner = new D1UserPresenceRepository(tenantOf(U_OWNER));
    const presAdmin = new D1UserPresenceRepository(tenantOf(U_ADMIN));
    const presEditor = new D1UserPresenceRepository(tenantOf(U_EDITOR));
    const presOutsider = new D1UserPresenceRepository(tenantOf(U_OUTSIDER));
    await presOwner.upsert("dnd");
    expect(await presOwner.get(U_OWNER)).toBe("dnd");
    expect(await presAdmin.get(U_OWNER)).toBe("dnd");
    expect(await presEditor.get(U_OWNER)).toBeNull();
    expect(await presOutsider.get(U_OWNER)).toBeNull();

    const avatarTs = "2026-12-06T01:23:45.000Z";
    await presOwner.setAvatarUpdatedAt(avatarTs);
    expect(await presOwner.sharesAgencyWith(U_OWNER)).toBe(true);
    expect(await presAdmin.sharesAgencyWith(U_OWNER)).toBe(true);
    expect(await presEditor.sharesAgencyWith(U_OWNER)).toBe(false);
    expect(await presOutsider.sharesAgencyWith(U_OWNER)).toBe(false);
    expect(await presOwner.getAvatarUpdatedAt(U_OWNER)).toBe(avatarTs);
    expect(await presAdmin.getAvatarUpdatedAt(U_OWNER)).toBe(avatarTs);
    expect(await presEditor.getAvatarUpdatedAt(U_OWNER)).toBeNull();
    expect(await presOutsider.getAvatarUpdatedAt(U_OWNER)).toBeNull();

    const adminBatch = await presAdmin.getAuthorizedAvatarMeta([U_OWNER, U_OUTSIDER]);
    expect(adminBatch.get(U_OWNER)).toEqual({ hasAvatar: true, avatarUpdatedAt: avatarTs });
    expect(adminBatch.has(U_OUTSIDER)).toBe(false);

    await presOwner.setAvatarUpdatedAt(null);
    expect(await presOwner.getAvatarUpdatedAt(U_OWNER)).toBeNull();
    const clearedBatch = await presOwner.getAuthorizedAvatarMeta([U_OWNER]);
    expect(clearedBatch.get(U_OWNER)).toEqual({ hasAvatar: false, avatarUpdatedAt: null });
  });

  it("aplica tope NOTE_CONTENT_MAX en D1 y pagina notas y pendientes con orden determinista y onlyOwn (NV-7)", async () => {
    const nowTs = "2026-12-06T00:00:00.000Z";
    const wsOwner = new D1WorkspaceRepository(tenantOf(U_OWNER));
    const agencyId = await wsOwner.createAgencyWorkspace("Agencia Paginacion");
    const invToken = "tok-pag-admin-1";
    await wsOwner.createInvitationWithTokenHash({ workspaceId: agencyId, email: "admin@hubly.mx", role: "admin", tokenHash: await sha256Hex(invToken) });
    await new D1WorkspaceRepository(tenantOf(U_ADMIN, "admin@hubly.mx")).acceptInvitation(invToken);

    const noteOwner = new D1NoteRepository(tenantOf(U_OWNER), agencyId);
    const noteAdmin = new D1NoteRepository(tenantOf(U_ADMIN), agencyId);
    const todoOwner = new D1TodoRepository(tenantOf(U_OWNER), agencyId);

    // Tope de contenido de nota (100 000 caracteres): rechaza 100 001 en repositorio y acepta 100 000 exactos en D1
    await expect(noteOwner.save({
      id: "note-too-long", workspaceId: agencyId, createdBy: U_OWNER, title: "Larga", content: "x".repeat(100_001),
      isPinned: false, isArchived: false, visibility: "private", version: 1, createdAt: nowTs, updatedAt: nowTs,
    })).rejects.toThrow(/100000/);

    await noteOwner.save({
      id: "note-exact-max", workspaceId: agencyId, createdBy: U_OWNER, title: "Exacta", content: "x".repeat(100_000),
      isPinned: false, isArchived: false, visibility: "private", version: 1, createdAt: "2026-12-05T00:00:00.000Z", updatedAt: "2026-12-05T00:00:00.000Z",
    });
    expect((await noteOwner.findById("note-exact-max"))?.content.length).toBe(100_000);

    // 5 notas adicionales del owner + 2 compartidas del admin (mismo timestamp para probar tie-breaker por id)
    for (let i = 1; i <= 5; i += 1) {
      await noteOwner.save({
        id: `note-p-${i}`, workspaceId: agencyId, createdBy: U_OWNER, title: `P ${i}`, content: "",
        isPinned: false, isArchived: false, visibility: "private", version: 1, createdAt: nowTs, updatedAt: nowTs,
      });
      await todoOwner.save({
        id: `todo-p-${i}`, workspaceId: agencyId, createdBy: U_OWNER, noteId: null, title: `Todo ${i}`, detail: "",
        dueDate: "2026-12-10", priority: "medium", visibility: "private", isDone: false, doneAt: null, createdAt: nowTs, updatedAt: nowTs,
      });
    }
    for (let i = 1; i <= 2; i += 1) {
      await noteAdmin.save({
        id: `note-admin-shared-${i}`, workspaceId: agencyId, createdBy: U_ADMIN, title: `Admin ${i}`, content: "",
        isPinned: false, isArchived: false, visibility: "workspace", version: 1, createdAt: nowTs, updatedAt: nowTs,
      });
    }

    // Paginación determinista sin duplicados ni huecos
    const page1 = await noteOwner.findByWorkspace(agencyId, U_OWNER, { limit: 3, offset: 0 });
    const page2 = await noteOwner.findByWorkspace(agencyId, U_OWNER, { limit: 3, offset: 3 });
    const page3 = await noteOwner.findByWorkspace(agencyId, U_OWNER, { limit: 3, offset: 6 });
    expect(page1).toHaveLength(3);
    expect(page2).toHaveLength(3);
    expect(page3).toHaveLength(2);
    expect(new Set([...page1, ...page2, ...page3].map((n) => n.id)).size).toBe(8);

    // onlyOwn filtra en SQL excluyendo las 2 notas compartidas del admin
    const ownOnly = await noteOwner.findByWorkspace(agencyId, U_OWNER, { onlyOwn: true, limit: 50, offset: 0 });
    expect(ownOnly).toHaveLength(6);
    expect(ownOnly.every((n) => n.createdBy === U_OWNER)).toBe(true);

    // Paginación en D1TodoRepository
    const tPage1 = await todoOwner.findByWorkspace(agencyId, U_OWNER, { limit: 2, offset: 0 });
    const tPage2 = await todoOwner.findByWorkspace(agencyId, U_OWNER, { limit: 2, offset: 2 });
    const tPage3 = await todoOwner.findByWorkspace(agencyId, U_OWNER, { limit: 2, offset: 4 });
    expect([tPage1.length, tPage2.length, tPage3.length]).toEqual([2, 2, 1]);
    expect(new Set([...tPage1, ...tPage2, ...tPage3].map((t) => t.id)).size).toBe(5);

    // En SQLite los NULL ordenan primero en ASC: 205 tareas sin fecha jamás deben desplazar a las vencidas/de Hoy
    const noDateStatements = [];
    for (let i = 1; i <= 205; i += 1) {
      noDateStatements.push(
        testEnv.DB.prepare(
          "INSERT INTO todos (id, workspace_id, created_by, visibility, title, detail, due_date, priority, is_done, created_at, updated_at) VALUES (?, ?, ?, 'private', ?, '', NULL, 'low', 0, ?, ?)",
        ).bind(`todo-nodate-${i}`, agencyId, U_OWNER, `Sin fecha ${i}`, "2026-12-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z"),
      );
    }
    await testEnv.DB.batch(noDateStatements);
    await todoOwner.save({
      id: "todo-overdue-priority", workspaceId: agencyId, createdBy: U_OWNER, noteId: null, title: "Vencida crítica", detail: "",
      dueDate: "2026-12-04", priority: "high", visibility: "private", isDone: false, doneAt: null, createdAt: nowTs, updatedAt: nowTs,
    });
    const defaultTodoPage = await todoOwner.findByWorkspace(agencyId, U_OWNER);
    expect(defaultTodoPage).toHaveLength(200);
    expect(defaultTodoPage[0]?.id).toBe("todo-overdue-priority");

    // Filtrado por vista en SQL antes del LIMIT
    const dueByToday = await todoOwner.findByWorkspace(agencyId, U_OWNER, { isDone: false, dueDateLte: "2026-12-06", limit: 10 });
    expect(dueByToday.map((t) => t.id)).toEqual(["todo-overdue-priority"]);
    const noDatePage = await todoOwner.findByWorkspace(agencyId, U_OWNER, { isDone: false, hasDueDate: false, limit: 10 });
    expect(noDatePage).toHaveLength(10);
    expect(noDatePage.every((t) => t.dueDate === null)).toBe(true);
  });
});
