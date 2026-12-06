import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { D1WorkspaceRepository, TenantAccessError, TenantDb } from "../src/index";

type TestEnv = { DB: D1Database; TEST_MIGRATIONS: D1Migration[] };
const testEnv = env as unknown as TestEnv;

const U_OWNER_1 = "30000000-0000-4000-8000-000000000001";
const U_OWNER_2 = "30000000-0000-4000-8000-000000000002";
const U_ADMIN = "30000000-0000-4000-8000-000000000003";
const U_INVITEE_1 = "30000000-0000-4000-8000-000000000004";
const U_INVITEE_2 = "30000000-0000-4000-8000-000000000005";
const U_INVITEE_3 = "30000000-0000-4000-8000-000000000006";

async function sha256Hex(raw: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw)));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

const tenantOf = (userId: string, email?: string) =>
  new TenantDb(testEnv.DB, { userId, emailVerified: true, ...(email ? { email } : {}) });

const wsOf = (userId: string, email?: string) => new D1WorkspaceRepository(tenantOf(userId, email));

async function createSeededAgency(name: string): Promise<string> {
  const wsId = await wsOf(U_OWNER_1, "owner1@hubly.mx").createAgencyWorkspace(name);
  const ts = new Date().toISOString();
  await testEnv.DB.batch([
    testEnv.DB.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)").bind(wsId, U_OWNER_2, ts),
    testEnv.DB.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'admin', ?)").bind(wsId, U_ADMIN, ts),
  ]);
  return wsId;
}

