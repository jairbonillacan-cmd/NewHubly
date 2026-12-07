import { ContentAccessError, ContentRequestError, type BrandMediaFilter } from "@hubly/application";
import { brandMediaFilterSchema, safeIdentifierSchema } from "@hubly/contracts";
import { SessionExpiredError } from "../../../../server/composition/auth";
import {
  commitBrandMediaUpload,
  listBrandMediaLibrary,
  reserveBrandMediaUpload,
  uploadBrandMediaToQuarantine,
} from "../../../../server/composition/brand-media";
import { isJsonContentType, isSameOriginRequest } from "../../../../server/composition/http";

export const dynamic = "force-dynamic";

const PRIVATE_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
} as const;

const json = (value: unknown, status = 200) => Response.json(value, { status, headers: PRIVATE_HEADERS });

function parseOptionalBoolean(raw: string | null): { ok: true; value: boolean | undefined } | { ok: false } {
  if (raw === null || raw === "") return { ok: true, value: undefined };
  if (raw === "true" || raw === "1") return { ok: true, value: true };
  if (raw === "false" || raw === "0") return { ok: true, value: false };
  return { ok: false };
}

function parseOptionalInt(raw: string | null): { ok: true; value: number | undefined } | { ok: false } {
  if (raw === null || raw === "") return { ok: true, value: undefined };
  if (!/^\d+$/.test(raw)) return { ok: false };
  const n = Number(raw);
  return Number.isSafeInteger(n) ? { ok: true, value: n } : { ok: false };
}

function failed(error: unknown): Response {
  if (error instanceof SessionExpiredError) return json({ error: "Tu sesión caducó." }, 401);
  if (error instanceof ContentAccessError) {
    if (error.code === "UNAUTHENTICATED") return json({ error: "Tu sesión caducó." }, 401);
    if (error.code === "FORBIDDEN") return json({ error: error.message }, 403);
    // PILOT_DISABLED y NOT_FOUND comparten 404 uniforme (anti-oráculo).
    return json({ error: "Biblioteca de medios no disponible." }, 404);
  }
  if (error instanceof ContentRequestError) {
    return json({ error: error.message }, error.reason === "conflict" ? 409 : 400);
  }
  console.error("[api/media/brands] fallo inesperado", { name: (error as Error | null)?.name });
  return json({ error: "No se pudo procesar el medio solicitado." }, 500);
}

/** Lista los medios visibles de un espacio/marca junto con el uso de cuota. */
export async function GET(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const workspaceId = safeIdentifierSchema.safeParse(params.get("workspaceId"));
  if (!workspaceId.success) return json({ error: "El espacio de trabajo no es válido." }, 400);

  const includeArchived = parseOptionalBoolean(params.get("includeArchived"));
  const limit = parseOptionalInt(params.get("limit"));
  const offset = parseOptionalInt(params.get("offset"));
  if (!includeArchived.ok || !limit.ok || !offset.ok) {
    return json({ error: "Los filtros de medios no son válidos." }, 400);
  }

  const rawBrandId = params.get("brandId");
  const brandId = rawBrandId === null || rawBrandId === "" ? undefined : rawBrandId === "none" ? null : rawBrandId;
  const rawUsage = params.get("usage");
  const parsedFilter = brandMediaFilterSchema.safeParse({
    brandId,
    usage: rawUsage === null || rawUsage === "" ? undefined : rawUsage,
    includeArchived: includeArchived.value,
    limit: limit.value,
    offset: offset.value,
  });
  if (!parsedFilter.success) return json({ error: "Los filtros de medios no son válidos." }, 400);

  const filter = Object.fromEntries(
    Object.entries(parsedFilter.data).filter(([, v]) => v !== undefined),
  ) as BrandMediaFilter;
  const requestHeaders = request.headers.has("cookie") ? request.headers : undefined;

  try {
    const library = await listBrandMediaLibrary({
      workspaceId: workspaceId.data,
      filter,
      readOnly: false,
      requestHeaders,
    });
    return json(library);
  } catch (error) {
    return failed(error);
  }
}

/** Subida autenticada same-origin a cuarentena en R2 (`quarantine/{ws}/media/{id}`) en modo binding puro. */
export async function PUT(request: Request): Promise<Response> {
  if (!isSameOriginRequest(request)) return json({ error: "La solicitud de medios no está permitida." }, 403);
  try {
    const uploaded = await uploadBrandMediaToQuarantine(request);
    return json({ ok: true, id: uploaded.id });
  } catch (error) {
    return failed(error);
  }
}

/** Solo JSON + mismo origen: `op: "reserve"` (cuota atómica) y `op: "commit"` (saneo binario + promoción R2/D1). */
export async function POST(request: Request): Promise<Response> {
  if (!isSameOriginRequest(request)) return json({ error: "La solicitud de medios no está permitida." }, 403);
  if (!isJsonContentType(request)) {
    return json({ error: "La solicitud de medios debe enviarse como JSON." }, 415);
  }
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json({ error: "La solicitud de medios no es válida." }, 400);
  }
  const input = body as Record<string, unknown>;
  const rawWorkspaceId = input.workspaceId;
  if (typeof rawWorkspaceId !== "string" || !rawWorkspaceId) {
    return json({ error: "El espacio de trabajo no es válido." }, 400);
  }
  const workspaceId = rawWorkspaceId;
  const requestHeaders = request.headers.has("cookie") ? request.headers : undefined;

  try {
    if (input.op === "reserve") {
      const rawVisibility = input.visibility;
      const visibility = rawVisibility === "private" || rawVisibility === "workspace" ? rawVisibility : undefined;
      if (rawVisibility !== undefined && visibility === undefined) {
        return json({ error: "La visibilidad indicada no es válida." }, 400);
      }
      let brandId: string | null = null;
      if (input.brandId !== undefined && input.brandId !== null && input.brandId !== "") {
        if (typeof input.brandId !== "string") return json({ error: "La marca indicada no es válida." }, 400);
        brandId = input.brandId;
      }
      if (
        typeof input.fileName !== "string" ||
        input.fileName.trim().length === 0 ||
        typeof input.mimeType !== "string" ||
        typeof input.byteSize !== "number" ||
        !Number.isFinite(input.byteSize)
      ) {
        return json({ error: "Los metadatos del archivo no son válidos." }, 400);
      }
      const reservation = await reserveBrandMediaUpload({
        workspaceId,
        brandId,
        visibility,
        fileName: input.fileName,
        mimeType: input.mimeType,
        byteSize: input.byteSize,
        requestHeaders,
      });
      return json({ reservation }, 201);
    }

    if (input.op === "commit") {
      if (typeof input.reservationId !== "string" || !input.reservationId) {
        return json({ error: "La reserva indicada no es válida." }, 400);
      }
      const rawTags = input.tags;
      if (rawTags !== undefined && (!Array.isArray(rawTags) || !rawTags.every((t) => typeof t === "string"))) {
        return json({ error: "Las etiquetas del medio no son válidas." }, 400);
      }
      const asset = await commitBrandMediaUpload({
        workspaceId,
        reservationId: input.reservationId,
        tags: rawTags as string[] | undefined,
        requestHeaders,
      });
      return json({ asset }, 201);
    }

    return json({ error: "Operación de medios no válida." }, 400);
  } catch (error) {
    return failed(error);
  }
}
