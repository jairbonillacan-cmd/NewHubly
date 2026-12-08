import "server-only";
// Composición pública del portal de aprobación sin sesión (ADR 0018 §4):
// JAMÁS importar `./auth`, `./better-auth`, `./index` ni `cookies` de `next/headers`.
import {
  createPublicApprovalService,
  parseHttpByteRange,
  verifyApprovalMediaParams,
  type ApprovalLinkPieceState,
  type BrandMediaMimeType,
  type ContentPieceStatus,
  type PublicApprovalPieceDecision,
  type PublicApprovalSignedPortalView,
  type StorageReadableStream,
} from "@hubly/application";
import { publicApprovalDecisionSchema, publicApprovalViewSchema } from "@hubly/contracts";
import { D1ApprovalPublicRepository, PublicApprovalDb } from "@hubly/db";
import { sanitizeRemoteIp } from "@hubly/integrations";
import { getD1Database, resolveCloudflareEnv } from "./d1-runtime";
import { sanitizeMediaFileName, sniffBrandMediaHeader } from "./media-sniff";
import { resolveBetterAuthSecret, resolveRuntimeEnv } from "./runtime-env";
import { getStoragePort } from "./storage";
import { verifyTurnstileForAction } from "./turnstile";

export const APPROVAL_PUBLIC_VIEW_PATH = "/api/aprobacion/ver";
export const APPROVAL_PUBLIC_DECISION_PATH = "/api/aprobacion/decision";
export const APPROVAL_PUBLIC_MEDIA_BASE_PATH = "/api/aprobacion/media";

/** Respuesta uniforme para enlaces inexistentes, caducados o revocados (ADR 0018 §4). */
export const APPROVAL_LINK_UNAVAILABLE_MESSAGE =
  "Este enlace ya no está disponible. Pide uno nuevo a tu equipo.";

export const PUBLIC_APPROVAL_HEADERS = {
  "Cache-Control": "private, no-store",
  Pragma: "no-cache",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
  "X-Content-Type-Options": "nosniff",
} as const;

export type ApprovalRateLimiterOverride = (
  input: { key: string },
) => Promise<{ success: boolean }> | { success: boolean };

let testApprovalRateLimiterOverride: ApprovalRateLimiterOverride | null = null;
let testApprovalPublicClockOverride: (() => Date) | null = null;

export function setApprovalRateLimiterForTests(fn: ApprovalRateLimiterOverride | null): void {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("Solo permitido en entorno de pruebas");
  }
  testApprovalRateLimiterOverride = fn;
}

export function setApprovalPublicClockForTests(fn: (() => Date) | null): void {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("Solo permitido en entorno de pruebas");
  }
  testApprovalPublicClockOverride = fn;
}

class ApprovalRateLimitError extends Error {
  readonly status: "limited" | "unavailable";
  constructor(status: "limited" | "unavailable") {
    super(status);
    this.name = "ApprovalRateLimitError";
    this.status = status;
  }
}

/**
 * Extrae únicamente `cf-connecting-ip` (establecida por Cloudflare en el borde) validada como IPv4/IPv6.
 * Jamás confía en `x-forwarded-for` para evitar que un atacante rote cabeceras y evada `APPROVAL_LIMITER`.
 */
export function extractApprovalClientIp(request: Request): string | undefined {
  return sanitizeRemoteIp(request.headers.get("cf-connecting-ip"));
}

/**
 * Aplica el binding `APPROVAL_LIMITER` de Workers Rate Limiting.
 * Falla cerrado en producción si falta el binding o el limitador falla en ejecución.
 */
