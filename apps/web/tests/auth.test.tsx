import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { NextRequest } from "next/server";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { acceptWorkspaceInvitationAction, changeNoteVisibilityAction, createNoteAction, createTodoAction, exportWorkspaceAction, listNotesAction, loadMoreNotesAction, loadWorkspaceDashboardAction, saveNoteAction, toggleTodoAction } from "../src/actions";
import { signInWithMagicLinkAction, signInWithPasswordAction, signOutAction, signUpWithPasswordAction } from "../src/actions/auth";
import { LoginScreen } from "../src/app/(public)/login/LoginScreen";
import { GET as authGet, POST as authPost } from "../src/app/api/auth/[...all]/route";
import manifest from "../src/app/manifest";
import { middleware } from "../src/middleware";
import {
  GENERIC_MAGIC_LINK_MESSAGE,
  cookieHeaderFromSetCookies,
  createBetterAuthInstance,
  createHttpOnlyCookieMethods,
  createInMemoryEmailAdapterForTests,
  createInMemoryStorageAdapterForTests,
  enforceHttpOnlyCookieOptions,
  getBetterAuth,
  getVerifiedServerClaims,
  getVerifiedServerSession,
  mergeRuntimeEnv,
  resolveActiveWorkspaceCookie,
  resolveBetterAuthSecret,
  resolveEmailPort,
  resolveSiteUrl,
  resolveStorageRuntime,
  SessionExpiredError,
  setActiveWorkspaceCookieForTests,
  setBetterAuthForTests,
  setCloudflareEnvForTests,
  setD1DatabaseForTests,
  setEmailPortForTests,
  setSessionResolverForTests,
  setStoragePortForTests,
} from "../src/server/composition";
import { createTestD1Database, seedTestUser, type TestD1Handle } from "./helpers/test-d1";

type LoginNode = React.ReactElement<Record<string, unknown>>;

function loginNode(tree: React.ReactNode, matches: (node: LoginNode) => boolean): LoginNode | undefined {
  for (const child of React.Children.toArray(tree)) {
    if (!React.isValidElement<Record<string, unknown>>(child)) continue;
    if (matches(child)) return child;
    const match = loginNode(child.props.children as React.ReactNode, matches);
    if (match) return match;
  }
}

// Vitest usa Node. Se ejecutan los callbacks de la vista y se observa la referencia
// del encabezado sin instalar un DOM. El navegador comprueba el foco real.
function loginHarness() {
  const states: unknown[] = [], refs: React.RefObject<unknown>[] = [], dependencies: unknown[] = [];
  const focus = vi.fn();
  function render() {
    let stateIndex = 0, refIndex = 0, effectIndex = 0;
    const effects: React.EffectCallback[] = [];
    const state = vi.spyOn(React, "useState").mockImplementation((initial?: unknown) => {
      const index = stateIndex++;
      if (!(index in states)) states[index] = initial;
      return [states[index], (value: unknown) => { states[index] = value; }];
    });
    const ref = vi.spyOn(React, "useRef").mockImplementation((initial) => refs[refIndex++] ??= { current: initial });
    const effect = vi.spyOn(React, "useEffect").mockImplementation((callback, deps) => {
      const index = effectIndex++;
      const previous = dependencies[index] as React.DependencyList | undefined;
      if (!previous || deps?.some((value, i) => !Object.is(value, previous[i]))) effects.push(callback);
      dependencies[index] = deps;
    });
    try {
      const tree = LoginScreen({});
      const heading = loginNode(tree, (node) => node.type === "h1")?.props.ref as React.RefObject<unknown>;
      heading.current = { focus };
      effects.forEach((run) => run());
      return tree;
    } finally {
      state.mockRestore();
      ref.mockRestore();
      effect.mockRestore();
    }
  }
  return { focus, render };
}

