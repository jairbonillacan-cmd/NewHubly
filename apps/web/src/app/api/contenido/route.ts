import {
  ContentAccessError,
  ContentRequestError,
  formatContentIcs,
  formatContentMarkdown,
  type ContentPieceFilter,
  type ContentWorkspaceSnapshot,
} from "@hubly/application";
import { contentExportQuerySchema, safeIdentifierSchema } from "@hubly/contracts";
import { SessionExpiredError } from "../../../server/composition/auth";
import { getContentExportContext, type getContentService } from "../../../server/composition/content";

export const dynamic = "force-dynamic";

const PRIVATE_HEADERS = {
  "Cache-Control": "private, no-store",
  Pragma: "no-cache",
  "X-Content-Type-Options": "nosniff",
} as const;

const EXPORT_PAGE_SIZE = 500;
const MAX_EXPORT_PAGES = 20;

async function collectExportSnapshot(
  service: Awaited<ReturnType<typeof getContentService>>,
  filter: ContentPieceFilter,
): Promise<{
  snapshot: ContentWorkspaceSnapshot;
  truncated: boolean;
  nextOffset: number | null;
}> {
  if (filter.limit !== undefined) {
    const startOffset = filter.offset ?? 0;
    const snapshot = await service.getSnapshot(filter);
    if (snapshot.pieces.length < filter.limit) {
      return { snapshot, truncated: false, nextOffset: null };
    }
    const probeOffset = startOffset + snapshot.pieces.length;
    const probe = await service.getSnapshot({ ...filter, limit: 1, offset: probeOffset });
    const hasMore = probe.pieces.length > 0;
    return { snapshot, truncated: hasMore, nextOffset: hasMore ? probeOffset : null };
  }

  const startOffset = filter.offset ?? 0;
  let offset = startOffset;
  let firstSnapshot: ContentWorkspaceSnapshot | null = null;
  const piecesById = new Map<string, ContentWorkspaceSnapshot["pieces"][number]>();
  let truncated = false;
  let nextOffset: number | null = null;

  for (let page = 0; page < MAX_EXPORT_PAGES; page += 1) {
    const chunk = await service.getSnapshot({ ...filter, limit: EXPORT_PAGE_SIZE, offset });
    if (!firstSnapshot) firstSnapshot = chunk;
    for (const piece of chunk.pieces) {
      if (!piecesById.has(piece.id)) piecesById.set(piece.id, piece);
    }
    offset += chunk.pieces.length;
    if (chunk.pieces.length < EXPORT_PAGE_SIZE) break;
    if (page === MAX_EXPORT_PAGES - 1) {
      const probe = await service.getSnapshot({ ...filter, limit: 1, offset });
      if (probe.pieces.length > 0) {
        truncated = true;
        nextOffset = offset;
      }
    }
  }

  const pieces = Array.from(piecesById.values());
  const campaigns = Array.from(new Set(pieces.map((p) => p.campaign.trim()).filter(Boolean))).sort((a, b) =>
    a.localeCompare(b, "es"),
  );
  return {
    snapshot: {
      workspaceId: firstSnapshot!.workspaceId,
      brands: firstSnapshot!.brands,
      pieces,
      campaigns,
      members: firstSnapshot!.members,
    },
    truncated,
    nextOffset,
  };
}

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

  const { format, ...rawFilter } = parsedQuery.data;
  const filter = Object.fromEntries(
    Object.entries(rawFilter).filter(([, value]) => value !== undefined),
  ) as ContentPieceFilter;
  const requestHeaders = request.headers.has("cookie") ? request.headers : undefined;

  try {
    const { service, loadExtras } = await getContentExportContext(scope.data, requestHeaders);
    const { snapshot, truncated, nextOffset } = await collectExportSnapshot(service, filter);
    const exportedAt = new Date().toISOString();
    const continuationHeaders: Record<string, string> = truncated && nextOffset !== null
      ? { "X-Hubly-Truncated": "true", "X-Hubly-Next-Offset": String(nextOffset) }
      : {};

    if (format === "md") {
      const extras = await loadExtras(snapshot.pieces.map((p) => p.id));
      const body = formatContentMarkdown({
        brands: snapshot.brands,
        pieces: snapshot.pieces,
        exportedAt,
        mediaByPiece: extras.mediaByPiece,
        commentsByPiece: extras.commentsByPiece,
        approvalDecisionsByPiece: extras.approvalDecisionsByPiece,
        approvalLinks: extras.approvalLinks,
      });
      return new Response(body, {
        status: 200,
        headers: {
          ...PRIVATE_HEADERS,
          ...continuationHeaders,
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
          ...continuationHeaders,
          "Content-Type": "text/calendar; charset=utf-8",
          "Content-Disposition": 'attachment; filename="hubly-calendario.ics"',
        },
      });
    }

    const extras = await loadExtras(snapshot.pieces.map((p) => p.id));
    const payload = JSON.stringify(
      {
        version: 1,
        exportedAt,
        workspaceId: snapshot.workspaceId,
        brands: snapshot.brands,
        pieces: snapshot.pieces,
        campaigns: snapshot.campaigns,
        mediaByPiece: extras.mediaByPiece,
        commentsByPiece: extras.commentsByPiece,
        approvalDecisionsByPiece: extras.approvalDecisionsByPiece ?? {},
        approvalLinks: extras.approvalLinks ?? [],
        ...(truncated && nextOffset !== null ? { truncated: true, nextOffset } : {}),
      },
      null,
      2,
    );
    return new Response(payload, {
      status: 200,
      headers: {
        ...PRIVATE_HEADERS,
        ...continuationHeaders,
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": 'attachment; filename="hubly-calendario.json"',
      },
    });
  } catch (error) {
    return failed(error);
  }
}
