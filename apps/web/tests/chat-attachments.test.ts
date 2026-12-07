import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { GET, POST, PUT } from "../src/app/api/chat/attachments/route";
import { POST as chatPOST } from "../src/app/api/chat/route";
import {
  createInMemoryStorageAdapterForTests,
  setD1DatabaseForTests,
  setSessionResolverForTests,
  setStoragePortForTests,
} from "../src/server/composition";
import {
  CHAT_ATTACHMENT_MAX_BYTES,
  chatAttachmentObjectPath,
  chatAttachmentQuarantinePath,
  purgeMessageAttachmentsFromStorage,
  sanitizeAttachmentFileName,
  sanitizeChatAttachment,
} from "../src/server/composition/chat-attachments";
import { createTestD1Database, seedTestUser, type TestD1Handle } from "./helpers/test-d1";

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0;
});
const crc32 = (buf: Uint8Array) => {
  let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0;
};
const pngChunk = (type: string, data: Uint8Array) => {
  const out = new Uint8Array(12 + data.length), view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8); view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
};
const makePng = (w = 16, h = 12, withText = false) => {
  const ihdr = new Uint8Array(13), v = new DataView(ihdr.buffer);
  v.setUint32(0, w); v.setUint32(4, h); ihdr[8] = 8; ihdr[9] = 2;
  const parts = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk("IHDR", ihdr)];
  if (withText) parts.push(pngChunk("tEXt", new TextEncoder().encode("Author\0Secreto")));
  parts.push(pngChunk("IDAT", new Uint8Array([0x78, 0x9c, 0x63, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01])), pngChunk("IEND", new Uint8Array(0)));
  const total = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let off = 0; for (const p of parts) { total.set(p, off); off += p.length; }
  return total;
};
const makeGif = () => new Uint8Array([
  0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x08, 0x00, 0x06, 0x00, 0x00, 0x00, 0x00,
  0x21, 0xfe, 0x04, 0x47, 0x50, 0x53, 0x21, 0x00,
  0x2c, 0x00, 0x00, 0x00, 0x00, 0x08, 0x00, 0x06, 0x00, 0x00, 0x02, 0x02, 0x4c, 0x01, 0x00, 0x3b,
]);
const makePdf = (extra = "") => new TextEncoder().encode(`%PDF-1.7\n1 0 obj\n<< /Type /Catalog ${extra} >>\nendobj\n%%EOF\n`);

const ORIGIN = "http://localhost:3100";
const jsonRequest = (body: unknown, origin = ORIGIN): Request =>
  new Request(`${ORIGIN}/api/chat/attachments`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body) });
const chatRequest = (body: unknown): Request =>
  new Request(`${ORIGIN}/api/chat`, { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify(body) });

const WS_ID = "11111111-1111-4111-8111-111111111111";
const OWNER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const EDITOR_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
const PEER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3";
const VIEWER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4";
const OUTSIDER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5";

