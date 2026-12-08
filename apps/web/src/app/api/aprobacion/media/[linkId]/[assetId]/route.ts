// Endpoint público sin sesión para servir medios firmados por HMAC-SHA256 con soporte Range/206 (ADR 0018 §4).
import { buildSafeContentDisposition, type StorageReadableStream } from "@hubly/application";
import {
  PUBLIC_APPROVAL_HEADERS,
  streamPublicApprovalMedia,
} from "../../../../../../server/composition/approval-public";

export const dynamic = "force-dynamic";

const MEDIA_BASE_HEADERS = {
  ...PUBLIC_APPROVAL_HEADERS,
  "Content-Security-Policy": "sandbox",
  "Cross-Origin-Resource-Policy": "same-origin",
} as const;

const jsonError = (message: string, status: number) =>
  Response.json({ error: message }, { status, headers: MEDIA_BASE_HEADERS });

function toWebReadableStream(source: StorageReadableStream): ReadableStream<Uint8Array> {
  if (typeof ReadableStream !== "undefined" && source instanceof ReadableStream) {
    return source as ReadableStream<Uint8Array>;
  }
  const reader = source.getReader();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) {
        controller.close();
        return;
      }
      if (value) controller.enqueue(value);
    },
    async cancel() {
      await reader.cancel().catch(() => undefined);
    },
  });
}

export async function GET(
  request: Request,
  context: { params: Promise<{ linkId: string; assetId: string }> },
): Promise<Response> {
  const { linkId, assetId } = await context.params;
  const search = new URL(request.url).searchParams;
  const exp = search.get("exp");
  const sig = search.get("sig");

  try {
    const result = await streamPublicApprovalMedia({
      linkId,
      assetId,
      exp,
      sig,
      rangeHeader: request.headers.get("range"),
    });

    if (result.kind === "forbidden") {
      return jsonError("Enlace de medio inválido o caducado.", 403);
    }
    if (result.kind === "not_found") {
      return jsonError("Medio no disponible.", 404);
    }
    if (result.kind === "unsatisfiable") {
      return new Response(null, {
        status: 416,
        headers: {
          ...MEDIA_BASE_HEADERS,
          "Accept-Ranges": "bytes",
          "Content-Range": `bytes */${result.totalSize}`,
        },
      });
    }

    const commonHeaders: Record<string, string> = {
      ...MEDIA_BASE_HEADERS,
      "Content-Type": result.mimeType,
      "Content-Disposition": buildSafeContentDisposition(result.fileName, true),
      "Accept-Ranges": "bytes",
    };

    if (result.kind === "partial") {
      return new Response(toWebReadableStream(result.body), {
        status: 206,
        headers: {
          ...commonHeaders,
          "Content-Range": `bytes ${result.offset}-${result.end}/${result.totalSize}`,
          "Content-Length": String(result.length),
        },
      });
    }

    return new Response(toWebReadableStream(result.body), {
      status: 200,
      headers: {
        ...commonHeaders,
        "Content-Length": String(result.totalSize),
      },
    });
  } catch (error) {
    console.error("[api/aprobacion/media] fallo inesperado", { name: (error as Error | null)?.name });
    return jsonError("No se pudo cargar el medio solicitado.", 500);
  }
}