export async function checkApprovalRateLimit(key: string): Promise<"allowed" | "limited" | "unavailable"> {
  const runtimeEnv = await resolveRuntimeEnv();
  const isProduction = runtimeEnv.NODE_ENV !== "development" && runtimeEnv.NODE_ENV !== "test";

  if (!isProduction && runtimeEnv.NODE_ENV === "test" && testApprovalRateLimiterOverride) {
    try {
      const result = await testApprovalRateLimiterOverride({ key });
      return result?.success ? "allowed" : "limited";
    } catch {
      return "unavailable";
    }
  }

  const cfEnv = await resolveCloudflareEnv();
  const limiter = cfEnv?.APPROVAL_LIMITER;
  if (limiter && typeof limiter.limit === "function") {
    try {
      const result = await limiter.limit({ key });
      return result?.success ? "allowed" : "limited";
    } catch (error) {
      console.error("[aprobacion] error al consultar APPROVAL_LIMITER; rechazando fail-closed", {
        name: (error as Error | null)?.name,
      });
      return "unavailable";
    }
  }

  if (isProduction) {
    console.error("[aprobacion] APPROVAL_LIMITER no configurado en producción; rechazando fail-closed");
    return "unavailable";
  }

  return "allowed";
}

export async function readBoundedJsonBody(
  request: Request,
  maxBytes: number,
): Promise<
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; status: 400 | 413; error: string }
> {
  const declaredLen = request.headers.get("content-length");
  if (declaredLen !== null) {
    const trimmed = declaredLen.trim();
    if (/^\d+$/.test(trimmed) && Number(trimmed) > maxBytes) {
      return { ok: false, status: 413, error: "La solicitud excede el tamaño permitido." };
    }
  }

  let rawText: string;
  if (!request.body) {
    const buf = new Uint8Array(await request.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      return { ok: false, status: 413, error: "La solicitud excede el tamaño permitido." };
    }
    rawText = new TextDecoder().decode(buf);
  } else {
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
          return { ok: false, status: 413, error: "La solicitud excede el tamaño permitido." };
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const combined = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      combined.set(chunk, offset);
      offset += chunk.byteLength;
    }
    rawText = new TextDecoder().decode(combined);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, status: 400, error: "El cuerpo JSON no es válido." };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, status: 400, error: "El cuerpo JSON debe ser un objeto." };
  }
  return { ok: true, value: parsed as Record<string, unknown> };
}

function resolvePublicClock(): () => Date {
  return () =>
    process.env.NODE_ENV === "test" && testApprovalPublicClockOverride
      ? testApprovalPublicClockOverride()
      : new Date();
}

async function createRuntimePublicService(enforceLinkLimit: boolean) {
  const runtimeEnv = await resolveRuntimeEnv();
  const mediaSigningSecret = resolveBetterAuthSecret(runtimeEnv);
  const repo = new D1ApprovalPublicRepository(new PublicApprovalDb(await getD1Database()));
  const clock = resolvePublicClock();
  return createPublicApprovalService(repo, {
    mediaSigningSecret,
    mediaBasePath: APPROVAL_PUBLIC_MEDIA_BASE_PATH,
    clock,
    ...(enforceLinkLimit
      ? {
          onLinkResolved: async (linkId: string) => {
            const state = await checkApprovalRateLimit(`link:${linkId}`);
            if (state !== "allowed") throw new ApprovalRateLimitError(state);
          },
        }
      : {}),
  });
}

export type PublicApprovalViewResponse =
  | { kind: "ok"; view: PublicApprovalSignedPortalView }
  | { kind: "unavailable" }
  | { kind: "rate_limited" }
  | { kind: "service_unavailable" };

export async function viewPublicApprovalPortal(params: {
  token: string;
  clientIp?: string | undefined;
}): Promise<PublicApprovalViewResponse> {
  const ipState = await checkApprovalRateLimit(`ip:${params.clientIp ?? "unknown"}`);
  if (ipState === "limited") return { kind: "rate_limited" };
  if (ipState === "unavailable") return { kind: "service_unavailable" };

  // Formato inválido comparte la misma respuesta `404` uniforme que enlace inexistente, caducado o revocado.
  if (!publicApprovalViewSchema.safeParse({ token: params.token }).success) {
    return { kind: "unavailable" };
  }

  try {
    const service = await createRuntimePublicService(true);
    const view = await service.viewByToken({ token: params.token });
    if (!view) return { kind: "unavailable" };
    return { kind: "ok", view };
  } catch (error) {
    if (error instanceof ApprovalRateLimitError) {
      return error.status === "limited" ? { kind: "rate_limited" } : { kind: "service_unavailable" };
    }
    throw error;
  }
}

