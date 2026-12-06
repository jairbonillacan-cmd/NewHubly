import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { ChatAccessError, ChatRequestError, createChatService } from "@hubly/application";
import {
  D1ChatAttachmentRepository,
  D1ChatRepository,
  D1UserPresenceRepository,
  D1WorkspaceRepository,
  TenantDb,
} from "../src/index";

type TestEnv = { DB: D1Database; TEST_MIGRATIONS: D1Migration[] };
const testEnv = env as unknown as TestEnv;

const U_OWNER = "20000000-0000-4000-8000-000000000001";
const U_ADMIN = "20000000-0000-4000-8000-000000000002";
const U_EDITOR = "20000000-0000-4000-8000-000000000003";
const U_PEER = "20000000-0000-4000-8000-000000000004";
const U_VIEWER = "20000000-0000-4000-8000-000000000005";
const U_OUTSIDER = "20000000-0000-4000-8000-000000000006";

const tenantOf = (userId: string) => new TenantDb(testEnv.DB, { userId, emailVerified: true });
const chatOf = (userId: string, wsId: string) => new D1ChatRepository(tenantOf(userId), wsId);
const attOf = (userId: string, wsId: string) => new D1ChatAttachmentRepository(tenantOf(userId), wsId);

async function createSeededAgency(name: string): Promise<string> {
  const wsId = await new D1WorkspaceRepository(tenantOf(U_OWNER)).createAgencyWorkspace(name);
  const ts = new Date().toISOString();
  await testEnv.DB.batch([
    testEnv.DB.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'admin', ?)").bind(wsId, U_ADMIN, ts),
    testEnv.DB.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'editor', ?)").bind(wsId, U_EDITOR, ts),
    testEnv.DB.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'editor', ?)").bind(wsId, U_PEER, ts),
    testEnv.DB.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'viewer', ?)").bind(wsId, U_VIEWER, ts),
  ]);
  return wsId;
}

/**
 * Las cuotas de reacciones y menciones cuentan en cubetas fijas de minuto (`Math.floor(Date.now() / 60_000)`). Una
 * ráfaga de 60 operaciones puede cruzar el cambio de minuto en un CI lento y reiniciar el contador. El reloj se fija en
 * el inicio del minuto siguiente: ninguna operación anterior de la prueba pudo caer en esa cubeta, así que la ráfaga
 * cuenta desde cero y llena la cuota completa sin depender de lo que pasó antes (revisión de Codex en #370).
 */
async function withFrozenClock(run: () => Promise<void>): Promise<void> {
  const frozen = (Math.floor(Date.now() / 60_000) + 1) * 60_000;
  const spy = vi.spyOn(Date, "now").mockReturnValue(frozen);
  try {
    await run();
  } finally {
    spy.mockRestore();
  }
}

