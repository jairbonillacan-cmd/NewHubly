import { parseCookies, parseSetCookieHeader } from "better-auth/cookies";
import { afterEach, describe, expect, it, vi } from "vitest";

const { mockState } = vi.hoisted(() => ({
  mockState: {
    headers: new Headers(),
    cookies: [] as Array<{ name: string; value: string }>,
  },
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => mockState.headers,
  cookies: async () => ({
    getAll: () => mockState.cookies,
    get: (name: string) => mockState.cookies.find((c) => c.name === name),
    set: (name: string, value: string) => {
      const idx = mockState.cookies.findIndex((c) => c.name === name);
      if (idx >= 0) mockState.cookies[idx] = { name, value };
      else mockState.cookies.push({ name, value });
    },
  }),
}));

import { signUpWithPasswordAction } from "../src/actions/auth";
import { GET as authGet } from "../src/app/api/auth/[...all]/route";
import {
  cookieHeaderFromSetCookies,
  createInMemoryEmailAdapterForTests,
  getVerifiedServerSession,
  resolveServerRequestHeaders,
  setBetterAuthForTests,
  setCloudflareEnvForTests,
  setD1DatabaseForTests,
  setEmailPortForTests,
  setSessionResolverForTests,
} from "../src/server/composition";
import { createTestD1Database, type TestD1Handle } from "./helpers/test-d1";

function extractFirstUrl(text: string): string {
  const match = /https?:\/\/[^\s"'<>]+/.exec(text);
  if (!match?.[0]) throw new Error(`No se encontró URL en el correo:\n${text}`);
  return match[0];
}

describe("Codificación y sanitización de cabeceras Cookie en auth.ts (issue 327)", () => {
  let d1: TestD1Handle | null = null;

  afterEach(() => {
    mockState.headers = new Headers();
    mockState.cookies = [];
    setBetterAuthForTests(null);
    setSessionResolverForTests(null);
    setEmailPortForTests(null);
    setCloudflareEnvForTests(null);
    setD1DatabaseForTests(null);
    d1?.close();
    d1 = null;
  });

  it("codifica valores con encodeURIComponent en cookieHeaderFromSetCookies y bloquea inyección de cookies con '; fake=1'", () => {
    const hdrs = new Headers();
    hdrs.append("set-cookie", "nota=valor%3B%20fake%3D1; Path=/; HttpOnly");
    hdrs.append("set-cookie", "signed=tok.abc%2Bdef%2Fghi%3D; Path=/; HttpOnly");

    const serialized = cookieHeaderFromSetCookies(hdrs);
    expect(serialized).not.toContain("; fake=1");
    expect(serialized).toContain("nota=valor%3B%20fake%3D1");
    expect(serialized).toContain("signed=tok.abc%2Bdef%2Fghi%3D");

    const parsed = parseCookies(serialized);
    expect(parsed.get("nota")).toBe("valor; fake=1");
    expect(parsed.get("signed")).toBe("tok.abc+def/ghi=");
    expect(parsed.has("fake")).toBe(false);
  });

  it("resolveServerRequestHeaders valida una sesión real de Better Auth (firma base64 con '.', '+', '/', '=') y neutraliza inyección '; fake=1'", async () => {
    d1 = createTestD1Database();
    const emailAdapter = createInMemoryEmailAdapterForTests();
    setD1DatabaseForTests(d1.binding);
    setEmailPortForTests(emailAdapter);

    await signUpWithPasswordAction({ email: "cookies-seguras@hubly.mx", password: "password123" });
    const verifyRes = await authGet(new Request(extractFirstUrl(emailAdapter.sent[0]!.text)));
    expect(verifyRes.status).toBe(302);

    // Extrae el valor decodificado tal como Next.js `cookies().getAll()` lo entrega al servidor.
    const setCookieRaw = verifyRes.headers.get("set-cookie") ?? "";
    const parsedSetCookies = parseSetCookieHeader(setCookieRaw);
    const sessionCookieName = Array.from(parsedSetCookies.keys()).find((k) => k.endsWith("better-auth.session_token"))!;
    const decodedSessionToken = parsedSetCookies.get(sessionCookieName)!.value;
    expect(decodedSessionToken).toContain(".");

    // Simula un valor malicioso con `; fake=1` y CRLF decodificados en cookies() + un nombre de cookie inválido.
    mockState.headers = new Headers({ cookie: "prev=hola%3B%20inyectado%3D1" });
    mockState.cookies = [
      { name: sessionCookieName, value: decodedSessionToken },
      { name: "preferencia", value: "claro; fake=1\r\nX-Evil: 1" },
      { name: "nombre;invalido", value: "x" },
    ];

    const resolvedHeaders = await resolveServerRequestHeaders();
    const cookieHeader = resolvedHeaders.get("cookie") ?? "";
    expect(cookieHeader).not.toContain("; fake=1");
    expect(cookieHeader).not.toContain("inyectado=1");
    expect(cookieHeader).not.toContain("\r");
    expect(cookieHeader).not.toContain("\n");
    expect(cookieHeader).not.toContain("nombre;invalido");

    const parsedBack = parseCookies(cookieHeader);
    expect(parsedBack.has("fake")).toBe(false);
    expect(parsedBack.has("inyectado")).toBe(false);
    expect(parsedBack.get("prev")).toBe("hola; inyectado=1");
    expect(parsedBack.get("preferencia")).toBe("claro; fake=1\r\nX-Evil: 1");
    expect(parsedBack.get(sessionCookieName)).toBe(decodedSessionToken);

    // La sesión real sigue pasando al 100 % a través de getVerifiedServerSession() usando resolveServerRequestHeaders().
    const verifiedSession = await getVerifiedServerSession();
    expect(verifiedSession.email).toBe("cookies-seguras@hubly.mx");
    expect(verifiedSession.claims.role).toBe("authenticated");
  });
});
