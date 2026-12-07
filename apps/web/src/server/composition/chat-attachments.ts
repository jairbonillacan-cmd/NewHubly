import "server-only";
import {
  ChatAccessError,
  chatAttachmentFinalKey,
  chatAttachmentQuarantineKey,
  isValidStorageUuid,
} from "@hubly/application";
import {
  D1ChatAttachmentRepository,
  TenantDb,
  type D1ChatAttachmentMimeType,
  type D1ChatAttachmentReservation,
} from "@hubly/db";
import { getVerifiedServerSession } from "./auth";
import { isChatEnabledInRuntime } from "./chat";
import { getD1Database } from "./d1-runtime";
import { getStoragePort, resolveStorageRuntime } from "./storage";
import { sanitizeWallpaperImage, sniffWallpaperType, WallpaperImageError } from "./wallpaper-image";

export const CHAT_ATTACHMENTS_ENDPOINT = "/api/chat/attachments";
export const CHAT_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
export const CHAT_ATTACHMENT_MAX_COUNT = 5;
export type ChatAttachmentMimeType = D1ChatAttachmentMimeType;
const ALLOWED_MIMES = new Set<ChatAttachmentMimeType>(["image/jpeg", "image/png", "image/webp", "image/gif", "application/pdf"]);

export class ChatAttachmentError extends Error {
  constructor(message: string) { super(message); this.name = "ChatAttachmentError"; }
}
export interface SanitizedChatAttachment {
  bytes: Uint8Array; mimeType: ChatAttachmentMimeType; fileName: string; byteSize: number; width: number | null; height: number | null;
}
export interface ReservedChatAttachmentUpload {
  id: string; fileName: string; mimeType: ChatAttachmentMimeType; byteSize: number; quarantinePath: string; signedUrl: string; token: string;
}
export interface SignedChatAttachment {
  id: string; messageId: string; fileName: string; mimeType: ChatAttachmentMimeType;
  byteSize: number; width: number | null; height: number | null; url: string; downloadUrl: string;
}
export interface VerifiedChatAttachmentBinary {
  bytes: Uint8Array;
  mimeType: ChatAttachmentMimeType;
  fileName: string;
}

// Los enlaces normales (/URI) se admiten; se rechazan acciones automáticas, archivos incrustados y objetos comprimidos.
const PDF_DANGER_RE = /\/(?:JavaScript|JS|Launch|OpenAction|AA|EmbeddedFiles?|RichMedia|ObjStm|SubmitForm|ImportData|GoToR|GoToE|XFA)(?![A-Za-z0-9_])/;
export const CHAT_ATTACHMENT_PDF_REJECTED_MESSAGE = "Este PDF trae acciones automáticas, archivos incrustados u objetos comprimidos que no podemos revisar. Expórtalo de nuevo como PDF sencillo.";
const ascii = (text: string) => Array.from(text, (c) => c.charCodeAt(0));
const startsWith = (b: Uint8Array, sig: readonly number[], off = 0) => b.length >= off + sig.length && sig.every((v, i) => b[off + i] === v);
const invalidFile = (msg = "El archivo no es una imagen (JPEG, PNG, WebP, GIF) ni un PDF válido.") => new ChatAttachmentError(msg);
export const chatAttachmentObjectPath = (wsId: string, convId: string, attId: string) => chatAttachmentFinalKey(wsId, convId, attId);
export const chatAttachmentQuarantinePath = (wsId: string, convId: string, attId: string) => chatAttachmentQuarantineKey(wsId, convId, attId);

function buildAttachmentUrls(workspaceId: string, conversationId: string, attachmentId: string): { url: string; downloadUrl: string } {
  const params = new URLSearchParams({
    workspaceId: workspaceId.trim().toLowerCase(),
    conversationId: conversationId.trim().toLowerCase(),
    attachmentId: attachmentId.trim().toLowerCase(),
  });
  const url = `${CHAT_ATTACHMENTS_ENDPOINT}?${params.toString()}`;
  params.set("download", "1");
  return { url, downloadUrl: `${CHAT_ATTACHMENTS_ENDPOINT}?${params.toString()}` };
}

