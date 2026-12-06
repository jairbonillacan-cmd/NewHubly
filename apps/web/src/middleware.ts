import { NextResponse, type NextRequest } from "next/server";
import { enforceHttpOnlyCookieOptions, HUBLY_WORKSPACE_COOKIE, verifyMiddlewareSession } from "./server/composition/auth";
import { cleanLegacyUrl, isAuthPath, isWorkspacePath } from "./server/composition/clean-urls";

export async function updateSession(request: NextRequest) {
  const path = request.nextUrl.pathname;
  // /invitacion lee la sesión en el servidor: se verifica/refresca aquí porque un RSC no escribe cookies.
  if (!isWorkspacePath(path) && !isAuthPath(path) && !path.startsWith("/invitacion")) {
    return NextResponse.next({ request });
  }
  const { signedIn, cookiesToSet } = await verifyMiddlewareSession(request.headers);
  let response = NextResponse.next({ request });
  if (cookiesToSet.length > 0) {
    for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
    response = NextResponse.next({ request });
    for (const { name, value, options } of cookiesToSet) {
      response.cookies.set(name, value, enforceHttpOnlyCookieOptions(options));
    }
  }
  // Una redirección conserva las cookies renovadas por Better Auth para no invalidar la sesión.
  const redirectTo = (target: URL) => {
    const redirect = NextResponse.redirect(target);
    for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie);
    return redirect;
  };
  // Una Server Action (POST con cabecera «next-action») no se redirige aquí: la acción redirige con NEXT_REDIRECT (#92).
  const isServerAction = request.method === "POST" && request.headers.has("next-action");
  if (isServerAction) return response;
  if (isWorkspacePath(path) && !signedIn) return redirectTo(new URL("/login", request.url));
  // Con sesión válida, /login y /registro llevan directo al Hub (#198).
  if (isAuthPath(path) && signedIn) return redirectTo(new URL("/hub", request.url));
  const clean = cleanLegacyUrl(request.nextUrl);
  if (clean) {
    const redirect = redirectTo(clean.target);
    if (clean.workspaceId) redirect.cookies.set(HUBLY_WORKSPACE_COOKIE, clean.workspaceId, enforceHttpOnlyCookieOptions({ maxAge: 60 * 60 * 24 * 30 }));
    return redirect;
  }
  return response;
}

export function middleware(request: NextRequest) {
  return updateSession(request);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
