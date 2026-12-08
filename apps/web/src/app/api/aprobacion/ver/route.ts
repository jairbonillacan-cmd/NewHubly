// Endpoint público sin sesión para consultar un enlace de aprobación por token en el cuerpo (ADR 0018 §4).
import {
  APPROVAL_LINK_UNAVAILABLE_MESSAGE,
  extractApprovalClientIp,
  PUBLIC_APPROVAL_HEADERS,
  readBoundedJsonBody,
  viewPublicApprovalPortal,
} from "../../../../server/composition/approval-public";
import { isJsonContentType, isSameOriginRequest } from "../../../../server/composition/http";

export const dynamic = "force-dynamic";

const MAX_VIEW_BODY_BYTES = 4 * 1024;

const json = (value: unknown, status = 200, extraHeaders?: Record<string, string>) =>
  Response.json(value, {
    status,
    headers: { ...PUBLIC_APPROVAL_HEADERS, ...(extraHeaders ?? {}) },
  });

export async function POST(request: Request): Promise<Response> {
  if (!isSameOriginRequest(request)) {
    return json({ error: "Solicitud no permitida." }, 403);
  }
  if (!isJsonContentType(request)) {
    return json({ error: "El contenido debe ser JSON." }, 415);
  }

  const parsedBody = await readBoundedJsonBody(request, MAX_VIEW_BODY_BYTES);
  if (!parsedBody.ok) {
    return json({ error: parsedBody.error }, parsedBody.status);
  }
  if (typeof parsedBody.value.token !== "string") {
    return json({ error: "Falta el enlace de aprobación." }, 400);
  }

  try {
    const result = await viewPublicApprovalPortal({
      token: parsedBody.value.token,
      clientIp: extractApprovalClientIp(request),
    });

    if (result.kind === "rate_limited") {
      return json(
        { error: "Demasiadas solicitudes. Espera un minuto e inténtalo de nuevo." },
        429,
        { "Retry-After": "60" },
      );
    }
    if (result.kind === "service_unavailable") {
      return json({ error: "El portal de aprobación no está disponible en este momento." }, 503);
    }
    if (result.kind === "unavailable") {
      return json({ error: APPROVAL_LINK_UNAVAILABLE_MESSAGE }, 404);
    }

    return json(result.view, 200);
  } catch (error) {
    console.error("[api/aprobacion/ver] fallo inesperado", { name: (error as Error | null)?.name });
    return json({ error: "No se pudo cargar la aprobación solicitada." }, 500);
  }
}
