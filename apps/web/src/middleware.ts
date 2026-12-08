import { NextResponse, type NextRequest } from "next/server";
import { buildContentSecurityPolicy, createNonce, staticSecurityHeaders } from "./security-headers";
import { enforceHttpOnlyCookieOptions, HUBLY_WORKSPACE_COOKIE, verifyMiddlewareSession } from "./server/composition/auth";
import { cleanLegacyUrl, isAuthPath, isWorkspacePath } from "./server/composition/clean-urls";

const isPublicApprovalPath = (path: string): boolean =>
  path === "/aprobar"
  || path.startsWith("/aprobar/")
  || path === "/api/aprobacion"
  || path.startsWith("/api/aprobacion/");

/** Rutas que sirven archivos subidos: su CSP debe ser `sandbox`, nunca la CSP con nonce de las páginas (ADR 0018 §4). */
export const isUserMediaPath = (path: string): boolean =>
  path.startsWith("/api/aprobacion/media/")
  || path.startsWith("/api/media/")
  || path === "/api/chat/attachments"
  || path.startsWith("/api/chat/attachments/");

/** Añade la CSP con nonce y las cabeceras estrictas a cualquier respuesta, incluidas las redirecciones (#91). */
function withSecurityHeaders(response: NextResponse, pageCsp: string, request: NextRequest): NextResponse {
  const path = request.nextUrl.pathname;
  // vinext aplica con `set()` las cabeceras del middleware sobre las del route handler (NB1 de #406): si aquí fuera la
  // CSP con nonce, reemplazaría el `sandbox` que el handler de medios fija y un archivo servido podría ejecutar scripts.
  const csp = isUserMediaPath(path) ? "sandbox; default-src 'none'; img-src 'self'; media-src 'self'" : pageCsp;
  const isProduction = process.env.NODE_ENV === "production";
  const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  const isHttps = forwardedProto ? forwardedProto === "https" : request.nextUrl.protocol === "https:";
  const hostname = request.nextUrl.hostname;
  const hstsHardened = process.env.HUBLY_HSTS_HARDENED === "true";

  response.headers.set("Content-Security-Policy", csp);
  for (const [name, value] of Object.entries(staticSecurityHeaders({ isProduction, isHttps, hostname, hstsHardened }))) {
    response.headers.set(name, value);
  }
  // El enlace de invitación lleva el token en el fragmento: en esa página no se envía Referer a nadie (#64).
  if (path.startsWith("/invitacion")) {
    response.headers.set("Referrer-Policy", "no-referrer");
  }
  // Portal público de aprobación sin sesión (ADR 0018 §4): sin Referer, sin indexación, sin caché y cero Set-Cookie.
  if (isPublicApprovalPath(path)) {
    response.headers.set("Referrer-Policy", "no-referrer");
    response.headers.set("X-Robots-Tag", "noindex, nofollow");
    response.headers.set("Cache-Control", "private, no-store");
  }
  return response;
}

export async function updateSession(request: NextRequest) {
  const nonce = createNonce();
  const csp = buildContentSecurityPolicy({ nonce, isDev: process.env.NODE_ENV === "development" });
  // Tanto Next.js como vinext leen el nonce desde `Content-Security-Policy` en las cabeceras de la petición
  // y `RootLayout` recibe `x-nonce` para el script de arranque del tema.
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);
  const next = () => NextResponse.next({ request: { headers: requestHeaders } });

  const path = request.nextUrl.pathname;
  // /invitacion lee la sesión en el servidor: se verifica/refresca aquí porque un RSC no escribe cookies.
  if (!isWorkspacePath(path) && !isAuthPath(path) && !path.startsWith("/invitacion")) {
    return withSecurityHeaders(next(), csp, request);
  }
  const { signedIn, cookiesToSet } = await verifyMiddlewareSession(request.headers);
  let response = next();
  if (cookiesToSet.length > 0) {
    for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
    requestHeaders.set("cookie", request.cookies.toString());
    response = next();
    for (const { name, value, options } of cookiesToSet) {
      response.cookies.set(name, value, enforceHttpOnlyCookieOptions(options));
    }
  }
  // Una redirección conserva las cookies renovadas por Better Auth para no invalidar la sesión.
  const redirectTo = (target: URL) => {
    const redirect = NextResponse.redirect(target);
    for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie);
    return withSecurityHeaders(redirect, csp, request);
  };
  // Una Server Action (POST con cabecera «next-action») no se redirige aquí: la acción redirige con NEXT_REDIRECT (#92).
  const isServerAction = request.method === "POST" && request.headers.has("next-action");
  if (isServerAction) return withSecurityHeaders(response, csp, request);
  if (isWorkspacePath(path) && !signedIn) return redirectTo(new URL("/login", request.url));
  // Con sesión válida, /login y /registro llevan directo al Hub (#198).
  if (isAuthPath(path) && signedIn) return redirectTo(new URL("/hub", request.url));
  const clean = cleanLegacyUrl(request.nextUrl);
  if (clean) {
    const redirect = redirectTo(clean.target);
    if (clean.workspaceId) redirect.cookies.set(HUBLY_WORKSPACE_COOKIE, clean.workspaceId, enforceHttpOnlyCookieOptions({ maxAge: 60 * 60 * 24 * 30 }));
    return redirect;
  }
  return withSecurityHeaders(response, csp, request);
}

export function middleware(request: NextRequest) {
  return updateSession(request);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
