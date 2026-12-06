import "server-only";
import type { D1Database } from "@cloudflare/workers-types";
import { buildMagicLinkEmail, buildVerificationEmail, type EmailPort } from "@hubly/application";
import { createBetterAuthD1Database } from "@hubly/db";
import { createEmailAdapter, InMemoryEmailAdapter, type CloudflareSendEmailBinding } from "@hubly/integrations";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { magicLink } from "better-auth/plugins";
import { getD1Database, resolveCloudflareEnv } from "./d1-runtime";
import { normalizeDisplayName, workspaceNameFromMetadata } from "./email-link";

export const BETTER_AUTH_BASE_PATH = "/api/auth";
const MIN_SECRET_LENGTH = 32;
const LOCAL_DEV_SECRET_PARTS = ["hubly", "local", "dev", "auth", "signing", "key", "only"] as const;

export function resolveSiteUrl(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.NEXT_PUBLIC_SITE_URL || env.SITE_URL;
  if (!raw && env.NODE_ENV !== "development" && env.NODE_ENV !== "test") {
    throw new Error("URL del sitio no configurada");
  }
  return (raw || "http://127.0.0.1:3100").replace(/\/+$/, "");
}

export function resolveBetterAuthSecret(env: NodeJS.ProcessEnv = process.env): string {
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

export async function resolveEmailPort(env: NodeJS.ProcessEnv = process.env): Promise<EmailPort> {
  if (env.NODE_ENV === "test" && testEmailPortOverride) {
    return testEmailPortOverride;
  }
  const from = env.EMAIL_FROM?.trim() || undefined;
  const rawProvider = env.EMAIL_PROVIDER?.trim().toLowerCase();
  const isDevOrTest = env.NODE_ENV === "development" || env.NODE_ENV === "test";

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

  if (rawProvider === "resend" || !isDevOrTest || env.RESEND_API_KEY?.trim()) {
    return createEmailAdapter({
      provider: "resend",
      ...(env.RESEND_API_KEY ? { resendApiKey: env.RESEND_API_KEY } : {}),
      ...(env.RESEND_API_BASE_URL ? { resendApiBaseUrl: env.RESEND_API_BASE_URL } : {}),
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
  env?: NodeJS.ProcessEnv;
}

export function createBetterAuthInstance(options: CreateBetterAuthOptions) {
  const env = options.env ?? process.env;
  const siteUrl = (options.siteUrl ?? resolveSiteUrl(env)).replace(/\/+$/, "");
  const secret = options.secret ?? resolveBetterAuthSecret(env);
  const isProduction = env.NODE_ENV === "production";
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
        const emailPort = options.emailPort ?? (await resolveEmailPort(env));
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
      useSecureCookies: isProduction,
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        secure: isProduction,
      },
    },
    plugins: [
      magicLink({
        storeToken: "hashed",
        sendMagicLink: async ({ email, url }) => {
          const emailPort = options.emailPort ?? (await resolveEmailPort(env));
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

let testBetterAuthOverride: BetterAuthInstance | null = null;
const AUTH_INSTANCE_CACHE = new WeakMap<D1Database, { cacheKey: string; secret: string; instance: BetterAuthInstance }>();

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
  const binding = await getD1Database();
  const siteUrl = resolveSiteUrl();
  const secret = resolveBetterAuthSecret();
  const cacheKey = `${process.env.NODE_ENV ?? ""}|${siteUrl}`;
  const cached = AUTH_INSTANCE_CACHE.get(binding);
  if (cached && cached.cacheKey === cacheKey && cached.secret === secret) {
    return cached.instance;
  }
  const instance = createBetterAuthInstance({ binding, siteUrl, secret });
  AUTH_INSTANCE_CACHE.set(binding, { cacheKey, secret, instance });
  return instance;
}
