import "server-only";
import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { cookieNameRegex, parseCookies, parseSetCookieHeader, splitSetCookieHeader, toCookieOptions } from "better-auth/cookies";
import { cookies, headers } from "next/headers";
import type { UserClaims } from "@hubly/db";
import {
  BETTER_AUTH_BASE_PATH,
  getBetterAuth,
  mergeRuntimeEnv,
  resolveBetterAuthSecret,
  resolveRuntimeEnv,
  resolveSiteUrl,
  setBetterAuthForTests,
  setEmailPortForTests,
} from "./better-auth";
import { workspaceNameFromMetadata } from "./email-link";

export {
  BETTER_AUTH_BASE_PATH,
  getBetterAuth,
  mergeRuntimeEnv,
  resolveBetterAuthSecret,
  resolveRuntimeEnv,
  resolveSiteUrl,
  setBetterAuthForTests,
  setEmailPortForTests,
};

export const GENERIC_AUTH_ERROR = "No se pudo iniciar sesión";
export const GENERIC_MAGIC_LINK_MESSAGE = "Si el correo es válido, te enviamos un mensaje";
export const HUBLY_TIMEZONE_COOKIE = "hubly_tz";
export const HUBLY_WORKSPACE_COOKIE = "hubly_ws";
export const DEFAULT_APP_TIMEZONE = "America/Mexico_City";

export function isValidIanaTimeZone(tz: string | null | undefined): tz is string {
  if (!tz || typeof tz !== "string" || !tz.trim()) return false;
  try { Intl.DateTimeFormat(undefined, { timeZone: tz.trim() }); return true; } catch { return false; }
}

let testTimeZoneResolver: (() => string | Promise<string>) | null = null;
let testWorkspaceCookie: string | null = null;

export function setTimeZoneResolverForTests(fn: (() => string | Promise<string>) | null): void {
  if (process.env.NODE_ENV !== "test") throw new Error("Solo permitido en entorno de pruebas");
  testTimeZoneResolver = fn;
}

export function setActiveWorkspaceCookieForTests(workspaceId: string | null): void {
  if (process.env.NODE_ENV !== "test") throw new Error("Solo permitido en entorno de pruebas");
  testWorkspaceCookie = workspaceId;
}

export async function resolveActiveWorkspaceCookie(): Promise<string | null> {
  if (process.env.NODE_ENV === "test") return testWorkspaceCookie;
  try { return (await cookies()).get(HUBLY_WORKSPACE_COOKIE)?.value?.trim() || null; } catch { return null; }
}

export async function persistActiveWorkspaceCookie(workspaceId: string | null): Promise<void> {
  if (process.env.NODE_ENV === "test") testWorkspaceCookie = workspaceId;
  try {
    const store = await cookies();
    if (workspaceId) store.set(HUBLY_WORKSPACE_COOKIE, workspaceId, enforceHttpOnlyCookieOptions({ maxAge: 60 * 60 * 24 * 30 }));
    else store.set(HUBLY_WORKSPACE_COOKIE, "", enforceHttpOnlyCookieOptions({ maxAge: 0 }));
  } catch { /* sin contexto HTTP en pruebas unitarias */ }
}

export async function resolveRequestTimeZone(): Promise<string> {
  const fallbackTz = isValidIanaTimeZone(process.env.HUBLY_DEFAULT_TIMEZONE) ? process.env.HUBLY_DEFAULT_TIMEZONE.trim() : DEFAULT_APP_TIMEZONE;
  if (process.env.NODE_ENV === "test" && testTimeZoneResolver) {
    const candidate = await testTimeZoneResolver();
    return isValidIanaTimeZone(candidate) ? candidate.trim() : fallbackTz;
  }
  try {
    const raw = (await cookies()).get(HUBLY_TIMEZONE_COOKIE)?.value;
    const decoded = raw ? decodeURIComponent(raw) : undefined;
    return isValidIanaTimeZone(decoded) ? decoded.trim() : fallbackTz;
  } catch { return fallbackTz; }
}

