import {
  ContentAccessError,
  ContentRequestError,
  formatContentIcs,
  formatContentMarkdown,
} from "@hubly/application";
import { contentExportQuerySchema, safeIdentifierSchema } from "@hubly/contracts";
import { SessionExpiredError } from "../../../server/composition/auth";
import { getContentService } from "../../../server/composition/content";

export const dynamic = "force-dynamic";

const PRIVATE_HEADERS = {
  "Cache-Control": "private, no-store",
  Pragma: "no-cache",
  "X-Content-Type-Options": "nosniff",
} as const;

const json = (value: unknown, status = 200) => Response.json(value, { status, headers: PRIVATE_HEADERS });

const optionalText = (params: URLSearchParams, key: string): string | undefined => {
  const raw = params.get(key);
  return raw === null || raw === "" ? undefined : raw;
};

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
  if (error instanceof SessionExpiredError) {
    return json({ error: "Tu sesión caducó." }, 401);
  }
  if (error instanceof ContentAccessError) {
    if (error.code === "UNAUTHENTICATED") return json({ error: "Tu sesión caducó." }, 401);
    if (error.code === "FORBIDDEN") return json({ error: error.message }, 403);
    // PILOT_DISABLED y NOT_FOUND comparten respuesta 404 para no filtrar existencia ni bandera del espacio.
    return json({ error: "Calendario editorial no disponible." }, 404);
  }
  if (error instanceof ContentRequestError) {
    return json({ error: error.message }, error.reason === "conflict" ? 409 : 400);
  }
  console.error("[api/contenido] fallo inesperado", { name: (error as Error | null)?.name });
  return json({ error: "No se pudo exportar el calendario editorial." }, 500);
}

/**
 * Exportación autenticada del calendario editorial en JSON, Markdown o ICS (ADR 0011, Constitución #5).
 * Exige sesión verificada completa (`readOnly: false`), piloto habilitado y membresía real en D1.
 */
export async function GET(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const scope = safeIdentifierSchema.safeParse(params.get("workspaceId"));
  if (!scope.success) return json({ error: "El espacio de trabajo no es válido." }, 400);

  const includeArchived = parseOptionalBoolean(params.get("includeArchived"));
  const limit = parseOptionalInt(params.get("limit"));
  const offset = parseOptionalInt(params.get("offset"));
  if (!includeArchived.ok || !limit.ok || !offset.ok) {
    return json({ error: "Los parámetros del calendario editorial no son válidos." }, 400);
  }

  const parsedQuery = contentExportQuerySchema.safeParse({
    format: optionalText(params, "format") ?? "json",
    from: optionalText(params, "from"),
    to: optionalText(params, "to"),
    brandId: optionalText(params, "brandId"),
    channel: optionalText(params, "channel"),
    status: optionalText(params, "status"),
    assigneeId: optionalText(params, "assigneeId"),
    campaign: optionalText(params, "campaign"),
    includeArchived: includeArchived.value,
    limit: limit.value,
    offset: offset.value,
  });
  if (!parsedQuery.success) {
    return json({ error: "Los parámetros del calendario editorial no son válidos." }, 400);
  }

  const { format, ...filter } = parsedQuery.data;
  const requestHeaders = request.headers.has("cookie") ? request.headers : undefined;

  try {
    const service = await getContentService(scope.data, { readOnly: false, requestHeaders });
    const snapshot = await service.getSnapshot(filter);
    const exportedAt = new Date().toISOString();

    if (format === "md") {
      const body = formatContentMarkdown({ brands: snapshot.brands, pieces: snapshot.pieces, exportedAt });
      return new Response(body, {
        status: 200,
        headers: {
          ...PRIVATE_HEADERS,
          "Content-Type": "text/markdown; charset=utf-8",
          "Content-Disposition": 'attachment; filename="hubly-calendario.md"',
        },
      });
    }

    if (format === "ics") {
      const body = formatContentIcs({ brands: snapshot.brands, pieces: snapshot.pieces, exportedAt });
      return new Response(body, {
        status: 200,
        headers: {
          ...PRIVATE_HEADERS,
          "Content-Type": "text/calendar; charset=utf-8",
          "Content-Disposition": 'attachment; filename="hubly-calendario.ics"',
        },
      });
    }

    const payload = JSON.stringify(
      {
        version: 1,
        exportedAt,
        workspaceId: snapshot.workspaceId,
        brands: snapshot.brands,
        pieces: snapshot.pieces,
        campaigns: snapshot.campaigns,
      },
      null,
      2,
    );
    return new Response(payload, {
      status: 200,
      headers: {
        ...PRIVATE_HEADERS,
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": 'attachment; filename="hubly-calendario.json"',
      },
    });
  } catch (error) {
    return failed(error);
  }
}