export type PublicApprovalDecisionResponse =
  | {
      kind: "recorded";
      pieceId: string;
      decision: PublicApprovalPieceDecision;
      pieceStatus: ContentPieceStatus;
    }
  | { kind: "unavailable" }
  | { kind: "piece_not_found" }
  | { kind: "already_decided"; currentState: ApprovalLinkPieceState }
  | { kind: "validation"; message: string }
  | { kind: "turnstile_failed"; message: string }
  | { kind: "rate_limited" }
  | { kind: "service_unavailable" };

const PUBLIC_DECISION_FIELD_MESSAGES: Readonly<Record<string, string>> = {
  turnstileToken: "Completa la verificación de seguridad e inténtalo de nuevo.",
  reviewerName: "Escribe tu nombre (máximo 80 caracteres).",
  comment: "Describe los cambios que necesitas (máximo 2000 caracteres).",
  decision: "Elige si apruebas la pieza o pides cambios.",
  pieceId: "No encontramos esa pieza en este enlace.",
};

export function publicDecisionValidationMessage(field: PropertyKey | undefined): string {
  return (typeof field === "string" ? PUBLIC_DECISION_FIELD_MESSAGES[field] : undefined) ?? "Revisa los datos de tu respuesta e inténtalo de nuevo.";
}

export async function submitPublicApprovalDecision(params: {
  body: Record<string, unknown>;
  clientIp?: string | undefined;
}): Promise<PublicApprovalDecisionResponse> {
  const ipState = await checkApprovalRateLimit(`ip:${params.clientIp ?? "unknown"}`);
  if (ipState === "limited") return { kind: "rate_limited" };
  if (ipState === "unavailable") return { kind: "service_unavailable" };

  const parsed = publicApprovalDecisionSchema.safeParse(params.body);
  if (!parsed.success) {
    const nonTokenIssue = parsed.error.issues.find((issue) => issue.path[0] !== "token");
    if (nonTokenIssue) {
      // Nunca devolver el mensaje crudo de Zod (inglés, detalles internos) al cliente externo (NB2 de #406).
      return { kind: "validation", message: publicDecisionValidationMessage(nonTokenIssue.path[0]) };
    }
    // Solo falló el formato del token: exigir Turnstile primero y luego devolver 404 uniforme sin tocar D1.
    const rawTurnstile = typeof params.body.turnstileToken === "string" ? params.body.turnstileToken : "";
    const turnstile = await verifyTurnstileForAction(rawTurnstile, "approval_decision", {
      remoteIp: params.clientIp ?? null,
    });
    if (!turnstile.ok) {
      return { kind: "turnstile_failed", message: turnstile.message };
    }
    return { kind: "unavailable" };
  }

  // Verificar Turnstile en servidor antes de consultar o escribir en D1 (ADR 0018 §4).
  const turnstile = await verifyTurnstileForAction(parsed.data.turnstileToken, "approval_decision", {
    remoteIp: params.clientIp ?? null,
  });
  if (!turnstile.ok) {
    return { kind: "turnstile_failed", message: turnstile.message };
  }

  try {
    const service = await createRuntimePublicService(true);
    const result = await service.submitDecision(parsed.data);
    if (result.status === "link_unavailable") return { kind: "unavailable" };
    if (result.status === "piece_not_found") return { kind: "piece_not_found" };
    if (result.status === "already_decided") {
      return { kind: "already_decided", currentState: result.currentState };
    }
    // Proyección mínima: jamás devolver `workspaceId`, `id` interno ni `tokenHash` al cliente externo.
    return {
      kind: "recorded",
      pieceId: result.decision.pieceId,
      decision: {
        decision: result.decision.decision,
        reviewerName: result.decision.reviewerName,
        comment: result.decision.comment,
        createdAt: result.decision.createdAt,
      },
      pieceStatus: result.pieceStatus,
    };
  } catch (error) {
    if (error instanceof ApprovalRateLimitError) {
      return error.status === "limited" ? { kind: "rate_limited" } : { kind: "service_unavailable" };
    }
    throw error;
  }
}

