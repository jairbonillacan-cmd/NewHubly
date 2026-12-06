import { buildSafeContentDisposition, ChatAccessError, ChatRequestError } from "@hubly/application";
import { SessionExpiredError } from "../../../../server/composition/auth";
import {
  ChatAttachmentError,
  commitChatAttachmentUploads,
  listSignedChatAttachmentsForMessages,
  listSignedChatMessageAttachments,
  loadVerifiedChatAttachmentBinary,
  reserveChatAttachmentUploads,
  sanitizeAttachmentFileName,
  uploadChatAttachmentToQuarantine,
} from "../../../../server/composition/chat-attachments";
import { isJsonContentType, isSameOriginRequest } from "../../../../server/composition/http";

export const dynamic = "force-dynamic";
const privateHeaders = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const json = (value: unknown, status = 200) => Response.json(value, { status, headers: privateHeaders });

function failed(error: unknown): Response {
  if (error instanceof SessionExpiredError) return json({ error: "Tu sesión caducó." }, 401);
  if (error instanceof ChatAccessError) return json({ error: "Chat o adjunto no disponible." }, 404);
  if (error instanceof ChatAttachmentError) return json({ error: error.message }, 400);
  if (error instanceof ChatRequestError) return json({ error: error.message }, error.reason === "conflict" ? 409 : error.reason === "rate-limit" ? 429 : 400);
  const failure = error as { code?: unknown; cause?: { code?: unknown } } | null;
  switch (failure?.cause?.code ?? failure?.code) {
    case "42501": return json({ error: "Chat o adjunto no disponible." }, 404);
    case "P0429": return json({ error: "Vas demasiado rápido. Espera un momento y vuelve a intentarlo." }, 429);
    case "22023": case "23514": return json({ error: "El archivo adjunto no es válido o supera el límite permitido." }, 400);
    default:
      console.error("[chat-attachments] fallo inesperado", { name: (error as Error | null)?.name, code: failure?.cause?.code ?? failure?.code });
      return json({ error: "No se pudo procesar el archivo adjunto." }, 500);
  }
}

export async function GET(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const requestHeaders = request.headers.has("cookie") ? request.headers : undefined;
  try {
    const attachmentId = params.get("attachmentId");
    if (attachmentId !== null) {
      const media = await loadVerifiedChatAttachmentBinary({
        workspaceId: params.get("workspaceId") ?? "",
        conversationId: params.get("conversationId") ?? "",
        attachmentId,
        requestHeaders,
      });
      const download = params.get("download") === "1" || params.get("download") === "true";
      const disposition = buildSafeContentDisposition(sanitizeAttachmentFileName(media.fileName), !download);
      return new Response(new Uint8Array(media.bytes), {
        status: 200,
        headers: {
          "Content-Type": media.mimeType,
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "private, no-store",
          "Content-Disposition": disposition,
          "Content-Security-Policy": "sandbox",
        },
      });
    }

    // Lote (#259): las URLs privadas de varios mensajes en una sola petición, para pintar el historial.
    const messageIds = (params.get("messageIds") ?? "").split(",").map((id) => id.trim()).filter(Boolean);
    if (messageIds.length > 0) {
      return json({ attachmentsByMessage: await listSignedChatAttachmentsForMessages({
        workspaceId: params.get("workspaceId") ?? "",
        conversationId: params.get("conversationId") ?? "",
        messageIds,
        requestHeaders,
      }) });
    }
    return json({ attachments: await listSignedChatMessageAttachments({
      workspaceId: params.get("workspaceId") ?? "",
      conversationId: params.get("conversationId") ?? "",
      messageId: params.get("messageId") ?? "",
      requestHeaders,
    }) });
  } catch (error) { return failed(error); }
}

// Subida autenticada same-origin a cuarentena en R2 (`quarantine/{ws}/{conv}/{id}`) en modo binding puro (`env.MEDIA_BUCKET`).
export async function PUT(request: Request): Promise<Response> {
  if (!isSameOriginRequest(request)) return json({ error: "La solicitud de adjuntos no está permitida." }, 403);
  try {
    const uploaded = await uploadChatAttachmentToQuarantine(request);
    return json({ ok: true, id: uploaded.id });
  } catch (error) { return failed(error); }
}

// Solo JSON: el archivo sube a cuarentena (URL prefirmada R2 o PUT same-origin) con op "reserve" y el servidor lo sanea al confirmar (op "commit").
export async function POST(request: Request): Promise<Response> {
  if (!isSameOriginRequest(request)) return json({ error: "La solicitud de adjuntos no está permitida." }, 403);
  if (!isJsonContentType(request)) {
    return json({ error: "La solicitud de adjuntos debe enviarse como JSON." }, 415);
  }
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "La solicitud de adjuntos no es válida." }, 400);
  const input = body as Record<string, unknown>;
  const workspaceId = String(input.workspaceId ?? ""), conversationId = String(input.conversationId ?? ""), messageId = String(input.messageId ?? "");
  const requestHeaders = request.headers.has("cookie") ? request.headers : undefined;
  try {
    if (input.op === "reserve") {
      const rawFiles: unknown[] = Array.isArray(input.files) ? input.files : [];
      return json({ reservations: await reserveChatAttachmentUploads({
        workspaceId, conversationId, messageId, requestHeaders,
        files: rawFiles.map((raw) => {
          const f = (raw ?? {}) as Record<string, unknown>;
          return { fileName: String(f.fileName ?? "adjunto"), mimeType: String(f.mimeType ?? ""), byteSize: Number(f.byteSize ?? 0) };
        }),
      }) });
    }
    if (input.op === "commit") {
      const reservationIds = Array.isArray(input.reservationIds) ? input.reservationIds.map(String) : [];
      return json({ attachments: await commitChatAttachmentUploads({ workspaceId, conversationId, messageId, reservationIds, requestHeaders }) });
    }
    return json({ error: "Operación de adjuntos no válida." }, 400);
  } catch (error) { return failed(error); }
}
