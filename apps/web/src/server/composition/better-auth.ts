import "server-only";
import type { D1Database } from "@cloudflare/workers-types";
import { buildMagicLinkEmail, buildVerificationEmail, type EmailPort } from "@hubly/application";
import { createBetterAuthD1Database } from "@hubly/db";
import { createEmailAdapter, InMemoryEmailAdapter, type CloudflareSendEmailBinding } from "@hubly/integrations";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { magicLink } from "better-auth/plugins";
import { getD1Database, resolveCloudflareEnv, type CloudflareWorkersEnv } from "./d1-runtime";
import { normalizeDisplayName, workspaceNameFromMetadata } from "./email-link";

export const BETTER_AUTH_BASE_PATH = "/api/auth";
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

function parseAndValidateSiteUrl(raw: string): string {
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

let testEmailPortOverride: EmailPort | null = null;
let defaultDevMemoryEmailAdapter: InMemoryEmailAdapter | null = null;

export function setEmailPortForTests(port: EmailPort | null): void {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("Solo permitido en entorno de pruebas");
  }
  testEmailPortOverride = port;
}

export function createInMemoryEmailAdapterForTests(): InMemoryEmailAdapter {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("Solo permitido en entorno de pruebas");
  }
  return new InMemoryEmailAdapter();
}

export async function resolveEmailPort(env?: RuntimeEnv): Promise<EmailPort> {
  const runtimeEnv = env ?? (await resolveRuntimeEnv());
  if (runtimeEnv.NODE_ENV === "test" && testEmailPortOverride) {
    return testEmailPortOverride;
  }
  const from = runtimeEnv.EMAIL_FROM?.trim() || undefined;
  const rawProvider = runtimeEnv.EMAIL_PROVIDER?.trim().toLowerCase();
  const isDevOrTest = runtimeEnv.NODE_ENV === "development" || runtimeEnv.NODE_ENV === "test";

  if (rawProvider === "cloudflare") {
    const cfEnv = await resolveCloudflareEnv();
    const cloudflareBinding = cfEnv?.EMAIL as CloudflareSendEmailBinding | undefined;
    return createEmailAdapter({
      provider: "cloudflare",
      ...(cloudflareBinding ? { cloudflareBinding } : {}),
      ...(from ? { from } : {}),
    });
  }

  if (rawProvider === "memory") {
    if (!isDevOrTest) {
      throw new Error("El proveedor de correo en memoria solo está permitido en desarrollo o pruebas");
    }
    defaultDevMemoryEmailAdapter ??= new InMemoryEmailAdapter(from ? { from } : undefined);
    return defaultDevMemoryEmailAdapter;
  }

  if (rawProvider === "resend" || !isDevOrTest || runtimeEnv.RESEND_API_KEY?.trim()) {
    return createEmailAdapter({
      provider: "resend",
      ...(runtimeEnv.RESEND_API_KEY ? { resendApiKey: runtimeEnv.RESEND_API_KEY } : {}),
      ...(runtimeEnv.RESEND_API_BASE_URL ? { resendApiBaseUrl: runtimeEnv.RESEND_API_BASE_URL } : {}),
      ...(from ? { from } : {}),
    });
  }

  defaultDevMemoryEmailAdapter ??= new InMemoryEmailAdapter(from ? { from } : undefined);
  return defaultDevMemoryEmailAdapter;
}

export interface CreateBetterAuthOptions {
  binding: D1Database;
  emailPort?: EmailPort;
  siteUrl?: string;
  secret?: string;
  env?: RuntimeEnv;
}

