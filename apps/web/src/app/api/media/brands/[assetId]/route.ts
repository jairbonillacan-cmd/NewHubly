import {
  buildSafeContentDisposition,
  ContentAccessError,
  ContentRequestError,
  type StorageReadableStream,
} from "@hubly/application";
import { safeIdentifierSchema } from "@hubly/contracts";
import { SessionExpiredError } from "../../../../../server/composition/auth";
import {
  deleteBrandMediaAsset,
  streamVerifiedBrandMediaBinary,
} from "../../../../../server/composition/brand-media";
import { sanitizeAttachmentFileName } from "../../../../../server/composition/chat-attachments";
import { isSameOriginRequest } from "../../../../../server/composition/http";

export const dynamic = "force-dynamic";

const PRIVATE_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
} as const;

const json = (value: unknown, status = 200) => Response.json(value, { status, headers: PRIVATE_HEADERS });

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

function failed(error: unknown): Response {
  if (error instanceof SessionExpiredError) return json({ error: "Tu sesión caducó." }, 401);
  if (error instanceof ContentAccessError) {
    if (error.code === "UNAUTHENTICATED") return json({ error: "Tu sesión caducó." }, 401);
    if (error.code === "FORBIDDEN") return json({ error: error.message }, 403);
    return json({ error: "Medio no disponible." }, 404);
  }
  if (error instanceof ContentRequestError) {
    return json({ error: error.message }, error.reason === "conflict" ? 409 : 400);
  }
  console.error("[api/media/brands/[assetId]] fallo inesperado", { name: (error as Error | null)?.name });
  return json({ error: "No se pudo procesar el medio solicitado." }, 500);
}

/**
 * Entrega binaria privada en streaming con verificación de cabecera `0..23` y soporte HTTP `Range` (`206` / `416`).
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ assetId: string }> },
): Promise<Response> {
  const { assetId } = await context.params;
  const search = new URL(request.url).searchParams;
  const workspaceId = safeIdentifierSchema.safeParse(search.get("workspaceId"));
  const validAssetId = safeIdentifierSchema.safeParse(assetId);
  if (!workspaceId.success || !validAssetId.success) {
    return json({ error: "Medio no disponible." }, 404);
  }

  const requestHeaders = request.headers.has("cookie") ? request.headers : undefined;
  const download = search.get("download") === "1" || search.get("download") === "true";

  try {
    const result = await streamVerifiedBrandMediaBinary({
      workspaceId: workspaceId.data,
      assetId: validAssetId.data,
      rangeHeader: request.headers.get("range"),
      requestHeaders,
    });

    if (result.kind === "unsatisfiable") {
      return new Response(null, {
        status: 416,
        headers: {
          ...PRIVATE_HEADERS,
          "Accept-Ranges": "bytes",
          "Content-Range": `bytes */${result.totalSize}`,
        },
      });
    }

    const disposition = buildSafeContentDisposition(sanitizeAttachmentFileName(result.fileName), !download);
    const commonHeaders: Record<string, string> = {
      ...PRIVATE_HEADERS,
      "Content-Type": result.mimeType,
      "Content-Disposition": disposition,
      "Content-Security-Policy": "sandbox",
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
    return failed(error);
  }
}

/** Borrado seguro (mismo origen + orden D1 -> R2). */
export async function DELETE(
  request: Request,
  context: { params: Promise<{ assetId: string }> },
): Promise<Response> {
  if (!isSameOriginRequest(request)) return json({ error: "La solicitud de medios no está permitida." }, 403);
  const { assetId } = await context.params;
  const search = new URL(request.url).searchParams;
  const workspaceId = safeIdentifierSchema.safeParse(search.get("workspaceId"));
  const validAssetId = safeIdentifierSchema.safeParse(assetId);
  if (!workspaceId.success || !validAssetId.success) {
    return json({ error: "Medio no disponible." }, 404);
  }

  const requestHeaders = request.headers.has("cookie") ? request.headers : undefined;
  try {
    await deleteBrandMediaAsset({
      workspaceId: workspaceId.data,
      assetId: validAssetId.data,
      requestHeaders,
    });
    return json({ deleted: true });
  } catch (error) {
    return failed(error);
  }
}