function buildQuarantineUploadUrl(
  workspaceId: string,
  conversationId: string,
  messageId: string,
  reservationId: string,
): string {
  const params = new URLSearchParams({
    workspaceId: workspaceId.trim().toLowerCase(),
    conversationId: conversationId.trim().toLowerCase(),
    messageId: messageId.trim().toLowerCase(),
    reservationId: reservationId.trim().toLowerCase(),
  });
  return `${CHAT_ATTACHMENTS_ENDPOINT}?${params.toString()}`;
}

export function sanitizeAttachmentFileName(raw: string): string {
  const cleaned = (raw.toWellFormed().split(/[/\\]/).pop() ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f"<>|?*:\\]/g, "_")
    .trim()
    .slice(0, 120)
    .trim()
    .toWellFormed();
  return cleaned.length > 0 && cleaned !== "." && cleaned !== ".." ? cleaned : "adjunto";
}

export function sniffChatAttachmentType(bytes: Uint8Array): ChatAttachmentMimeType | null {
  return sniffWallpaperType(bytes) ?? (startsWith(bytes, ascii("GIF87a")) || startsWith(bytes, ascii("GIF89a")) ? "image/gif" : startsWith(bytes, ascii("%PDF-")) ? "application/pdf" : null);
}

export function extractImageDimensions(bytes: Uint8Array, mime: "image/jpeg" | "image/png" | "image/webp"): { width: number; height: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (mime === "image/png") {
    if (bytes.length < 24 || view.getUint32(16) <= 0 || view.getUint32(20) <= 0) throw invalidFile();
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (mime === "image/jpeg") {
    let off = 2;
    while (off + 4 <= bytes.length) {
      if (bytes[off] !== 0xff) throw invalidFile();
      while (bytes[off + 1] === 0xff) off += 1;
      const m = bytes[off + 1]!;
      if (m === 0xd9 || m === 0xda) break;
      if ((m >= 0xd0 && m <= 0xd7) || m === 0x01) { off += 2; continue; }
      const len = (bytes[off + 2]! << 8) | bytes[off + 3]!;
      if (len < 2 || off + 2 + len > bytes.length) throw invalidFile();
      if ((m >= 0xc0 && m <= 0xc3) || (m >= 0xc5 && m <= 0xc7) || (m >= 0xc9 && m <= 0xcb) || (m >= 0xcd && m <= 0xcf)) {
        const height = (bytes[off + 5]! << 8) | bytes[off + 6]!, width = (bytes[off + 7]! << 8) | bytes[off + 8]!;
        if (len < 7 || width <= 0 || height <= 0) throw invalidFile();
        return { width, height };
      }
      off += 2 + len;
    }
    throw invalidFile();
  }
  const fourcc = String.fromCharCode(...bytes.subarray(12, 16));
  if (fourcc === "VP8X" && bytes.length >= 30) return { width: 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16)), height: 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16)) };
  if (fourcc === "VP8L" && bytes.length >= 25 && bytes[20] === 0x2f) { const bits = view.getUint32(21, true); return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 }; }
  if (fourcc === "VP8 " && bytes.length >= 30 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
  throw invalidFile();
}

