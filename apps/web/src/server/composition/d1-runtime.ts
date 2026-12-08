import "server-only";
import type { D1Database } from "@cloudflare/workers-types";
import type { R2BucketBinding } from "@hubly/integrations";

export interface WorkersRateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface CloudflareWorkersEnv {
  DB?: D1Database;
  MEDIA_BUCKET?: R2BucketBinding;
  EMAIL?: unknown;
  APPROVAL_LIMITER?: WorkersRateLimitBinding;
  [key: string]: unknown;
}

type CloudflareWorkersModule = {
  env?: CloudflareWorkersEnv;
};

let testD1Override: D1Database | null = null;
let testCloudflareEnvOverride: CloudflareWorkersEnv | null = null;
let cachedWorkersModulePromise: Promise<CloudflareWorkersModule | null> | null = null;

export function setD1DatabaseForTests(binding: D1Database | null): void {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("Solo permitido en entorno de pruebas");
  }
  testD1Override = binding;
}

export function setCloudflareEnvForTests(env: CloudflareWorkersEnv | null): void {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("Solo permitido en entorno de pruebas");
  }
  testCloudflareEnvOverride = env;
}

async function loadCloudflareWorkersModule(): Promise<CloudflareWorkersModule | null> {
  if (!cachedWorkersModulePromise) {
    const specifier = ["cloudflare", "workers"].join(":");
    cachedWorkersModulePromise = import(/* webpackIgnore: true */ /* @vite-ignore */ specifier)
      .then((mod: unknown) => (mod && typeof mod === "object" ? (mod as CloudflareWorkersModule) : null))
      .catch(() => {
        cachedWorkersModulePromise = null;
        return null;
      });
  }
  return cachedWorkersModulePromise;
}

/**
 * Resuelve el objeto `env` activo de Cloudflare Workers sin provocar resolución estática en `next build` ni Node/Vitest.
 * Lee `mod.env` en cada invocación para respetar el aislamiento por petición de `workerd`.
 */
export async function resolveCloudflareEnv(): Promise<CloudflareWorkersEnv | null> {
  if (process.env.NODE_ENV === "test" && testCloudflareEnvOverride) {
    return testCloudflareEnvOverride;
  }
  const mod = await loadCloudflareWorkersModule();
  const env = mod?.env;
  return env && typeof env === "object" ? env : null;
}

export async function getOptionalD1Database(): Promise<D1Database | null> {
  if (process.env.NODE_ENV === "test" && testD1Override) {
    return testD1Override;
  }
  const cfEnv = await resolveCloudflareEnv();
  const binding = cfEnv?.DB;
  if (binding && typeof binding.prepare === "function" && typeof binding.batch === "function") {
    return binding;
  }
  return null;
}

export async function getD1Database(): Promise<D1Database> {
  const binding = await getOptionalD1Database();
  if (!binding) {
    throw new Error("Binding de Cloudflare D1 (DB) no disponible en este entorno");
  }
  return binding;
}
