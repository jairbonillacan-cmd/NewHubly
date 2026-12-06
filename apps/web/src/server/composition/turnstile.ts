import "server-only";
import { headers } from "next/headers";
import {
  TurnstileVerifier,
  parseAllowedHostnamesList,
  type TurnstileAction,
  type TurnstileVerifyInput,
} from "@hubly/integrations";
import { resolveRuntimeEnv, type RuntimeEnv } from "./better-auth";

const CONTROL_RE = /[\u0000-\u001F\u007F-\u009F]/;
const VISIBLE_ASCII_RE = /^[\u0021-\u007E]+$/;
const MAX_SITE_KEY_LENGTH = 128;

export const TURNSTILE_ERROR_MESSAGE = "No pudimos verificar que eres una persona. Inténtalo de nuevo.";

export type TurnstileActionResult =
  | { ok: true; bypassed?: boolean }
  | { ok: false; message: string };

export type TurnstileVerifierOverride = (
  input: TurnstileVerifyInput,
) => Promise<{ ok: boolean; reason?: string }> | { ok: boolean; reason?: string };

let testTurnstileVerifierOverride: TurnstileVerifierOverride | null = null;

export function setTurnstileVerifierForTests(fn: TurnstileVerifierOverride | null): void {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("Solo permitido en entorno de pruebas");
  }
  testTurnstileVerifierOverride = fn;
}

export async function resolveTurnstileSiteKey(envOverride?: RuntimeEnv): Promise<string | null> {
  const runtimeEnv = envOverride ?? (await resolveRuntimeEnv());
  const rawValue = runtimeEnv.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
  if (typeof rawValue !== "string" || CONTROL_RE.test(rawValue)) {
    return null;
  }
  const trimmed = rawValue.trim();
  if (!trimmed || trimmed.length > MAX_SITE_KEY_LENGTH || !VISIBLE_ASCII_RE.test(trimmed)) {
    return null;
  }
  return trimmed;
}

async function resolveClientIpFromHeaders(): Promise<string | undefined> {
  try {
    const incoming = await headers();
    const cfIp = incoming.get("cf-connecting-ip")?.trim();
    return cfIp || undefined;
  } catch {
    return undefined;
  }
}

export interface VerifyTurnstileActionOptions {
  env?: RuntimeEnv;
  remoteIp?: string | null;
  fetchImpl?: typeof fetch;
}

export async function verifyTurnstileForAction(
  token: string | null | undefined,
  action: TurnstileAction,
  options?: VerifyTurnstileActionOptions,
): Promise<TurnstileActionResult> {
  const runtimeEnv = options?.env ?? (await resolveRuntimeEnv());
  const isProduction = runtimeEnv.NODE_ENV !== "development" && runtimeEnv.NODE_ENV !== "test";
  const remoteIp = options?.remoteIp !== undefined ? options.remoteIp : await resolveClientIpFromHeaders();

  if (!isProduction && runtimeEnv.NODE_ENV === "test" && testTurnstileVerifierOverride) {
    try {
      const overrideResult = await testTurnstileVerifierOverride({
        token,
        expectedAction: action,
        ...(remoteIp !== undefined ? { remoteIp } : {}),
      });
      if (!overrideResult?.ok) {
        return { ok: false, message: TURNSTILE_ERROR_MESSAGE };
      }
      return { ok: true };
    } catch {
      return { ok: false, message: TURNSTILE_ERROR_MESSAGE };
    }
  }

  const rawSecretKey = runtimeEnv.TURNSTILE_SECRET_KEY;
  if (typeof rawSecretKey === "string" && CONTROL_RE.test(rawSecretKey)) {
    console.error("[turnstile] TURNSTILE_SECRET_KEY inválido; rechazando operación fail-closed.");
    return { ok: false, message: TURNSTILE_ERROR_MESSAGE };
  }
  const secretKey = rawSecretKey?.trim() ?? "";
  if (!secretKey) {
    if (isProduction) {
      console.error("[turnstile] TURNSTILE_SECRET_KEY no configurado en producción; rechazando operación fail-closed.");
      return { ok: false, message: TURNSTILE_ERROR_MESSAGE };
    }
    return { ok: true, bypassed: true };
  }

  const allowedHostnames = parseAllowedHostnamesList(runtimeEnv.TURNSTILE_ALLOWED_HOSTNAMES);
  if (allowedHostnames.length === 0) {
    console.error("[turnstile] TURNSTILE_ALLOWED_HOSTNAMES vacío; rechazando operación fail-closed.");
    return { ok: false, message: TURNSTILE_ERROR_MESSAGE };
  }

  let verifier: TurnstileVerifier;
  try {
    verifier = new TurnstileVerifier({
      secretKey,
      allowedHostnames,
      allowLocalHostnames: !isProduction,
      ...(options?.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    });
  } catch {
    console.error("[turnstile] Configuración inválida de Turnstile; rechazando operación fail-closed.");
    return { ok: false, message: TURNSTILE_ERROR_MESSAGE };
  }

  const result = await verifier.verify({
    token,
    expectedAction: action,
    ...(remoteIp !== undefined ? { remoteIp } : {}),
  });

  if (!result.ok) {
    console.warn("[turnstile] Verificación rechazada", { action, reason: result.reason });
    return { ok: false, message: TURNSTILE_ERROR_MESSAGE };
  }

  return { ok: true };
}