export function createBetterAuthInstance(options: CreateBetterAuthOptions) {
  const env = options.env ?? process.env;
  const siteUrl = options.siteUrl !== undefined ? parseAndValidateSiteUrl(options.siteUrl) : resolveSiteUrl(env);
  const secret = options.secret ?? resolveBetterAuthSecret(env);
  const isProduction = env.NODE_ENV !== "development" && env.NODE_ENV !== "test";
  const useSecureCookies = isProduction || siteUrl.startsWith("https://");
  const { db, schema, provider } = createBetterAuthD1Database(options.binding);

  return betterAuth({
    appName: "Hubly",
    baseURL: siteUrl,
    basePath: BETTER_AUTH_BASE_PATH,
    trustedOrigins: [siteUrl],
    secret,
    database: drizzleAdapter(db, {
      provider,
      schema,
      transaction: false,
    }),
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
    },
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
      sendVerificationEmail: async ({ user, url }) => {
        const emailPort = options.emailPort ?? (await resolveEmailPort(options.env));
        const workspaceName = workspaceNameFromMetadata({
          workspace_name: (user as { workspaceName?: unknown }).workspaceName,
        });
        const message = buildVerificationEmail({
          to: user.email,
          actionUrl: url,
          ...(workspaceName ? { workspaceName } : {}),
        });
        await emailPort.send(message);
      },
    },
    user: {
      additionalFields: {
        displayName: {
          type: "string",
          required: false,
          input: true,
        },
        workspaceName: {
          type: "string",
          required: false,
          input: true,
        },
      },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (incoming) => {
            const patch: Record<string, unknown> = {};
            if (typeof incoming.displayName === "string") {
              patch.displayName = normalizeDisplayName(incoming.displayName);
            }
            if (incoming.workspaceName !== undefined) {
              patch.workspaceName = workspaceNameFromMetadata({ workspaceName: incoming.workspaceName }) ?? null;
            }
            return Object.keys(patch).length > 0 ? { data: { ...incoming, ...patch } } : undefined;
          },
        },
        update: {
          before: async (incoming) => {
            const patch: Record<string, unknown> = {};
            if (typeof incoming.displayName === "string") {
              patch.displayName = normalizeDisplayName(incoming.displayName);
            }
            if (incoming.workspaceName !== undefined && incoming.workspaceName !== null) {
              patch.workspaceName = workspaceNameFromMetadata({ workspaceName: incoming.workspaceName }) ?? null;
            }
            return Object.keys(patch).length > 0 ? { data: { ...incoming, ...patch } } : undefined;
          },
        },
      },
    },
    advanced: {
      database: {
        generateId: () => crypto.randomUUID(),
      },
      useSecureCookies,
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        secure: useSecureCookies,
      },
    },
    plugins: [
      magicLink({
        storeToken: "hashed",
        sendMagicLink: async ({ email, url }) => {
          const emailPort = options.emailPort ?? (await resolveEmailPort(options.env));
          const message = buildMagicLinkEmail({ to: email, actionUrl: url });
          await emailPort.send(message);
        },
      }),
      // nextCookies() debe ir al final de la lista de plugins de Better Auth.
      nextCookies(),
    ],
  });
}

export type BetterAuthInstance = ReturnType<typeof createBetterAuthInstance>;

interface CachedAuthEntry {
  nodeEnv: string | undefined;
  siteUrl: string;
  secret: string;
  emailProvider: string | undefined;
  emailFrom: string | undefined;
  emailReplyTo: string | undefined;
  resendApiKey: string | undefined;
  resendApiBaseUrl: string | undefined;
  instance: BetterAuthInstance;
}

let testBetterAuthOverride: BetterAuthInstance | null = null;
const AUTH_INSTANCE_CACHE = new WeakMap<D1Database, CachedAuthEntry>();

export function setBetterAuthForTests(instance: BetterAuthInstance | null): void {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("Solo permitido en entorno de pruebas");
  }
  testBetterAuthOverride = instance;
}

export async function getBetterAuth(): Promise<BetterAuthInstance> {
  if (process.env.NODE_ENV === "test" && testBetterAuthOverride) {
    return testBetterAuthOverride;
  }
  const runtimeEnv = await resolveRuntimeEnv();
  const binding = await getD1Database();
  const siteUrl = resolveSiteUrl(runtimeEnv);
  const secret = resolveBetterAuthSecret(runtimeEnv);
  const cached = AUTH_INSTANCE_CACHE.get(binding);
  if (
    cached
    && cached.nodeEnv === runtimeEnv.NODE_ENV
    && cached.siteUrl === siteUrl
    && cached.secret === secret
    && cached.emailProvider === runtimeEnv.EMAIL_PROVIDER
    && cached.emailFrom === runtimeEnv.EMAIL_FROM
    && cached.emailReplyTo === runtimeEnv.EMAIL_REPLY_TO
    && cached.resendApiKey === runtimeEnv.RESEND_API_KEY
    && cached.resendApiBaseUrl === runtimeEnv.RESEND_API_BASE_URL
  ) {
    return cached.instance;
  }
  const instance = createBetterAuthInstance({ binding, siteUrl, secret, env: runtimeEnv });
  AUTH_INSTANCE_CACHE.set(binding, {
    nodeEnv: runtimeEnv.NODE_ENV,
    siteUrl,
    secret,
    emailProvider: runtimeEnv.EMAIL_PROVIDER,
    emailFrom: runtimeEnv.EMAIL_FROM,
    emailReplyTo: runtimeEnv.EMAIL_REPLY_TO,
    resendApiKey: runtimeEnv.RESEND_API_KEY,
    resendApiBaseUrl: runtimeEnv.RESEND_API_BASE_URL,
    instance,
  });
  return instance;
}
