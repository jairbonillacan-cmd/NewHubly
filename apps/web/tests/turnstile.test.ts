import { Window as HappyDomWindow } from "happy-dom";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { acceptWorkspaceInvitationAction } from "../src/actions";
import { signInWithMagicLinkAction, signInWithPasswordAction, signUpWithPasswordAction } from "../src/actions/auth";
import { LoginScreen } from "../src/app/(public)/login/LoginScreen";
import LoginPage from "../src/app/(public)/login/page";
import RegistroPage from "../src/app/(public)/registro/page";
import InvitacionPage from "../src/app/(public)/invitacion/page";
import { GET as authGet, POST as authPost } from "../src/app/api/auth/[...all]/route";
import { InvitacionScreen } from "../src/components/InvitacionScreen";
import { TURNSTILE_SCRIPT_SRC, TurnstileWidget } from "../src/components/auth/TurnstileWidget";
import {
  GENERIC_MAGIC_LINK_MESSAGE,
  TURNSTILE_ERROR_MESSAGE,
  cookieHeaderFromSetCookies,
  createAgencyWorkspaceUseCase,
  createInMemoryEmailAdapterForTests,
  ensureAuthenticatedWorkspace,
  getVerifiedServerSession,
  issueWorkspaceInvitation,
  resolveTurnstileSiteKey,
  SessionExpiredError,
  setBetterAuthForTests,
  setCloudflareEnvForTests,
  setD1DatabaseForTests,
  setEmailPortForTests,
  setSessionResolverForTests,
  setTurnstileVerifierForTests,
  verifyTurnstileForAction,
} from "../src/server/composition";
import { createTestD1Database, seedTestUser, type TestD1Handle } from "./helpers/test-d1";