export function stripGif(bytes: Uint8Array): { bytes: Uint8Array; width: number; height: number } {
  if (bytes.length < 14) throw invalidFile();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint16(6, true), height = view.getUint16(8, true), packed = bytes[10]!;
  let off = 13 + ((packed & 0x80) !== 0 ? 3 * (1 << ((packed & 0x07) + 1)) : 0);
  if (width <= 0 || height <= 0 || off >= bytes.length) throw invalidFile();
  const parts: Uint8Array[] = [bytes.subarray(0, off)];
  let hasFrame = false;
  const skipBlocks = (start: number): number => {
    for (let p = start; p < bytes.length; ) { const s = bytes[p]!; p += 1; if (s === 0) return p; p += s; }
    throw invalidFile();
  };
  while (off < bytes.length) {
    const tag = bytes[off]!;
    if (tag === 0x3b && hasFrame) {
      parts.push(Uint8Array.of(0x3b));
      const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
      let pos = 0; for (const p of parts) { out.set(p, pos); pos += p.length; }
      return { bytes: out, width, height };
    }
    if (tag === 0x21 && bytes[off + 1] !== undefined) {
      const label = bytes[off + 1]!, end = skipBlocks(off + 2);
      if (label === 0xf9 || (label === 0xff && off + 14 <= end && startsWith(bytes, ascii("NETSCAPE2.0"), off + 3))) parts.push(bytes.subarray(off, end));
      off = end; continue;
    }
    if (tag === 0x2c && off + 10 <= bytes.length) {
      const lp = bytes[off + 9]!, lzw = off + 10 + ((lp & 0x80) !== 0 ? 3 * (1 << ((lp & 0x07) + 1)) : 0);
      if (lzw >= bytes.length) throw invalidFile();
      const end = skipBlocks(lzw + 1);
      parts.push(bytes.subarray(off, end)); hasFrame = true; off = end; continue;
    }
    throw invalidFile();
  }
  throw invalidFile();
}

function sanitizePdf(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 16 || !startsWith(bytes, ascii("%PDF-"))) throw invalidFile();
  const text = new TextDecoder("latin1").decode(bytes), eof = text.lastIndexOf("%%EOF");
  if (eof < 0 || bytes.length - eof > 1024) throw invalidFile();
  const decoded = text.replace(/\x23([0-9a-fA-F]{2})/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
  if (PDF_DANGER_RE.test(text) || PDF_DANGER_RE.test(decoded)) {
    throw invalidFile(CHAT_ATTACHMENT_PDF_REJECTED_MESSAGE);
  }
  let end = eof + 5;
  while (end < bytes.length && (bytes[end] === 0x0a || bytes[end] === 0x0d)) end += 1;
  return bytes.subarray(0, end);
}

export function sanitizeChatAttachment(input: Uint8Array, rawName = "adjunto"): SanitizedChatAttachment {
  if (input.length === 0) throw invalidFile();
  if (input.length > CHAT_ATTACHMENT_MAX_BYTES) throw new ChatAttachmentError("El archivo supera el límite de 10 MB.");
  const mimeType = sniffChatAttachmentType(input);
  if (!mimeType) throw invalidFile();
  const fileName = sanitizeAttachmentFileName(rawName);
  if (mimeType === "image/jpeg" || mimeType === "image/png" || mimeType === "image/webp") {
    try {
      const { bytes } = sanitizeWallpaperImage(input, CHAT_ATTACHMENT_MAX_BYTES);
      return { bytes, mimeType, fileName, byteSize: bytes.length, ...extractImageDimensions(bytes, mimeType) };
    } catch (error) { throw error instanceof WallpaperImageError ? new ChatAttachmentError(error.message) : error; }
  }
  if (mimeType === "image/gif") { const { bytes, width, height } = stripGif(input); return { bytes, mimeType, fileName, byteSize: bytes.length, width, height }; }
  const bytes = sanitizePdf(input);
  return { bytes, mimeType, fileName, byteSize: bytes.length, width: null, height: null };
}

async function openAttachmentRepo(workspaceId: string, requestHeaders?: Headers): Promise<D1ChatAttachmentRepository> {
  const { claims } = await getVerifiedServerSession(requestHeaders);
  if (!(await isChatEnabledInRuntime(workspaceId))) throw new ChatAccessError();
  const tenant = new TenantDb(await getD1Database(), { userId: claims.sub });
  return new D1ChatAttachmentRepository(tenant, workspaceId);
}