export interface CookieStoreAdapter {
  getAll(): Array<{ name: string; value: string }>;
  set(name: string, value: string, options: CookieOptions): void;
}

export const enforceHttpOnlyCookieOptions = (options?: CookieOptions): CookieOptions => ({
  ...options,
  httpOnly: true,
  sameSite: "lax",
  path: "/",
  secure: options?.secure === true || (process.env.NODE_ENV !== "development" && process.env.NODE_ENV !== "test"),
});

export const createHttpOnlyCookieMethods = (store: CookieStoreAdapter) => ({
  getAll: () => store.getAll(),
  setAll: (list: Array<{ name: string; value: string; options?: CookieOptions }>) => {
    for (const { name, value, options } of list) store.set(name, value, enforceHttpOnlyCookieOptions(options));
  },
});

export function extractSetCookieHeaders(hdrs: Headers | null | undefined): string[] {
  if (!hdrs) return [];
  const withGetSetCookie = hdrs as Headers & { getSetCookie?: () => string[] };
  if (typeof withGetSetCookie.getSetCookie === "function") {
    const list = withGetSetCookie.getSetCookie();
    if (list.length > 0) return list;
  }
  const combined = hdrs.get("set-cookie");
  return combined ? splitSetCookieHeader(combined) : [];
}

export function parseResponseCookies(hdrs: Headers | null | undefined): Array<{ name: string; value: string; options: CookieOptions }> {
  const rawList = extractSetCookieHeaders(hdrs);
  const parsedList: Array<{ name: string; value: string; options: CookieOptions }> = [];
  for (const raw of rawList) {
    const entries = parseSetCookieHeader(raw);
    entries.forEach((attrs, name) => {
      if (!name || !cookieNameRegex.test(name)) return;
      const opts = toCookieOptions(attrs);
      const cookieOpts: CookieOptions = {
        ...(opts.domain !== undefined ? { domain: opts.domain } : {}),
        ...(opts.expires !== undefined ? { expires: opts.expires } : {}),
        ...(opts.maxAge !== undefined ? { maxAge: opts.maxAge } : {}),
        ...(opts.path !== undefined ? { path: opts.path } : {}),
        ...(opts.sameSite !== undefined ? { sameSite: opts.sameSite } : {}),
        ...(opts.secure !== undefined ? { secure: opts.secure } : {}),
        httpOnly: true,
      };
      parsedList.push({
        name,
        value: attrs.value,
        options: enforceHttpOnlyCookieOptions(cookieOpts),
      });
    });
  }
  return parsedList;
}

function encodeCookiePair(name: string, value: string): string | null {
  if (!cookieNameRegex.test(name)) return null;
  try {
    return `${name}=${encodeURIComponent(value)}`;
  } catch {
    return null;
  }
}

export function cookieHeaderFromSetCookies(hdrs: Headers | null | undefined): string {
  const cookiesList = parseResponseCookies(hdrs);
  const active = new Map<string, string>();
  for (const item of cookiesList) {
    if (!cookieNameRegex.test(item.name)) continue;
    if (item.options.maxAge === 0 || item.value === "") active.delete(item.name);
    else active.set(item.name, item.value);
  }
  return Array.from(active.entries())
    .map(([name, value]) => encodeCookiePair(name, value))
    .filter((pair): pair is string => pair !== null)
    .join("; ");
}

export async function applySetCookieHeadersToNextCookies(hdrs: Headers | null | undefined): Promise<void> {
  const parsed = parseResponseCookies(hdrs);
  if (parsed.length === 0) return;
  try {
    const store = await cookies();
    for (const item of parsed) {
      store.set(item.name, item.value, item.options);
    }
  } catch { /* sin contexto HTTP en pruebas unitarias o RSC */ }
}

/**
 * Construye las cabeceras de petición activas combinando `headers()` con el estado más reciente de `cookies()`,
 * para que las cookies recién emitidas dentro de la misma Server Action sean visibles de inmediato.
 */
