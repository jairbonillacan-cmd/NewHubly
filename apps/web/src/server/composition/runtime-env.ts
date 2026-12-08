import "server-only";
import { resolveCloudflareEnv, type CloudflareWorkersEnv } from "./d1-runtime";

const MIN_SECRET_LENGTH = 32;
const LOCAL_DEV_SECRET_PARTS = ["hubly", "local", "dev", "auth", "signing", "key", "only"] as const;
const FORBIDDEN_ENV_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export type RuntimeEnv = Record<string, string | undefined>;

/**
 * Combina las variables string del binding `env` de Cloudflare Workers (p. ej. `wrangler secret put` y `vars`)
 * con `process.env`, dando prioridad a `cfEnv` para operar sin depender implícitamente de `nodejs_compat`.
 */
export function mergeRuntimeEnv(
  cfEnv: CloudflareWorkersEnv | null | undefined,
  baseEnv: RuntimeEnv = process.env,
): RuntimeEnv {
  const merged: RuntimeEnv = { ...baseEnv };
  // En workerd (`@cloudflare/vite-plugin`), `{ ...process.env }` solo enumera `vars`/`.dev.vars`;
  // preservar `process.env.NODE_ENV` (definido por Vite/Next como "development" en dev y "production" en build)
  // habilita fallbacks locales en `vite dev` manteniendo fail-closed en builds de producción/previews.
  if (baseEnv === process.env && merged.NODE_ENV === undefined && process.env.NODE_ENV) {
    merged.NODE_ENV = process.env.NODE_ENV;
  }
  if (cfEnv && typeof cfEnv === "object") {
    for (const [key, value] of Object.entries(cfEnv)) {
      if (!FORBIDDEN_ENV_KEYS.has(key) && typeof value === "string" && value.length > 0) {
        merged[key] = value;
      }
    }
  }
  return merged;
}

export async function resolveRuntimeEnv(baseEnv: RuntimeEnv = process.env): Promise<RuntimeEnv> {
  const cfEnv = await resolveCloudflareEnv();
  return mergeRuntimeEnv(cfEnv, baseEnv);
}

export function parseAndValidateSiteUrl(raw: string): string {
  const trimmed = raw.trim();
  if (
    !trimmed
    || trimmed.includes("*")
    || trimmed.includes("?")
    || trimmed.includes("#")
    || /[\u0000-\u001f\u007f]/.test(trimmed)
  ) {
    throw new Error("URL del sitio inválida");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("URL del sitio inválida");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("URL del sitio inválida");
  }
  if (parsed.username || parsed.password || !parsed.hostname || parsed.origin === "null") {
    throw new Error("URL del sitio inválida");
  }
  if (parsed.pathname !== "/" && !/^\/+$/.test(parsed.pathname)) {
    throw new Error("URL del sitio inválida");
  }
  if (parsed.search || parsed.hash) {
    throw new Error("URL del sitio inválida");
  }
  return parsed.origin;
}

export function resolveSiteUrl(env: RuntimeEnv = process.env): string {
  const raw = env.NEXT_PUBLIC_SITE_URL?.trim() || env.SITE_URL?.trim();
  if (!raw) {
    if (env.NODE_ENV !== "development" && env.NODE_ENV !== "test") {
      throw new Error("URL del sitio no configurada");
    }
    return "http://127.0.0.1:3100";
  }
  return parseAndValidateSiteUrl(raw);
}

export function resolveBetterAuthSecret(env: RuntimeEnv = process.env): string {
  const raw = env.BETTER_AUTH_SECRET?.trim();
  if (raw) {
    if (raw.length < MIN_SECRET_LENGTH) {
      throw new Error(`BETTER_AUTH_SECRET debe tener al menos ${MIN_SECRET_LENGTH} caracteres`);
    }
    return raw;
  }
  if (env.NODE_ENV !== "development" && env.NODE_ENV !== "test") {
    throw new Error("BETTER_AUTH_SECRET no configurado");
  }
  return LOCAL_DEV_SECRET_PARTS.join("-");
}