export async function reserveChatAttachmentUploads(params: {
  workspaceId: string; conversationId: string; messageId: string;
  files: ReadonlyArray<{ fileName: string; mimeType: string; byteSize: number }>;
  requestHeaders?: Headers | undefined;
}): Promise<ReservedChatAttachmentUpload[]> {
  const { workspaceId, conversationId, messageId, files, requestHeaders } = params;
  if (!isValidStorageUuid(workspaceId) || !isValidStorageUuid(conversationId) || !isValidStorageUuid(messageId)) {
    throw new ChatAttachmentError("Identificadores de mensaje o conversación inválidos.");
  }
  const attRepo = await openAttachmentRepo(workspaceId, requestHeaders);
  if (files.length === 0 || files.length > CHAT_ATTACHMENT_MAX_COUNT) {
    throw new ChatAttachmentError("Puedes adjuntar entre 1 y 5 archivos por mensaje.");
  }
  const specs = files.map((f) => {
    if (!ALLOWED_MIMES.has(f.mimeType as ChatAttachmentMimeType)) throw invalidFile();
    if (!Number.isFinite(f.byteSize) || f.byteSize <= 0) throw invalidFile();
    if (f.byteSize > CHAT_ATTACHMENT_MAX_BYTES) throw new ChatAttachmentError("El archivo supera el límite de 10 MB.");
    return { fileName: sanitizeAttachmentFileName(f.fileName), mimeType: f.mimeType as ChatAttachmentMimeType, byteSize: Math.trunc(f.byteSize) };
  });

  const { port: storage, supportsDirectPresignedUpload } = await resolveStorageRuntime();

  // Antes de que la reserva nueva borre las vencidas en D1, se borran sus objetos de R2 (no bloqueante).
  try {
    const expiredPaths = await attRepo.listExpiredReservationPaths(conversationId, messageId);
    if (expiredPaths.length > 0) await storage.deleteMany(expiredPaths);
  } catch { /* La limpieza de reservas vencidas no impide reservar. */ }

  const rows: D1ChatAttachmentReservation[] = [];
  try {
    for (const s of specs) {
      const reserved = await attRepo.reserveAttachment({
        conversationId,
        messageId,
        fileName: s.fileName,
        mimeType: s.mimeType,
        byteSize: s.byteSize,
      });
      rows.push(reserved);
    }
  } catch (error) {
    await Promise.all(rows.map((r) => attRepo.deleteReservation(conversationId, messageId, r.id).catch(() => undefined)));
    throw error;
  }

  try {
    return await Promise.all(
      rows.map(async (r): Promise<ReservedChatAttachmentUpload> => {
        const signedUrl = supportsDirectPresignedUpload
          ? (await storage.createPresignedUploadUrl({
              key: r.quarantinePath,
              contentType: r.mimeType,
              contentLength: r.byteSize,
            })).url
          : buildQuarantineUploadUrl(workspaceId, conversationId, messageId, r.id);
        return {
          id: r.id,
          fileName: r.fileName,
          mimeType: r.mimeType,
          byteSize: r.byteSize,
          quarantinePath: r.quarantinePath,
          signedUrl,
          token: "",
        };
      }),
    );
  } catch {
    await Promise.all(rows.map((r) => attRepo.deleteReservation(conversationId, messageId, r.id).catch(() => undefined)));
    throw new ChatAccessError();
  }
}