export type PublicApprovalMediaStreamResult =
  | {
      kind: "full";
      body: StorageReadableStream;
      totalSize: number;
      mimeType: BrandMediaMimeType;
      fileName: string;
    }
  | {
      kind: "partial";
      body: StorageReadableStream;
      offset: number;
      end: number;
      length: number;
      totalSize: number;
      mimeType: BrandMediaMimeType;
      fileName: string;
    }
  | { kind: "unsatisfiable"; totalSize: number }
  | { kind: "forbidden" }
  | { kind: "not_found" };

async function readStreamPrefix(stream: StorageReadableStream, maxBytes: number): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      const take = Math.min(value.byteLength, maxBytes - total);
      if (take > 0) {
        chunks.push(take === value.byteLength ? value : value.subarray(0, take));
        total += take;
      }
      if (total >= maxBytes) {
        await reader.cancel().catch(() => undefined);
        break;
      }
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

export async function streamPublicApprovalMedia(params: {
  linkId: string;
  assetId: string;
  exp: string | null;
  sig: string | null;
  rangeHeader: string | null;
}): Promise<PublicApprovalMediaStreamResult> {
  const runtimeEnv = await resolveRuntimeEnv();
  const mediaSigningSecret = resolveBetterAuthSecret(runtimeEnv);
  const verification = await verifyApprovalMediaParams({
    secret: mediaSigningSecret,
    linkId: params.linkId,
    assetId: params.assetId,
    exp: params.exp,
    sig: params.sig,
    nowMs: resolvePublicClock()().getTime(),
  });
  if (!verification.ok) return { kind: "forbidden" };

  const repo = new D1ApprovalPublicRepository(new PublicApprovalDb(await getD1Database()));
  const media = await repo.resolveLiveMediaObject(verification.linkId, verification.assetId);
  if (!media) return { kind: "not_found" };
  const storage = await getStoragePort();
  const headerProbe = await storage.getStream(media.objectPath, { offset: 0, length: 24 });
  if (!headerProbe || headerProbe.size <= 0) return { kind: "not_found" };
  const headerBytes = await readStreamPrefix(headerProbe.body, 24);
  const sniffed = sniffBrandMediaHeader(headerBytes);
  if (!sniffed || sniffed !== media.mimeType) return { kind: "not_found" };

  const safeName = sanitizeMediaFileName(media.fileName);
  const totalSize = headerProbe.size;
  const parsedRange = parseHttpByteRange(params.rangeHeader, totalSize);
  if (parsedRange.kind === "unsatisfiable") {
    return { kind: "unsatisfiable", totalSize };
  }
  if (parsedRange.kind === "valid") {
    const partial = await storage.getStream(media.objectPath, {
      offset: parsedRange.offset,
      length: parsedRange.length,
    });
    if (!partial) return { kind: "not_found" };
    return {
      kind: "partial",
      body: partial.body,
      offset: parsedRange.offset,
      end: parsedRange.end,
      length: parsedRange.length,
      totalSize,
      mimeType: media.mimeType,
      fileName: safeName,
    };
  }

  const full = await storage.getStream(media.objectPath);
  if (!full) return { kind: "not_found" };
  return {
    kind: "full",
    body: full.body,
    totalSize: full.size,
    mimeType: media.mimeType,
    fileName: safeName,
  };
}
