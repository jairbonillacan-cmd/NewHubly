"use server";
import {
  signInWithMagicLinkSchema, signInWithPasswordSchema, signUpWithPasswordSchema,
  type SignInWithMagicLinkInput, type SignInWithPasswordInput, type SignUpWithPasswordInput,
} from "@hubly/contracts";
import {
  GENERIC_AUTH_ERROR,
  GENERIC_MAGIC_LINK_MESSAGE,
  SIGNUP_FLOW,
  applySetCookieHeadersToNextCookies,
  cookieHeaderFromSetCookies,
  destinationAfterEmailLink,
  ensureAuthenticatedWorkspace,
  getBetterAuth,
  getVerifiedServerSession,
  persistActiveWorkspaceCookie,
  resolveServerRequestHeaders,
  verifyTurnstileForAction,
} from "../server/composition";

/**
 * Los fallos esperados se devuelven, no se lanzan: en producción Next.js no deja pasar al cliente el mensaje de un
 * error lanzado por una Server Action, y la persona vería un texto técnico en inglés (#92).
 */
export type AuthFailure = { ok: false; message: string };
const failure = (message: string): AuthFailure => ({ ok: false, message });
const firstIssue = (issues: ReadonlyArray<{ message: string }>) => issues[0]?.message ?? GENERIC_AUTH_ERROR;

export async function signInWithPasswordAction(input: SignInWithPasswordInput): Promise<{ ok: true; workspaceId: string; userId: string } | AuthFailure> {
  const parsed = signInWithPasswordSchema.safeParse(input);
  if (!parsed.success) return failure(firstIssue(parsed.error.issues));

  const turnstile = await verifyTurnstileForAction(parsed.data.turnstileToken, "login");
  if (!turnstile.ok) return failure(turnstile.message);

  let authResult: { headers: Headers; response: { user?: { id?: string } | null } | null };
  try {
    const auth = await getBetterAuth();
    authResult = await auth.api.signInEmail({
      body: { email: parsed.data.email, password: parsed.data.password },
      headers: await resolveServerRequestHeaders(),
      returnHeaders: true,
    });
  } catch {
    return failure(GENERIC_AUTH_ERROR);
  }

  if (!authResult?.response?.user?.id) return failure(GENERIC_AUTH_ERROR);
  await applySetCookieHeadersToNextCookies(authResult.headers);
  const cookieHeader = cookieHeaderFromSetCookies(authResult.headers);
  const verifiedHeaders = cookieHeader ? new Headers({ cookie: cookieHeader }) : undefined;
  const ctx = await ensureAuthenticatedWorkspace(undefined, undefined, verifiedHeaders);
  return { ok: true, workspaceId: ctx.workspaceId, userId: ctx.userId };
}

export async function signUpWithPasswordAction(input: SignUpWithPasswordInput): Promise<{ ok: true; workspaceId: string | null; requiresEmailConfirmation: boolean } | AuthFailure> {
  const parsed = signUpWithPasswordSchema.safeParse(input);
  if (!parsed.success) return failure(firstIssue(parsed.error.issues));

  const turnstile = await verifyTurnstileForAction(parsed.data.turnstileToken, "signup");
  if (!turnstile.ok) return failure(turnstile.message);

  let authResult: { headers: Headers; response: { token?: string | null; user?: { id?: string } | null } | null };
  try {
    const auth = await getBetterAuth();
    // El nombre del espacio viaja en la columna `workspace_name` del usuario en D1 y el callback preserva el flujo de registro.
    authResult = await auth.api.signUpEmail({
      body: {
        email: parsed.data.email,
        password: parsed.data.password,
        name: "",
        callbackURL: destinationAfterEmailLink(SIGNUP_FLOW),
        ...(parsed.data.workspaceName ? { workspaceName: parsed.data.workspaceName } : {}),
      },
      headers: await resolveServerRequestHeaders(),
      returnHeaders: true,
    });
  } catch {
    return failure(GENERIC_AUTH_ERROR);
  }

  if (!authResult?.response?.user?.id) return failure(GENERIC_AUTH_ERROR);
  await applySetCookieHeadersToNextCookies(authResult.headers);
  if (!authResult.response.token) {
    return { ok: true, workspaceId: null, requiresEmailConfirmation: true };
  }
  const cookieHeader = cookieHeaderFromSetCookies(authResult.headers);
  const verifiedHeaders = cookieHeader ? new Headers({ cookie: cookieHeader }) : undefined;
  const ctx = await ensureAuthenticatedWorkspace(undefined, parsed.data.workspaceName, verifiedHeaders);
  return { ok: true, workspaceId: ctx.workspaceId, requiresEmailConfirmation: false };
}

export async function signInWithMagicLinkAction(input: SignInWithMagicLinkInput): Promise<{ ok: true; message: string } | AuthFailure> {
  const parsed = signInWithMagicLinkSchema.safeParse(input);
  if (!parsed.success) return failure(firstIssue(parsed.error.issues));

  const turnstile = await verifyTurnstileForAction(parsed.data.turnstileToken, "login");
  if (!turnstile.ok) return failure(turnstile.message);

  try {
    const auth = await getBetterAuth();
    await auth.api.signInMagicLink({
      body: {
        email: parsed.data.email,
        callbackURL: destinationAfterEmailLink(null),
        newUserCallbackURL: destinationAfterEmailLink(SIGNUP_FLOW),
        errorCallbackURL: "/login",
      },
      headers: await resolveServerRequestHeaders(),
    });
  } catch {
    // Respuesta idéntica sin enumeración de cuentas.
  }
  return { ok: true, message: GENERIC_MAGIC_LINK_MESSAGE };
}

/** La pantalla de «Revisa tu correo» pregunta al volver a la pestaña si la cuenta ya se confirmó en otra. */
export async function hasActiveSessionAction(): Promise<boolean> {
  try {
    await getVerifiedServerSession();
    return true;
  } catch {
    return false;
  }
}

export async function signOutAction(): Promise<{ ok: true }> {
  try {
    const auth = await getBetterAuth();
    const res = await auth.api.signOut({
      headers: await resolveServerRequestHeaders(),
      returnHeaders: true,
    });
    await applySetCookieHeadersToNextCookies(res?.headers);
  } finally {
    await persistActiveWorkspaceCookie(null);
  }
  return { ok: true };
}
