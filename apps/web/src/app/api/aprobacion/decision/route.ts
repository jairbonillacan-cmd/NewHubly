// Endpoint público sin sesión para registrar una decisión del cliente con Turnstile y rate limit (ADR 0018 §4).
import {
  APPROVAL_LINK_UNAVAILABLE_MESSAGE,
  extractApprovalClientIp,
  PUBLIC_APPROVAL_HEADERS,
  readBoundedJsonBody,
  submitPublicApprovalDecision,
} from "../../../../server/composition/approval-public";
import { isJsonContentType, isSameOriginRequest } from "../../../../server/composition/http";

export const dynamic = "force-dynamic";

const MAX_DECISION_BODY_BYTES = 16 * 1024;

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

  const parsedBody = await readBoundedJsonBody(request, MAX_DECISION_BODY_BYTES);
  if (!parsedBody.ok) {
    return json({ error: parsedBody.error }, parsedBody.status);
  }

  try {
    const result = await submitPublicApprovalDecision({
      body: parsedBody.value,
      clientIp: extractApprovalClientIp(request),
    });

    switch (result.kind) {
      case "rate_limited":
        return json(
          { error: "Demasiadas solicitudes. Espera un minuto e inténtalo de nuevo." },
          429,
          { "Retry-After": "60" },
        );
      case "service_unavailable":
        return json({ error: "El portal de aprobación no está disponible en este momento." }, 503);
      case "validation":
        return json({ error: result.message }, 400);
      case "turnstile_failed":
        return json({ error: result.message }, 403);
      case "unavailable":
        return json({ error: APPROVAL_LINK_UNAVAILABLE_MESSAGE }, 404);
      case "piece_not_found":
        return json({ error: "La pieza indicada no está disponible en este enlace." }, 404);
      case "already_decided":
        return json(
          {
            error: "Esta pieza ya recibió una decisión o fue retirada del enlace.",
            currentState: result.currentState,
          },
          409,
        );
      case "recorded":
        return json(
          {
            ok: true,
            pieceId: result.pieceId,
            decision: result.decision,
            pieceStatus: result.pieceStatus,
          },
          200,
        );
    }
  } catch (error) {
    console.error("[api/aprobacion/decision] fallo inesperado", { name: (error as Error | null)?.name });
    return json({ error: "No se pudo registrar tu decisión." }, 500);
  }
}