function extractFirstUrl(text: string): string {
  const match = /https?:\/\/[^\s"'<>]+/.exec(text);
  if (!match?.[0]) throw new Error(`No se encontró URL en el correo:\n${text}`);
  return match[0];
}

describe("Autenticación con Better Auth sobre D1, cookies HttpOnly, middleware y Server Actions seguras (issue 327)", () => {
  let d1: TestD1Handle | null = null;

  afterEach(() => {
    setBetterAuthForTests(null);
    setSessionResolverForTests(null);
    setEmailPortForTests(null);
    setCloudflareEnvForTests(null);
    setD1DatabaseForTests(null);
    setStoragePortForTests(null);
    d1?.close();
    d1 = null;
  });

  it("fuerza httpOnly/sameSite lax/path /, valida config y secretos en producción y bloquea ganchos de prueba fuera de NODE_ENV=test", () => {
    expect(enforceHttpOnlyCookieOptions({ httpOnly: false, sameSite: "none", path: "/custom" })).toMatchObject({ httpOnly: true, sameSite: "lax", path: "/" });
    const recorded: Array<{ name: string; value: string; options: unknown }> = [];
    const adapter = createHttpOnlyCookieMethods({ getAll: () => [], set: (name, value, options) => recorded.push({ name, value, options }) });
    adapter.setAll([{ name: "better-auth.session_token", value: "tok", options: { httpOnly: false } }]);
    expect(recorded[0]?.options).toMatchObject({ httpOnly: true, sameSite: "lax", path: "/" });

    expect(() => resolveBetterAuthSecret({ NODE_ENV: "production" })).toThrow("BETTER_AUTH_SECRET no configurado");
    expect(() => resolveBetterAuthSecret({ NODE_ENV: "production", BETTER_AUTH_SECRET: "corto" })).toThrow("al menos 32 caracteres");
    expect(resolveBetterAuthSecret({ NODE_ENV: "test" }).length).toBeGreaterThanOrEqual(32);

    expect(() => resolveSiteUrl({ NODE_ENV: "production" })).toThrow("URL del sitio no configurada");
    expect(resolveSiteUrl({ NODE_ENV: "test", SITE_URL: "https://hubly.mx/" })).toBe("https://hubly.mx");
    expect(() => resolveSiteUrl({ NODE_ENV: "test", SITE_URL: "https://*.hubly.mx" })).toThrow("URL del sitio inválida");
    expect(() => resolveSiteUrl({ NODE_ENV: "test", SITE_URL: "https://user:pass@hubly.mx" })).toThrow("URL del sitio inválida");
    expect(() => resolveSiteUrl({ NODE_ENV: "test", SITE_URL: "https://hubly.mx/subruta" })).toThrow("URL del sitio inválida");
    expect(() => resolveSiteUrl({ NODE_ENV: "test", SITE_URL: "https://hubly.mx?a=1" })).toThrow("URL del sitio inválida");
    expect(() => resolveSiteUrl({ NODE_ENV: "test", SITE_URL: "https://hubly.mx#frag" })).toThrow("URL del sitio inválida");
    expect(() => resolveSiteUrl({ NODE_ENV: "test", SITE_URL: "javascript:alert(1)" })).toThrow("URL del sitio inválida");

    vi.stubEnv("NODE_ENV", "production");
    try {
      expect(() => setBetterAuthForTests(null)).toThrow("Solo permitido en entorno de pruebas");
      expect(() => setSessionResolverForTests(null)).toThrow("Solo permitido en entorno de pruebas");
      expect(() => setCloudflareEnvForTests(null)).toThrow("Solo permitido en entorno de pruebas");
      expect(() => setD1DatabaseForTests(null)).toThrow("Solo permitido en entorno de pruebas");
      expect(() => setEmailPortForTests(null)).toThrow("Solo permitido en entorno de pruebas");
      expect(() => createInMemoryEmailAdapterForTests()).toThrow("Solo permitido en entorno de pruebas");
      expect(() => setStoragePortForTests(null)).toThrow("Solo permitido en entorno de pruebas");
      expect(() => createInMemoryStorageAdapterForTests()).toThrow("Solo permitido en entorno de pruebas");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("emite cookies Secure y prefijo __Secure- fail-closed en workerd (NODE_ENV=undefined) y respeta secretos en cfEnv sin caché obsoleta", async () => {
    d1 = createTestD1Database();
    const emailAdapter = createInMemoryEmailAdapterForTests();
    const secretA = "a".repeat(32);
    const secretB = "b".repeat(32);

    // 1. En workerd process.env.NODE_ENV es undefined: enforceHttpOnlyCookieOptions y Better Auth deben fallar cerrado con Secure.
    const previousNodeEnv = process.env.NODE_ENV;
    delete (process.env as Record<string, string | undefined>).NODE_ENV;
    try {
      expect(enforceHttpOnlyCookieOptions()).toMatchObject({ httpOnly: true, sameSite: "lax", path: "/", secure: true });
      expect(enforceHttpOnlyCookieOptions({ secure: false })).toMatchObject({ httpOnly: true, secure: true });
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = previousNodeEnv;
    }
    // Incluso en NODE_ENV=test nunca se degrada una cookie que ya viene marcada Secure.
    expect(enforceHttpOnlyCookieOptions({ secure: true })).toMatchObject({ httpOnly: true, secure: true });

    const workerdAuth = createBetterAuthInstance({
      binding: d1.binding,
      emailPort: emailAdapter,
      siteUrl: "https://hubly.mx",
      secret: secretA,
      env: {},
    });
    expect(workerdAuth.options.advanced?.useSecureCookies).toBe(true);
    expect(workerdAuth.options.advanced?.defaultCookieAttributes?.secure).toBe(true);

    await workerdAuth.api.signUpEmail({
      body: { email: "workerd@hubly.mx", password: "password123", name: "" },
    });
    const verifyUrl = extractFirstUrl(emailAdapter.sent[0]!.text);
    const verifyRes = await workerdAuth.handler(new Request(verifyUrl));
    const setCookie = verifyRes.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("__Secure-better-auth.session_token=");
    expect(setCookie.toLowerCase()).toContain("secure");
    expect(setCookie.toLowerCase()).toContain("httponly");

    // 2. mergeRuntimeEnv prioriza variables string de cfEnv (wrangler secret put) sobre process.env.
    const merged = mergeRuntimeEnv(
      {
        DB: d1.binding,
        BETTER_AUTH_SECRET: secretA,
        SITE_URL: "https://hubly.mx",
        EMAIL_PROVIDER: "resend",
        RESEND_API_KEY: "clave-prueba-correo-0",
        EMAIL_FROM: "Hubly <hola@hubly.mx>",
      },
      { SITE_URL: "http://127.0.0.1:3100", NODE_ENV: undefined },
    );
    expect(merged.BETTER_AUTH_SECRET).toBe(secretA);
    expect(merged.SITE_URL).toBe("https://hubly.mx");
    expect(merged.EMAIL_PROVIDER).toBe("resend");
    expect(merged.RESEND_API_KEY).toBe("clave-prueba-correo-0");
    expect("DB" in merged).toBe(false);
    expect(merged.NODE_ENV).toBeUndefined();

    // Con baseEnv por defecto (`process.env`), conserva NODE_ENV incluso cuando cfEnv solo trae EMAIL_FROM (raíz de wrangler.jsonc).
    const mergedDefault = mergeRuntimeEnv({ EMAIL_FROM: "Hubly <no-responder@send.hubly.mx>" });
    expect(mergedDefault.NODE_ENV).toBe("test");
    expect(mergedDefault.EMAIL_FROM).toBe("Hubly <no-responder@send.hubly.mx>");
    expect(resolveSiteUrl(mergedDefault)).toBe("http://127.0.0.1:3100");

    // 3. getBetterAuth lee cfEnv e invalida AUTH_INSTANCE_CACHE si cambia el secreto o la configuración.
    setD1DatabaseForTests(d1.binding);
    setCloudflareEnvForTests({
      BETTER_AUTH_SECRET: secretA,
      SITE_URL: "https://hubly.mx",
      EMAIL_PROVIDER: "resend",
      RESEND_API_KEY: "clave-prueba-correo-1",
    });
    const instA1 = await getBetterAuth();
    const instA2 = await getBetterAuth();
    expect(instA1).toBe(instA2);
    expect(instA1.options.secret).toBe(secretA);
    expect(instA1.options.baseURL).toBe("https://hubly.mx");
    expect(instA1.options.advanced?.useSecureCookies).toBe(true);

    setCloudflareEnvForTests({
      BETTER_AUTH_SECRET: secretB,
      SITE_URL: "https://hubly.mx",
      EMAIL_PROVIDER: "resend",
      RESEND_API_KEY: "clave-prueba-correo-1",
    });
    const instB = await getBetterAuth();
    expect(instB).not.toBe(instA1);
    expect(instB.options.secret).toBe(secretB);

    setCloudflareEnvForTests({
      BETTER_AUTH_SECRET: secretB,
      SITE_URL: "https://hubly.mx",
      EMAIL_PROVIDER: "resend",
      RESEND_API_KEY: "clave-prueba-correo-2",
    });
    const instC = await getBetterAuth();
    expect(instC).not.toBe(instB);
  });

  it("resolveEmailPort y resolveStorageRuntime fallan cerrado en producción ante memoria o bindings faltantes", async () => {
    await expect(resolveEmailPort({ NODE_ENV: "production", EMAIL_PROVIDER: "memory" })).rejects.toThrow("solo está permitido en desarrollo o pruebas");
    await expect(resolveEmailPort({ NODE_ENV: "production", EMAIL_PROVIDER: "resend" })).rejects.toThrow("Falta resendApiKey");
    await expect(resolveEmailPort({ NODE_ENV: "production", EMAIL_PROVIDER: "cloudflare" })).rejects.toThrow("Falta cloudflareBinding");
    await expect(resolveStorageRuntime({ NODE_ENV: "production" })).rejects.toThrow("Binding de Cloudflare R2 (MEDIA_BUCKET) no disponible");
    await expect(resolveStorageRuntime({})).rejects.toThrow("Binding de Cloudflare R2 (MEDIA_BUCKET) no disponible");
  });

  it("getVerifiedServerClaims y getVerifiedServerSession validan la sesión real en Better Auth y rechazan cookies ausentes, manipuladas o revocadas", async () => {
    d1 = createTestD1Database();
    const emailAdapter = createInMemoryEmailAdapterForTests();
    setD1DatabaseForTests(d1.binding);
    setEmailPortForTests(emailAdapter);

    // Sin cookie ni sesión válida → SessionExpiredError
    await expect(getVerifiedServerSession(new Headers())).rejects.toBeInstanceOf(SessionExpiredError);
    await expect(getVerifiedServerClaims(new Headers())).rejects.toThrow("Sesión caducada");
    await expect(getVerifiedServerClaims(new Headers({ cookie: "better-auth.session_token=manipulada.invalida" }))).rejects.toBeInstanceOf(SessionExpiredError);

    // Registro + verificación real → sesión válida
    await signUpWithPasswordAction({ email: "ana@agencia.es", password: "password123" });
    const verifyRes = await authGet(new Request(extractFirstUrl(emailAdapter.sent[0]!.text)));
    const cookieHeader = cookieHeaderFromSetCookies(verifyRes.headers);
    const verifiedSession = await getVerifiedServerSession(new Headers({ cookie: cookieHeader }));
    expect(verifiedSession.claims.role).toBe("authenticated");
    expect(verifiedSession.claims.sub).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    expect(verifiedSession.email).toBe("ana@agencia.es");
    expect(await getVerifiedServerClaims(new Headers({ cookie: cookieHeader }))).toEqual({ claims: verifiedSession.claims });

    // Revocar sesión en D1 → rechaza inmediatamente
    d1.sqlite.prepare("DELETE FROM session").run();
    await expect(getVerifiedServerSession(new Headers({ cookie: cookieHeader }))).rejects.toBeInstanceOf(SessionExpiredError);
    await expect(getVerifiedServerClaims(new Headers({ cookie: cookieHeader }))).rejects.toBeInstanceOf(SessionExpiredError);
  });

  it("Server Actions exigen sesión verificada ('Sesión caducada') y bloquean acceso cruzado al espacio o datos de otro usuario", async () => {
    setSessionResolverForTests(() => null);
    await expect(getVerifiedServerSession()).rejects.toThrow("Sesión caducada");
    // Sin sesión, las acciones redirigen a /login: en producción un error lanzado no llega legible al cliente (#92).
    await expect(listNotesAction()).rejects.toEqual(expect.objectContaining({ digest: expect.stringMatching(/^NEXT_REDIRECT;[a-z]+;\/login;/) }));
    await expect(createTodoAction({ title: "Intento sin sesión" })).rejects.toEqual(expect.objectContaining({ digest: expect.stringMatching(/^NEXT_REDIRECT;[a-z]+;\/login;/) }));

    d1 = createTestD1Database();
    setD1DatabaseForTests(d1.binding);
    const userA = crypto.randomUUID();
    const userB = crypto.randomUUID();
    seedTestUser(d1, { id: userA, email: "a@agencia.es" });
    seedTestUser(d1, { id: userB, email: "b@agencia.es" });

    // Usuario B crea su espacio y un pendiente privado
    setSessionResolverForTests(() => ({
      claims: { sub: userB, role: "authenticated" },
      email: "b@agencia.es",
      emailVerified: true,
      displayName: null,
    }));
    const todoB = await createTodoAction({ title: "Secreto B", priority: "high", dueDate: "2026-11-04" });
    const wsUserB = todoB.workspaceId;

    // Usuario A intenta acceder a wsUserB, inyectar saltos de línea y buscar con comodines LIKE
    setSessionResolverForTests(() => ({
      claims: { sub: userA, role: "authenticated" },
      email: "a@agencia.es",
      emailVerified: true,
      displayName: null,
    }));

    const unauthNotesErr = await listNotesAction(undefined, wsUserB).catch((e: unknown) => e as Error);
    expect(unauthNotesErr).toBeInstanceOf(Error);
    expect((unauthNotesErr as Error).message).toBe("No autorizado en el espacio de trabajo");
    expect((unauthNotesErr as Error).message).not.toContain(wsUserB);

    const injectedWsErr = await listNotesAction(undefined, "ws-1\nINJECTED\r\nFAKE").catch((e: unknown) => e as Error);
    expect(injectedWsErr).toBeInstanceOf(Error);
    expect((injectedWsErr as Error).message).toBe("Identificador inválido");
    expect((injectedWsErr as Error).message).not.toContain("INJECTED");
    expect((injectedWsErr as Error).message).not.toContain("\n");

    const unauthExportErr = await exportWorkspaceAction(wsUserB).catch((e: unknown) => e as Error);
    expect(unauthExportErr).toBeInstanceOf(Error);
    expect((unauthExportErr as Error).message).toBe("No autorizado en el espacio de trabajo");
    expect((unauthExportErr as Error).message).not.toContain(wsUserB);

    const literalNote = await createNoteAction({ title: "Reporte 100%_test", content: "exacto" });
    await createNoteAction({ title: "Reporte 1000Xtest", content: "señuelo" });
    const wsUserA = literalNote.workspaceId;
    const matched = await listNotesAction({ query: "100%_test" }, wsUserA);
    expect(matched.map((n) => n.id)).toEqual([literalNote.id]);

    await expect(saveNoteAction({ id: "nota-1\nINJECTED", expectedVersion: 1 }, wsUserA)).rejects.toThrow(/ID/);
    await expect(changeNoteVisibilityAction({ noteId: "nota-1\nINJECTED", visibility: "private" }, wsUserA)).rejects.toThrow(/Identificador inválido/);
    expect(await acceptWorkspaceInvitationAction({ token: 123 as unknown as string })).toMatchObject({ ok: false, code: "INVALIDA" });
    await expect(toggleTodoAction(todoB.id, wsUserA)).rejects.toThrow();
    await expect(toggleTodoAction("bad\nid", wsUserA)).rejects.toThrow(/Identificador inválido/);
    const todoBRow = d1.sqlite.prepare("SELECT is_done FROM todos WHERE id = ?").get(todoB.id) as { is_done: number } | undefined;
    expect(todoBRow?.is_done).toBe(0);

    // Paginación de notas desde dashboard (>100 notas): señala hasMoreNotes y permite cargar páginas siguientes (NV-7)
    const insertNote = d1.sqlite.prepare(
      "INSERT INTO notes (id, workspace_id, created_by, visibility, title, content, is_pinned, is_archived, version, created_at, updated_at) VALUES (?, ?, ?, 'private', ?, '', 0, 0, 1, ?, ?)",
    );
    for (let i = 0; i < 103; i += 1) {
      const ts = new Date(Date.UTC(2026, 10, 1, 0, 0, i)).toISOString();
      insertNote.run(`bulk-note-${i}`, wsUserA, userA, `Nota ${i}`, ts, ts);
    }
    const dash = await loadWorkspaceDashboardAction(wsUserA);
    expect(dash.notes).toHaveLength(100);
    expect(dash.hasMoreNotes).toBe(true);
    const nextPage = await loadMoreNotesAction(dash.notes.length, wsUserA);
    expect(nextPage.notes).toHaveLength(5); // 103 bulk + 2 previas (105 en total - 100)
    expect(nextPage.hasMore).toBe(false);
    expect(new Set([...dash.notes, ...nextPage.notes].map((n) => n.id)).size).toBe(105);
  });

  it("middleware omite sesión en rutas públicas y /api/auth, rechaza cookies falsas, redirige /hub -> /login y conserva cookies HttpOnly renovadas", async () => {
    const getSessionSpy = vi.fn();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    setBetterAuthForTests({ api: { getSession: getSessionSpy } } as any);
    expect((await middleware(new NextRequest("http://localhost:3100/privacidad"))).status).toBe(200);
    expect((await middleware(new NextRequest("http://localhost:3100/api/auth/get-session"))).status).toBe(200);
    expect(getSessionSpy).not.toHaveBeenCalled();

    // Sesión caducada/inexistente → /hub redirige a /login; Server Action (next-action) no se redirige.
    getSessionSpy.mockResolvedValue({ response: null, headers: new Headers() });
    const unauthRes = await middleware(new NextRequest("http://localhost:3100/hub"));
    expect(unauthRes.status).toBe(307);
    expect(unauthRes.headers.get("location")).toBe("http://localhost:3100/login");

    const actionRes = await middleware(new NextRequest("http://localhost:3100/hub", { method: "POST", headers: { "next-action": "abc123" } }));
    expect(actionRes.status).toBe(200);
    expect(actionRes.headers.get("location")).toBeNull();

    // Sesión válida con cookie renovada → fuerza httpOnly y pasa /hub.
    const refreshedHeaders = new Headers({
      "set-cookie": "better-auth.session_token=renovado; Path=/; SameSite=Lax",
    });
    getSessionSpy.mockResolvedValue({
      response: { user: { id: "u-1", email: "ana@agencia.es" }, session: { id: "s-1" } },
      headers: refreshedHeaders,
    });
    const authRes = await middleware(new NextRequest("http://localhost:3100/hub"));
    expect(authRes.status).toBe(200);
    expect(authRes.cookies.get("better-auth.session_token")?.value).toBe("renovado");
    expect(authRes.cookies.get("better-auth.session_token")?.httpOnly).toBe(true);

    // Con Better Auth real en D1: cookie falsificada se rechaza y cookie legítima pasa.
    setBetterAuthForTests(null);
    d1 = createTestD1Database();
    const emailAdapter = createInMemoryEmailAdapterForTests();
    setD1DatabaseForTests(d1.binding);
    setEmailPortForTests(emailAdapter);
    const forgedRes = await middleware(new NextRequest("http://localhost:3100/hub", {
      headers: { cookie: "better-auth.session_token=falsa.firma" },
    }));
    expect(forgedRes.status).toBe(307);
    expect(forgedRes.headers.get("location")).toBe("http://localhost:3100/login");

    await signUpWithPasswordAction({ email: "mw@agencia.es", password: "password123" });
    const verified = await authGet(new Request(extractFirstUrl(emailAdapter.sent[0]!.text)));
    const validCookie = cookieHeaderFromSetCookies(verified.headers);
    const realAuthRes = await middleware(new NextRequest("http://localhost:3100/hub", {
      headers: { cookie: validCookie },
    }));
    expect(realAuthRes.status).toBe(200);
  });

  it("middleware lleva /login y /registro a /hub con sesión válida y conserva las cookies renovadas", async () => {
    const refreshedHeaders = new Headers({
      "set-cookie": "better-auth.session_token=nuevo-token; Path=/; SameSite=Lax",
    });
    setBetterAuthForTests({
      api: {
        getSession: vi.fn().mockResolvedValue({
          response: { user: { id: "u-1", email: "ana@agencia.es" }, session: { id: "s-1" } },
          headers: refreshedHeaders,
        }),
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);
    for (const url of ["http://localhost:3100/login", "http://localhost:3100/login?modo=registro", "http://localhost:3100/registro"]) {
      const res = await middleware(new NextRequest(url));
      expect(res.status).toBe(307);
      expect(res.headers.get("location")).toBe("http://localhost:3100/hub");
      expect(res.cookies.get("better-auth.session_token")?.value).toBe("nuevo-token");
      expect(res.cookies.get("better-auth.session_token")?.httpOnly).toBe(true);
    }
    // Las Server Actions del formulario de /login no se redirigen: el cliente decide a dónde ir.
    const actionRes = await middleware(new NextRequest("http://localhost:3100/login", { method: "POST", headers: { "next-action": "abc123" } }));
    expect(actionRes.status).toBe(200);
    expect(actionRes.headers.get("location")).toBeNull();

    // Sin sesión, /login muestra el formulario.
    setSessionResolverForTests(() => null);
    const anonRes = await middleware(new NextRequest("http://localhost:3100/login"));
    expect(anonRes.status).toBe(200);
    expect(anonRes.headers.get("location")).toBeNull();
  });

  it("acciones de auth con Better Auth real en D1 ocultan enumeración, envían verificación y magic link por EmailPort y crean espacio al primer inicio", async () => {
    d1 = createTestD1Database();
    const emailAdapter = createInMemoryEmailAdapterForTests();
    setD1DatabaseForTests(d1.binding);
    setEmailPortForTests(emailAdapter);

    // Validación Zod + usuario inexistente (mensaje genérico)
    expect(await signInWithPasswordAction({ email: "no-es-correo", password: "password123" })).toEqual({ ok: false, message: "Correo electrónico inválido" });
    expect(await signInWithPasswordAction({ email: "ana@agencia.es", password: "password123" })).toEqual({ ok: false, message: "No se pudo iniciar sesión" });

    // Registro envía correo de verificación; duplicado devuelve exactamente la misma respuesta sin enumeración.
    expect(await signUpWithPasswordAction({ email: "ana@agencia.es", password: "password123", workspaceName: "Agencia Ana" }))
      .toEqual({ ok: true, workspaceId: null, requiresEmailConfirmation: true });
    expect(emailAdapter.sent).toHaveLength(1);
    expect(await signUpWithPasswordAction({ email: "ana@agencia.es", password: "otra-password" }))
      .toEqual({ ok: true, workspaceId: null, requiresEmailConfirmation: true });

    // Antes de verificar el correo, iniciar sesión falla con el mismo mensaje genérico.
    expect(await signInWithPasswordAction({ email: "ana@agencia.es", password: "password123" }))
      .toEqual({ ok: false, message: "No se pudo iniciar sesión" });

    // Confirmar correo vía /api/auth/verify-email
    const verifyRes = await authGet(new Request(extractFirstUrl(emailAdapter.sent[0]!.text)));
    expect(verifyRes.status).toBe(302);
    const verifiedSession = await getVerifiedServerSession(new Headers({ cookie: cookieHeaderFromSetCookies(verifyRes.headers) }));
    const activeUserId = verifiedSession.claims.sub;

    // Contraseña incorrecta → mensaje genérico; contraseña correcta → entra y crea espacio personal en D1.
    expect(await signInWithPasswordAction({ email: "ana@agencia.es", password: "incorrecta" }))
      .toEqual({ ok: false, message: "No se pudo iniciar sesión" });
    const signedIn = await signInWithPasswordAction({ email: "ana@agencia.es", password: "password123" });
    expect(signedIn).toMatchObject({ ok: true, userId: activeUserId });
    const signedInWorkspaceId = signedIn.ok ? signedIn.workspaceId : "";
    const wsRow = d1.sqlite.prepare("SELECT name, kind FROM workspaces WHERE id = ?").get(signedInWorkspaceId) as { name: string; kind: string } | undefined;
    expect(wsRow).toEqual({ name: "Agencia Ana", kind: "personal" });

    // Magic link responde siempre con mensaje genérico y envía correo con enlace a /api/auth/magic-link/verify.
    emailAdapter.clear();
    expect(await signInWithMagicLinkAction({ email: "ana@agencia.es" })).toEqual({ ok: true, message: GENERIC_MAGIC_LINK_MESSAGE });
    expect(emailAdapter.sent).toHaveLength(1);
    expect(extractFirstUrl(emailAdapter.sent[0]!.text)).toContain("/api/auth/magic-link/verify?token=");

    // signOut real vía /api/auth/sign-out borra la sesión en D1, expira la cookie y caduca getVerifiedServerSession.
    const verifyCookie = cookieHeaderFromSetCookies(verifyRes.headers);
    const signOutRes = await authPost(new Request("http://127.0.0.1:3100/api/auth/sign-out", {
      method: "POST",
      headers: { cookie: verifyCookie, origin: "http://127.0.0.1:3100", "content-type": "application/json" },
      body: "{}",
    }));
    expect(signOutRes.status).toBe(200);
    expect(signOutRes.headers.get("cache-control")).toBe("no-store");
    expect(signOutRes.headers.get("set-cookie") ?? "").toContain("Max-Age=0");
    await expect(getVerifiedServerSession(new Headers({ cookie: verifyCookie }))).rejects.toBeInstanceOf(SessionExpiredError);

    // signOutAction limpia cookie de espacio activo.
    setActiveWorkspaceCookieForTests("ws-primer-inicio");
    expect(await signOutAction()).toEqual({ ok: true });
    expect(await resolveActiveWorkspaceCookie()).toBeNull();
  });

  it("renderiza /login con campos etiquetados y acciones de HeroUI, sin pestañas", () => {
    const signInHtml = renderToStaticMarkup(<LoginScreen initialMode="signin" />);
    expect(signInHtml).not.toContain('role="tablist"');
    expect(signInHtml).toMatch(/<label[^>]*>Correo electrónico/);
    expect(signInHtml).toMatch(/<label[^>]*>Contraseña/);
    expect(signInHtml).toMatch(/<button[^>]*type="submit"[^>]*>Entrar<\/button>/);
    expect(renderToStaticMarkup(<LoginScreen initialMode="signup" />)).toMatch(/<button[^>]*type="submit"[^>]*>Crear cuenta<\/button>/);
    expect(renderToStaticMarkup(<LoginScreen initialMode="magic" />)).toMatch(/<button[^>]*type="submit"[^>]*>Enviar enlace<\/button>/);
    expect(signInHtml).not.toContain("¿La olvidaste?");
    expect(signInHtml).toContain('role="img" aria-label="Hubly"');
    expect(signInHtml).toContain('class="hubly-hubi-face ');
    expect(signInHtml).not.toMatch(/viewBox="0 0 (?:380 220|1210 264)"/);
    expect(signInHtml).toContain("/marca/hubi-volumen-claro-laptop-512.webp");
    const m = manifest();
    expect(m.icons).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ src: "/marca/icon-192.png", sizes: "192x192" }),
        expect.objectContaining({ src: "/marca/icon-512.png", sizes: "512x512", purpose: "any" }),
        expect.objectContaining({ src: "/marca/icon-maskable-512.png", sizes: "512x512", purpose: "maskable" }),
      ]),
    );
    const repoRoot = resolve(process.cwd(), "../..");
    for (const rel of [
      "apps/web/src/app/icon.png", "apps/web/src/app/favicon.ico", "apps/web/src/app/apple-icon.png",
      "apps/web/public/marca/icon-192.png", "apps/web/public/marca/icon-512.png", "apps/web/public/marca/icon-maskable-512.png",
      "docs/marca/originales/secuencia-h.png", "docs/marca/originales/origen-claro.png", "docs/marca/originales/origen-oscuro-icono.png",
    ]) {
      expect(existsSync(resolve(repoRoot, rel)), `Falta ${rel}`).toBe(true);
    }
    for (const w256 of ["origen-claro", "origen-oscuro", "origen-claro-laptop", "origen-oscuro-laptop", "volumen-claro", "volumen-oscuro"]) {
      expect(statSync(resolve(repoRoot, `apps/web/public/marca/hubi-${w256}-256.webp`)).size).toBeLessThan(60 * 1024);
    }
    for (const w512 of ["volumen-claro-laptop", "volumen-oscuro-laptop"]) {
      expect(statSync(resolve(repoRoot, `apps/web/public/marca/hubi-${w512}-512.webp`)).size).toBeLessThan(150 * 1024);
    }
    expect(readFileSync(resolve(repoRoot, "docs/marca/README.md"), "utf8")).not.toContain("C:\\");
  });

  it("pasa por los cinco estados, muestra el error recibido y enfoca el h1 al cambiar", async () => {
    setBetterAuthForTests({
      api: {
        signInEmail: vi.fn().mockRejectedValue(new Error("Invalid credentials")),
        signInMagicLink: vi.fn().mockResolvedValue({ status: true }),
        signUpEmail: vi.fn().mockResolvedValue({
          headers: new Headers(),
          response: { user: { id: "u-nuevo" }, token: null },
        }),
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);
    vi.stubGlobal("window", { setInterval: vi.fn(), clearInterval: vi.fn() });
    try {
      const { render, focus } = loginHarness();
      let tree = render();
      const checkScreen = (title: string, focusCount: number) => {
        tree = render();
        expect(loginNode(tree, (node) => node.type === "h1")?.props.children).toBe(title);
        expect(focus).toHaveBeenCalledTimes(focusCount);
        return renderToStaticMarkup(tree);
      };
      const press = (label: string) => {
        const button = loginNode(tree, (node) => node.props.children === label && typeof node.props.onPress === "function");
        (button?.props.onPress as () => void)();
      };
      const fill = (name: string, value: string) => {
        const field = loginNode(tree, (node) => node.props.name === name && typeof node.props.onChange === "function");
        (field?.props.onChange as (value: string) => void)(value);
      };
      const submit = async () => {
        const form = loginNode(tree, (node) => node.type === "form");
        await (form?.props.onSubmit as (event: { preventDefault(): void }) => Promise<void>)({ preventDefault: vi.fn() });
      };

      checkScreen("Entra a tu espacio", 0);
      fill("email", "ana@agencia.es");
      fill("password", "password123");
      tree = render();
      await submit();
      expect(checkScreen("No se pudo iniciar sesión.", 1)).toMatch(/role="alert"[\s\S]*No se pudo iniciar sesión\.[\s\S]*Revisa el correo y la contraseña/);
      press("Crea tu cuenta");
      expect(checkScreen("Crea tu cuenta", 2)).toContain('value="Mi espacio"');
      await submit();
      expect(checkScreen("Revisa tu correo", 3)).toMatch(/role="status"[\s\S]*Te enviamos un correo a <strong>ana@agencia.es<\/strong> para confirmar la cuenta/);
      press("Usar otro correo");
      expect(checkScreen("Entra sin contraseña", 4)).toContain('value="ana@agencia.es"');
      press("← Entrar con contraseña");
      checkScreen("Entra a tu espacio", 5);
      const magic = loginNode(tree, (node) => node.props.fullWidth === true && node.props.variant === "secondary");
      (magic?.props.onPress as () => void)();
      checkScreen("Entra sin contraseña", 6);
      await submit();
      const sent = checkScreen("Revisa tu correo", 7);
      expect(sent).toContain("Si <strong>ana@agencia.es</strong> tiene cuenta en Hubly, te llegará un enlace para entrar.");
      expect(sent).toMatch(/<button[^>]*disabled[^>]*>Reenviar en 60 s<\/button>/);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
