import { toNextJsHandler } from "better-auth/next-js";
import { NextResponse } from "next/server";
import {
  EMAIL_LINK_ERRORS,
  HUB_PATH,
  HUB_WELCOME_PATH,
  getBetterAuth,
  resolveRuntimeEnv,
  resolveSafeEmailCallbackDestination,
  resolveSiteUrl,
} from "../../../../server/composition";

export const dynamic = "force-dynamic";

function withNoStore(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  headers.set("Pragma", "no-cache");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function redirectWithNoStore(target: URL): NextResponse {
  const response = NextResponse.redirect(target, 302);
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Pragma", "no-cache");
  return response;
}

function finalizeEmailLinkResponse(response: Response, origin: string, expectedDestination: string): Response {
  const isRedirect = response.status >= 300 && response.status < 400;
  const rawLocation = response.headers.get("location");

  if (response.status >= 400) {
    return redirectWithNoStore(new URL(`/login?error=${EMAIL_LINK_ERRORS.expired}`, origin));
  }

  if (isRedirect && rawLocation) {
    let parsedLocation: URL;
    try {
      parsedLocation = new URL(rawLocation, origin);
    } catch {
      return redirectWithNoStore(new URL(`/login?error=${EMAIL_LINK_ERRORS.expired}`, origin));
    }

    if (parsedLocation.searchParams.has("error")) {
      return redirectWithNoStore(new URL(`/login?error=${EMAIL_LINK_ERRORS.expired}`, origin));
    }

    // Defensa en profundidad: nunca permitir redirecciones fuera de `/hub` o `/hub?bienvenida=1`.
    const isAllowedHub =
      parsedLocation.origin === origin
      && parsedLocation.pathname === HUB_PATH
      && (parsedLocation.search === "" || parsedLocation.search === "?bienvenida=1");
    const safeLocation = isAllowedHub
      ? parsedLocation.toString()
      : new URL(expectedDestination === HUB_WELCOME_PATH ? HUB_WELCOME_PATH : HUB_PATH, origin).toString();

    const headers = new Headers(response.headers);
    headers.set("location", safeLocation);
    headers.set("Cache-Control", "no-store");
    headers.set("Pragma", "no-cache");
    return new Response(null, { status: response.status, headers });
  }

  return withNoStore(response);
}

const CONTROL_RE = /[\u0000-\u001F\u007F-\u009F]/;

/**
 * Lista blanca estricta de rutas `POST` directas en `/api/auth/[...all]`.
 * Solo se permiten operaciones post-autenticación que exigen sesión existente;
 * todo flujo pre-auth (`/sign-in/*`, `/sign-up/*`, `/send-verification-email`,
 * `/forget-password`, `/request-password-reset`, etc.) debe entrar por Server Actions
 * protegidas con Cloudflare Turnstile.
 */
const ALLOWED_DIRECT_AUTH_POST_PATHS: ReadonlySet<string> = new Set([
  "/api/auth/sign-out",
  "/api/auth/update-user",
]);

function normalizeAuthPathname(rawPathname: string): string {
  if (
    rawPathname.includes("%")
    || rawPathname.includes("\\")
    || rawPathname.includes("..")
    || CONTROL_RE.test(rawPathname)
  ) {
    return "";
  }
  const collapsed = rawPathname.replace(/\/{2,}/g, "/").replace(/\/+$/, "").toLowerCase();
  return collapsed || "/";
}

function forbiddenDirectAuthResponse(): Response {
  return Response.json(
    { error: "Operación no permitida directamente." },
    {
      status: 403,
      headers: {
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
}

async function handleAuthRequest(request: Request, method: "GET" | "POST"): Promise<Response> {
  const url = new URL(request.url);
  const normalizedPath = normalizeAuthPathname(url.pathname);

  if (method === "POST") {
    if (!ALLOWED_DIRECT_AUTH_POST_PATHS.has(normalizedPath)) {
      return forbiddenDirectAuthResponse();
    }
    const auth = await getBetterAuth();
    const handler = toNextJsHandler(auth);
    const response = await handler.POST(request);
    return withNoStore(response);
  }

  const isVerifyEmail = normalizedPath === "/api/auth/verify-email" || url.pathname.endsWith("/verify-email");
  const isVerifyMagicLink = normalizedPath === "/api/auth/magic-link/verify" || url.pathname.endsWith("/magic-link/verify");

  if (isVerifyEmail || isVerifyMagicLink) {
    const runtimeEnv = await resolveRuntimeEnv();
    const siteUrl = resolveSiteUrl(runtimeEnv);
    const trustedOrigin = new URL(siteUrl).origin;
    const token = url.searchParams.get("token")?.trim();
    if (!token) {
      return redirectWithNoStore(new URL(`/login?error=${EMAIL_LINK_ERRORS.invalid}`, trustedOrigin));
    }
    const safeDestination = resolveSafeEmailCallbackDestination(url, siteUrl);
    const sanitizedUrl = new URL(trustedOrigin);
    sanitizedUrl.pathname = url.pathname;
    sanitizedUrl.search = url.search;
    sanitizedUrl.searchParams.set("callbackURL", safeDestination);
    sanitizedUrl.searchParams.delete("flujo");
    sanitizedUrl.searchParams.delete("next");
    if (isVerifyMagicLink) {
      sanitizedUrl.searchParams.set("newUserCallbackURL", HUB_WELCOME_PATH);
      sanitizedUrl.searchParams.set("errorCallbackURL", "/login");
    }
    const sanitizedRequest = new Request(sanitizedUrl.toString(), {
      method: "GET",
      headers: request.headers,
    });
    const auth = await getBetterAuth();
    const handler = toNextJsHandler(auth);
    const response = await handler.GET(sanitizedRequest);
    return finalizeEmailLinkResponse(response, trustedOrigin, safeDestination);
  }

  const auth = await getBetterAuth();
  const handler = toNextJsHandler(auth);
  const response = await handler.GET(request);
  return withNoStore(response);
}

export async function GET(request: Request): Promise<Response> {
  return handleAuthRequest(request, "GET");
}

export async function POST(request: Request): Promise<Response> {
  return handleAuthRequest(request, "POST");
}