describe("Repositorios D1 de Chat y Adjuntos: aislamiento, roles y paridad (ADR 0015, #324)", () => {
  let agencyA: string;
  let agencyB: string;
  let personalWs: string;

  beforeAll(async () => {
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
    const users = [
      [U_OWNER, "Owner", "chat-owner@hubly.mx", "  Sofía   Owner  ", 1],
      [U_ADMIN, "Admin", "chat-admin@hubly.mx", "Carlos Admin", 0],
      [U_EDITOR, "Editor", "chat-editor@hubly.mx", "  Ana   Pérez  ", 1],
      [U_PEER, "Peer", "chat-peer@hubly.mx", null, 0],
      [U_VIEWER, "Viewer", "chat-viewer@hubly.mx", "   ", 0],
      [U_OUTSIDER, "Outsider", "chat-outsider@hubly.mx", "Externo", 0],
    ] as const;
    await testEnv.DB.batch(
      users.map(([id, name, email, displayName, hasAvatar]) =>
        testEnv.DB
          .prepare("INSERT INTO user (id, name, email, email_verified, display_name, has_avatar) VALUES (?, ?, ?, 1, ?, ?)")
          .bind(id, name, email, displayName, hasAvatar),
      ),
    );
    agencyA = await createSeededAgency("Agencia Chat A");
    agencyB = await new D1WorkspaceRepository(tenantOf(U_OUTSIDER)).createAgencyWorkspace("Agencia Chat B");
    personalWs = await new D1WorkspaceRepository(tenantOf(U_OWNER)).ensurePersonalWorkspace("Personal Owner");
  });

  it("aísla agencias, rechaza espacios personales y resiste subclase forjada de TenantDb", async () => {
    const generalA = await chatOf(U_VIEWER, agencyA).ensureGeneral();
    const sent = (
      await chatOf(U_EDITOR, agencyA).command({
        kind: "send",
        workspaceId: agencyA,
        conversationId: generalA,
        retryKey: crypto.randomUUID(),
        body: "Secreto de Agencia A",
      })
    ).message!;

    // Externo (dueño de Agencia B) no puede leer ni mutar nada de Agencia A
    const outsiderA = chatOf(U_OUTSIDER, agencyA);
    await expect(outsiderA.conversations()).rejects.toBeInstanceOf(ChatAccessError);
    await expect(outsiderA.conversation(generalA)).rejects.toBeInstanceOf(ChatAccessError);
    await expect(outsiderA.history(generalA)).rejects.toBeInstanceOf(ChatAccessError);
    await expect(outsiderA.sync(generalA, 0)).rejects.toBeInstanceOf(ChatAccessError);
    await expect(outsiderA.ensureGeneral()).rejects.toBeInstanceOf(ChatAccessError);
    await expect(outsiderA.directory()).rejects.toBeInstanceOf(ChatAccessError);
    await expect(outsiderA.agencyExportMessages()).rejects.toBeInstanceOf(ChatAccessError);
    await expect(
      outsiderA.command({ kind: "send", workspaceId: agencyA, conversationId: generalA, retryKey: crypto.randomUUID(), body: "Intruso" }),
    ).rejects.toBeInstanceOf(ChatAccessError);
    await expect(attOf(U_OUTSIDER, agencyA).listMessageAttachments(generalA, sent.id)).rejects.toBeInstanceOf(ChatAccessError);

    // Espacio personal queda completamente excluido del chat y sus adjuntos
    const personalChat = chatOf(U_OWNER, personalWs);
    await expect(personalChat.ensureGeneral()).rejects.toBeInstanceOf(ChatAccessError);
    await expect(personalChat.conversations()).rejects.toBeInstanceOf(ChatAccessError);
    await expect(attOf(U_OWNER, personalWs).listConversationAttachments(generalA)).rejects.toBeInstanceOf(ChatAccessError);

    // Cruce de workspaceId en command() contra un repositorio de otra agencia
    await expect(
      chatOf(U_OUTSIDER, agencyB).command({
        kind: "send",
        workspaceId: agencyA,
        conversationId: generalA,
        retryKey: crypto.randomUUID(),
        body: "Cruce",
      }),
    ).rejects.toBeInstanceOf(ChatAccessError);

    // Subclase maliciosa de TenantDb no puede suplantar membresía ni rol
    class ForgedTenantDb extends TenantDb {
      override get userId() {
        return U_OWNER;
      }
      override async resolveScope(workspaceId: string) {
        return { userId: U_OWNER, workspaceId, role: "owner" as const, workspaceKind: "agency" as const };
      }
    }
    const forgedRepo = new D1ChatRepository(new ForgedTenantDb(testEnv.DB, { userId: U_OUTSIDER }), agencyA);
    await expect(forgedRepo.conversations()).rejects.toBeInstanceOf(ChatAccessError);
    await expect(forgedRepo.agencyExportMessages()).rejects.toBeInstanceOf(ChatAccessError);
  });

  it("impone privacidad estricta en DMs (incluso frente al owner), degradación a viewer y salida de miembro", async () => {
    const ws = await createSeededAgency("Agencia DMs");
    const general = await chatOf(U_OWNER, ws).ensureGeneral();
    await chatOf(U_EDITOR, ws).command({
      kind: "send",
      workspaceId: ws,
      conversationId: general,
      retryKey: crypto.randomUUID(),
      body: "Mensaje en general",
    });

    // Apertura concurrente idempotente desde ambos extremos y rechazos inválidos
    const [dm1, dm2] = await Promise.all([
      chatOf(U_EDITOR, ws).command({ kind: "openDirect", workspaceId: ws, recipientId: U_PEER }),
      chatOf(U_PEER, ws).command({ kind: "openDirect", workspaceId: ws, recipientId: U_EDITOR }),
    ]);
    expect(dm1.conversationId).toBe(dm2.conversationId);
    const dmId = dm1.conversationId;

    const selfDmErr = await chatOf(U_EDITOR, ws)
      .command({ kind: "openDirect", workspaceId: ws, recipientId: U_EDITOR })
      .catch((e: unknown) => e);
    expect(selfDmErr).toBeInstanceOf(ChatRequestError);
    expect(selfDmErr).toMatchObject({ reason: "invalid" });
    await expect(chatOf(U_EDITOR, ws).command({ kind: "openDirect", workspaceId: ws, recipientId: U_VIEWER })).rejects.toBeInstanceOf(ChatAccessError);
    await expect(chatOf(U_EDITOR, ws).command({ kind: "openDirect", workspaceId: ws, recipientId: U_OUTSIDER })).rejects.toBeInstanceOf(ChatAccessError);
    await expect(chatOf(U_VIEWER, ws).command({ kind: "openDirect", workspaceId: ws, recipientId: U_EDITOR })).rejects.toBeInstanceOf(ChatAccessError);

    // Mención a alguien fuera del DM (como el owner) rechazada
    await expect(
      chatOf(U_EDITOR, ws).command({
        kind: "send",
        workspaceId: ws,
        conversationId: dmId,
        retryKey: crypto.randomUUID(),
        body: "Mención ilegal @owner",
        mentionedUserIds: [U_OWNER],
      }),
    ).rejects.toMatchObject({ reason: "invalid" });

    const dmMsg = (
      await chatOf(U_EDITOR, ws).command({
        kind: "send",
        workspaceId: ws,
        conversationId: dmId,
        retryKey: crypto.randomUUID(),
        body: "Confidencial entre editores",
        mentionedUserIds: [U_PEER],
      })
    ).message!;
    await chatOf(U_EDITOR, ws).command({ kind: "typing", workspaceId: ws, conversationId: dmId });

    // Owner, admin y viewer NO ven ni acceden al DM ajeno
    for (const nonParticipant of [U_OWNER, U_ADMIN, U_VIEWER]) {
      const repo = chatOf(nonParticipant, ws);
      expect((await repo.conversations()).some((c) => c.id === dmId)).toBe(false);
      expect(await repo.conversation(dmId)).toBeNull();
      expect(await repo.history(dmId)).toBeNull();
      const sync = await repo.sync(dmId, 0);
      expect(sync.conversationAvailable).toBe(false);
      expect(sync.changes).toEqual([]);
      expect(sync.typingUserIds).toEqual([]);
      expect((sync.unreadMentions ?? []).some((m) => m.conversationId === dmId)).toBe(false);
      await expect(
        repo.command({ kind: "send", workspaceId: ws, conversationId: dmId, retryKey: crypto.randomUUID(), body: "Espía" }),
      ).rejects.toBeInstanceOf(ChatAccessError);
      await expect(
        repo.command({ kind: "toggleReaction", workspaceId: ws, conversationId: dmId, messageId: dmMsg.id, emoji: "👍" }),
      ).rejects.toBeInstanceOf(ChatAccessError);
      await expect(repo.command({ kind: "typing", workspaceId: ws, conversationId: dmId })).rejects.toBeInstanceOf(ChatAccessError);
      await expect(repo.command({ kind: "read", workspaceId: ws, conversationId: dmId, through: 1 })).rejects.toBeInstanceOf(ChatAccessError);
      await expect(repo.command({ kind: "markMentionsRead", workspaceId: ws, conversationId: dmId })).rejects.toBeInstanceOf(ChatAccessError);
    }

    // Exportación del owner: incluye canales y su propio DM, pero NUNCA el DM entre terceros
    const ownerDm = (await chatOf(U_OWNER, ws).command({ kind: "openDirect", workspaceId: ws, recipientId: U_ADMIN })).conversationId;
    await chatOf(U_ADMIN, ws).command({
      kind: "send",
      workspaceId: ws,
      conversationId: ownerDm,
      retryKey: crypto.randomUUID(),
      body: "Directo del owner",
    });
    const exported = await chatOf(U_OWNER, ws).agencyExportMessages();
    expect(exported.map((m) => m.body)).toEqual(["Mensaje en general", "Directo del owner"]);
    expect(exported.some((m) => m.conversationId === dmId)).toBe(false);
    // Admin, editor y viewer no pueden exportar
    for (const nonOwner of [U_ADMIN, U_EDITOR, U_VIEWER]) {
      await expect(chatOf(nonOwner, ws).agencyExportMessages()).rejects.toBeInstanceOf(ChatAccessError);
    }

    // Degradar peer a viewer: peer pierde acceso al DM; editor conserva historial en solo lectura (writable: false)
    expect(await chatOf(U_EDITOR, ws).canContact(U_PEER)).toBe(true);
    expect(await chatOf(U_EDITOR, ws).canContact(U_VIEWER)).toBe(false);
    expect(await chatOf(U_EDITOR, ws).ownsMessage(dmId, dmMsg.id)).toBe(true);
    expect(await chatOf(U_PEER, ws).ownsMessage(dmId, dmMsg.id)).toBe(false);

    await new D1WorkspaceRepository(tenantOf(U_OWNER)).updateMemberRole(ws, U_PEER, "viewer");
    expect(await chatOf(U_EDITOR, ws).canContact(U_PEER)).toBe(false);
    expect(await chatOf(U_PEER, ws).conversation(dmId)).toBeNull();
    expect(await chatOf(U_PEER, ws).history(dmId)).toBeNull();
    expect((await chatOf(U_PEER, ws).sync(undefined, 0)).unreadMentions).toEqual([]);
    await expect(chatOf(U_PEER, ws).command({ kind: "read", workspaceId: ws, conversationId: dmId, through: 1 })).rejects.toBeInstanceOf(ChatAccessError);
    await expect(chatOf(U_PEER, ws).command({ kind: "markMentionsRead", workspaceId: ws, conversationId: dmId })).rejects.toBeInstanceOf(ChatAccessError);

    const editorView = await chatOf(U_EDITOR, ws).conversation(dmId);
    expect(editorView).toMatchObject({ id: dmId, kind: "direct", peerId: U_PEER, writable: false });
    expect((await chatOf(U_EDITOR, ws).history(dmId))?.messages.map((m) => m.body)).toEqual(["Confidencial entre editores"]);
    await expect(
      chatOf(U_EDITOR, ws).command({ kind: "send", workspaceId: ws, conversationId: dmId, retryKey: crypto.randomUUID(), body: "Bloqueado" }),
    ).rejects.toBeInstanceOf(ChatAccessError);
    await expect(chatOf(U_EDITOR, ws).command({ kind: "openDirect", workspaceId: ws, recipientId: U_PEER })).rejects.toBeInstanceOf(ChatAccessError);

    // Remover al peer de la agencia: peer queda totalmente bloqueado; editor sigue leyendo su historial en solo lectura
    await new D1WorkspaceRepository(tenantOf(U_OWNER)).removeMember(ws, U_PEER);
    await expect(chatOf(U_PEER, ws).conversations()).rejects.toBeInstanceOf(ChatAccessError);
    expect((await chatOf(U_EDITOR, ws).history(dmId))?.messages.map((m) => m.body)).toEqual(["Confidencial entre editores"]);
  });

  it("gobierna #general, ciclo de canales, roles y permisos con createChatService", async () => {
    const ws = await createSeededAgency("Agencia Canales");
    const [g1, g2] = await Promise.all([chatOf(U_VIEWER, ws).ensureGeneral(), chatOf(U_EDITOR, ws).ensureGeneral()]);
    expect(g1).toBe(g2);

    const ownerSvc = createChatService({ workspaceId: ws, userId: U_OWNER, role: "owner", workspaceKind: "agency", enabled: true }, chatOf(U_OWNER, ws));
    const adminSvc = createChatService({ workspaceId: ws, userId: U_ADMIN, role: "admin", workspaceKind: "agency", enabled: true }, chatOf(U_ADMIN, ws));
    const editorSvc = createChatService({ workspaceId: ws, userId: U_EDITOR, role: "editor", workspaceKind: "agency", enabled: true }, chatOf(U_EDITOR, ws));
    const viewerSvc = createChatService({ workspaceId: ws, userId: U_VIEWER, role: "viewer", workspaceKind: "agency", enabled: true }, chatOf(U_VIEWER, ws));

    // #general no se archiva ni se renombra, ni se crea otro canal llamado 'general'
    await expect(chatOf(U_OWNER, ws).command({ kind: "archiveChannel", workspaceId: ws, conversationId: g1 })).rejects.toBeInstanceOf(ChatAccessError);
    await expect(chatOf(U_OWNER, ws).command({ kind: "renameChannel", workspaceId: ws, conversationId: g1, slug: "otro" })).rejects.toBeInstanceOf(ChatAccessError);
    await expect(chatOf(U_OWNER, ws).command({ kind: "createChannel", workspaceId: ws, slug: "general" })).rejects.toMatchObject({ reason: "invalid" });

    // Editor y viewer no administran canales
    await expect(chatOf(U_EDITOR, ws).command({ kind: "createChannel", workspaceId: ws, slug: "diseno" })).rejects.toBeInstanceOf(ChatAccessError);
    await expect(viewerSvc.command({ kind: "createChannel", workspaceId: ws, slug: "diseno" })).rejects.toBeInstanceOf(ChatAccessError);

    // Admin crea, renombra, detecta conflicto de slug y archiva
    const { conversationId: ch } = await adminSvc.command({ kind: "createChannel", workspaceId: ws, slug: " Campanas " });
    await adminSvc.command({ kind: "renameChannel", workspaceId: ws, conversationId: ch, slug: "produccion" });
    await expect(ownerSvc.command({ kind: "createChannel", workspaceId: ws, slug: "produccion" })).rejects.toMatchObject({ reason: "conflict" });

    const { message } = await editorSvc.command({ kind: "send", workspaceId: ws, conversationId: ch, retryKey: crypto.randomUUID(), body: "Antes de archivar" });
    expect(message?.body).toBe("Antes de archivar");

    await adminSvc.command({ kind: "archiveChannel", workspaceId: ws, conversationId: ch });
    const list = await viewerSvc.list(ws);
    expect(list[0]).toMatchObject({ id: g1, slug: "general", archived: false, writable: false });
    expect(list.find((c) => c.id === ch)).toMatchObject({ slug: "produccion", archived: true, writable: false });

    // Canal archivado conserva historial pero bloquea escrituras y renombre
    expect((await viewerSvc.history(ws, ch)).messages.map((m) => m.body)).toEqual(["Antes de archivar"]);
    await expect(editorSvc.command({ kind: "send", workspaceId: ws, conversationId: ch, retryKey: crypto.randomUUID(), body: "No entra" })).rejects.toBeInstanceOf(ChatAccessError);
    await expect(chatOf(U_OWNER, ws).command({ kind: "renameChannel", workspaceId: ws, conversationId: ch, slug: "nuevo" })).rejects.toBeInstanceOf(ChatAccessError);
    await expect(viewerSvc.command({ kind: "send", workspaceId: ws, conversationId: g1, retryKey: crypto.randomUUID(), body: "Visor" })).rejects.toBeInstanceOf(ChatAccessError);
  });

  it("garantiza idempotencia por retryKey, hilos sin anidación, edición/retiro, lectura monotónica y paginación", async () => {
    const ws = await createSeededAgency("Agencia Mensajes");
    const general = await chatOf(U_OWNER, ws).ensureGeneral();
    const otherChannel = (await chatOf(U_OWNER, ws).command({ kind: "createChannel", workspaceId: ws, slug: "otros" })).conversationId;

    // Idempotencia concurrente con retryKey + orden de servidor
    const key = crypto.randomUUID();
    const [r1, r2, r3] = await Promise.all([
      chatOf(U_EDITOR, ws).command({ kind: "send", workspaceId: ws, conversationId: general, retryKey: key, body: "Raíz del hilo" }),
      chatOf(U_EDITOR, ws).command({ kind: "send", workspaceId: ws, conversationId: general, retryKey: key, body: "Raíz del hilo" }),
      chatOf(U_PEER, ws).command({ kind: "send", workspaceId: ws, conversationId: general, retryKey: crypto.randomUUID(), body: "Otro mensaje" }),
    ]);
    expect(r1.message!.id).toBe(r2.message!.id);
    expect(r3.message!.id).not.toBe(r1.message!.id);
    const root = r1.message!;

    // Hilos y citas: prohíbe cruce de conversación y subhilos
    const otherMsg = (
      await chatOf(U_EDITOR, ws).command({ kind: "send", workspaceId: ws, conversationId: otherChannel, retryKey: crypto.randomUUID(), body: "Externo" })
    ).message!;
    await expect(
      chatOf(U_PEER, ws).command({ kind: "send", workspaceId: ws, conversationId: general, retryKey: crypto.randomUUID(), body: "Cita ajena", replyToId: otherMsg.id }),
    ).rejects.toMatchObject({ reason: "invalid" });
    await expect(
      chatOf(U_PEER, ws).command({ kind: "send", workspaceId: ws, conversationId: general, retryKey: crypto.randomUUID(), body: "Hilo ajeno", threadRootId: otherMsg.id }),
    ).rejects.toMatchObject({ reason: "invalid" });

    const reply1 = (
      await chatOf(U_PEER, ws).command({
        kind: "send",
        workspaceId: ws,
        conversationId: general,
        retryKey: crypto.randomUUID(),
        body: "Respuesta 1",
        replyToId: root.id,
        threadRootId: root.id,
      })
    ).message!;
    const reply2 = (
      await chatOf(U_EDITOR, ws).command({
        kind: "send",
        workspaceId: ws,
        conversationId: general,
        retryKey: crypto.randomUUID(),
        body: "Respuesta 2",
        replyToId: reply1.id,
        threadRootId: root.id,
      })
    ).message!;
    // Subhilo anidado prohibido
    await expect(
      chatOf(U_EDITOR, ws).command({ kind: "send", workspaceId: ws, conversationId: general, retryKey: crypto.randomUUID(), body: "Subhilo", threadRootId: reply1.id }),
    ).rejects.toMatchObject({ reason: "invalid" });

    const mainHistory = await chatOf(U_VIEWER, ws).history(general);
    expect(mainHistory!.messages.some((m) => m.id === reply1.id)).toBe(false);
    expect(mainHistory!.messages.find((m) => m.id === root.id)).toMatchObject({ threadReplyCount: 2 });
    expect(mainHistory!.messages.find((m) => m.id === root.id)?.threadLastReplyAt).toEqual(expect.any(String));
    const threadHistory = await chatOf(U_VIEWER, ws).history(general, undefined, root.id);
    expect(threadHistory!.messages.map((m) => m.id)).toEqual([reply1.id, reply2.id]);

    // Lectura monotónica: leer hasta el último mensaje principal deja unread=false aunque haya respuestas de hilo con número mayor
    const maxMainNumber = Math.max(root.number, r3.message!.number);
    expect((await chatOf(U_VIEWER, ws).conversation(general))?.unread).toBe(true);
    expect(await chatOf(U_VIEWER, ws).command({ kind: "read", workspaceId: ws, conversationId: general, through: maxMainNumber })).toEqual({
      conversationId: general,
      through: maxMainNumber,
    });
    expect(await chatOf(U_VIEWER, ws).command({ kind: "read", workspaceId: ws, conversationId: general, through: 1 })).toEqual({
      conversationId: general,
      through: maxMainNumber,
    });
    expect((await chatOf(U_VIEWER, ws).conversation(general))?.unread).toBe(false);
    await expect(chatOf(U_VIEWER, ws).command({ kind: "read", workspaceId: ws, conversationId: general, through: 9999 })).rejects.toMatchObject({
      reason: "invalid",
    });

    // Edición: solo autor, cooldown de 2s; retiro inmediato actualiza threadReplyCount y limpia reacciones/menciones
    await expect(chatOf(U_PEER, ws).command({ kind: "edit", workspaceId: ws, conversationId: general, messageId: root.id, body: "Ajeno" })).rejects.toBeInstanceOf(
      ChatAccessError,
    );
    await chatOf(U_EDITOR, ws).command({ kind: "edit", workspaceId: ws, conversationId: general, messageId: root.id, body: "Raíz editada" });
    await expect(
      chatOf(U_EDITOR, ws).command({ kind: "edit", workspaceId: ws, conversationId: general, messageId: root.id, body: "Ráfaga" }),
    ).rejects.toMatchObject({ reason: "rate-limit" });
    // Pasado el cooldown de 2 segundos sí admite nueva edición
    await testEnv.DB
      .prepare("UPDATE chat_messages SET edited_at = '2020-01-01T00:00:00.000Z' WHERE workspace_id = ? AND conversation_id = ? AND id = ?")
      .bind(ws, general, root.id)
      .run();
    await chatOf(U_EDITOR, ws).command({ kind: "edit", workspaceId: ws, conversationId: general, messageId: root.id, body: "Raíz editada v2" });

    // Retirar ambas respuestas de hilo actualiza threadReplyCount → 1 → 0 y threadLastReplyAt → null
    await chatOf(U_EDITOR, ws).command({ kind: "remove", workspaceId: ws, conversationId: general, messageId: reply2.id });
    expect((await chatOf(U_VIEWER, ws).history(general))!.messages.find((m) => m.id === root.id)).toMatchObject({ threadReplyCount: 1 });
    await chatOf(U_PEER, ws).command({ kind: "remove", workspaceId: ws, conversationId: general, messageId: reply1.id });
    expect((await chatOf(U_VIEWER, ws).history(general))!.messages.find((m) => m.id === root.id)).toMatchObject({
      threadReplyCount: 0,
      threadLastReplyAt: null,
    });

    // Retirar la raíz funciona de inmediato tras editarla y bloquea ediciones posteriores y citas/hilos
    await chatOf(U_EDITOR, ws).command({ kind: "remove", workspaceId: ws, conversationId: general, messageId: root.id });
    await expect(chatOf(U_EDITOR, ws).command({ kind: "edit", workspaceId: ws, conversationId: general, messageId: root.id, body: "Restaurar" })).rejects.toBeInstanceOf(
      ChatAccessError,
    );
    await expect(
      chatOf(U_PEER, ws).command({ kind: "send", workspaceId: ws, conversationId: general, retryKey: crypto.randomUUID(), body: "Hilo borrado", threadRootId: root.id }),
    ).rejects.toMatchObject({ reason: "invalid" });

    // Paginación de 50 mensajes en history() y sync()
    const pagedChannel = (await chatOf(U_OWNER, ws).command({ kind: "createChannel", workspaceId: ws, slug: "historial" })).conversationId;
    const baseTs = new Date(Date.now() - 120_000).toISOString();
    const seedStmts = [
      testEnv.DB.prepare("UPDATE chat_conversations SET last_message_number = 54, last_change_number = 54 WHERE workspace_id = ? AND id = ?").bind(ws, pagedChannel),
      ...Array.from({ length: 54 }, (_, i) =>
        testEnv.DB
          .prepare(
            "INSERT INTO chat_messages (workspace_id, conversation_id, id, author_id, retry_key, message_number, change_number, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
          )
          .bind(ws, pagedChannel, crypto.randomUUID(), U_EDITOR, crypto.randomUUID(), i + 1, i + 1, `Mensaje ${i + 1}`, baseTs),
      ),
    ];
    await testEnv.DB.batch(seedStmts);

    const newest = await chatOf(U_VIEWER, ws).history(pagedChannel);
    expect(newest!.messages.map((m) => m.number)).toEqual(Array.from({ length: 50 }, (_, i) => i + 5));
    expect(newest!.before).toBe(5);
    expect((await chatOf(U_VIEWER, ws).history(pagedChannel, newest!.before!))!.messages.map((m) => m.number)).toEqual([1, 2, 3, 4]);

    const firstSync = await chatOf(U_VIEWER, ws).sync(pagedChannel, 0);
    expect(firstSync.changes).toHaveLength(50);
    expect(firstSync.hasMore).toBe(true);
    expect((await chatOf(U_VIEWER, ws).sync(pagedChannel, firstSync.after)).changes.map((m) => m.number)).toEqual([51, 52, 53, 54]);
  });

  it("aplica cuotas de envío (30/min), reacciones (60/min + emoji estricto), menciones (60/min), typing (3s/6s) y directorio", async () => {
    const ws = await createSeededAgency("Agencia Social");
    const general = await chatOf(U_OWNER, ws).ensureGeneral();
    const dm = (await chatOf(U_EDITOR, ws).command({ kind: "openDirect", workspaceId: ws, recipientId: U_PEER })).conversationId;

    // Cuota de 30 mensajes por minuto en toda la agencia; reintento con retryKey sigue pasando
    const firstKey = crypto.randomUUID();
    const first = (
      await chatOf(U_EDITOR, ws).command({ kind: "send", workspaceId: ws, conversationId: general, retryKey: firstKey, body: "Primero" })
    ).message!;
    for (let i = 0; i < 29; i += 1) {
      await chatOf(U_EDITOR, ws).command({ kind: "send", workspaceId: ws, conversationId: dm, retryKey: crypto.randomUUID(), body: `Msg ${i}` });
    }
    await expect(
      chatOf(U_EDITOR, ws).command({ kind: "send", workspaceId: ws, conversationId: general, retryKey: crypto.randomUUID(), body: "Excede cuota" }),
    ).rejects.toMatchObject({ reason: "rate-limit" });
    expect(
      (await chatOf(U_EDITOR, ws).command({ kind: "send", workspaceId: ws, conversationId: general, retryKey: firstKey, body: "Primero" })).message!.id,
    ).toBe(first.id);
    // Otro usuario tiene su propia cuota independiente; mención a un externo en canal es rechazada
    await expect(
      chatOf(U_PEER, ws).command({
        kind: "send",
        workspaceId: ws,
        conversationId: general,
        retryKey: crypto.randomUUID(),
        body: "Hola @externo",
        mentionedUserIds: [U_OUTSIDER],
      }),
    ).rejects.toMatchObject({ reason: "invalid" });
    const m1 = (
      await chatOf(U_PEER, ws).command({
        kind: "send",
        workspaceId: ws,
        conversationId: general,
        retryKey: crypto.randomUUID(),
        body: "Hola @visor y @editor",
        mentionedUserIds: [U_VIEWER, U_EDITOR, U_VIEWER],
      })
    ).message!;
    const m2 = (
      await chatOf(U_PEER, ws).command({
        kind: "send",
        workspaceId: ws,
        conversationId: general,
        retryKey: crypto.randomUUID(),
        body: "Segunda mención",
        mentionedUserIds: [U_VIEWER],
      })
    ).message!;

    // Reacciones válidas (incluyendo tonos, banderas, ZWJ <= 16 bytes) y rechazo de inválidos
    const cursorBeforeReact = (await chatOf(U_VIEWER, ws).conversation(general))!.changeCursor;
    for (const emoji of ["👍", "👍🏽", "❤️", "👩‍💻", "🇲🇽", "‼️"]) {
      expect(await chatOf(U_PEER, ws).command({ kind: "toggleReaction", workspaceId: ws, conversationId: general, messageId: m1.id, emoji })).toEqual({
        conversationId: general,
        added: true,
      });
    }
    expect(await chatOf(U_EDITOR, ws).command({ kind: "toggleReaction", workspaceId: ws, conversationId: general, messageId: m1.id, emoji: "👍" })).toEqual({
      conversationId: general,
      added: true,
    });
    expect(await chatOf(U_PEER, ws).command({ kind: "toggleReaction", workspaceId: ws, conversationId: general, messageId: m1.id, emoji: "❤️" })).toEqual({
      conversationId: general,
      added: false,
    });
    const reactedSync = await chatOf(U_VIEWER, ws).sync(general, cursorBeforeReact);
    const updatedM1 = reactedSync.changes.find((c) => c.id === m1.id);
    expect(updatedM1?.reactions?.find((r) => r.emoji === "👍")).toEqual({ emoji: "👍", count: 2, userIds: [U_PEER, U_EDITOR] });
    expect(updatedM1?.reactions?.some((r) => r.emoji === "❤️")).toBe(false);

    for (const bad of ["", "abc", "👍👍", "中文", "中", "<script>", "👨‍👩‍👧‍👦"]) {
      await expect(
        chatOf(U_PEER, ws).command({ kind: "toggleReaction", workspaceId: ws, conversationId: general, messageId: m1.id, emoji: bad }),
      ).rejects.toMatchObject({ reason: "invalid" });
    }
    await expect(
      chatOf(U_VIEWER, ws).command({ kind: "toggleReaction", workspaceId: ws, conversationId: general, messageId: m1.id, emoji: "👍" }),
    ).rejects.toBeInstanceOf(ChatAccessError);

    // Cuota de 60 reacciones/minuto
    await withFrozenClock(async () => {
      for (let i = 0; i < 60; i += 1) {
        await chatOf(U_EDITOR, ws).command({ kind: "toggleReaction", workspaceId: ws, conversationId: general, messageId: m1.id, emoji: "🔥" });
      }
      await expect(
        chatOf(U_EDITOR, ws).command({ kind: "toggleReaction", workspaceId: ws, conversationId: general, messageId: m1.id, emoji: "🔥" }),
      ).rejects.toMatchObject({ reason: "rate-limit" });
    });

    // Menciones + markMentionsRead + cuota de 60/minuto (viewer puede marcar sus menciones)
    expect((await chatOf(U_VIEWER, ws).sync(undefined, 0)).unreadMentions).toHaveLength(2);
    expect(await chatOf(U_VIEWER, ws).command({ kind: "markMentionsRead", workspaceId: ws, conversationId: general, upToNumber: m1.number })).toEqual({
      conversationId: general,
      cleared: 1,
    });
    // Retirar m2 limpia sus menciones automáticamente
    await chatOf(U_PEER, ws).command({ kind: "remove", workspaceId: ws, conversationId: general, messageId: m2.id });
    expect((await chatOf(U_VIEWER, ws).sync(undefined, 0)).unreadMentions).toEqual([]);
    await withFrozenClock(async () => {
      for (let i = 0; i < 60; i += 1) {
        await chatOf(U_VIEWER, ws).command({ kind: "markMentionsRead", workspaceId: ws, conversationId: general });
      }
      await expect(chatOf(U_VIEWER, ws).command({ kind: "markMentionsRead", workspaceId: ws, conversationId: general })).rejects.toMatchObject({
        reason: "rate-limit",
      });
    });

    // Typing: TTL 6s, cooldown 3s, visible solo para otros miembros y expira limpiamente
    const typingRes = await chatOf(U_PEER, ws).command({ kind: "typing", workspaceId: ws, conversationId: general });
    expect(typingRes.expiresAt).toEqual(expect.any(String));
    await expect(chatOf(U_PEER, ws).command({ kind: "typing", workspaceId: ws, conversationId: general })).rejects.toMatchObject({ reason: "rate-limit" });
    expect((await chatOf(U_VIEWER, ws).sync(general, 0)).typingUserIds).toEqual([U_PEER]);
    expect((await chatOf(U_PEER, ws).sync(general, 0)).typingUserIds).toEqual([]);
    // Simular expiración del registro typing
    await testEnv.DB
      .prepare("UPDATE chat_typing SET expires_at = '2020-01-01T00:00:00.000Z', updated_at = '2019-12-31T23:59:50.000Z' WHERE workspace_id = ? AND conversation_id = ? AND user_id = ?")
      .bind(ws, general, U_PEER)
      .run();
    expect((await chatOf(U_VIEWER, ws).sync(general, 0)).typingUserIds).toEqual([]);

    // Directorio: display_name normalizado, presencia y hasAvatar
    await new D1UserPresenceRepository(tenantOf(U_EDITOR)).upsert("dnd");
    const dir = await chatOf(U_VIEWER, ws).directory();
    expect(dir.find((p) => p.id === U_EDITOR)).toEqual({ id: U_EDITOR, name: "Ana Pérez", role: "editor", status: "dnd", hasAvatar: true });
    expect(dir.find((p) => p.id === U_OWNER)).toMatchObject({ name: "Sofía Owner", role: "owner", hasAvatar: true });
    expect(dir.find((p) => p.id === U_PEER)).toMatchObject({ name: null, role: "editor", status: null, hasAvatar: false });
    expect(dir.find((p) => p.id === U_VIEWER)).toMatchObject({ name: null, role: "viewer", hasAvatar: false });
  });

  it("gestiona reservas y confirmación de adjuntos (tope 5, cuarentena raíz, expiración, aislamiento en DM y sync)", async () => {
    const ws = await createSeededAgency("Agencia Adjuntos");
    const general = await chatOf(U_OWNER, ws).ensureGeneral();
    const dm = (await chatOf(U_EDITOR, ws).command({ kind: "openDirect", workspaceId: ws, recipientId: U_PEER })).conversationId;
    const chMsg = (
      await chatOf(U_EDITOR, ws).command({ kind: "send", workspaceId: ws, conversationId: general, retryKey: crypto.randomUUID(), body: "Con adjuntos" })
    ).message!;
    const dmMsg = (
      await chatOf(U_EDITOR, ws).command({ kind: "send", workspaceId: ws, conversationId: dm, retryKey: crypto.randomUUID(), body: "DM con PDF" })
    ).message!;

    const editorAtt = attOf(U_EDITOR, ws);
    const ownerAtt = attOf(U_OWNER, ws);
    const viewerAtt = attOf(U_VIEWER, ws);
    const peerAtt = attOf(U_PEER, ws);

    // Solo el autor puede reservar adjuntos; otros (incluso owner) y viewers son rechazados
    await expect(
      ownerAtt.reserveAttachment({ conversationId: general, messageId: chMsg.id, fileName: "ajeno.png", mimeType: "image/png", byteSize: 512 }),
    ).rejects.toBeInstanceOf(ChatAccessError);
    await expect(
      viewerAtt.reserveAttachment({ conversationId: general, messageId: chMsg.id, fileName: "visor.png", mimeType: "image/png", byteSize: 512 }),
    ).rejects.toBeInstanceOf(ChatAccessError);
    // Metadatos inválidos (>10 MB) rechazados
    await expect(
      editorAtt.reserveAttachment({ conversationId: general, messageId: chMsg.id, fileName: "enorme.pdf", mimeType: "application/pdf", byteSize: 10_485_761 }),
    ).rejects.toMatchObject({ reason: "invalid" });

    // 5 reservas permitidas con prefijo raíz `quarantine/{ws}/{conv}/{id}` y TTL 10 min; la 6ª falla
    const reservations = [];
    for (let i = 0; i < 5; i += 1) {
      const res = await editorAtt.reserveAttachment({
        conversationId: general,
        messageId: chMsg.id,
        fileName: `foto-${i}.png`,
        mimeType: "image/png",
        byteSize: 2048,
      });
      expect(res.quarantinePath).toBe(`quarantine/${ws}/${general}/${res.id}`);
      expect(res.finalPath).toBe(`${ws}/${general}/${res.id}`);
      const ttlMs = new Date(res.expiresAt).getTime() - Date.now();
      expect(ttlMs).toBeGreaterThan(9 * 60_000);
      expect(ttlMs).toBeLessThanOrEqual(10 * 60_000 + 2_000);
      reservations.push(res);
    }
    await expect(
      editorAtt.reserveAttachment({ conversationId: general, messageId: chMsg.id, fileName: "sexta.png", mimeType: "image/png", byteSize: 100 }),
    ).rejects.toMatchObject({ reason: "invalid" });

    // findActiveReservation solo visible para su autor
    expect((await editorAtt.findActiveReservation(general, chMsg.id, reservations[0]!.id))?.id).toBe(reservations[0]!.id);
    expect(await ownerAtt.findActiveReservation(general, chMsg.id, reservations[0]!.id)).toBeNull();

    // Cancelar una reserva libera cupo; otro usuario no puede borrar reservas ajenas
    expect(await ownerAtt.deleteReservation(general, chMsg.id, reservations[4]!.id)).toBe(false);
    expect(await editorAtt.deleteReservation(general, chMsg.id, reservations[4]!.id)).toBe(true);

    // Expirar la reserva 3: desaparece de findActiveReservation, sale en listExpiredReservationPaths y no se puede confirmar
    await testEnv.DB
      .prepare("UPDATE chat_attachment_reservations SET expires_at = '2020-01-01T00:00:00.000Z' WHERE id = ?")
      .bind(reservations[3]!.id)
      .run();
    expect(await editorAtt.findActiveReservation(general, chMsg.id, reservations[3]!.id)).toBeNull();
    expect((await editorAtt.listExpiredReservationPaths(general, chMsg.id)).sort()).toEqual(
      [reservations[3]!.finalPath, reservations[3]!.quarantinePath].sort(),
    );
    await expect(
      editorAtt.confirmAttachment({
        conversationId: general,
        messageId: chMsg.id,
        reservationId: reservations[3]!.id,
        fileName: "foto-3.png",
        mimeType: "image/png",
        byteSize: 2048,
        width: 100,
        height: 100,
      }),
    ).rejects.toMatchObject({ reason: "invalid" });

    // Confirmar la reserva 0 incrementa change_number y aparece inmediatamente en sync() e history()
    const cursorBefore = (await chatOf(U_VIEWER, ws).conversation(general))!.changeCursor;
    const confirmed = await editorAtt.confirmAttachment({
      conversationId: general,
      messageId: chMsg.id,
      reservationId: reservations[0]!.id,
      fileName: "foto-0.png",
      mimeType: "image/png",
      byteSize: 2048,
      width: 320,
      height: 240,
    });
    expect(confirmed).toMatchObject({
      id: reservations[0]!.id,
      objectPath: `${ws}/${general}/${reservations[0]!.id}`,
      width: 320,
      height: 240,
    });
    // La reserva ya fue consumida y no puede confirmarse dos veces
    expect(await editorAtt.findActiveReservation(general, chMsg.id, reservations[0]!.id)).toBeNull();
    await expect(
      editorAtt.confirmAttachment({
        conversationId: general,
        messageId: chMsg.id,
        reservationId: reservations[0]!.id,
        fileName: "foto-0.png",
        mimeType: "image/png",
        byteSize: 2048,
        width: 320,
        height: 240,
      }),
    ).rejects.toMatchObject({ reason: "invalid" });

    const syncAfter = await chatOf(U_VIEWER, ws).sync(general, cursorBefore);
    expect(syncAfter.changes.find((m) => m.id === chMsg.id)?.attachments).toEqual([
      { id: confirmed.id, fileName: "foto-0.png", mimeType: "image/png", byteSize: 2048, width: 320, height: 240 },
    ]);
    expect((await viewerAtt.listMessageAttachments(general, chMsg.id)).map((a) => a.id)).toEqual([confirmed.id]);
    expect((await viewerAtt.listConversationAttachments(general, [chMsg.id])).map((a) => a.id)).toEqual([confirmed.id]);
    expect((await viewerAtt.findAccessibleAttachment(confirmed.id))?.objectPath).toBe(confirmed.objectPath);
    expect((await viewerAtt.findAccessibleAttachment(confirmed.id, general))?.objectPath).toBe(confirmed.objectPath);
    expect(await viewerAtt.findAccessibleAttachment(confirmed.id, dm)).toBeNull();

    // Adjunto en DM: visible para peer, completamente bloqueado para owner y viewer
    const dmRes = await editorAtt.reserveAttachment({
      conversationId: dm,
      messageId: dmMsg.id,
      fileName: "contrato.pdf",
      mimeType: "application/pdf",
      byteSize: 4096,
    });
    const dmAtt = await editorAtt.confirmAttachment({
      conversationId: dm,
      messageId: dmMsg.id,
      reservationId: dmRes.id,
      fileName: "contrato.pdf",
      mimeType: "application/pdf",
      byteSize: 4096,
      width: null,
      height: null,
    });
    expect((await peerAtt.listMessageAttachments(dm, dmMsg.id)).map((a) => a.id)).toEqual([dmAtt.id]);
    expect((await peerAtt.findAccessibleAttachment(dmAtt.id))?.id).toBe(dmAtt.id);
    await expect(ownerAtt.listMessageAttachments(dm, dmMsg.id)).rejects.toBeInstanceOf(ChatAccessError);
    await expect(ownerAtt.listConversationAttachments(dm)).rejects.toBeInstanceOf(ChatAccessError);
    expect(await ownerAtt.findAccessibleAttachment(dmAtt.id)).toBeNull();
    expect(await viewerAtt.findAccessibleAttachment(dmAtt.id)).toBeNull();

    // listMessagePurgePaths solo para el autor con escritura
    const purgePaths = await editorAtt.listMessagePurgePaths(general, chMsg.id);
    expect(purgePaths.requiredFinalPaths).toEqual([confirmed.objectPath]);
    expect(purgePaths.optionalPaths).toContain(`quarantine/${ws}/${general}/${confirmed.id}`);
    await expect(ownerAtt.listMessagePurgePaths(general, chMsg.id)).rejects.toBeInstanceOf(ChatAccessError);

    // Al retirar chMsg, sus adjuntos y reservas se purgan y dejan de ser accesibles
    await chatOf(U_EDITOR, ws).command({ kind: "remove", workspaceId: ws, conversationId: general, messageId: chMsg.id });
    expect(await viewerAtt.findAccessibleAttachment(confirmed.id)).toBeNull();
    await expect(viewerAtt.listMessageAttachments(general, chMsg.id)).rejects.toBeInstanceOf(ChatAccessError);
    expect(await viewerAtt.listConversationAttachments(general)).toEqual([]);
    expect(await viewerAtt.listConversationAttachments(general, [])).toEqual([]);

    // Si el par del DM pasa a viewer, no se pueden purgar adjuntos ni reservar en ese DM y el ex-participante pierde acceso
    await new D1WorkspaceRepository(tenantOf(U_OWNER)).updateMemberRole(ws, U_PEER, "viewer");
    await expect(editorAtt.listMessagePurgePaths(dm, dmMsg.id)).rejects.toBeInstanceOf(ChatAccessError);
    await expect(
      editorAtt.reserveAttachment({ conversationId: dm, messageId: dmMsg.id, fileName: "otro.pdf", mimeType: "application/pdf", byteSize: 512 }),
    ).rejects.toBeInstanceOf(ChatAccessError);
    expect(await peerAtt.findAccessibleAttachment(dmAtt.id)).toBeNull();
    await expect(peerAtt.listMessageAttachments(dm, dmMsg.id)).rejects.toBeInstanceOf(ChatAccessError);
  });

  it("ejecuta sync() e history() en un único batch atómico y bloquea lecturas tras revocación TOCTOU", async () => {
    const ws = await createSeededAgency("Agencia TOCTOU");
    const general = await chatOf(U_OWNER, ws).ensureGeneral();
    await chatOf(U_EDITOR, ws).command({
      kind: "send",
      workspaceId: ws,
      conversationId: general,
      retryKey: crypto.randomUUID(),
      body: "Anuncio general",
      mentionedUserIds: [U_PEER],
    });
    const dm = (await chatOf(U_EDITOR, ws).command({ kind: "openDirect", workspaceId: ws, recipientId: U_PEER })).conversationId;
    await chatOf(U_EDITOR, ws).command({
      kind: "send",
      workspaceId: ws,
      conversationId: dm,
      retryKey: crypto.randomUUID(),
      body: "Secreto en DM",
      mentionedUserIds: [U_PEER],
    });
    await chatOf(U_EDITOR, ws).command({ kind: "typing", workspaceId: ws, conversationId: dm });
    await chatOf(U_EDITOR, ws).command({ kind: "typing", workspaceId: ws, conversationId: general });

    const wrapWithHook = (
      beforeBatch: (count: number) => Promise<void> | void,
      afterBatch?: (results: Array<{ results?: unknown[] }>) => void,
    ): D1Database =>
      ({
        prepare: (query: string) => testEnv.DB.prepare(query),
        exec: (query: string) => testEnv.DB.exec(query),
        dump: () => testEnv.DB.dump(),
        batch: async <T = unknown>(statements: D1PreparedStatement[]) => {
          await beforeBatch(statements.length);
          const results = await testEnv.DB.batch<T>(statements);
          afterBatch?.(results);
          return results;
        },
      }) as unknown as D1Database;

    // 1) sync(undefined, 0) usa 1 batch de 2 sentencias (summaries + unreadMentions)
    const noIdCounts: number[] = [];
    const peerNoIdSync = await new D1ChatRepository(
      new TenantDb(wrapWithHook((n) => { noIdCounts.push(n); }), { userId: U_PEER, emailVerified: true }),
      ws,
    ).sync(undefined, 0);
    expect(noIdCounts).toEqual([2]);
    expect(peerNoIdSync.conversationAvailable).toBe(true);
    expect(peerNoIdSync.conversations.some((c) => c.id === dm)).toBe(true);

    // 2) Degradación TOCTOU justo después de resolveScope y antes del batch de sync(dm, 0):
    //    changes y typing deben devolver 0 filas directamente en SQL y general pasa a writable=false
    const syncBatchSizes: number[] = [];
    let syncRawResults: Array<{ results?: unknown[] }> = [];
    let demotedOnSync = false;
    const peerSyncRes = await new D1ChatRepository(
      new TenantDb(
        wrapWithHook(
          async (n) => {
            syncBatchSizes.push(n);
            if (!demotedOnSync) {
              demotedOnSync = true;
              await new D1WorkspaceRepository(tenantOf(U_OWNER)).updateMemberRole(ws, U_PEER, "viewer");
            }
          },
          (results) => {
            syncRawResults = results;
          },
        ),
        { userId: U_PEER, emailVerified: true },
      ),
      ws,
    ).sync(dm, 0);
    expect(syncBatchSizes).toEqual([4]);
    expect(syncRawResults[2]?.results).toEqual([]);
    expect(syncRawResults[3]?.results).toEqual([]);
    expect(peerSyncRes).toEqual({
      conversations: [expect.objectContaining({ id: general, writable: false })],
      conversationAvailable: false,
      changes: [],
      after: 0,
      hasMore: false,
      reactions: {},
      typingUserIds: [],
      unreadMentions: [expect.objectContaining({ conversationId: general })],
    });

    // 3) Restaurar a editor y simular degradación TOCTOU antes del batch de history(dm)
    await new D1WorkspaceRepository(tenantOf(U_OWNER)).updateMemberRole(ws, U_PEER, "editor");
    const historyBatchSizes: number[] = [];
    let historyRawResults: Array<{ results?: unknown[] }> = [];
    const peerHistoryRes = await new D1ChatRepository(
      new TenantDb(
        wrapWithHook(
          async (n) => {
            historyBatchSizes.push(n);
            await new D1WorkspaceRepository(tenantOf(U_OWNER)).updateMemberRole(ws, U_PEER, "viewer");
          },
          (results) => {
            historyRawResults = results;
          },
        ),
        { userId: U_PEER, emailVerified: true },
      ),
      ws,
    ).history(dm);
    expect(historyBatchSizes).toEqual([2]);
    expect(historyRawResults[0]?.results).toEqual([]);
    expect(historyRawResults[1]?.results).toEqual([]);
    expect(peerHistoryRes).toBeNull();

    // 4) Remoción total TOCTOU antes del batch de sync(general, 0) e history(general)
    const removedSyncRaw: Array<{ results?: unknown[] }>[] = [];
    const removedSync = await new D1ChatRepository(
      new TenantDb(
        wrapWithHook(
          async () => {
            await new D1WorkspaceRepository(tenantOf(U_OWNER)).removeMember(ws, U_PEER);
          },
          (results) => {
            removedSyncRaw.push(results);
          },
        ),
        { userId: U_PEER, emailVerified: true },
      ),
      ws,
    ).sync(general, 0);
    expect(removedSyncRaw[0]?.[2]?.results).toEqual([]);
    expect(removedSyncRaw[0]?.[3]?.results).toEqual([]);
    expect(removedSync).toEqual({
      conversations: [],
      conversationAvailable: false,
      changes: [],
      after: 0,
      hasMore: false,
      reactions: {},
      typingUserIds: [],
      unreadMentions: [],
    });

    // Re-insertar como viewer y remover justo antes del batch de history(general)
    await testEnv.DB
      .prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'viewer', ?)")
      .bind(ws, U_PEER, new Date().toISOString())
      .run();
    const removedHistoryRaw: Array<{ results?: unknown[] }>[] = [];
    const removedHistory = await new D1ChatRepository(
      new TenantDb(
        wrapWithHook(
          async () => {
            await new D1WorkspaceRepository(tenantOf(U_OWNER)).removeMember(ws, U_PEER);
          },
          (results) => {
            removedHistoryRaw.push(results);
          },
        ),
        { userId: U_PEER, emailVerified: true },
      ),
      ws,
    ).history(general);
    expect(removedHistoryRaw[0]?.[0]?.results).toEqual([]);
    expect(removedHistoryRaw[0]?.[1]?.results).toEqual([]);
    expect(removedHistory).toBeNull();
  });

  it("ejecuta adjuntos y purga en un único batch atómico y bloquea TOCTOU en adjuntos, sendMessage, directory y canContact", async () => {
    const ws = await createSeededAgency("Agencia Adjuntos TOCTOU");
    const ch = (await chatOf(U_OWNER, ws).command({ kind: "createChannel", workspaceId: ws, slug: "privados" })).conversationId;
    const dm = (await chatOf(U_EDITOR, ws).command({ kind: "openDirect", workspaceId: ws, recipientId: U_PEER })).conversationId;

    const dmMsg1 = (
      await chatOf(U_EDITOR, ws).command({ kind: "send", workspaceId: ws, conversationId: dm, retryKey: crypto.randomUUID(), body: "DM adjunto 1" })
    ).message!;
    const dmMsg2 = (
      await chatOf(U_EDITOR, ws).command({ kind: "send", workspaceId: ws, conversationId: dm, retryKey: crypto.randomUUID(), body: "DM adjunto 2" })
    ).message!;
    const chMsg = (
      await chatOf(U_EDITOR, ws).command({ kind: "send", workspaceId: ws, conversationId: ch, retryKey: crypto.randomUUID(), body: "Canal adjunto" })
    ).message!;

    const confirmOne = async (convId: string, msgId: string, fileName: string) => {
      const resv = await attOf(U_EDITOR, ws).reserveAttachment({
        conversationId: convId,
        messageId: msgId,
        fileName,
        mimeType: "application/pdf",
        byteSize: 1024,
      });
      return attOf(U_EDITOR, ws).confirmAttachment({
        conversationId: convId,
        messageId: msgId,
        reservationId: resv.id,
        fileName,
        mimeType: "application/pdf",
        byteSize: 1024,
        width: null,
        height: null,
      });
    };

    const dmAtt1 = await confirmOne(dm, dmMsg1.id, "dm-1.pdf");
    const dmAtt2 = await confirmOne(dm, dmMsg2.id, "dm-2.pdf");
    const dmOpenResv = await attOf(U_EDITOR, ws).reserveAttachment({
      conversationId: dm,
      messageId: dmMsg1.id,
      fileName: "dm-pendiente.pdf",
      mimeType: "application/pdf",
      byteSize: 512,
    });
    const chAtt = await confirmOne(ch, chMsg.id, "ch-1.pdf");
    const chOpenResv = await attOf(U_EDITOR, ws).reserveAttachment({
      conversationId: ch,
      messageId: chMsg.id,
      fileName: "ch-pendiente.pdf",
      mimeType: "application/pdf",
      byteSize: 512,
    });

    const wrapBatch = (
      beforeBatch: (count: number) => Promise<void> | void,
      afterBatch?: (results: Array<{ results?: unknown[] }>) => Promise<void> | void,
    ): D1Database =>
      ({
        prepare: (query: string) => testEnv.DB.prepare(query),
        exec: (query: string) => testEnv.DB.exec(query),
        dump: () => testEnv.DB.dump(),
        batch: async <T = unknown>(statements: D1PreparedStatement[]) => {
          await beforeBatch(statements.length);
          const results = await testEnv.DB.batch<T>(statements);
          await afterBatch?.(results);
          return results;
        },
      }) as unknown as D1Database;

    const wrapBeforeQuery = (matchSql: string, beforeRun: () => Promise<void>): D1Database =>
      ({
        prepare: (query: string) => {
          const stmt = testEnv.DB.prepare(query);
          if (!query.includes(matchSql)) return stmt;
          return {
            bind: (...values: unknown[]) => {
              const bound = stmt.bind(...values);
              return {
                first: async <T = unknown>(col?: string) => {
                  await beforeRun();
                  return col === undefined ? bound.first<T>() : bound.first<T>(col);
                },
                all: async <T = unknown>() => {
                  await beforeRun();
                  return bound.all<T>();
                },
              };
            },
          };
        },
        exec: (query: string) => testEnv.DB.exec(query),
        dump: () => testEnv.DB.dump(),
        batch: <T = unknown>(statements: D1PreparedStatement[]) => testEnv.DB.batch<T>(statements),
      }) as unknown as D1Database;

    // 1) listMessageAttachments: 1 batch de 2 sentencias; degradación TOCTOU a viewer en DM bloquea SQL y lanza ChatAccessError
    const msgAttHappySizes: number[] = [];
    const peerMsgAtts = await new D1ChatAttachmentRepository(
      new TenantDb(wrapBatch((n) => { msgAttHappySizes.push(n); }), { userId: U_PEER, emailVerified: true }),
      ws,
    ).listMessageAttachments(dm, dmMsg1.id);
    expect(msgAttHappySizes).toEqual([2]);
    expect(peerMsgAtts.map((a) => a.id)).toEqual([dmAtt1.id]);

    const msgAttToctouSizes: number[] = [];
    let msgAttRaw: Array<{ results?: unknown[] }> = [];
    await expect(
      new D1ChatAttachmentRepository(
        new TenantDb(
          wrapBatch(
            async (n) => {
              msgAttToctouSizes.push(n);
              await new D1WorkspaceRepository(tenantOf(U_OWNER)).updateMemberRole(ws, U_PEER, "viewer");
            },
            (res) => { msgAttRaw = res; },
          ),
          { userId: U_PEER, emailVerified: true },
        ),
        ws,
      ).listMessageAttachments(dm, dmMsg1.id),
    ).rejects.toBeInstanceOf(ChatAccessError);
    expect(msgAttToctouSizes).toEqual([2]);
    expect(msgAttRaw[0]?.results).toEqual([]);
    expect(msgAttRaw[1]?.results).toEqual([]);

    // 2) listConversationAttachments sin messageIds: 1 batch de 2 sentencias con guarda viva
    await new D1WorkspaceRepository(tenantOf(U_OWNER)).updateMemberRole(ws, U_PEER, "editor");
    const convAllSizes: number[] = [];
    let convAllRaw: Array<{ results?: unknown[] }> = [];
    await expect(
      new D1ChatAttachmentRepository(
        new TenantDb(
          wrapBatch(
            async (n) => {
              convAllSizes.push(n);
              await new D1WorkspaceRepository(tenantOf(U_OWNER)).updateMemberRole(ws, U_PEER, "viewer");
            },
            (res) => { convAllRaw = res; },
          ),
          { userId: U_PEER, emailVerified: true },
        ),
        ws,
      ).listConversationAttachments(dm),
    ).rejects.toBeInstanceOf(ChatAccessError);
    expect(convAllSizes).toEqual([2]);
    expect(convAllRaw[0]?.results).toEqual([]);
    expect(convAllRaw[1]?.results).toEqual([]);

    // 3) listConversationAttachments con messageIds multi-lote (>50 IDs) y vacío []: todo en 1 único batch (<100 params/sentencia)
    await new D1WorkspaceRepository(tenantOf(U_OWNER)).updateMemberRole(ws, U_PEER, "editor");
    const multiIds = [dmMsg1.id, ...Array.from({ length: 50 }, () => crypto.randomUUID()), dmMsg2.id];
    const multiHappySizes: number[] = [];
    const multiHappy = await new D1ChatAttachmentRepository(
      new TenantDb(wrapBatch((n) => { multiHappySizes.push(n); }), { userId: U_PEER, emailVerified: true }),
      ws,
    ).listConversationAttachments(dm, multiIds);
    expect(multiHappySizes).toEqual([3]);
    expect(multiHappy.map((a) => a.id)).toEqual([dmAtt1.id, dmAtt2.id]);

    const multiToctouSizes: number[] = [];
    let multiToctouRaw: Array<{ results?: unknown[] }> = [];
    await expect(
      new D1ChatAttachmentRepository(
        new TenantDb(
          wrapBatch(
            async (n) => {
              multiToctouSizes.push(n);
              await new D1WorkspaceRepository(tenantOf(U_OWNER)).updateMemberRole(ws, U_PEER, "viewer");
            },
            (res) => { multiToctouRaw = res; },
          ),
          { userId: U_PEER, emailVerified: true },
        ),
        ws,
      ).listConversationAttachments(dm, multiIds),
    ).rejects.toBeInstanceOf(ChatAccessError);
    expect(multiToctouSizes).toEqual([3]);
    expect(multiToctouRaw.map((r) => r.results)).toEqual([[], [], []]);

    await new D1WorkspaceRepository(tenantOf(U_OWNER)).updateMemberRole(ws, U_PEER, "editor");
    const emptyIdsSizes: number[] = [];
    let emptyIdsRaw: Array<{ results?: unknown[] }> = [];
    await expect(
      new D1ChatAttachmentRepository(
        new TenantDb(
          wrapBatch(
            async (n) => {
              emptyIdsSizes.push(n);
              await new D1WorkspaceRepository(tenantOf(U_OWNER)).updateMemberRole(ws, U_PEER, "viewer");
            },
            (res) => { emptyIdsRaw = res; },
          ),
          { userId: U_PEER, emailVerified: true },
        ),
        ws,
      ).listConversationAttachments(dm, []),
    ).rejects.toBeInstanceOf(ChatAccessError);
    expect(emptyIdsSizes).toEqual([1]);
    expect(emptyIdsRaw[0]?.results).toEqual([]);

    // 4) listMessagePurgePaths: 1 batch de 3 sentencias; degradación del par DM y archivo de canal bloquean rutas en SQL
    await new D1WorkspaceRepository(tenantOf(U_OWNER)).updateMemberRole(ws, U_PEER, "editor");
    const purgeHappySizes: number[] = [];
    const purgeHappy = await new D1ChatAttachmentRepository(
      new TenantDb(wrapBatch((n) => { purgeHappySizes.push(n); }), { userId: U_EDITOR, emailVerified: true }),
      ws,
    ).listMessagePurgePaths(dm, dmMsg1.id);
    expect(purgeHappySizes).toEqual([3]);
    expect(purgeHappy.requiredFinalPaths).toEqual([dmAtt1.objectPath]);
    expect(purgeHappy.optionalPaths).toEqual(expect.arrayContaining([dmOpenResv.quarantinePath, dmOpenResv.finalPath]));

    const purgeDmSizes: number[] = [];
    let purgeDmRaw: Array<{ results?: unknown[] }> = [];
    await expect(
      new D1ChatAttachmentRepository(
        new TenantDb(
          wrapBatch(
            async (n) => {
              purgeDmSizes.push(n);
              await new D1WorkspaceRepository(tenantOf(U_OWNER)).updateMemberRole(ws, U_PEER, "viewer");
            },
            (res) => { purgeDmRaw = res; },
          ),
          { userId: U_EDITOR, emailVerified: true },
        ),
        ws,
      ).listMessagePurgePaths(dm, dmMsg1.id),
    ).rejects.toBeInstanceOf(ChatAccessError);
    expect(purgeDmSizes).toEqual([3]);
    expect(purgeDmRaw.map((r) => r.results)).toEqual([[], [], []]);

    const chPurgeBeforeArchive = await attOf(U_EDITOR, ws).listMessagePurgePaths(ch, chMsg.id);
    expect(chPurgeBeforeArchive.requiredFinalPaths).toEqual([chAtt.objectPath]);
    expect(chPurgeBeforeArchive.optionalPaths).toEqual(expect.arrayContaining([chOpenResv.quarantinePath, chOpenResv.finalPath]));

    const purgeChSizes: number[] = [];
    let purgeChRaw: Array<{ results?: unknown[] }> = [];
    await expect(
      new D1ChatAttachmentRepository(
        new TenantDb(
          wrapBatch(
            async (n) => {
              purgeChSizes.push(n);
              await chatOf(U_OWNER, ws).command({ kind: "archiveChannel", workspaceId: ws, conversationId: ch });
            },
            (res) => { purgeChRaw = res; },
          ),
          { userId: U_EDITOR, emailVerified: true },
        ),
        ws,
      ).listMessagePurgePaths(ch, chMsg.id),
    ).rejects.toBeInstanceOf(ChatAccessError);
    expect(purgeChSizes).toEqual([3]);
    expect(purgeChRaw.map((r) => r.results)).toEqual([[], [], []]);

    // 5) Guardas vivas menores: sendMessage() relectura final, directory() y canContact() ante revocación TOCTOU
    await new D1WorkspaceRepository(tenantOf(U_OWNER)).updateMemberRole(ws, U_PEER, "editor");
    let demotedAfterSendBatch = false;
    await expect(
      new D1ChatRepository(
        new TenantDb(
          wrapBatch(
            () => {},
            async () => {
              if (!demotedAfterSendBatch) {
                demotedAfterSendBatch = true;
                await new D1WorkspaceRepository(tenantOf(U_OWNER)).updateMemberRole(ws, U_PEER, "viewer");
              }
            },
          ),
          { userId: U_PEER, emailVerified: true },
        ),
        ws,
      ).command({ kind: "send", workspaceId: ws, conversationId: dm, retryKey: crypto.randomUUID(), body: "Mensaje en ventana" }),
    ).rejects.toBeInstanceOf(ChatAccessError);

    // Remoción TOCTOU de U_PEER entre forAgency y el SELECT en directory() y canContact()
    await new D1WorkspaceRepository(tenantOf(U_OWNER)).updateMemberRole(ws, U_PEER, "editor");
    const dirRes = await new D1ChatRepository(
      new TenantDb(
        wrapBeforeQuery("FROM workspace_members m", async () => {
          await new D1WorkspaceRepository(tenantOf(U_OWNER)).removeMember(ws, U_PEER);
        }),
        { userId: U_PEER, emailVerified: true },
      ),
      ws,
    ).directory();
    expect(dirRes).toEqual([]);

    await testEnv.DB
      .prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'editor', ?)")
      .bind(ws, U_PEER, new Date().toISOString())
      .run();
    const canContactRes = await new D1ChatRepository(
      new TenantDb(
        wrapBeforeQuery("FROM workspace_members m", async () => {
          await new D1WorkspaceRepository(tenantOf(U_OWNER)).removeMember(ws, U_PEER);
        }),
        { userId: U_PEER, emailVerified: true },
      ),
      ws,
    ).canContact(U_EDITOR);
    expect(canContactRes).toBe(false);

    // Remoción TOCTOU de U_PEER antes del batch de listMessageAttachments en canal
    await testEnv.DB
      .prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'viewer', ?)")
      .bind(ws, U_PEER, new Date().toISOString())
      .run();
    let removedAttRaw: Array<{ results?: unknown[] }> = [];
    await expect(
      new D1ChatAttachmentRepository(
        new TenantDb(
          wrapBatch(
            async () => {
              await new D1WorkspaceRepository(tenantOf(U_OWNER)).removeMember(ws, U_PEER);
            },
            (res) => { removedAttRaw = res; },
          ),
          { userId: U_PEER, emailVerified: true },
        ),
        ws,
      ).listMessageAttachments(ch, chMsg.id),
    ).rejects.toBeInstanceOf(ChatAccessError);
    expect(removedAttRaw.map((r) => r.results)).toEqual([[], []]);
  });

  it("findActiveReservation exige escritura viva: devuelve null si el autor pasa a viewer, el canal se archiva, el par DM pasa a viewer, hay TOCTOU o el mensaje se retira", async () => {
    const ws = await createSeededAgency("Agencia Reservas Escritura");
    const general = await chatOf(U_OWNER, ws).ensureGeneral();
    const ch = (await chatOf(U_OWNER, ws).command({ kind: "createChannel", workspaceId: ws, slug: "archivo-resv" })).conversationId;
    const dm = (await chatOf(U_EDITOR, ws).command({ kind: "openDirect", workspaceId: ws, recipientId: U_PEER })).conversationId;

    const genMsg = (await chatOf(U_EDITOR, ws).command({ kind: "send", workspaceId: ws, conversationId: general, retryKey: crypto.randomUUID(), body: "Msg general" })).message!;
    const chMsg = (await chatOf(U_EDITOR, ws).command({ kind: "send", workspaceId: ws, conversationId: ch, retryKey: crypto.randomUUID(), body: "Msg canal" })).message!;
    const dmMsg = (await chatOf(U_EDITOR, ws).command({ kind: "send", workspaceId: ws, conversationId: dm, retryKey: crypto.randomUUID(), body: "Msg DM" })).message!;

    const genResv = await attOf(U_EDITOR, ws).reserveAttachment({ conversationId: general, messageId: genMsg.id, fileName: "gen.png", mimeType: "image/png", byteSize: 512 });
    const chResv = await attOf(U_EDITOR, ws).reserveAttachment({ conversationId: ch, messageId: chMsg.id, fileName: "ch.png", mimeType: "image/png", byteSize: 512 });
    const dmResv = await attOf(U_EDITOR, ws).reserveAttachment({ conversationId: dm, messageId: dmMsg.id, fileName: "dm.png", mimeType: "image/png", byteSize: 512 });

    expect((await attOf(U_EDITOR, ws).findActiveReservation(general, genMsg.id, genResv.id))?.id).toBe(genResv.id);
    expect((await attOf(U_EDITOR, ws).findActiveReservation(ch, chMsg.id, chResv.id))?.id).toBe(chResv.id);
    expect((await attOf(U_EDITOR, ws).findActiveReservation(dm, dmMsg.id, dmResv.id))?.id).toBe(dmResv.id);

    // 1) Canal archivado → findActiveReservation devuelve null
    await chatOf(U_OWNER, ws).command({ kind: "archiveChannel", workspaceId: ws, conversationId: ch });
    expect(await attOf(U_EDITOR, ws).findActiveReservation(ch, chMsg.id, chResv.id)).toBeNull();

    // 2) Par del DM degradado a viewer → findActiveReservation devuelve null aunque el autor siga siendo editor
    await new D1WorkspaceRepository(tenantOf(U_OWNER)).updateMemberRole(ws, U_PEER, "viewer");
    expect(await attOf(U_EDITOR, ws).findActiveReservation(dm, dmMsg.id, dmResv.id)).toBeNull();

    // 3) Autor degradado a viewer en ventana TOCTOU (justo tras resolveScope) y en llamadas directas → null
    const toctouDb = {
      prepare: (query: string) => {
        const stmt = testEnv.DB.prepare(query);
        if (!query.includes("FROM chat_attachment_reservations r")) return stmt;
        return {
          bind: (...values: unknown[]) => {
            const bound = stmt.bind(...values);
            return {
              first: async <T = unknown>(col?: string) => {
                await new D1WorkspaceRepository(tenantOf(U_OWNER)).updateMemberRole(ws, U_EDITOR, "viewer");
                return col === undefined ? bound.first<T>() : bound.first<T>(col);
              },
            };
          },
        };
      },
      exec: (query: string) => testEnv.DB.exec(query),
      dump: () => testEnv.DB.dump(),
      batch: <T = unknown>(statements: D1PreparedStatement[]) => testEnv.DB.batch<T>(statements),
    } as unknown as D1Database;
    expect(
      await new D1ChatAttachmentRepository(new TenantDb(toctouDb, { userId: U_EDITOR, emailVerified: true }), ws)
        .findActiveReservation(general, genMsg.id, genResv.id),
    ).toBeNull();
    expect(await attOf(U_EDITOR, ws).findActiveReservation(general, genMsg.id, genResv.id)).toBeNull();

    // 4) Restaurado a editor: si el mensaje ya fue retirado (m.deleted_at IS NOT NULL), devuelve null
    await new D1WorkspaceRepository(tenantOf(U_OWNER)).updateMemberRole(ws, U_EDITOR, "editor");
    expect((await attOf(U_EDITOR, ws).findActiveReservation(general, genMsg.id, genResv.id))?.id).toBe(genResv.id);
    await testEnv.DB
      .prepare("UPDATE chat_messages SET body = NULL, deleted_at = ? WHERE workspace_id = ? AND conversation_id = ? AND id = ?")
      .bind(new Date().toISOString(), ws, general, genMsg.id)
      .run();
    expect(await attOf(U_EDITOR, ws).findActiveReservation(general, genMsg.id, genResv.id)).toBeNull();
  });
});