function extractFirstUrl(text: string): string {
  const match = /https?:\/\/[^\s"'<>]+/.exec(text);
  if (!match?.[0]) throw new Error(`No se encontró URL en el correo:\n${text}`);
  return match[0];
}

describe("Cloudflare Turnstile server-side en apps/web (ADR 0015, issue 337)", () => {
  let d1: TestD1Handle | null = null;

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    setTurnstileVerifierForTests(null);
    setBetterAuthForTests(null);
    setSessionResolverForTests(null);
    setEmailPortForTests(null);
    setCloudflareEnvForTests(null);
    setD1DatabaseForTests(null);
    d1?.close();
    d1 = null;
  });

  it("falla cerrado en producción (NODE_ENV=production y NODE_ENV=undefined en workerd) ante secreto faltante, allowlist vacío, localhost o *.workers.dev", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const prodSecret = "test-secret-000000000000";

    for (const prodEnv of [{ NODE_ENV: "production" }, {}] as const) {
      // Sin TURNSTILE_SECRET_KEY → fail-closed
      expect(await verifyTurnstileForAction("tok-1", "login", { env: { ...prodEnv } })).toEqual({
        ok: false,
        message: TURNSTILE_ERROR_MESSAGE,
      });

      // Con secreto pero sin TURNSTILE_ALLOWED_HOSTNAMES → fail-closed
      expect(
        await verifyTurnstileForAction("tok-2", "login", {
          env: { ...prodEnv, TURNSTILE_SECRET_KEY: prodSecret },
        }),
      ).toEqual({
        ok: false,
        message: TURNSTILE_ERROR_MESSAGE,
      });

      // Con localhost, 127.0.0.1, workers.dev o *.workers.dev en allowlist de producción → fail-closed
      for (const badHostnames of [
        "localhost",
        "hubly.mx,localhost",
        "127.0.0.1",
        "workers.dev",
        "hubly-web.account.workers.dev",
        "hubly.mx,hubly-web.account.workers.dev",
        "*.hubly.mx",
      ]) {
        expect(
          await verifyTurnstileForAction("tok-3", "login", {
            env: {
              ...prodEnv,
              TURNSTILE_SECRET_KEY: prodSecret,
              TURNSTILE_ALLOWED_HOSTNAMES: badHostnames,
            },
          }),
        ).toEqual({
          ok: false,
          message: TURNSTILE_ERROR_MESSAGE,
        });
      }
    }

    // Nunca se debe registrar el secreto en logs.
    const logged = [...errorSpy.mock.calls, ...warnSpy.mock.calls].flat().map(String).join(" ");
    expect(logged).not.toContain(prodSecret);

    // En producción ignora overrides de prueba y bloquea setTurnstileVerifierForTests fuera de NODE_ENV=test.
    setTurnstileVerifierForTests(() => ({ ok: true }));
    expect(await verifyTurnstileForAction("tok-4", "login", { env: { NODE_ENV: "production" } })).toEqual({
      ok: false,
      message: TURNSTILE_ERROR_MESSAGE,
    });
    expect(await verifyTurnstileForAction("tok-5", "login", { env: {} })).toEqual({
      ok: false,
      message: TURNSTILE_ERROR_MESSAGE,
    });

    vi.stubEnv("NODE_ENV", "production");
    try {
      expect(() => setTurnstileVerifierForTests(null)).toThrow("Solo permitido en entorno de pruebas");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("verifica realmente contra /siteverify en producción (y en dev con secreto) enviando remoteip y comprobando hostname y action", async () => {
    const captured: Array<{ secret: string | null; response: string | null; remoteip: string | null }> = [];
    const fakeFetch = (async (_input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const params = init?.body instanceof URLSearchParams ? init.body : new URLSearchParams(String(init?.body ?? ""));
      captured.push({
        secret: params.get("secret"),
        response: params.get("response"),
        remoteip: params.get("remoteip"),
      });
      const token = params.get("response");
      if (token === "tok-p1") {
        return new Response(JSON.stringify({ success: true, hostname: "hubly.mx", action: "signup" }), { status: 200 });
      }
      if (token === "tok-d1") {
        return new Response(JSON.stringify({ success: true, hostname: "localhost", action: "login" }), { status: 200 });
      }
      return new Response(JSON.stringify({ success: true, hostname: "hubly.mx", action: "login" }), { status: 200 });
    }) as typeof fetch;

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    // Producción (NODE_ENV=undefined como workerd) aprueba con token válido + hostname hubly.mx + action signup
    expect(
      await verifyTurnstileForAction("tok-p1", "signup", {
        env: { TURNSTILE_SECRET_KEY: "sec-00", TURNSTILE_ALLOWED_HOSTNAMES: "hubly.mx" },
        remoteIp: "198.51.100.7",
        fetchImpl: fakeFetch,
      }),
    ).toEqual({ ok: true });

    // Token emitido para "login" rechazado al intentar "signup" (action mismatch)
    expect(
      await verifyTurnstileForAction("tok-p2", "signup", {
        env: { TURNSTILE_SECRET_KEY: "sec-00", TURNSTILE_ALLOWED_HOSTNAMES: "hubly.mx" },
        remoteIp: "198.51.100.7",
        fetchImpl: fakeFetch,
      }),
    ).toEqual({ ok: false, message: TURNSTILE_ERROR_MESSAGE });

    // En development sin secreto degrada limpiamente; con secreto verifica permitiendo localhost en allowlist.
    expect(await verifyTurnstileForAction(undefined, "login", { env: { NODE_ENV: "development" } })).toEqual({
      ok: true,
      bypassed: true,
    });
    expect(await verifyTurnstileForAction(undefined, "login", { env: { NODE_ENV: "test" } })).toEqual({
      ok: true,
      bypassed: true,
    });
    expect(
      await verifyTurnstileForAction("tok-d1", "login", {
        env: {
          NODE_ENV: "development",
          TURNSTILE_SECRET_KEY: "sec-11",
          TURNSTILE_ALLOWED_HOSTNAMES: "localhost,127.0.0.1",
        },
        fetchImpl: fakeFetch,
      }),
    ).toEqual({ ok: true });

    expect(captured[0]).toEqual({ secret: "sec-00", response: "tok-p1", remoteip: "198.51.100.7" });
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it("resolveTurnstileSiteKey lee NEXT_PUBLIC_TURNSTILE_SITE_KEY de cfEnv/env y descarta valores vacíos, no ASCII o con controles", async () => {
    expect(await resolveTurnstileSiteKey({ NODE_ENV: "test" })).toBeNull();
    expect(await resolveTurnstileSiteKey({ NEXT_PUBLIC_TURNSTILE_SITE_KEY: "   " })).toBeNull();
    expect(await resolveTurnstileSiteKey({ NEXT_PUBLIC_TURNSTILE_SITE_KEY: "clave con espacio" })).toBeNull();
    expect(await resolveTurnstileSiteKey({ NEXT_PUBLIC_TURNSTILE_SITE_KEY: "clave\r\ninvalida" })).toBeNull();
    expect(await resolveTurnstileSiteKey({ NEXT_PUBLIC_TURNSTILE_SITE_KEY: "clave-ñ" })).toBeNull();
    expect(await resolveTurnstileSiteKey({ NEXT_PUBLIC_TURNSTILE_SITE_KEY: "1x00000000000000000000AA" })).toBe(
      "1x00000000000000000000AA",
    );

    setCloudflareEnvForTests({ NEXT_PUBLIC_TURNSTILE_SITE_KEY: "1x00000000000000000000BB" });
    expect(await resolveTurnstileSiteKey()).toBe("1x00000000000000000000BB");
  });

  it("protege signInWithPasswordAction, signUpWithPasswordAction y signInWithMagicLinkAction antes de tocar auth o enviar correo", async () => {
    d1 = createTestD1Database();
    const emailAdapter = createInMemoryEmailAdapterForTests();
    setD1DatabaseForTests(d1.binding);
    setEmailPortForTests(emailAdapter);

    const calls: Array<{ token: string | null | undefined; expectedAction: string }> = [];
    let allowTurnstile = false;
    setTurnstileVerifierForTests((input) => {
      calls.push({ token: input.token, expectedAction: input.expectedAction });
      return { ok: allowTurnstile };
    });

    // 1. Con Turnstile rechazando: ninguna acción toca credenciales ni envía correos.
    const signInBlocked = await signInWithPasswordAction({
      email: "ana@agencia.es",
      password: "password123",
      turnstileToken: "tok-11",
    });
    expect(signInBlocked).toEqual({ ok: false, message: TURNSTILE_ERROR_MESSAGE });

    const signUpBlocked = await signUpWithPasswordAction({
      email: "ana@agencia.es",
      password: "password123",
      workspaceName: "Agencia Ana",
      turnstileToken: "tok-22",
    });
    expect(signUpBlocked).toEqual({ ok: false, message: TURNSTILE_ERROR_MESSAGE });

    const magicBlocked = await signInWithMagicLinkAction({
      email: "ana@agencia.es",
      turnstileToken: "tok-33",
    });
    expect(magicBlocked).toEqual({ ok: false, message: TURNSTILE_ERROR_MESSAGE });

    expect(emailAdapter.sent).toHaveLength(0);
    expect(d1.sqlite.prepare("SELECT COUNT(*) as c FROM user").get()).toEqual({ c: 0 });
    expect(calls).toEqual([
      { token: "tok-11", expectedAction: "login" },
      { token: "tok-22", expectedAction: "signup" },
      { token: "tok-33", expectedAction: "login" },
    ]);

    // 2. Con Turnstile aprobando: registro y enlace mágico avanzan y propagan token + acción esperada.
    calls.length = 0;
    allowTurnstile = true;

    const signUpOk = await signUpWithPasswordAction({
      email: "ana@agencia.es",
      password: "password123",
      workspaceName: "Agencia Ana",
      turnstileToken: "tok-44",
    });
    expect(signUpOk).toEqual({ ok: true, workspaceId: null, requiresEmailConfirmation: true });
    expect(emailAdapter.sent).toHaveLength(1);

    const magicOk = await signInWithMagicLinkAction({
      email: "ana@agencia.es",
      turnstileToken: "tok-55",
    });
    expect(magicOk).toEqual({ ok: true, message: GENERIC_MAGIC_LINK_MESSAGE });
    expect(emailAdapter.sent).toHaveLength(2);

    // Contraseña incorrecta llega hasta Better Auth solo tras pasar Turnstile.
    const signInBadPass = await signInWithPasswordAction({
      email: "ana@agencia.es",
      password: "otra-password",
      turnstileToken: "tok-66",
    });
    expect(signInBadPass).toEqual({ ok: false, message: "No se pudo iniciar sesión" });

    expect(calls).toEqual([
      { token: "tok-44", expectedAction: "signup" },
      { token: "tok-55", expectedAction: "login" },
      { token: "tok-66", expectedAction: "login" },
    ]);
  });

  it("POST /api/auth/[...all] aplica lista blanca estricta (bloquea 403 pre-auth y variantes de ruta) y mantiene GET + POST post-auth", async () => {
    d1 = createTestD1Database();
    const emailAdapter = createInMemoryEmailAdapterForTests();
    setD1DatabaseForTests(d1.binding);
    setEmailPortForTests(emailAdapter);

    const blockedPostAttempts: Array<{ url: string; body: Record<string, unknown> }> = [
      {
        url: "http://127.0.0.1:3100/api/auth/sign-up/email",
        body: { email: "bypass@agencia.mx", password: "password123", name: "Bot" },
      },
      {
        url: "http://127.0.0.1:3100/api/auth/sign-in/email",
        body: { email: "bypass@agencia.mx", password: "password123" },
      },
      {
        url: "http://127.0.0.1:3100/api/auth/sign-in/email/",
        body: { email: "bypass@agencia.mx", password: "password123" },
      },
      {
        url: "http://127.0.0.1:3100/api/auth/SIGN-IN/email",
        body: { email: "bypass@agencia.mx", password: "password123" },
      },
      {
        url: "http://127.0.0.1:3100/api/auth//sign-in/email",
        body: { email: "bypass@agencia.mx", password: "password123" },
      },
      {
        url: "http://127.0.0.1:3100/api/auth/sign-in%2Femail",
        body: { email: "bypass@agencia.mx", password: "password123" },
      },
      {
        url: "http://127.0.0.1:3100/api/auth/sign-out/../sign-in/email",
        body: { email: "bypass@agencia.mx", password: "password123" },
      },
      {
        url: "http://127.0.0.1:3100/api/auth/sign-out/%2e%2e/sign-in/email",
        body: { email: "bypass@agencia.mx", password: "password123" },
      },
      {
        url: "http://127.0.0.1:3100/api/auth/sign-in/magic-link",
        body: { email: "bypass@agencia.mx" },
      },
      {
        url: "http://127.0.0.1:3100/api/auth/send-verification-email",
        body: { email: "bypass@agencia.mx" },
      },
      {
        url: "http://127.0.0.1:3100/api/auth/forget-password",
        body: { email: "bypass@agencia.mx" },
      },
      {
        url: "http://127.0.0.1:3100/api/auth/request-password-reset",
        body: { email: "bypass@agencia.mx" },
      },
      {
        url: "http://127.0.0.1:3100/api/auth/sign-out/extra",
        body: {},
      },
    ];

    for (const attempt of blockedPostAttempts) {
      const res = await authPost(
        new Request(attempt.url, {
          method: "POST",
          headers: {
            origin: "http://127.0.0.1:3100",
            "content-type": "application/json",
          },
          body: JSON.stringify(attempt.body),
        }),
      );
      expect(res.status, `Debe bloquear ${attempt.url}`).toBe(403);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("set-cookie")).toBeNull();
      expect(await res.json()).toEqual({ error: "Operación no permitida directamente." });
    }

    // Ningún usuario fue creado ni ningún correo fue enviado por los intentos bloqueados.
    expect(d1.sqlite.prepare("SELECT COUNT(*) as c FROM user").get()).toEqual({ c: 0 });
    expect(emailAdapter.sent).toHaveLength(0);

    // Defensa adicional: una ruta POST bloqueada jamás invoca el handler de Better Auth.
    const handlerSpy = vi.fn(() => {
      throw new Error("Better Auth no debe invocarse en rutas POST bloqueadas");
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    setBetterAuthForTests({ handler: handlerSpy } as any);
    try {
      const blockedNoInvoke = await authPost(
        new Request("http://127.0.0.1:3100/api/auth/sign-in/email", {
          method: "POST",
          headers: { origin: "http://127.0.0.1:3100", "content-type": "application/json" },
          body: JSON.stringify({ email: "bypass@agencia.mx", password: "password123" }),
        }),
      );
      expect(blockedNoInvoke.status).toBe(403);
      expect(handlerSpy).not.toHaveBeenCalled();
    } finally {
      setBetterAuthForTests(null);
    }

    // Flujos GET legítimos (/ok, /get-session, /verify-email, /magic-link/verify) y POST post-auth (/update-user, /sign-out) siguen intactos.
    const okRes = await authGet(new Request("http://127.0.0.1:3100/api/auth/ok"));
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("cache-control")).toBe("no-store");

    const anonSessionRes = await authGet(new Request("http://127.0.0.1:3100/api/auth/get-session"));
    expect(anonSessionRes.status).toBe(200);
    expect(anonSessionRes.headers.get("cache-control")).toBe("no-store");

    await signUpWithPasswordAction({ email: "permitido@agencia.mx", password: "password123" });
    const verifyRes = await authGet(new Request(extractFirstUrl(emailAdapter.sent[0]!.text)));
    expect(verifyRes.status).toBe(302);
    const sessionCookie = cookieHeaderFromSetCookies(verifyRes.headers);

    emailAdapter.clear();
    await signInWithMagicLinkAction({ email: "permitido@agencia.mx" });
    const magicVerifyRes = await authGet(new Request(extractFirstUrl(emailAdapter.sent[0]!.text)));
    expect(magicVerifyRes.status).toBe(302);

    const activeSessionRes = await authGet(
      new Request("http://127.0.0.1:3100/api/auth/get-session", {
        headers: { cookie: sessionCookie },
      }),
    );
    expect(activeSessionRes.status).toBe(200);

    const updateUserRes = await authPost(
      new Request("http://127.0.0.1:3100/api/auth/update-user", {
        method: "POST",
        headers: {
          cookie: sessionCookie,
          origin: "http://127.0.0.1:3100",
          "content-type": "application/json",
        },
        body: JSON.stringify({ displayName: "Ana Borde" }),
      }),
    );
    expect(updateUserRes.status).toBe(200);

    const signOutRes = await authPost(
      new Request("http://127.0.0.1:3100/api/auth/sign-out", {
        method: "POST",
        headers: {
          cookie: sessionCookie,
          origin: "http://127.0.0.1:3100",
          "content-type": "application/json",
        },
        body: "{}",
      }),
    );
    expect(signOutRes.status).toBe(200);
    await expect(getVerifiedServerSession(new Headers({ cookie: sessionCookie }))).rejects.toBeInstanceOf(
      SessionExpiredError,
    );
  });

  it("protege acceptWorkspaceInvitationAction con action='invitation' antes de canjear el token de invitación en D1", async () => {
    d1 = createTestD1Database();
    setD1DatabaseForTests(d1.binding);

    const ownerId = crypto.randomUUID();
    const invitedId = crypto.randomUUID();
    seedTestUser(d1, { id: ownerId, email: "owner@agencia.mx", emailVerified: true });
    seedTestUser(d1, { id: invitedId, email: "invitada@agencia.mx", emailVerified: true });

    setSessionResolverForTests(() => ({
      claims: { sub: ownerId, role: "authenticated" },
      email: "owner@agencia.mx",
      emailVerified: true,
      displayName: null,
    }));
    const ownerCtx = await ensureAuthenticatedWorkspace();
    const agency = await createAgencyWorkspaceUseCase(ownerCtx)({ name: "Agencia Borde", slug: "ag-borde" });
    const agencyCtx = await ensureAuthenticatedWorkspace(agency.id);
    const { invitationPath } = await issueWorkspaceInvitation(agencyCtx, {
      email: "invitada@agencia.mx",
      role: "editor",
    });

    // Ahora actúa la persona invitada.
    setSessionResolverForTests(() => ({
      claims: { sub: invitedId, role: "authenticated" },
      email: "invitada@agencia.mx",
      emailVerified: true,
      displayName: null,
    }));

    const calls: Array<{ token: string | null | undefined; expectedAction: string }> = [];
    let allowTurnstile = false;
    setTurnstileVerifierForTests((input) => {
      calls.push({ token: input.token, expectedAction: input.expectedAction });
      return { ok: allowTurnstile };
    });

    // Token Turnstile > 2048 caracteres rechazado con mensaje de Turnstile sin consumir la invitación.
    expect(
      await acceptWorkspaceInvitationAction({
        token: invitationPath,
        turnstileToken: "t".repeat(2049),
      }),
    ).toEqual({ ok: false, code: "ERROR", message: TURNSTILE_ERROR_MESSAGE });
    expect(calls).toHaveLength(0);

    // Turnstile falla → rechaza sin consumir la invitación en D1.
    expect(
      await acceptWorkspaceInvitationAction({
        token: invitationPath,
        turnstileToken: "tok-a1",
      }),
    ).toEqual({ ok: false, code: "ERROR", message: TURNSTILE_ERROR_MESSAGE });
    expect(calls).toEqual([{ token: "tok-a1", expectedAction: "invitation" }]);

    // Al aprobar Turnstile, la misma invitación sigue íntegra y se acepta correctamente.
    allowTurnstile = true;
    expect(
      await acceptWorkspaceInvitationAction({
        token: invitationPath,
        turnstileToken: "tok-a2",
      }),
    ).toEqual({ ok: true, workspaceId: agency.id });
    expect(calls).toEqual([
      { token: "tok-a1", expectedAction: "invitation" },
      { token: "tok-a2", expectedAction: "invitation" },
    ]);
  });

  it("TurnstileWidget no altera el DOM cuando falta siteKey o es inválido, y monta el contenedor cuando existe siteKey en /login, /registro e /invitacion", async () => {
    expect(TURNSTILE_SCRIPT_SRC).toBe("https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit");

    // Sin siteKey o con siteKey inválido: TurnstileWidget retorna null (HTML vacío) y no cambia pantallas.
    for (const invalidKey of [null, "", "   ", "clave con espacio", "clave\r\ninvalida", "clave-ñ", "a".repeat(129)]) {
      expect(
        renderToStaticMarkup(
          React.createElement(TurnstileWidget, { siteKey: invalidKey, action: "login", onToken: () => undefined }),
        ),
      ).toBe("");
    }
    const loginWithoutKey = renderToStaticMarkup(React.createElement(LoginScreen, { initialMode: "signin" }));
    expect(loginWithoutKey).not.toContain("data-turnstile-action");

    // Con siteKey válido (incluso con espacios extremos que se recortan): monta contenedor con acción correcta.
    const loginWithKey = renderToStaticMarkup(
      React.createElement(LoginScreen, { initialMode: "signin", turnstileSiteKey: " 1x00000000000000000000AA " }),
    );
    expect(loginWithKey).toContain('data-turnstile-action="login"');

    const signupWithKey = renderToStaticMarkup(
      React.createElement(LoginScreen, { initialMode: "signup", turnstileSiteKey: "1x00000000000000000000AA" }),
    );
    expect(signupWithKey).toContain('data-turnstile-action="signup"');

    const invitacionWithKey = renderToStaticMarkup(
      React.createElement(InvitacionScreen, {
        sessionEmail: "ana@hubly.mx",
        initialToken: "a".repeat(32),
        turnstileSiteKey: "1x00000000000000000000AA",
      }),
    );
    expect(invitacionWithKey).toContain('data-turnstile-action="invitation"');
    expect(invitacionWithKey).toContain("Aceptar invitación");

    // Server Components propagan NEXT_PUBLIC_TURNSTILE_SITE_KEY desde cfEnv.
    setCloudflareEnvForTests({ NEXT_PUBLIC_TURNSTILE_SITE_KEY: "1x00000000000000000000CC" });
    setSessionResolverForTests(() => ({
      claims: { sub: "u-1", role: "authenticated" },
      email: "ana@hubly.mx",
      emailVerified: true,
      displayName: null,
    }));
    const loginElement = await LoginPage();
    expect(loginElement.props.turnstileSiteKey).toBe("1x00000000000000000000CC");

    const registroElement = await RegistroPage();
    expect(registroElement.props.initialMode).toBe("signup");
    expect(registroElement.props.turnstileSiteKey).toBe("1x00000000000000000000CC");

    const invitacionElement = await InvitacionPage();
    expect(invitacionElement.props.sessionEmail).toBe("ana@hubly.mx");
    expect(invitacionElement.props.turnstileSiteKey).toBe("1x00000000000000000000CC");
  });

  it("TurnstileWidget elimina script fallido para reintentar en SPA, inyecta api.js una vez, propaga callbacks, reinicia con resetKey y limpia al desmontar", async () => {
    const domWindow = new HappyDomWindow({
      url: "https://hubly.mx/login",
      settings: {
        disableJavaScriptFileLoading: true,
        disableJavaScriptEvaluation: true,
      },
    });
    const renderSpy = vi.fn();
    const resetSpy = vi.fn();
    const removeSpy = vi.fn();
    interface CapturedRenderOptions {
      sitekey: string;
      action: string;
      theme?: string;
      callback?: (token: string) => void;
      "expired-callback"?: () => void;
      "error-callback"?: () => void;
    }

    const capturedOptions: CapturedRenderOptions[] = [];
    renderSpy.mockImplementation((_el: HTMLElement, options: CapturedRenderOptions) => {
      capturedOptions.push(options);
      return "widget-01";
    });

    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal("window", domWindow);
    vi.stubGlobal("document", domWindow.document);
    vi.stubGlobal("HTMLElement", domWindow.HTMLElement);
    vi.stubGlobal("Node", domWindow.Node);

    const mountNode = domWindow.document.createElement("div");
    domWindow.document.body.appendChild(mountNode);
    const root = createRoot(mountNode as unknown as Element);
    const receivedTokens: string[] = [];

    try {
      // 1. Si el script inicial falla al cargar, limpia el token y elimina el <script> fallido para permitir reintento SPA.
      await act(async () => {
        root.render(
          React.createElement(TurnstileWidget, {
            siteKey: " 1x00000000000000000000AA ",
            action: "login",
            onToken: (tok: string) => receivedTokens.push(tok),
            resetKey: 0,
          }),
        );
      });

      const firstScripts = domWindow.document.querySelectorAll('script[data-hubly-turnstile="true"]');
      expect(firstScripts).toHaveLength(1);
      expect(firstScripts[0]?.getAttribute("src")).toBe(TURNSTILE_SCRIPT_SRC);
      expect(firstScripts[0]?.hasAttribute("async")).toBe(true);
      expect(firstScripts[0]?.hasAttribute("defer")).toBe(true);

      await act(async () => {
        firstScripts[0]?.dispatchEvent(new domWindow.Event("error"));
      });
      expect(receivedTokens.at(-1)).toBe("");
      expect(domWindow.document.querySelectorAll('script[data-hubly-turnstile="true"]')).toHaveLength(0);

      // 2. Navegación SPA (cambio de acción / remontaje) reinyecta el script limpio y monta el widget al cargar.
      await act(async () => {
        root.render(
          React.createElement(TurnstileWidget, {
            siteKey: " 1x00000000000000000000AA ",
            action: "signup",
            onToken: (tok: string) => receivedTokens.push(tok),
            resetKey: 0,
          }),
        );
      });
      const retriedScripts = domWindow.document.querySelectorAll('script[data-hubly-turnstile="true"]');
      expect(retriedScripts).toHaveLength(1);

      receivedTokens.length = 0;
      (domWindow as unknown as { turnstile?: unknown }).turnstile = {
        render: renderSpy,
        reset: resetSpy,
        remove: removeSpy,
      };
      await act(async () => {
        retriedScripts[0]?.dispatchEvent(new domWindow.Event("load"));
      });

      expect(renderSpy).toHaveBeenCalledTimes(1);
      const lastOptions = capturedOptions[0];
      expect(lastOptions?.sitekey).toBe("1x00000000000000000000AA");
      expect(lastOptions?.action).toBe("signup");
      expect(lastOptions?.theme).toBe("auto");

      // Callbacks de éxito, expiración y error.
      lastOptions?.callback?.("tok-01");
      lastOptions?.["expired-callback"]?.();
      lastOptions?.callback?.("tok-02");
      lastOptions?.["error-callback"]?.();
      expect(receivedTokens).toEqual(["tok-01", "", "tok-02", ""]);

      // Al incrementar resetKey (tras fallo de envío), limpia token e invoca window.turnstile.reset(widgetId).
      await act(async () => {
        root.render(
          React.createElement(TurnstileWidget, {
            siteKey: " 1x00000000000000000000AA ",
            action: "signup",
            onToken: (tok: string) => receivedTokens.push(tok),
            resetKey: 1,
          }),
        );
      });
      expect(resetSpy).toHaveBeenCalledWith("widget-01");
      // No duplica la etiqueta <script>.
      expect(domWindow.document.querySelectorAll('script[data-hubly-turnstile="true"]')).toHaveLength(1);

      // Al desmontar, elimina el widget y limpia el token.
      await act(async () => {
        root.unmount();
      });
      expect(removeSpy).toHaveBeenCalledWith("widget-01");
    } finally {
      vi.unstubAllGlobals();
      await domWindow.close();
    }
  });
});