describe("Seguridad de invitaciones D1 (#307 Pista 3 y NV-6)", () => {
  beforeAll(async () => {
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
    const ts = new Date().toISOString();
    const users = [
      [U_OWNER_1, "owner1@hubly.mx", "Owner 1"],
      [U_OWNER_2, "owner2@hubly.mx", "Owner 2"],
      [U_ADMIN, "admin@hubly.mx", "Admin"],
      [U_INVITEE_1, "invitee1@hubly.mx", "Invitee 1"],
      [U_INVITEE_2, "invitee2@hubly.mx", "Invitee 2"],
      [U_INVITEE_3, "invitee3@hubly.mx", "Invitee 3"],
    ] as const;
    await testEnv.DB.batch(
      users.map(([id, email, name]) =>
        testEnv.DB
          .prepare("INSERT OR IGNORE INTO user (id, name, email, email_verified, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)")
          .bind(id, name, email, ts, ts),
      ),
    );
  });

  it("rechaza crear o aceptar invitaciones con caducidad superior a 7 días (#307)", async () => {
    const agencyId = await createSeededAgency("Agencia Caducidad");
    const farFuture = new Date(Date.now() + 8 * 86_400_000).toISOString();

    await expect(
      wsOf(U_OWNER_1).createInvitationWithTokenHash({
        workspaceId: agencyId,
        email: "invitee1@hubly.mx",
        role: "admin",
        tokenHash: await sha256Hex("tok-2099-app"),
        expiresAt: farFuture,
      }),
    ).rejects.toThrow(/7 días/i);

    await expect(
      wsOf(U_OWNER_1).createInvitationWithTokenHash({
        workspaceId: agencyId,
        email: "invitee1@hubly.mx",
        role: "editor",
        tokenHash: await sha256Hex("tok-invalid-date"),
        expiresAt: "no-es-fecha",
      }),
    ).rejects.toThrow(/caducidad/i);

    // Defensa en profundidad (#353): el esquema rechaza una fila manipulada en BD con expires_at en 2099.
    const rawTampered = "tok-2099-direct-sql";
    const ts = new Date().toISOString();
    await expect(
      testEnv.DB
        .prepare(
          "INSERT INTO workspace_invitations (id, workspace_id, email, role, token_hash, invited_by, expires_at, created_at) VALUES (?, ?, ?, 'admin', ?, ?, '2099-01-01T00:00:00.000Z', ?)",
        )
        .bind(crypto.randomUUID(), agencyId, "invitee1@hubly.mx", await sha256Hex(rawTampered), U_OWNER_1, ts)
        .run(),
    ).rejects.toThrow(/invitation_ttl_exceeds_7_days/);
    await expect(wsOf(U_INVITEE_1, "invitee1@hubly.mx").acceptInvitation(rawTampered)).rejects.toThrow(/inválida|vencida/i);
  });

  it("el esquema impone el tope de 7 días en INSERT y UPDATE directos (#353)", async () => {
    const agencyId = await createSeededAgency("Agencia Tope Esquema");
    const created = "2026-12-01T00:00:00.000Z";
    const insert = async (email: string, expiresAt: string) =>
      testEnv.DB
        .prepare(
          "INSERT INTO workspace_invitations (id, workspace_id, email, role, token_hash, invited_by, expires_at, created_at) VALUES (?, ?, ?, 'viewer', ?, ?, ?, ?)",
        )
        .bind(crypto.randomUUID(), agencyId, email, await sha256Hex(`tok-ttl-${email}-${expiresAt}`), U_OWNER_1, expiresAt, created)
        .run();

    // Exactamente 7 días (con la holgura de 1 s) es válido; un milisegundo más allá de la holgura, no.
    await insert("ttl-ok@hubly.mx", "2026-12-08T00:00:01.000Z");
    await expect(insert("ttl-late@hubly.mx", "2026-12-08T00:00:01.001Z")).rejects.toThrow(/invitation_ttl_exceeds_7_days/);
    await expect(insert("ttl-bad@hubly.mx", "no-es-fecha")).rejects.toThrow(/invitation_ttl_exceeds_7_days/);
    // Formatos que julianday() acepta pero que el repositorio compara mal como texto (revisión independiente de #361).
    await expect(insert("ttl-julian@hubly.mx", "2461380.5")).rejects.toThrow(/invitation_ttl_exceeds_7_days/);
    await expect(insert("ttl-space@hubly.mx", "2026-12-02 00:00:00")).rejects.toThrow(/invitation_ttl_exceeds_7_days/);
    // Tampoco se puede alargar una invitación existente ni retrasar su creación para ganar margen.
    await expect(
      testEnv.DB.prepare("UPDATE workspace_invitations SET expires_at = '2099-01-01T00:00:00.000Z' WHERE workspace_id = ? AND email = 'ttl-ok@hubly.mx'").bind(agencyId).run(),
    ).rejects.toThrow(/invitation_ttl_exceeds_7_days/);
    await expect(
      testEnv.DB.prepare("UPDATE workspace_invitations SET created_at = '2020-01-01T00:00:00.000Z' WHERE workspace_id = ? AND email = 'ttl-ok@hubly.mx'").bind(agencyId).run(),
    ).rejects.toThrow(/invitation_ttl_exceeds_7_days/);
  });

  it("las invitaciones de un emisor que desaparece o pierde autoridad por cualquier vía quedan revocadas y liberan el correo (#353)", async () => {
    const agencyId = await createSeededAgency("Agencia Emisor Huérfano");
    const U_TEMP = "30000000-0000-4000-8000-000000000007";
    const ts = new Date().toISOString();
    await testEnv.DB.batch([
      testEnv.DB.prepare("INSERT INTO user (id, name, email, email_verified, created_at, updated_at) VALUES (?, 'Temporal', 'temp-admin@hubly.mx', 1, ?, ?)").bind(U_TEMP, ts, ts),
      testEnv.DB.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'admin', ?)").bind(agencyId, U_TEMP, ts),
    ]);
    const tok = "tok-orphan-issuer";
    const orphan = await wsOf(U_TEMP).createInvitationWithTokenHash({
      workspaceId: agencyId, email: "invitee1@hubly.mx", role: "viewer", tokenHash: await sha256Hex(tok),
    });
    expect((await wsOf(U_OWNER_1).listPendingInvitations(agencyId)).map((i) => i.id)).toContain(orphan.id);

    // 1. Borrar la cuenta del emisor (cascada en workspace_members, fuera del repositorio).
    await testEnv.DB.prepare("DELETE FROM user WHERE id = ?").bind(U_TEMP).run();
    expect((await wsOf(U_OWNER_1).listPendingInvitations(agencyId)).map((i) => i.id)).not.toContain(orphan.id);
    await expect(wsOf(U_INVITEE_1, "invitee1@hubly.mx").acceptInvitation(tok)).rejects.toThrow(/inválida|vencida/i);
    // El owner puede reinvitar el mismo correo de inmediato (antes: UNIQUE constraint failed hasta que venciera).
    const reinvite = await wsOf(U_OWNER_1).createInvitationWithTokenHash({
      workspaceId: agencyId, email: "invitee1@hubly.mx", role: "viewer", tokenHash: await sha256Hex("tok-orphan-reinvite"),
    });
    expect(reinvite.invitedBy).toBe(U_OWNER_1);

    // 2. Degradar al emisor con SQL directo también revoca sus invitaciones pendientes.
    const byAdmin = await wsOf(U_ADMIN).createInvitationWithTokenHash({
      workspaceId: agencyId, email: "invitee2@hubly.mx", role: "editor", tokenHash: await sha256Hex("tok-orphan-direct-demote"),
    });
    await testEnv.DB.prepare("UPDATE workspace_members SET role = 'viewer' WHERE workspace_id = ? AND user_id = ?").bind(agencyId, U_ADMIN).run();
    expect((await wsOf(U_OWNER_1).listPendingInvitations(agencyId)).map((i) => i.id)).not.toContain(byAdmin.id);

    // 3. Quitar la membresía con SQL directo (sin removeMember) también las revoca.
    const byOwner2 = await wsOf(U_OWNER_2).createInvitationWithTokenHash({
      workspaceId: agencyId, email: "invitee3@hubly.mx", role: "admin", tokenHash: await sha256Hex("tok-orphan-direct-delete"),
    });
    await testEnv.DB.prepare("DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?").bind(agencyId, U_OWNER_2).run();
    const pending = await wsOf(U_OWNER_1).listPendingInvitations(agencyId);
    expect(pending.map((i) => i.id)).toEqual([reinvite.id]);
    expect(byOwner2.id).not.toBe(reinvite.id);

    // 3b. Reasignar la membresía del emisor a otro usuario con SQL directo también revoca sus invitaciones.
    const byOwner1 = await wsOf(U_OWNER_1).createInvitationWithTokenHash({
      workspaceId: agencyId, email: "invitee2@hubly.mx", role: "viewer", tokenHash: await sha256Hex("tok-orphan-rekey"),
    });
    await testEnv.DB.prepare("UPDATE workspace_members SET user_id = ? WHERE workspace_id = ? AND user_id = ?").bind(U_INVITEE_3, agencyId, U_OWNER_1).run();
    expect((await wsOf(U_INVITEE_3).listPendingInvitations(agencyId)).map((i) => i.id)).not.toContain(byOwner1.id);
    await expect(wsOf(U_INVITEE_2, "invitee2@hubly.mx").acceptInvitation("tok-orphan-rekey")).rejects.toThrow(/inválida|vencida/i);

    // 4. Borrar el espacio completo sigue cayendo en cascada sin errores.
    await testEnv.DB.prepare("DELETE FROM workspaces WHERE id = ?").bind(agencyId).run();
    const left = await testEnv.DB.prepare("SELECT count(*) AS n FROM workspace_invitations WHERE workspace_id = ?").bind(agencyId).first<{ n: number }>();
    expect(left?.n).toBe(0);
  });

  it("revoca invitaciones pendientes cuando se remueve al emisor y bloquea su aceptación (#307)", async () => {
    const agencyId = await createSeededAgency("Agencia Remoción Emisor");
    const rawAdminToken = "tok-owner1-removed-admin";
    const inv = await wsOf(U_OWNER_1).createInvitationWithTokenHash({
      workspaceId: agencyId,
      email: "invitee1@hubly.mx",
      role: "admin",
      tokenHash: await sha256Hex(rawAdminToken),
    });

    await wsOf(U_OWNER_2).removeMember(agencyId, U_OWNER_1);

    const row = await testEnv.DB
      .prepare("SELECT revoked_at FROM workspace_invitations WHERE id = ?")
      .bind(inv.id)
      .first<{ revoked_at: string | null }>();
    expect(row?.revoked_at).not.toBeNull();
    expect(await wsOf(U_OWNER_2).listPendingInvitations(agencyId)).toHaveLength(0);

    await expect(wsOf(U_INVITEE_1, "invitee1@hubly.mx").acceptInvitation(rawAdminToken)).rejects.toThrow(/inválida|vencida/i);
  });

  it("revoca selectivamente invitaciones pendientes al degradar al emisor (#307)", async () => {
    const agencyId = await createSeededAgency("Agencia Degradación Emisor");
    const tokAdmin = "tok-demote-admin-role";
    const tokEditor = "tok-demote-editor-role";

    const invAdmin = await wsOf(U_OWNER_1).createInvitationWithTokenHash({
      workspaceId: agencyId,
      email: "invitee1@hubly.mx",
      role: "admin",
      tokenHash: await sha256Hex(tokAdmin),
    });
    const invEditor = await wsOf(U_OWNER_1).createInvitationWithTokenHash({
      workspaceId: agencyId,
      email: "invitee2@hubly.mx",
      role: "editor",
      tokenHash: await sha256Hex(tokEditor),
    });

    // Owner 1 pasa a admin: su invitación de rol 'admin' se revoca, la de 'editor' sigue válida.
    await wsOf(U_OWNER_2).updateMemberRole(agencyId, U_OWNER_1, "admin");

    const afterAdminDemote = await testEnv.DB
      .prepare("SELECT id, revoked_at FROM workspace_invitations WHERE id IN (?, ?)")
      .bind(invAdmin.id, invEditor.id)
      .all<{ id: string; revoked_at: string | null }>();
    const map1 = new Map(afterAdminDemote.results.map((r) => [r.id, r.revoked_at]));
    expect(map1.get(invAdmin.id)).not.toBeNull();
    expect(map1.get(invEditor.id)).toBeNull();
    await expect(wsOf(U_INVITEE_1, "invitee1@hubly.mx").acceptInvitation(tokAdmin)).rejects.toThrow(/inválida|vencida/i);

    // Owner 1 pasa a editor: ahora también se revoca su invitación pendiente de 'editor'.
    await wsOf(U_OWNER_2).updateMemberRole(agencyId, U_OWNER_1, "editor");
    const afterEditorDemote = await testEnv.DB
      .prepare("SELECT revoked_at FROM workspace_invitations WHERE id = ?")
      .bind(invEditor.id)
      .first<{ revoked_at: string | null }>();
    expect(afterEditorDemote?.revoked_at).not.toBeNull();
    await expect(wsOf(U_INVITEE_2, "invitee2@hubly.mx").acceptInvitation(tokEditor)).rejects.toThrow(/inválida|vencida/i);
  });

  it("defensa en profundidad: acceptInvitation rechaza si el emisor perdió autoridad directo en BD (#307)", async () => {
    const agencyId = await createSeededAgency("Agencia Defensa Aceptación");
    const rawToken = "tok-direct-demote-sql";
    await wsOf(U_ADMIN).createInvitationWithTokenHash({
      workspaceId: agencyId,
      email: "invitee3@hubly.mx",
      role: "viewer",
      tokenHash: await sha256Hex(rawToken),
    });

    // Simula cambio directo en BD sin pasar por updateMemberRole.
    await testEnv.DB
      .prepare("UPDATE workspace_members SET role = 'viewer' WHERE workspace_id = ? AND user_id = ?")
      .bind(agencyId, U_ADMIN)
      .run();

    await expect(wsOf(U_INVITEE_3, "invitee3@hubly.mx").acceptInvitation(rawToken)).rejects.toThrow(/inválida|vencida/i);
  });

  it("NV-6: un admin puede reinvitar como editor/viewer un correo cuya invitación admin previa venció, sin poder revocar una activa", async () => {
    const agencyId = await createSeededAgency("Agencia NV6");
    const expiredAdminTok = "tok-nv6-expired-admin";
    const activeAdminTok = "tok-nv6-active-admin";
    const newEditorTok = "tok-nv6-new-editor";

    // 1. Invitación admin vencida para invitee1@hubly.mx
    const expiredInv = await wsOf(U_OWNER_1).createInvitationWithTokenHash({
      workspaceId: agencyId,
      email: "invitee1@hubly.mx",
      role: "admin",
      tokenHash: await sha256Hex(expiredAdminTok),
      expiresAt: "2020-01-01T00:00:00.000Z",
    });

    // El admin puede reinvitar el mismo correo como editor (limpia la vencida sin chocar con el índice único).
    const replacement = await wsOf(U_ADMIN).createInvitationWithTokenHash({
      workspaceId: agencyId,
      email: "invitee1@hubly.mx",
      role: "editor",
      tokenHash: await sha256Hex(newEditorTok),
    });
    expect(replacement.role).toBe("editor");

    const oldRow = await testEnv.DB
      .prepare("SELECT revoked_at FROM workspace_invitations WHERE id = ?")
      .bind(expiredInv.id)
      .first<{ revoked_at: string | null }>();
    expect(oldRow?.revoked_at).not.toBeNull();
    expect(await wsOf(U_INVITEE_1, "invitee1@hubly.mx").acceptInvitation(newEditorTok)).toBe(agencyId);

    // 2. Invitación admin ACTIVA sigue protegida: un admin no puede revocarla ni emitir rol admin.
    const activeAdminInv = await wsOf(U_OWNER_1).createInvitationWithTokenHash({
      workspaceId: agencyId,
      email: "invitee2@hubly.mx",
      role: "admin",
      tokenHash: await sha256Hex(activeAdminTok),
    });
    await expect(wsOf(U_ADMIN).revokeInvitation(agencyId, activeAdminInv.id)).rejects.toThrow(TenantAccessError);
    await expect(
      wsOf(U_ADMIN).createInvitationWithTokenHash({
        workspaceId: agencyId,
        email: "invitee2@hubly.mx",
        role: "admin",
        tokenHash: await sha256Hex("tok-nv6-forbidden-admin"),
      }),
    ).rejects.toThrow(TenantAccessError);
  });

  it("un intento rechazado de remover o degradar al último owner no revoca sus invitaciones pendientes", async () => {
    const soloAgencyId = await wsOf(U_OWNER_1, "owner1@hubly.mx").createAgencyWorkspace("Agencia Único Owner");
    const tok = "tok-solo-owner-survives";
    const inv = await wsOf(U_OWNER_1).createInvitationWithTokenHash({
      workspaceId: soloAgencyId,
      email: "invitee1@hubly.mx",
      role: "editor",
      tokenHash: await sha256Hex(tok),
    });

    await expect(wsOf(U_OWNER_1).updateMemberRole(soloAgencyId, U_OWNER_1, "admin")).rejects.toThrow(/propietario/i);
    await expect(wsOf(U_OWNER_1).removeMember(soloAgencyId, U_OWNER_1)).rejects.toThrow(/propietario/i);

    const row = await testEnv.DB
      .prepare("SELECT revoked_at FROM workspace_invitations WHERE id = ?")
      .bind(inv.id)
      .first<{ revoked_at: string | null }>();
    expect(row?.revoked_at).toBeNull();
    expect(await wsOf(U_INVITEE_1, "invitee1@hubly.mx").acceptInvitation(tok)).toBe(soloAgencyId);
  });
});
