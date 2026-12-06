import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { hasActiveSessionAction, signInWithMagicLinkAction, signUpWithPasswordAction } from "../src/actions/auth";
import { linkErrorMessage } from "../src/app/(public)/login/page";
import { GET as authGet } from "../src/app/api/auth/[...all]/route";
import {
  EMAIL_LINK_ERRORS,
  SIGNUP_FLOW,
  cookieHeaderFromSetCookies,
  createInMemoryEmailAdapterForTests,
  destinationAfterEmailLink,
  ensureAuthenticatedWorkspace,
  getVerifiedServerSession,
  resolveSafeEmailCallbackDestination,
  setBetterAuthForTests,
  setD1DatabaseForTests,
  setEmailPortForTests,
  setSessionResolverForTests,
  setWorkspaceDbForTests,
  workspaceNameFromMetadata,
} from "../src/server/composition";
import { createTestD1Database, type TestD1Handle } from "./helpers/test-d1";

const SITE = "http://127.0.0.1:3100";

function fakeWorkspaceDb() {
  const members: Array<{ workspaceId: string; userId: string; role: string }> = [];
  const tx = {
    execute: vi.fn().mockImplementation(async () => {
      if (members.length === 0 && tx.execute.mock.calls.length >= 5) {
        members.push({ workspaceId: "ws-nuevo", userId: "u-nuevo", role: "owner" });
        return [{ id: "ws-nuevo" }];
      }
      return [];
    }),
    select: vi.fn().mockImplementation(() => ({ from: () => ({ where: () => ({ limit: async (c: number) => members.slice(0, c) }) }) })),
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  setWorkspaceDbForTests({ transaction: vi.fn().mockImplementation((cb: (t: typeof tx) => Promise<unknown>) => cb(tx)) } as any);
  return tx;
}

function extractFirstActionUrl(text: string): string {
  const match = /https?:\/\/[^\s"'<>]+/.exec(text);
  if (!match?.[0]) throw new Error(`No se encontró URL en el correo:\n${text}`);
  return match[0];
}

const location = (res: Response) => res.headers.get("location");

describe("Enlaces de correo con Better Auth (/api/auth/[...all]), registro con bienvenida y nombre del espacio", () => {
  let d1: TestD1Handle | null = null;

  const setupRealAuth = () => {
    d1 = createTestD1Database();
    const emailAdapter = createInMemoryEmailAdapterForTests();
    setD1DatabaseForTests(d1.binding);
    setEmailPortForTests(emailAdapter);
    return { d1, emailAdapter };
  };

  afterEach(() => {
    setBetterAuthForTests(null);
    setSessionResolverForTests(null);
    setEmailPortForTests(null);
    setD1DatabaseForTests(null);
    setWorkspaceDbForTests(undefined);
    d1?.close();
    d1 = null;
  });

  it("verifica el correo tras registro vía /api/auth/verify-email, emite cookie HttpOnly, lleva a /hub?bienvenida=1 y conserva workspace_name", async () => {
    const { emailAdapter } = setupRealAuth();
    const tx = fakeWorkspaceDb();

    const signUp = await signUpWithPasswordAction({
      email: "ana@agencia.es",
      password: "password123",
      workspaceName: "  Agencia Ana  ",
    });
    expect(signUp).toEqual({ ok: true, workspaceId: null, requiresEmailConfirmation: true });
    expect(emailAdapter.sent).toHaveLength(1);
    const verificationMail = emailAdapter.sent[0]!;
    expect(verificationMail.to).toBe("ana@agencia.es");
    expect(verificationMail.subject).toBe("Confirma tu correo en Hubly");
    expect(verificationMail.text).toContain("Agencia Ana");

    const verifyUrl = extractFirstActionUrl(verificationMail.text);
    expect(verifyUrl).toContain(`${SITE}/api/auth/verify-email?token=`);
    expect(verifyUrl).toContain(encodeURIComponent("/hub?bienvenida=1"));

    const verifyRes = await authGet(new Request(verifyUrl));
    expect(verifyRes.status).toBe(302);
    expect(location(verifyRes)).toBe(`${SITE}/hub?bienvenida=1`);
    expect(verifyRes.headers.get("cache-control")).toBe("no-store");

    const setCookie = verifyRes.headers.get("set-cookie") ?? "";
    expect(setCookie.toLowerCase()).toContain("httponly");
    expect(setCookie.toLowerCase()).toContain("samesite=lax");
    expect(setCookie.toLowerCase()).toContain("path=/");

    // La sesión emitida al confirmar el correo valida en servidor y aprovisiona el espacio personal con el nombre elegido.
    const cookieHeader = cookieHeaderFromSetCookies(verifyRes.headers);
    const session = await getVerifiedServerSession(new Headers({ cookie: cookieHeader }));
    expect(session.email).toBe("ana@agencia.es");
    expect(session.workspaceName).toBe("Agencia Ana");

    await ensureAuthenticatedWorkspace(undefined, undefined, new Headers({ cookie: cookieHeader }));
    expect(JSON.stringify(tx.execute.mock.calls)).toContain("Agencia Ana");
  });

  it("enlace mágico: hashea el token en D1, inicia sesión con cookie HttpOnly, lleva a /hub?bienvenida=1 si es nuevo y a /hub si ya existe, y es de un solo uso", async () => {
    const { d1: handle, emailAdapter } = setupRealAuth();

    // 1. Usuario nuevo con enlace mágico → /hub?bienvenida=1
    const firstSend = await signInWithMagicLinkAction({ email: "nuevo-magico@agencia.es" });
    expect(firstSend.ok).toBe(true);
    expect(emailAdapter.sent).toHaveLength(1);
    const firstUrl = extractFirstActionUrl(emailAdapter.sent[0]!.text);
    expect(firstUrl).toContain(`${SITE}/api/auth/magic-link/verify?token=`);

    // Verifica que el token no se guarda en texto claro en la tabla `verification`.
    const rawToken = new URL(firstUrl).searchParams.get("token")!;
    const storedRows = handle.sqlite.prepare("SELECT identifier, value FROM verification").all() as Array<{ identifier: string; value: string }>;
    expect(storedRows).toHaveLength(1);
    expect(storedRows[0]!.identifier).not.toContain(rawToken);

    const firstVerify = await authGet(new Request(firstUrl));
    expect(firstVerify.status).toBe(302);
    expect(location(firstVerify)).toBe(`${SITE}/hub?bienvenida=1`);
    expect(firstVerify.headers.get("cache-control")).toBe("no-store");
    expect((firstVerify.headers.get("set-cookie") ?? "").toLowerCase()).toContain("httponly");

    // Reutilizar el mismo enlace mágico falla con enlace-caducado y no emite cookie de sesión.
    const replay = await authGet(new Request(firstUrl));
    expect(replay.status).toBe(302);
    expect(location(replay)).toBe(`${SITE}/login?error=${EMAIL_LINK_ERRORS.expired}`);
    expect(replay.headers.get("set-cookie")).toBeNull();

    // 2. Usuario ya existente con enlace mágico → /hub (sin bienvenida)
    emailAdapter.clear();
    await signInWithMagicLinkAction({ email: "nuevo-magico@agencia.es" });
    const secondUrl = extractFirstActionUrl(emailAdapter.sent[0]!.text);
    const secondVerify = await authGet(new Request(secondUrl));
    expect(secondVerify.status).toBe(302);
    expect(location(secondVerify)).toBe(`${SITE}/hub`);
    const cookieHeader = cookieHeaderFromSetCookies(secondVerify.headers);
    const session = await getVerifiedServerSession(new Headers({ cookie: cookieHeader }));
    expect(session.email).toBe("nuevo-magico@agencia.es");
  });

  it("/api/auth/[...all] bloquea redirecciones abiertas y rechaza tokens ausentes o manipulados", async () => {
    const { emailAdapter } = setupRealAuth();

    // Token ausente → enlace-invalido
    const missingVerify = await authGet(new Request(`${SITE}/api/auth/verify-email?flujo=${SIGNUP_FLOW}`));
    expect(missingVerify.status).toBe(302);
    expect(location(missingVerify)).toBe(`${SITE}/login?error=${EMAIL_LINK_ERRORS.invalid}`);
    expect(missingVerify.headers.get("cache-control")).toBe("no-store");

    const missingMagic = await authGet(new Request(`${SITE}/api/auth/magic-link/verify`));
    expect(missingMagic.status).toBe(302);
    expect(location(missingMagic)).toBe(`${SITE}/login?error=${EMAIL_LINK_ERRORS.invalid}`);

    // Token manipulado → enlace-caducado
    const tamperedVerify = await authGet(new Request(`${SITE}/api/auth/verify-email?token=manipulado&callbackURL=https://malo.example`));
    expect(tamperedVerify.status).toBe(302);
    expect(location(tamperedVerify)).toBe(`${SITE}/login?error=${EMAIL_LINK_ERRORS.expired}`);

    const tamperedMagic = await authGet(new Request(`${SITE}/api/auth/magic-link/verify?token=manipulado&callbackURL=//malo.example`));
    expect(tamperedMagic.status).toBe(302);
    expect(location(tamperedMagic)).toBe(`${SITE}/login?error=${EMAIL_LINK_ERRORS.expired}`);

    // Token válido con callbackURL malicioso → nunca sale de /hub
    await signUpWithPasswordAction({ email: "seguro@agencia.es", password: "password123" });
    const validUrl = new URL(extractFirstActionUrl(emailAdapter.sent[0]!.text));
    validUrl.searchParams.set("callbackURL", "https://malo.example/phish");
    validUrl.searchParams.set("flujo", "https://malo.example");
    validUrl.searchParams.set("next", "//malo.example");
    const openRedirectAttempt = await authGet(new Request(validUrl.toString()));
    expect(openRedirectAttempt.status).toBe(302);
    expect(location(openRedirectAttempt)).toBe(`${SITE}/hub`);
  });

  it("/api/auth/[...all] ignora el Host de la petición (sin Open Redirect) y siempre redirige al origen confiable de resolveSiteUrl()", async () => {
    const { emailAdapter } = setupRealAuth();

    // 1. Host malicioso sin token → origen confiable (nunca https://evil.example)
    const evilMissingVerify = await authGet(new Request("https://evil.example/api/auth/verify-email"));
    expect(evilMissingVerify.status).toBe(302);
    expect(location(evilMissingVerify)).toBe(`${SITE}/login?error=${EMAIL_LINK_ERRORS.invalid}`);

    const evilMissingMagic = await authGet(new Request("https://evil.example/api/auth/magic-link/verify"));
    expect(evilMissingMagic.status).toBe(302);
    expect(location(evilMissingMagic)).toBe(`${SITE}/login?error=${EMAIL_LINK_ERRORS.invalid}`);

    // 2. Host malicioso con token manipulado → origen confiable (nunca https://evil.example)
    const evilTamperedVerify = await authGet(new Request("https://evil.example/api/auth/verify-email?token=manipulado"));
    expect(evilTamperedVerify.status).toBe(302);
    expect(location(evilTamperedVerify)).toBe(`${SITE}/login?error=${EMAIL_LINK_ERRORS.expired}`);

    const evilTamperedMagic = await authGet(new Request("https://evil.example/api/auth/magic-link/verify?token=manipulado"));
    expect(evilTamperedMagic.status).toBe(302);
    expect(location(evilTamperedMagic)).toBe(`${SITE}/login?error=${EMAIL_LINK_ERRORS.expired}`);

    // 3. Token válido solicitado con Host manipulado → redirige al origen confiable con /hub?bienvenida=1
    await signUpWithPasswordAction({ email: "origen-confiable@agencia.es", password: "password123" });
    const issuedVerifyUrl = new URL(extractFirstActionUrl(emailAdapter.sent[0]!.text));
    const spoofedHostVerifyUrl = `https://evil.example${issuedVerifyUrl.pathname}${issuedVerifyUrl.search}`;
    const verifiedWithSpoofedHost = await authGet(new Request(spoofedHostVerifyUrl));
    expect(verifiedWithSpoofedHost.status).toBe(302);
    expect(location(verifiedWithSpoofedHost)).toBe(`${SITE}/hub?bienvenida=1`);

    // 4. Enlace mágico de usuario nuevo con Host alterno (localhost vs 127.0.0.1) → conserva ?bienvenida=1 en origen confiable
    emailAdapter.clear();
    await signInWithMagicLinkAction({ email: "nuevo-host@agencia.es" });
    const issuedMagicUrl = new URL(extractFirstActionUrl(emailAdapter.sent[0]!.text));
    const alternateHostMagicUrl = `http://localhost:3100${issuedMagicUrl.pathname}${issuedMagicUrl.search}`;
    const verifiedAlternateHost = await authGet(new Request(alternateHostMagicUrl));
    expect(verifiedAlternateHost.status).toBe(302);
    expect(location(verifiedAlternateHost)).toBe(`${SITE}/hub?bienvenida=1`);
  });

  it("el nombre de los metadatos y los destinos de correo se validan de forma estricta", () => {
    expect(workspaceNameFromMetadata({ workspace_name: "  Mi agencia " })).toBe("Mi agencia");
    expect(workspaceNameFromMetadata({ workspaceName: "  Estudio Sur " })).toBe("Estudio Sur");
    expect(workspaceNameFromMetadata({ workspace_name: "x".repeat(81) })).toBeUndefined();
    expect(workspaceNameFromMetadata({ workspace_name: "   " })).toBeUndefined();
    expect(workspaceNameFromMetadata({ workspace_name: 42 })).toBeUndefined();
    expect(workspaceNameFromMetadata(null)).toBeUndefined();

    expect(destinationAfterEmailLink("registro")).toBe("/hub?bienvenida=1");
    expect(destinationAfterEmailLink("/admin")).toBe("/hub");
    expect(destinationAfterEmailLink(null)).toBe("/hub");

    expect(resolveSafeEmailCallbackDestination(new URL(`${SITE}/api/auth/verify-email?flujo=registro`), SITE)).toBe("/hub?bienvenida=1");
    expect(resolveSafeEmailCallbackDestination(new URL(`${SITE}/api/auth/verify-email?callbackURL=${encodeURIComponent("/hub?bienvenida=1")}`), SITE)).toBe("/hub?bienvenida=1");
    expect(resolveSafeEmailCallbackDestination(new URL(`${SITE}/api/auth/verify-email?callbackURL=${encodeURIComponent(`${SITE}/hub?bienvenida=1`)}`), SITE)).toBe("/hub?bienvenida=1");
    expect(resolveSafeEmailCallbackDestination(new URL(`${SITE}/api/auth/verify-email?callbackURL=${encodeURIComponent("https://evil.example/hub?bienvenida=1")}`), SITE)).toBe("/hub");
    expect(resolveSafeEmailCallbackDestination(new URL(`${SITE}/api/auth/verify-email?callbackURL=${encodeURIComponent("//evil.example/hub?bienvenida=1")}`), SITE)).toBe("/hub");
    expect(resolveSafeEmailCallbackDestination(new URL(`${SITE}/api/auth/verify-email?callbackURL=/admin`), SITE)).toBe("/hub");
  });

  it("la pantalla de «Revisa tu correo» sabe si la cuenta ya se confirmó en otra pestaña", async () => {
    setSessionResolverForTests(() => ({
      claims: { sub: "u-nuevo", role: "authenticated" },
      email: "ana@agencia.es",
      displayName: null,
    }));
    expect(await hasActiveSessionAction()).toBe(true);
    setSessionResolverForTests(() => null);
    expect(await hasActiveSessionAction()).toBe(false);
  });

  it("/login explica los enlaces caducados o inválidos e ignora cualquier otro valor o propiedad heredada", () => {
    expect(linkErrorMessage("?error=enlace-caducado")).toMatch(/caducó o ya se usó/);
    expect(linkErrorMessage("?error=enlace-invalido")).toMatch(/no es válido/);
    expect(linkErrorMessage("?error=<script>")).toBeNull();
    expect(linkErrorMessage("?error=constructor")).toBeNull();
    expect(linkErrorMessage("?error=toString")).toBeNull();
    expect(linkErrorMessage("?error=__proto__")).toBeNull();
    expect(linkErrorMessage("")).toBeNull();
  });
});