export async function resolveServerRequestHeaders(explicitHeaders?: Headers): Promise<Headers> {
  if (explicitHeaders) return new Headers(explicitHeaders);
  const result = new Headers();
  try {
    const incoming = await headers();
    incoming.forEach((value, key) => { result.set(key, value); });
  } catch { /* fuera de petición HTTP (pruebas unitarias) */ }

  try {
    const storeCookies = (await cookies()).getAll();
    if (storeCookies.length > 0) {
      const merged = parseCookies(result.get("cookie") ?? "");
      for (const item of storeCookies) {
        if (!cookieNameRegex.test(item.name)) continue;
        if (item.value === "") merged.delete(item.name);
        else merged.set(item.name, item.value);
      }
      const serialized = Array.from(merged.entries())
        .map(([k, v]) => encodeCookiePair(k, v))
        .filter((pair): pair is string => pair !== null)
        .join("; ");
      if (serialized) {
        result.set("cookie", serialized);
      } else {
        result.delete("cookie");
      }
    }
  } catch { /* fuera de petición HTTP */ }

  return result;
}

// Legacy temporal solo para Storage; se retira en PR 8.
export function resolveSupabaseConfig(env: NodeJS.ProcessEnv = process.env): { url: string; anonKey: string } {
  const url = env.NEXT_PUBLIC_SUPABASE_URL || env.SUPABASE_URL;
  const anonKey = env.NEXT_PUBLIC_SUPABASE_ANON_KEY || env.SUPABASE_ANON_KEY;
  if ((!url || !anonKey) && env.NODE_ENV !== "development" && env.NODE_ENV !== "test") throw new Error("Configuración de Supabase incompleta");
  return { url: url || "http://127.0.0.1:54321", anonKey: anonKey || "local-dev-anon-key" };
}

// Legacy temporal solo para Storage; se retira en PR 8.
export type SupabaseServerClient = ReturnType<typeof createServerClient>;
// Legacy temporal solo para Storage; se retira en PR 8.
export type SupabaseClientFactory = (cookieMethods?: ReturnType<typeof createHttpOnlyCookieMethods>) => Promise<SupabaseServerClient> | SupabaseServerClient;
let customClientFactory: SupabaseClientFactory | null = null;

// Legacy temporal solo para Storage; se retira en PR 8.
export function setSupabaseServerClientFactoryForTests(f: SupabaseClientFactory | null): void {
  if (process.env.NODE_ENV !== "test") throw new Error("Solo permitido en entorno de pruebas");
  customClientFactory = f;
  if (f === null) testWorkspaceCookie = null;
}

// Legacy temporal solo para Storage; se retira en PR 8.
export async function createSupabaseServerClient(cookieMethodsOverride?: ReturnType<typeof createHttpOnlyCookieMethods>): Promise<SupabaseServerClient> {
  if (process.env.NODE_ENV === "test" && customClientFactory) return await customClientFactory(cookieMethodsOverride);
  const { url, anonKey } = resolveSupabaseConfig();
  const cookieMethods = cookieMethodsOverride ?? createHttpOnlyCookieMethods(await cookies());
  return createServerClient(url, anonKey, { cookies: cookieMethods });
}

/** Sin sesión válida. El mensaje se conserva para el servidor y las pruebas; el cliente no lo ve en producción (#92). */
export class SessionExpiredError extends Error {
  constructor() { super("Sesión caducada"); this.name = "SessionExpiredError"; }
}
export const isSessionExpiredError = (err: unknown): boolean => err instanceof SessionExpiredError || (err instanceof Error && err.message === "Sesión caducada");

export interface VerifiedServerSession {
  claims: UserClaims;
  email: string | null;
  displayName: string | null;
  workspaceName?: string | null;
}

export type SessionResolverForTests = (
  requestHeaders?: Headers,
) => Promise<VerifiedServerSession | null> | VerifiedServerSession | null;

let testSessionResolver: SessionResolverForTests | null = null;

export function setSessionResolverForTests(fn: SessionResolverForTests | null): void {
  if (process.env.NODE_ENV !== "test") throw new Error("Solo permitido en entorno de pruebas");
  testSessionResolver = fn;
  if (fn === null) testWorkspaceCookie = null;
}