describe("Adjuntos de chat sobre Cloudflare D1 + R2 (StoragePort): cuarentena, PUT/GET privados, purga y seguridad (issue 330, ADR 0012, ADR 0015)", () => {
  let d1: TestD1Handle;
  let storage: ReturnType<typeof createInMemoryStorageAdapterForTests>;
  let generalConvId: string;
  let editorMsgId: string;
  let editorMsg2Id: string;
  let dmConvId: string;
  let dmMsgId: string;

  const actAs = (userId: string | null) =>
    setSessionResolverForTests(userId ? () => ({ claims: { sub: userId, role: "authenticated" }, email: `${userId}@hubly.mx`, emailVerified: true, displayName: null }) : () => null);

  beforeEach(async () => {
    d1 = createTestD1Database();
    storage = createInMemoryStorageAdapterForTests();
    setD1DatabaseForTests(d1.binding);
    setStoragePortForTests(storage);
    process.env.HUBLY_CHAT_PILOT_WORKSPACE_IDS = WS_ID;

    for (const [id, email] of [
      [OWNER_ID, "owner@hubly.mx"],
      [EDITOR_ID, "editor@hubly.mx"],
      [PEER_ID, "peer@hubly.mx"],
      [VIEWER_ID, "viewer@hubly.mx"],
      [OUTSIDER_ID, "outsider@hubly.mx"],
    ] as const) {
      seedTestUser(d1, { id, email });
    }
    const ts = new Date().toISOString();
    d1.sqlite.prepare("INSERT INTO workspaces (id, name, slug, kind, created_at, updated_at) VALUES (?, 'Agencia Chat', 'ag-chat', 'agency', ?, ?)").run(WS_ID, ts, ts);
    for (const [uid, role] of [
      [OWNER_ID, "owner"],
      [EDITOR_ID, "editor"],
      [PEER_ID, "editor"],
      [VIEWER_ID, "viewer"],
    ] as const) {
      d1.sqlite.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?)").run(WS_ID, uid, role, ts);
    }

    // Bootstrap #general y mensajes reales vía API de chat sobre D1
    actAs(EDITOR_ID);
    const bootRes = await chatPOST(chatRequest({ kind: "bootstrap", workspaceId: WS_ID }));
    generalConvId = ((await bootRes.json()) as { conversationId: string }).conversationId;
    const msg1Res = await chatPOST(chatRequest({ kind: "send", workspaceId: WS_ID, conversationId: generalConvId, retryKey: crypto.randomUUID(), body: "Adjunto uno" }));
    editorMsgId = ((await msg1Res.json()) as { message: { id: string } }).message.id;
    const msg2Res = await chatPOST(chatRequest({ kind: "send", workspaceId: WS_ID, conversationId: generalConvId, retryKey: crypto.randomUUID(), body: "Adjunto dos" }));
    editorMsg2Id = ((await msg2Res.json()) as { message: { id: string } }).message.id;

    // Directo privado entre EDITOR_ID y PEER_ID (invisible para OWNER_ID y VIEWER_ID)
    const dmRes = await chatPOST(chatRequest({ kind: "openDirect", workspaceId: WS_ID, recipientId: PEER_ID }));
    dmConvId = ((await dmRes.json()) as { conversationId: string }).conversationId;
    const dmMsgRes = await chatPOST(chatRequest({ kind: "send", workspaceId: WS_ID, conversationId: dmConvId, retryKey: crypto.randomUUID(), body: "Contrato privado" }));
    dmMsgId = ((await dmMsgRes.json()) as { message: { id: string } }).message.id;
  });

  afterEach(() => {
    setSessionResolverForTests(null);
    setStoragePortForTests(null);
    setD1DatabaseForTests(null);
    delete process.env.HUBLY_CHAT_PILOT_WORKSPACE_IDS;
    d1.close();
  });

  async function uploadAndCommit(params: {
    convId?: string;
    msgId?: string;
    fileName: string;
    mimeType: string;
    bytes: Uint8Array;
  }) {
    const convId = params.convId ?? generalConvId;
    const msgId = params.msgId ?? editorMsgId;
    const resReserve = await POST(jsonRequest({
      op: "reserve",
      workspaceId: WS_ID,
      conversationId: convId,
      messageId: msgId,
      files: [{ fileName: params.fileName, mimeType: params.mimeType, byteSize: params.bytes.byteLength }],
    }));
    expect(resReserve.status).toBe(200);
    const { reservations } = (await resReserve.json()) as {
      reservations: Array<{ id: string; quarantinePath: string; signedUrl: string }>;
    };
    const resv = reservations[0]!;
    const putRes = await PUT(new Request(`${ORIGIN}${resv.signedUrl}`, {
      method: "PUT",
      headers: {
        origin: ORIGIN,
        "content-type": params.mimeType,
        "content-length": String(params.bytes.byteLength),
      },
      body: new Uint8Array(params.bytes),
    }));
    expect(putRes.status).toBe(200);
    const commitRes = await POST(jsonRequest({
      op: "commit",
      workspaceId: WS_ID,
      conversationId: convId,
      messageId: msgId,
      reservationIds: [resv.id],
    }));
    expect(commitRes.status).toBe(200);
    const { attachments } = (await commitRes.json()) as {
      attachments: Array<{ id: string; fileName: string; mimeType: string; width: number | null; height: number | null; url: string; downloadUrl: string }>;
    };
    return { reservation: resv, attachment: attachments[0]! };
  }

  it("valida firma binaria real, conserva apóstrofos, limpia metadatos y rechaza PDFs con escapes hex o acciones", () => {
    expect(sanitizeAttachmentFileName("plan d'action.pdf")).toBe("plan d'action.pdf");
    const attId = "44444444-4444-4444-8444-444444444444";
    expect(chatAttachmentQuarantinePath(WS_ID, generalConvId, attId)).toBe(`quarantine/${WS_ID}/${generalConvId}/${attId}`);
    expect(chatAttachmentObjectPath(WS_ID, generalConvId, attId)).toBe(`${WS_ID}/${generalConvId}/${attId}`);

    const cleanPng = sanitizeChatAttachment(makePng(24, 18, true), "../captura.png");
    expect(cleanPng).toMatchObject({ mimeType: "image/png", fileName: "captura.png", width: 24, height: 18 });
    expect(new TextDecoder().decode(cleanPng.bytes)).not.toContain("Secreto");
    const cleanGif = sanitizeChatAttachment(makeGif(), "anim.gif");
    expect(cleanGif).toMatchObject({ mimeType: "image/gif", width: 8, height: 6 });
    expect(new TextDecoder().decode(cleanGif.bytes)).not.toContain("GPS!");
    expect(sanitizeChatAttachment(makePdf(), "plan d'action.pdf")).toMatchObject({ mimeType: "application/pdf", fileName: "plan d'action.pdf", width: null, height: null });
    expect(sanitizeChatAttachment(makePdf("/Annots [<< /Subtype /Link /A << /S /URI /URI (https://hubly.mx) >> >>]"), "con-enlace.pdf")).toMatchObject({ mimeType: "application/pdf" });
    expect(() => sanitizeChatAttachment(new TextEncoder().encode("<svg><script>alert(1)</script></svg>"), "falso.png")).toThrow();
    for (const payload of [
      "/JS (app.alert(1))",
      "/S/J\x2361vaScript/J\x2353(app.alert(1))",
      "/S/L\x2361unch/F(cmd.exe)",
      "/OpenAction << /S /URI >>",
      "/Names << /EmbeddedFile 2 0 R >>",
      "/Type /ObjStm /N 1",
    ]) {
      expect(() => sanitizeChatAttachment(makePdf(payload), "malicioso.pdf")).toThrow(/acciones automáticas, archivos incrustados u objetos comprimidos/);
    }
    expect(() => sanitizeChatAttachment(new Uint8Array(CHAT_ATTACHMENT_MAX_BYTES + 1), "enorme.png")).toThrow(/10 MB/);
  });

  it("flujo completo reserve (quarantine/{ws}/{conv}/{id}) → PUT autenticado → commit saneado → GET binario seguro y bloqueo en DM/ajeno/borrado", async () => {
    actAs(EDITOR_ID);
    expect((await POST(jsonRequest({ op: "reserve" }, "https://evil.example"))).status).toBe(403);

    const png = makePng(16, 12, true);
    const { reservation, attachment } = await uploadAndCommit({
      fileName: "l'image.png",
      mimeType: "image/png",
      bytes: png,
    });

    // Clave de cuarentena usa el prefijo raíz `quarantine/{ws}/{conv}/{id}` (ADR 0015) y se borra tras commit
    expect(reservation.quarantinePath).toBe(`quarantine/${WS_ID}/${generalConvId}/${reservation.id}`);
    expect(storage.has(reservation.quarantinePath)).toBe(false);
    expect(storage.has(chatAttachmentObjectPath(WS_ID, generalConvId, attachment.id))).toBe(true);

    // El binario almacenado no conserva metadatos tEXt
    const storedFinal = await storage.get(chatAttachmentObjectPath(WS_ID, generalConvId, attachment.id));
    expect(new TextDecoder().decode(storedFinal!.bytes)).not.toContain("Secreto");

    expect(attachment).toMatchObject({ fileName: "l'image.png", width: 16, height: 12 });
    expect(attachment.url).toContain(`/api/chat/attachments?workspaceId=${WS_ID}&conversationId=${generalConvId}&attachmentId=${attachment.id}`);
    expect(attachment.downloadUrl).toContain("download=1");

    // GET binario: 401 sin sesión
    actAs(null);
    expect((await GET(new Request(`${ORIGIN}${attachment.url}`))).status).toBe(401);

    // GET binario: 404 para externo y para conversación equivocada
    actAs(OUTSIDER_ID);
    expect((await GET(new Request(`${ORIGIN}${attachment.url}`))).status).toBe(404);
    actAs(VIEWER_ID);
    expect((await GET(new Request(`${ORIGIN}/api/chat/attachments?workspaceId=${WS_ID}&conversationId=${dmConvId}&attachmentId=${attachment.id}`))).status).toBe(404);

    // GET binario: 200 para viewer del canal con cabeceras estrictas (inline y download=1)
    const viewRes = await GET(new Request(`${ORIGIN}${attachment.url}`));
    expect(viewRes.status).toBe(200);
    expect(viewRes.headers.get("content-type")).toBe("image/png");
    expect(viewRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(viewRes.headers.get("cache-control")).toBe("private, no-store");
    expect(viewRes.headers.get("content-security-policy")).toBe("sandbox");
    expect(viewRes.headers.get("content-disposition")).toMatch(/^inline; filename="l'image\.png"/);

    const dlRes = await GET(new Request(`${ORIGIN}${attachment.downloadUrl}`));
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get("content-disposition")).toMatch(/^attachment; filename="l'image\.png"/);

    // Adjunto PDF en DM privado: visible para PEER_ID, 404 para OWNER_ID y VIEWER_ID
    actAs(EDITOR_ID);
    const pdf = makePdf();
    const dmUploaded = await uploadAndCommit({
      convId: dmConvId,
      msgId: dmMsgId,
      fileName: "plan d'action.pdf",
      mimeType: "application/pdf",
      bytes: pdf,
    });
    actAs(PEER_ID);
    const peerPdf = await GET(new Request(`${ORIGIN}${dmUploaded.attachment.downloadUrl}`));
    expect(peerPdf.status).toBe(200);
    expect(peerPdf.headers.get("content-type")).toBe("application/pdf");
    expect(peerPdf.headers.get("content-disposition")).toMatch(/^attachment; filename="plan d'action\.pdf"/);
    expect(peerPdf.headers.get("content-security-policy")).toBe("sandbox");

    actAs(OWNER_ID);
    expect((await GET(new Request(`${ORIGIN}${dmUploaded.attachment.url}`))).status).toBe(404);
    actAs(VIEWER_ID);
    expect((await GET(new Request(`${ORIGIN}${dmUploaded.attachment.url}`))).status).toBe(404);

    // Al retirar el mensaje, la descarga y el listado devuelven 404 y el objeto desaparece de R2
    actAs(EDITOR_ID);
    const removeRes = await chatPOST(chatRequest({ kind: "remove", workspaceId: WS_ID, conversationId: generalConvId, messageId: editorMsgId }));
    expect(removeRes.status).toBe(200);
    expect(storage.has(chatAttachmentObjectPath(WS_ID, generalConvId, attachment.id))).toBe(false);
    expect((await GET(new Request(`${ORIGIN}${attachment.url}`))).status).toBe(404);
    expect((await GET(new Request(`${ORIGIN}/api/chat/attachments?workspaceId=${WS_ID}&conversationId=${generalConvId}&messageId=${editorMsgId}`))).status).toBe(404);
  });

  it("PUT /api/chat/attachments bloquea cross-origin (403), sin sesión (401), otro usuario (404), MIME o tamaño distinto (400)", async () => {
    actAs(EDITOR_ID);
    const png = makePng(8, 8);
    const reserveRes = await POST(jsonRequest({
      op: "reserve",
      workspaceId: WS_ID,
      conversationId: generalConvId,
      messageId: editorMsgId,
      files: [{ fileName: "foto.png", mimeType: "image/png", byteSize: png.byteLength }],
    }));
    const { reservations } = (await reserveRes.json()) as { reservations: Array<{ id: string; signedUrl: string }> };
    const uploadUrl = `${ORIGIN}${reservations[0]!.signedUrl}`;

    // Cross-origin → 403
    expect((await PUT(new Request(uploadUrl, { method: "PUT", headers: { origin: "https://evil.example", "content-type": "image/png" }, body: png }))).status).toBe(403);
    // Sin sesión → 401
    actAs(null);
    expect((await PUT(new Request(uploadUrl, { method: "PUT", headers: { origin: ORIGIN, "content-type": "image/png" }, body: png }))).status).toBe(401);
    // Otro usuario → 404
    actAs(PEER_ID);
    expect((await PUT(new Request(uploadUrl, { method: "PUT", headers: { origin: ORIGIN, "content-type": "image/png" }, body: png }))).status).toBe(404);
    // MIME distinto → 400
    actAs(EDITOR_ID);
    expect((await PUT(new Request(uploadUrl, { method: "PUT", headers: { origin: ORIGIN, "content-type": "application/pdf" }, body: png }))).status).toBe(400);
    // Tamaño distinto (más grande que reserva) → 400
    const bigger = new Uint8Array(png.byteLength + 10);
    bigger.set(png);
    expect((await PUT(new Request(uploadUrl, { method: "PUT", headers: { origin: ORIGIN, "content-type": "image/png" }, body: bigger }))).status).toBe(400);
    // Tamaño válido → 200
    expect((await PUT(new Request(uploadUrl, { method: "PUT", headers: { origin: ORIGIN, "content-type": "image/png" }, body: png }))).status).toBe(200);
  });

  it("emite URL prefirmada directa cuando StoragePort soporta firma S3 directa", async () => {
    setStoragePortForTests(storage, { directPresignedUpload: true });
    actAs(EDITOR_ID);
    const png = makePng(8, 8);
    const res = await POST(jsonRequest({
      op: "reserve",
      workspaceId: WS_ID,
      conversationId: generalConvId,
      messageId: editorMsgId,
      files: [{ fileName: "directo.png", mimeType: "image/png", byteSize: png.byteLength }],
    }));
    expect(res.status).toBe(200);
    const { reservations } = (await res.json()) as { reservations: Array<{ signedUrl: string; quarantinePath: string }> };
    expect(reservations[0]!.signedUrl).toMatch(/^https:\/\/storage\.hubly\.test\/quarantine\//);
    expect(reservations[0]!.signedUrl).toContain("sig=");
  });

  it("borra de R2 las reservas vencidas antes de reservar (sin bloquear si falla) y hace rollback si commit falla", async () => {
    actAs(EDITOR_ID);
    const staleId = "66666666-6666-4666-8666-666666666666";
    const staleQ = chatAttachmentQuarantinePath(WS_ID, generalConvId, staleId);
    const staleFinal = chatAttachmentObjectPath(WS_ID, generalConvId, staleId);
    d1.sqlite.prepare(
      `INSERT INTO chat_attachment_reservations (id, workspace_id, conversation_id, message_id, author_id, file_name, mime_type, byte_size, quarantine_path, final_path, expires_at)
       VALUES (?, ?, ?, ?, ?, 'viejo.png', 'image/png', 10, ?, ?, '2020-01-01T00:00:00.000Z')`,
    ).run(staleId, WS_ID, generalConvId, editorMsgId, EDITOR_ID, staleQ, staleFinal);
    await storage.put(staleQ, makePng(), { contentType: "image/png" });

    const reserve = () => POST(jsonRequest({
      op: "reserve",
      workspaceId: WS_ID,
      conversationId: generalConvId,
      messageId: editorMsgId,
      files: [{ fileName: "nuevo.png", mimeType: "image/png", byteSize: 32 }],
    }));
    const r1 = await reserve();
    expect(r1.status).toBe(200);
    expect(storage.has(staleQ)).toBe(false);

    // Si en commit el archivo subido es malicioso (SVG), hace rollback borrando cuarentena y reserva
    const { reservations } = (await r1.json()) as { reservations: Array<{ id: string; quarantinePath: string }> };
    await storage.put(reservations[0]!.quarantinePath, new TextEncoder().encode("<svg></svg>"), { contentType: "image/png" });
    const badCommit = await POST(jsonRequest({
      op: "commit",
      workspaceId: WS_ID,
      conversationId: generalConvId,
      messageId: editorMsgId,
      reservationIds: [reservations[0]!.id],
    }));
    expect(badCommit.status).toBe(400);
    expect(storage.has(reservations[0]!.quarantinePath)).toBe(false);
    const leftoverResv = d1.sqlite.prepare("SELECT id FROM chat_attachment_reservations WHERE id = ?").get(reservations[0]!.id);
    expect(leftoverResv).toBeUndefined();
  });

  it("solo acepta JSON con op reserve o commit", async () => {
    actAs(EDITOR_ID);
    const form = new FormData(); form.append("files", new Blob([makePng()]), "a.png");
    const multipart = new Request(`${ORIGIN}/api/chat/attachments`, { method: "POST", headers: { origin: ORIGIN }, body: form });
    expect((await POST(multipart)).status).toBe(415);
    expect((await POST(jsonRequest({ op: "upload", workspaceId: WS_ID }))).status).toBe(400);
  });

  it("si la purga de adjuntos obligatorios falla no retira el mensaje (503); si solo hay cuarentena huérfana sí retira (200); ajeno recibe 404", async () => {
    actAs(EDITOR_ID);
    const { attachment } = await uploadAndCommit({ fileName: "foto.png", mimeType: "image/png", bytes: makePng() });
    const finalPath = chatAttachmentObjectPath(WS_ID, generalConvId, attachment.id);

    // 1. Fallo en deleteMany sobre ruta obligatoria → 503 y el mensaje sigue intacto
    const failSpy = vi.spyOn(storage, "deleteMany").mockResolvedValueOnce({ deleted: [], failed: [finalPath] });
    const failedRes = await chatPOST(chatRequest({ kind: "remove", workspaceId: WS_ID, conversationId: generalConvId, messageId: editorMsgId }));
    expect(failedRes.status).toBe(503);
    const stillAlive = d1.sqlite.prepare("SELECT deleted_at FROM chat_messages WHERE id = ?").get(editorMsgId) as { deleted_at: string | null };
    expect(stillAlive.deleted_at).toBeNull();
    failSpy.mockRestore();

    // 2. Otro miembro (OWNER_ID no es autor) → 404 y no borra nada de Storage
    actAs(OWNER_ID);
    const delSpy = vi.spyOn(storage, "deleteMany");
    expect((await chatPOST(chatRequest({ kind: "remove", workspaceId: WS_ID, conversationId: generalConvId, messageId: editorMsgId }))).status).toBe(404);
    expect(delSpy).not.toHaveBeenCalled();
    delSpy.mockRestore();

    // 3. Mensaje con solo una reserva sin confirmar (optionalPaths, sin requiredFinalPaths) → 200
    actAs(EDITOR_ID);
    await POST(jsonRequest({
      op: "reserve",
      workspaceId: WS_ID,
      conversationId: generalConvId,
      messageId: editorMsg2Id,
      files: [{ fileName: "pendiente.png", mimeType: "image/png", byteSize: 16 }],
    }));
    const optionalRemove = await chatPOST(chatRequest({ kind: "remove", workspaceId: WS_ID, conversationId: generalConvId, messageId: editorMsg2Id }));
    expect(optionalRemove.status).toBe(200);

    // 4. Purga directa del primer mensaje funciona y borra de Storage
    const purged = await purgeMessageAttachmentsFromStorage(WS_ID, generalConvId, editorMsgId);
    expect(purged).toContain(finalPath);
    expect(storage.has(finalPath)).toBe(false);
  });

  it("si falla el borrado de cuarentena tras commit conserva el adjunto (200) y registra console.error (issue 260)", async () => {
    actAs(EDITOR_ID);
    const png = makePng(8, 8);
    const r = await POST(jsonRequest({
      op: "reserve", workspaceId: WS_ID, conversationId: generalConvId, messageId: editorMsgId,
      files: [{ fileName: "foto.png", mimeType: "image/png", byteSize: png.byteLength }],
    }));
    const { reservations } = (await r.json()) as { reservations: Array<{ id: string; quarantinePath: string; signedUrl: string }> };
    await PUT(new Request(`${ORIGIN}${reservations[0]!.signedUrl}`, { method: "PUT", headers: { origin: ORIGIN, "content-type": "image/png" }, body: png }));

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const delSpy = vi.spyOn(storage, "deleteMany").mockResolvedValueOnce({ deleted: [], failed: [reservations[0]!.quarantinePath] });
    try {
      const commit = await POST(jsonRequest({
        op: "commit", workspaceId: WS_ID, conversationId: generalConvId, messageId: editorMsgId, reservationIds: [reservations[0]!.id],
      }));
      expect(commit.status).toBe(200);
      expect(errorSpy).toHaveBeenCalledWith("[chat-attachments] cuarentena no borrada por completo tras registrar", { pending: 1, paths: 1 });
    } finally {
      delSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it("GET por lote (messageIds) agrupa adjuntos de varios mensajes, rechaza >50 o UUIDs inválidos (400) y niega ajenos (404)", async () => {
    actAs(EDITOR_ID);
    await uploadAndCommit({ msgId: editorMsgId, fileName: "foto.png", mimeType: "image/png", bytes: makePng() });
    await uploadAndCommit({ msgId: editorMsg2Id, fileName: "plan d'action.pdf", mimeType: "application/pdf", bytes: makePdf() });

    const batchGet = (messageIds: string) => new Request(
      `${ORIGIN}/api/chat/attachments?workspaceId=${WS_ID}&conversationId=${generalConvId}&messageIds=${messageIds}`,
    );

    const res = await GET(batchGet(`${editorMsgId},${editorMsg2Id}`));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { attachmentsByMessage: Record<string, Array<{ fileName: string; mimeType: string; url: string; downloadUrl: string }>> };
    expect(Object.keys(body.attachmentsByMessage).sort()).toEqual([editorMsgId, editorMsg2Id].sort());
    expect(body.attachmentsByMessage[editorMsgId]![0]).toMatchObject({ fileName: "foto.png", mimeType: "image/png" });
    expect(body.attachmentsByMessage[editorMsg2Id]![0]).toMatchObject({ fileName: "plan d'action.pdf", mimeType: "application/pdf" });

    expect((await GET(batchGet("no-es-uuid"))).status).toBe(400);
    expect((await GET(batchGet(`${editorMsgId},no-es-uuid`))).status).toBe(400);
    const many = Array.from({ length: 51 }, (_, i) => `33333333-3333-4333-8333-${String(i).padStart(12, "0")}`).join(",");
    expect((await GET(batchGet(many))).status).toBe(400);

    actAs(OUTSIDER_ID);
    expect((await GET(batchGet(editorMsgId))).status).toBe(404);
  });

  it("revocar escritura tras reservar (canal archivado, par DM a viewer o autor a viewer) hace fallar PUT y commit con 404 sin tocar StoragePort", async () => {
    const png = makePng(8, 8);

    // Crear un canal archivable y un mensaje del editor en él
    actAs(OWNER_ID);
    const chRes = await chatPOST(chatRequest({ kind: "createChannel", workspaceId: WS_ID, slug: "temporal" }));
    expect(chRes.status).toBe(200);
    const archConvId = ((await chRes.json()) as { conversationId: string }).conversationId;

    actAs(EDITOR_ID);
    const archMsgRes = await chatPOST(chatRequest({
      kind: "send", workspaceId: WS_ID, conversationId: archConvId, retryKey: crypto.randomUUID(), body: "Antes de archivar",
    }));
    const archMsgId = ((await archMsgRes.json()) as { message: { id: string } }).message.id;

    const reserveOne = async (convId: string, msgId: string) => {
      const res = await POST(jsonRequest({
        op: "reserve",
        workspaceId: WS_ID,
        conversationId: convId,
        messageId: msgId,
        files: [{ fileName: "foto.png", mimeType: "image/png", byteSize: png.byteLength }],
      }));
      expect(res.status).toBe(200);
      const body = (await res.json()) as { reservations: Array<{ id: string; quarantinePath: string; signedUrl: string }> };
      return body.reservations[0]!;
    };

    const archResv = await reserveOne(archConvId, archMsgId);
    const dmResv = await reserveOne(dmConvId, dmMsgId);
    const genResv = await reserveOne(generalConvId, editorMsgId);

    const assertPutAndCommitBlocked = async (convId: string, msgId: string, resv: { id: string; quarantinePath: string; signedUrl: string }) => {
      const finalPath = chatAttachmentObjectPath(WS_ID, convId, resv.id);
      const putSpy = vi.spyOn(storage, "put");
      const getSpy = vi.spyOn(storage, "get");
      try {
        const putRes = await PUT(new Request(`${ORIGIN}${resv.signedUrl}`, {
          method: "PUT",
          headers: { origin: ORIGIN, "content-type": "image/png", "content-length": String(png.byteLength) },
          body: new Uint8Array(png),
        }));
        expect(putRes.status).toBe(404);
        expect(putSpy).not.toHaveBeenCalled();
        expect(storage.has(resv.quarantinePath)).toBe(false);

        // Incluso si el archivo ya hubiera llegado a cuarentena antes de la revocación, commit responde 404 sin descargar ni escribir en ruta final
        await storage.put(resv.quarantinePath, png, { contentType: "image/png" });
        putSpy.mockClear();
        getSpy.mockClear();

        const commitRes = await POST(jsonRequest({
          op: "commit",
          workspaceId: WS_ID,
          conversationId: convId,
          messageId: msgId,
          reservationIds: [resv.id],
        }));
        expect(commitRes.status).toBe(404);
        expect(getSpy).not.toHaveBeenCalled();
        expect(putSpy).not.toHaveBeenCalled();
        expect(storage.has(finalPath)).toBe(false);
      } finally {
        putSpy.mockRestore();
        getSpy.mockRestore();
      }
    };

    // 1) Canal archivado
    actAs(OWNER_ID);
    expect((await chatPOST(chatRequest({ kind: "archiveChannel", workspaceId: WS_ID, conversationId: archConvId }))).status).toBe(200);
    actAs(EDITOR_ID);
    await assertPutAndCommitBlocked(archConvId, archMsgId, archResv);

    // 2) Par del DM degradado a viewer
    d1.sqlite.prepare("UPDATE workspace_members SET role = 'viewer' WHERE workspace_id = ? AND user_id = ?").run(WS_ID, PEER_ID);
    await assertPutAndCommitBlocked(dmConvId, dmMsgId, dmResv);

    // 3) Autor degradado a viewer
    d1.sqlite.prepare("UPDATE workspace_members SET role = 'viewer' WHERE workspace_id = ? AND user_id = ?").run(WS_ID, EDITOR_ID);
    await assertPutAndCommitBlocked(generalConvId, editorMsgId, genResv);
  });

  it("sanea nombres degenerados, controles C1 y sustitutos Unicode rotos en sanitizeAttachmentFileName y en todo el flujo reserve → PUT → commit → GET (200 OK)", async () => {
    expect(sanitizeAttachmentFileName(".")).toBe("adjunto");
    expect(sanitizeAttachmentFileName("..")).toBe("adjunto");
    expect(sanitizeAttachmentFileName("foo/..")).toBe("adjunto");
    expect(sanitizeAttachmentFileName("foo/.")).toBe("adjunto");
    expect(sanitizeAttachmentFileName("  ..  ")).toBe("adjunto");
    expect(sanitizeAttachmentFileName(`.${" ".repeat(119)}x`)).toBe("adjunto");
    expect(sanitizeAttachmentFileName("nombre\u0085.png")).toBe("nombre_.png");
    expect(sanitizeAttachmentFileName("ctrl\u0080\u009f.png")).toBe("ctrl__.png");
    expect(sanitizeAttachmentFileName("malo\uD800.png")).toBe("malo\uFFFD.png");
    expect(sanitizeAttachmentFileName(`${"a".repeat(119)}😀`)).toBe(`${"a".repeat(119)}\uFFFD`);

    actAs(EDITOR_ID);
    const png = makePng(8, 8);
    const trickyCases: Array<{ raw: string; expected: string }> = [
      { raw: ".", expected: "adjunto" },
      { raw: "..", expected: "adjunto" },
      { raw: "foo/..", expected: "adjunto" },
      { raw: "nombre\u0085.png", expected: "nombre_.png" },
      { raw: "malo\uD800.png", expected: "malo\uFFFD.png" },
    ];

    for (const { raw, expected } of trickyCases) {
      const { attachment } = await uploadAndCommit({
        msgId: editorMsgId,
        fileName: raw,
        mimeType: "image/png",
        bytes: png,
      });
      expect(attachment.fileName).toBe(expected);

      const inlineRes = await GET(new Request(`${ORIGIN}${attachment.url}`));
      expect(inlineRes.status).toBe(200);
      expect(inlineRes.headers.get("content-disposition")).toMatch(/^inline; filename="[^"]+"; filename\*=UTF-8''/);

      const dlRes = await GET(new Request(`${ORIGIN}${attachment.downloadUrl}`));
      expect(dlRes.status).toBe(200);
      expect(dlRes.headers.get("content-disposition")).toMatch(/^attachment; filename="[^"]+"; filename\*=UTF-8''/);
    }

    // Defensa en profundidad en GET: incluso ante filas legadas o corruptas en D1, nunca responde 500
    const { attachment: legacyAtt } = await uploadAndCommit({
      msgId: editorMsg2Id,
      fileName: "normal.png",
      mimeType: "image/png",
      bytes: png,
    });
    for (const dirtyName of [".", "..", "nombre\u0085.png", "malo\uD800.png"]) {
      d1.sqlite.prepare("UPDATE chat_attachments SET file_name = ? WHERE id = ?").run(dirtyName, legacyAtt.id);
      const res = await GET(new Request(`${ORIGIN}${legacyAtt.downloadUrl}`));
      expect(res.status).toBe(200);
      expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="[^"]+"; filename\*=UTF-8''/);
    }
  });

  it("lanzamiento general (PRD 2.5): abre el chat a agencias, pero un espacio personal o una persona ajena no obtienen acceso", async () => {
    const PERSONAL_ID = "22222222-2222-4222-8222-222222222222";
    const ts = new Date().toISOString();
    d1.sqlite.prepare("INSERT INTO workspaces (id, name, slug, kind, created_at, updated_at) VALUES (?, 'Personal', 'personal-ajeno', 'personal', ?, ?)").run(PERSONAL_ID, ts, ts);
    d1.sqlite.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)").run(PERSONAL_ID, OUTSIDER_ID, ts);
    delete process.env.HUBLY_CHAT_PILOT_WORKSPACE_IDS;
    process.env.HUBLY_CHAT_ROLLOUT = "general";
    try {
      actAs(OUTSIDER_ID);
      // En su espacio personal no hay chat: ni arranque de #general ni reserva de adjuntos.
      const boot = await chatPOST(chatRequest({ kind: "bootstrap", workspaceId: PERSONAL_ID }));
      expect(boot.status).toBeGreaterThanOrEqual(400);
      const ownReserve = await POST(jsonRequest({
        op: "reserve", workspaceId: PERSONAL_ID, conversationId: crypto.randomUUID(), messageId: crypto.randomUUID(),
        files: [{ fileName: "a.png", mimeType: "image/png", byteSize: 100 }],
      }));
      expect(ownReserve.status).toBeGreaterThanOrEqual(400);
      // Tampoco entra en la conversación de una agencia de la que no es miembro.
      const foreign = await POST(jsonRequest({
        op: "reserve", workspaceId: WS_ID, conversationId: generalConvId, messageId: editorMsgId,
        files: [{ fileName: "a.png", mimeType: "image/png", byteSize: 100 }],
      }));
      expect(foreign.status).toBeGreaterThanOrEqual(400);
      expect(d1.sqlite.prepare("SELECT count(*) AS n FROM chat_attachment_reservations").get()).toEqual({ n: 0 });

      // La agencia, en cambio, sí funciona sin estar en la lista.
      actAs(EDITOR_ID);
      const ok = await POST(jsonRequest({
        op: "reserve", workspaceId: WS_ID, conversationId: generalConvId, messageId: editorMsgId,
        files: [{ fileName: "a.png", mimeType: "image/png", byteSize: 100 }],
      }));
      expect(ok.status).toBe(200);
    } finally {
      delete process.env.HUBLY_CHAT_ROLLOUT;
    }
  });
});
