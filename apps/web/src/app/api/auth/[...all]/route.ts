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

async function handleAuthRequest(request: Request, method: "GET" | "POST"): Promise<Response> {
  const url = new URL(request.url);
  const isVerifyEmail = method === "GET" && url.pathname.endsWith("/verify-email");
  const isVerifyMagicLink = method === "GET" && url.pathname.endsWith("/magic-link/verify");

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
  const response = await handler[method](request);
  return withNoStore(response);
}

export async function GET(request: Request): Promise<Response> {
  return handleAuthRequest(request, "GET");
}

export async function POST(request: Request): Promise<Response> {
  return handleAuthRequest(request, "POST");
}