function normalizeVerifiedSession(raw: {
  user?: {
    id?: unknown;
    email?: unknown;
    displayName?: unknown;
    workspaceName?: unknown;
  } | null;
} | null | undefined): VerifiedServerSession {
  const userId = raw?.user?.id;
  if (typeof userId !== "string" || !userId.trim()) throw new SessionExpiredError();
  const rawEmail = raw?.user?.email;
  const rawDisplayName = raw?.user?.displayName;
  const workspaceName = workspaceNameFromMetadata({ workspaceName: raw?.user?.workspaceName }) ?? null;
  return {
    claims: { sub: userId.trim(), role: "authenticated" },
    email: typeof rawEmail === "string" && rawEmail.trim() ? rawEmail.trim() : null,
    displayName: typeof rawDisplayName === "string" && rawDisplayName.trim() ? rawDisplayName.trim() : null,
    workspaceName,
  };
}

/**
 * Verifica la sesión activa contra Better Auth (cookie `HttpOnly` firmada + registro vigente en D1).
 * Jamás acepta claims sin verificar: ante ausencia, caducidad o manipulación lanza `SessionExpiredError`.
 */
export async function getVerifiedServerSession(requestHeaders?: Headers): Promise<VerifiedServerSession> {
  if (process.env.NODE_ENV === "test" && testSessionResolver) {
    const resolved = await testSessionResolver(requestHeaders);
    if (!resolved || typeof resolved.claims?.sub !== "string" || !resolved.claims.sub.trim() || resolved.claims.role !== "authenticated") {
      throw new SessionExpiredError();
    }
    return {
      claims: { sub: resolved.claims.sub.trim(), role: "authenticated" },
      email: resolved.email ?? null,
      displayName: resolved.displayName ?? null,
      ...(resolved.workspaceName !== undefined ? { workspaceName: resolved.workspaceName } : {}),
    };
  }

  const hdrs = await resolveServerRequestHeaders(requestHeaders);
  let sessionResult: Awaited<ReturnType<Awaited<ReturnType<typeof getBetterAuth>>["api"]["getSession"]>>;
  try {
    const auth = await getBetterAuth();
    sessionResult = await auth.api.getSession({ headers: hdrs });
  } catch {
    throw new SessionExpiredError();
  }
  return normalizeVerifiedSession(sessionResult);
}

/**
 * Identidad verificada en el servidor para lecturas frecuentes (p. ej. sondeo del chat, issue 312).
 * Con Better Auth sobre D1, verifica la sesión firmada y vigente en el servidor sin confiar en datos del cliente.
 */
export async function getVerifiedServerClaims(requestHeaders?: Headers): Promise<{ claims: UserClaims }> {
  const { claims } = await getVerifiedServerSession(requestHeaders);
  return { claims };
}

export interface MiddlewareSessionCheck {
  signedIn: boolean;
  cookiesToSet: Array<{ name: string; value: string; options: CookieOptions }>;
}

/**
 * Verifica y refresca la sesión de Better Auth desde `middleware.ts`, propagando únicamente cookies `HttpOnly`.
 */
export async function verifyMiddlewareSession(requestHeaders: Headers): Promise<MiddlewareSessionCheck> {
  if (process.env.NODE_ENV === "test" && testSessionResolver) {
    try {
      const resolved = await testSessionResolver(requestHeaders);
      const signedIn = Boolean(resolved && typeof resolved.claims?.sub === "string" && resolved.claims.sub.trim() && resolved.claims.role === "authenticated");
      return { signedIn, cookiesToSet: [] };
    } catch {
      return { signedIn: false, cookiesToSet: [] };
    }
  }
  try {
    const auth = await getBetterAuth();
    const { response, headers: responseHeaders } = await auth.api.getSession({
      headers: requestHeaders,
      returnHeaders: true,
    });
    const signedIn = Boolean(response?.user?.id);
    const cookiesToSet = parseResponseCookies(responseHeaders);
    return { signedIn, cookiesToSet };
  } catch {
    return { signedIn: false, cookiesToSet: [] };
  }
}