async function readBoundedBody(request: Request, maxBytes: number): Promise<Uint8Array> {
  if (!request.body) {
    const buf = new Uint8Array(await request.arrayBuffer());
    if (buf.byteLength > maxBytes) throw new ChatAttachmentError("El archivo supera el tamaño reservado.");
    return buf;
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new ChatAttachmentError("El archivo supera el tamaño reservado.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Recibe un `PUT` same-origin autenticado directo a cuarentena en R2 (`quarantine/{ws}/{conv}/{id}`)
 * cuando el despliegue opera en modo binding puro (`env.MEDIA_BUCKET`) sin credenciales S3.
 */
export async function uploadChatAttachmentToQuarantine(request: Request): Promise<{ id: string }> {
  const params = new URL(request.url).searchParams;
  const workspaceId = params.get("workspaceId") ?? "";
  const conversationId = params.get("conversationId") ?? "";
  const messageId = params.get("messageId") ?? "";
  const reservationId = params.get("reservationId") ?? "";
  if (
    !isValidStorageUuid(workspaceId)
    || !isValidStorageUuid(conversationId)
    || !isValidStorageUuid(messageId)
    || !isValidStorageUuid(reservationId)
  ) {
    throw new ChatAttachmentError("Identificadores de reserva o mensaje inválidos.");
  }

  const requestHeaders = request.headers.has("cookie") ? request.headers : undefined;
  const attRepo = await openAttachmentRepo(workspaceId, requestHeaders);
  const reservation = await attRepo.findActiveReservation(conversationId, messageId, reservationId);
  if (!reservation) throw new ChatAccessError();

  const reqContentType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!reqContentType || reqContentType !== reservation.mimeType) {
    throw new ChatAttachmentError("El tipo de contenido no coincide con la reserva del archivo.");
  }

  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const trimmedLen = contentLengthHeader.trim();
    if (!/^\d+$/.test(trimmedLen)) {
      throw new ChatAttachmentError("Tamaño de archivo inválido.");
    }
    const declaredSize = Number(trimmedLen);
    if (
      !Number.isSafeInteger(declaredSize)
      || declaredSize <= 0
      || declaredSize > CHAT_ATTACHMENT_MAX_BYTES
      || declaredSize !== reservation.byteSize
    ) {
      throw new ChatAttachmentError("El tamaño del archivo no coincide con la reserva.");
    }
  }

  const maxAllowed = Math.min(reservation.byteSize, CHAT_ATTACHMENT_MAX_BYTES);
  const bytes = await readBoundedBody(request, maxAllowed);
  if (bytes.byteLength <= 0 || bytes.byteLength > CHAT_ATTACHMENT_MAX_BYTES || bytes.byteLength !== reservation.byteSize) {
    throw new ChatAttachmentError("El tamaño del archivo no coincide con la reserva.");
  }

  const storage = await getStoragePort();
  await storage.put(reservation.quarantinePath, bytes, {
    contentType: reservation.mimeType,
    cacheControl: "private, no-store",
  });
  return { id: reservation.id };
}

export async function commitChatAttachmentUploads(params: {
  workspaceId: string; conversationId: string; messageId: string; reservationIds: readonly string[];
  requestHeaders?: Headers | undefined;
}): Promise<SignedChatAttachment[]> {
  const { workspaceId, conversationId, messageId, reservationIds, requestHeaders } = params;
  if (!isValidStorageUuid(workspaceId) || !isValidStorageUuid(conversationId) || !isValidStorageUuid(messageId)) {
    throw new ChatAttachmentError("Identificadores de mensaje o conversación inválidos.");
  }
  if (
    reservationIds.length === 0
    || reservationIds.length > CHAT_ATTACHMENT_MAX_COUNT
    || new Set(reservationIds).size !== reservationIds.length
    || !reservationIds.every((id) => isValidStorageUuid(id))
  ) {
    throw new ChatAttachmentError("Reservas de adjuntos inválidas.");
  }

  const attRepo = await openAttachmentRepo(workspaceId, requestHeaders);
  const reserved: D1ChatAttachmentReservation[] = [];
  for (const id of reservationIds) {
    const row = await attRepo.findActiveReservation(conversationId, messageId, id);
    if (!row) throw new ChatAccessError();
    reserved.push(row);
  }

  const storage = await getStoragePort();
  const quarantinePaths = reserved.map((r) => r.quarantinePath);
  const uploadedFinalPaths: string[] = [];
  const confirmedFinalPaths = new Set<string>();
  const confirmedIds = new Set<string>();
  const prepared: Array<SanitizedChatAttachment & { id: string; finalPath: string }> = [];

  try {
    for (const r of reserved) {
      const quarantined = await storage.get(r.quarantinePath);
      if (!quarantined) throw new ChatAttachmentError("No se encontró el archivo subido en cuarentena.");
      const clean = sanitizeChatAttachment(quarantined.bytes, r.fileName);
      try {
        await storage.put(r.finalPath, clean.bytes, {
          contentType: clean.mimeType,
          cacheControl: "private, no-store",
          onlyIfNotExists: true,
        });
      } catch {
        throw new ChatAccessError();
      }
      uploadedFinalPaths.push(r.finalPath);
      prepared.push({ id: r.id, finalPath: r.finalPath, ...clean });
    }
    for (const item of prepared) {
      await attRepo.confirmAttachment({
        conversationId,
        messageId,
        reservationId: item.id,
        fileName: item.fileName,
        mimeType: item.mimeType,
        byteSize: Math.trunc(item.byteSize),
        width: item.width,
        height: item.height,
      });
      confirmedFinalPaths.add(item.finalPath);
      confirmedIds.add(item.id);
    }
  } catch (error) {
    const rollbackPaths = [
      ...quarantinePaths,
      ...uploadedFinalPaths.filter((p) => !confirmedFinalPaths.has(p)),
    ];
    if (rollbackPaths.length > 0) {
      await storage.deleteMany(rollbackPaths).catch(() => undefined);
    }
    await Promise.all(
      reserved
        .filter((r) => !confirmedIds.has(r.id))
        .map((r) => attRepo.deleteReservation(conversationId, messageId, r.id).catch(() => undefined)),
    );
    throw error;
  }

  // Registro correcto: la copia sin sanear se borra de cuarentena en R2 (no bloqueante; la Lifecycle Rule de 24 h actúa como red de seguridad).
  await storage.deleteMany(quarantinePaths).then(
    (result) => {
      if (result.failed.length > 0) {
        console.error("[chat-attachments] cuarentena no borrada por completo tras registrar", {
          pending: result.failed.length,
          paths: quarantinePaths.length,
        });
      }
    },
    (error: unknown) => {
      console.error("[chat-attachments] no se pudo borrar la cuarentena tras registrar", {
        name: (error as Error | null)?.name,
        paths: quarantinePaths.length,
      });
    },
  );

  return prepared.map((item): SignedChatAttachment => ({
    id: item.id,
    messageId,
    fileName: item.fileName,
    mimeType: item.mimeType,
    byteSize: item.byteSize,
    width: item.width,
    height: item.height,
    ...buildAttachmentUrls(workspaceId, conversationId, item.id),
  }));
}

export class ChatAttachmentPurgeError extends Error {
  constructor() { super("No se pudieron borrar los archivos adjuntos del mensaje. Inténtalo de nuevo."); this.name = "ChatAttachmentPurgeError"; }
}

/**
 * Borra de R2 los archivos de un mensaje antes de retirarlo. `D1ChatAttachmentRepository.listMessagePurgePaths`
 * verifica atómicamente autoría y escritura en D1; si cualquier ruta `requiredFinalPaths` falla al borrarse,
 * lanza `ChatAttachmentPurgeError` y el mensaje NO se retira.
 */
export async function purgeMessageAttachmentsFromStorage(
  workspaceId: string,
  conversationId: string,
  messageId: string,
  requestHeaders?: Headers,
): Promise<string[]> {
  if (!isValidStorageUuid(workspaceId) || !isValidStorageUuid(conversationId) || !isValidStorageUuid(messageId)) {
    throw new ChatAttachmentError("Identificadores de mensaje o conversación inválidos.");
  }
  const attRepo = await openAttachmentRepo(workspaceId, requestHeaders);
  const { requiredFinalPaths, optionalPaths } = await attRepo.listMessagePurgePaths(conversationId, messageId);
  const paths = [...new Set([...requiredFinalPaths, ...optionalPaths])];
  if (paths.length === 0) return [];

  const storage = await getStoragePort();
  let result: { deleted: string[]; failed: string[] };
  try {
    result = await storage.deleteMany(paths);
  } catch {
    throw new ChatAttachmentPurgeError();
  }
  const failedSet = new Set(result.failed);
  const deletedSet = new Set(result.deleted);
  if (requiredFinalPaths.some((p) => failedSet.has(p) || !deletedSet.has(p))) {
    throw new ChatAttachmentPurgeError();
  }
  return paths;
}

export const CHAT_ATTACHMENTS_BATCH_MAX = 50;

/**
 * URLs privadas autenticadas de los adjuntos de varios mensajes de una conversación en una sola consulta (#259).
 * `D1ChatAttachmentRepository.listConversationAttachments` limita la lectura a conversaciones visibles y mensajes no retirados.
 */
export async function listSignedChatAttachmentsForMessages(params: {
  workspaceId: string; conversationId: string; messageIds: readonly string[];
  requestHeaders?: Headers | undefined;
}): Promise<Record<string, SignedChatAttachment[]>> {
  const { workspaceId, conversationId, messageIds, requestHeaders } = params;
  if (!isValidStorageUuid(workspaceId) || !isValidStorageUuid(conversationId)) {
    throw new ChatAttachmentError("Identificadores de mensaje o conversación inválidos.");
  }
  const ids = [...new Set(messageIds)];
  if (ids.length === 0 || ids.length > CHAT_ATTACHMENTS_BATCH_MAX || ids.some((id) => !isValidStorageUuid(id))) {
    throw new ChatAttachmentError("Identificadores de mensaje o conversación inválidos.");
  }
  const attRepo = await openAttachmentRepo(workspaceId, requestHeaders);
  const rows = await attRepo.listConversationAttachments(conversationId, ids);
  const out: Record<string, SignedChatAttachment[]> = {};
  for (const r of rows) {
    (out[r.messageId] ??= []).push({
      id: r.id,
      messageId: r.messageId,
      fileName: r.fileName,
      mimeType: r.mimeType,
      byteSize: r.byteSize,
      width: r.width,
      height: r.height,
      ...buildAttachmentUrls(workspaceId, conversationId, r.id),
    });
  }
  return out;
}

export async function listSignedChatMessageAttachments(params: {
  workspaceId: string; conversationId: string; messageId: string;
  requestHeaders?: Headers | undefined;
}): Promise<SignedChatAttachment[]> {
  const { workspaceId, conversationId, messageId, requestHeaders } = params;
  if (!isValidStorageUuid(workspaceId) || !isValidStorageUuid(conversationId) || !isValidStorageUuid(messageId)) {
    throw new ChatAttachmentError("Identificadores de mensaje o conversación inválidos.");
  }
  const attRepo = await openAttachmentRepo(workspaceId, requestHeaders);
  const rows = await attRepo.listMessageAttachments(conversationId, messageId);
  return rows.map((r): SignedChatAttachment => ({
    id: r.id,
    messageId: r.messageId,
    fileName: r.fileName,
    mimeType: r.mimeType,
    byteSize: r.byteSize,
    width: r.width,
    height: r.height,
    ...buildAttachmentUrls(workspaceId, conversationId, r.id),
  }));
}

/**
 * Carga binaria autenticada de un adjunto para `GET /api/chat/attachments?workspaceId=...&conversationId=...&attachmentId=...`.
 * Autoriza en D1 (`findAccessibleAttachment`) y valida firma binaria real antes de responder.
 */
export async function loadVerifiedChatAttachmentBinary(params: {
  workspaceId: string; conversationId: string; attachmentId: string;
  requestHeaders?: Headers | undefined;
}): Promise<VerifiedChatAttachmentBinary> {
  const { workspaceId, conversationId, attachmentId, requestHeaders } = params;
  if (!isValidStorageUuid(workspaceId) || !isValidStorageUuid(conversationId) || !isValidStorageUuid(attachmentId)) {
    throw new ChatAttachmentError("Identificadores de adjunto o conversación inválidos.");
  }
  const attRepo = await openAttachmentRepo(workspaceId, requestHeaders);
  const record = await attRepo.findAccessibleAttachment(attachmentId, conversationId);
  if (!record) throw new ChatAccessError();

  const storage = await getStoragePort();
  const object = await storage.get(record.objectPath);
  if (!object) throw new ChatAccessError();

  const sniffed = sniffChatAttachmentType(object.bytes);
  if (!sniffed || !ALLOWED_MIMES.has(record.mimeType) || sniffed !== record.mimeType) {
    throw new ChatAccessError();
  }
  return {
    bytes: object.bytes,
    mimeType: record.mimeType,
    fileName: record.fileName,
  };
}
