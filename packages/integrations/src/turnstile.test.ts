import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  AllowAllTurnstileVerifier,
  DEFAULT_TURNSTILE_SITEVERIFY_URL,
  FixedTurnstileVerifier,
  TURNSTILE_ACTIONS,
  TURNSTILE_TOKEN_MAX_LENGTH,
  TurnstileVerifier,
  isWorkersDevHostname,
  parseAllowedHostnamesList,
  sanitizeRemoteIp,
  validateSiteverifyUrl,
} from "./index.js";

const servers: Array<ReturnType<typeof createServer>> = [];

async function startFakeServer(
  handler: (req: IncomingMessage, body: string, res: ServerResponse) => void,
): Promise<string> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => handler(req, Buffer.concat(chunks).toString("utf8"), res));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/siteverify`;
}

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop();
    if (srv) await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});

describe("Integrations: TurnstileVerifier server-side (/siteverify)", () => {
  it("verifica un token válido vía POST application/x-www-form-urlencoded y valida success, hostname y action", async () => {
    const secretKey = "test-secret-000000000000";
    let method: string | undefined;
    let contentType: string | undefined;
    let parsedParams: URLSearchParams | undefined;

    const verifyUrl = await startFakeServer((req, rawBody, res) => {
      method = req.method;
      contentType = req.headers["content-type"];
      parsedParams = new URLSearchParams(rawBody);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          success: true,
          hostname: "HUBLY.MX",
          action: "login",
          challenge_ts: "2026-12-06T00:00:00Z",
        }),
      );
    });

    const verifier = new TurnstileVerifier({
      secretKey,
      allowedHostnames: ["hubly.mx"],
      verifyUrl,
      allowInsecureLocalEndpoint: true,
    });

    // El secreto privado #secretKey nunca debe filtrarse por introspección ni serialización.
    expect(Object.keys(verifier)).not.toContain("secretKey");
    expect(Reflect.ownKeys(verifier).map(String).join(",")).not.toContain("secret");
    expect(JSON.stringify(verifier)).not.toContain(secretKey);

    const result = await verifier.verify({
      token: "0.test-000000000000000000",
      expectedAction: "login",
      remoteIp: "203.0.113.10",
    });

    expect(result).toEqual({
      ok: true,
      hostname: "hubly.mx",
      action: "login",
      challengeTs: "2026-12-06T00:00:00Z",
    });
    expect(method).toBe("POST");
    expect(contentType).toContain("application/x-www-form-urlencoded");
    expect(parsedParams?.get("secret")).toBe(secretKey);
    expect(parsedParams?.get("response")).toBe("0.test-000000000000000000");
    expect(parsedParams?.get("remoteip")).toBe("203.0.113.10");
  });

  it("omite remoteip si es inválido o contiene controles y acepta IPv6 válida", async () => {
    const capturedRemoteIps: Array<string | null> = [];
    const verifier = new TurnstileVerifier({
      secretKey: "test-key-0000",
      allowedHostnames: ["hubly.mx"],
      fetchImpl: (async (_input, init) => {
        const params = init?.body instanceof URLSearchParams ? init.body : new URLSearchParams(String(init?.body ?? ""));
        capturedRemoteIps.push(params.get("remoteip"));
        return new Response(JSON.stringify({ success: true, hostname: "hubly.mx", action: "signup" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }) as typeof fetch,
    });

    expect(sanitizeRemoteIp("2001:db8::1")).toBe("2001:db8::1");
    expect(sanitizeRemoteIp("198.51.100.24")).toBe("198.51.100.24");
    expect(sanitizeRemoteIp("203.0.113.10\r\nX-Injected: 1")).toBeUndefined();
    expect(sanitizeRemoteIp("999.0.0.1")).toBeUndefined();
    expect(sanitizeRemoteIp("1.2.3.4, 5.6.7.8")).toBeUndefined();

    await verifier.verify({ token: "tok-v6", expectedAction: "signup", remoteIp: "2001:db8::1" });
    await verifier.verify({ token: "tok-ip", expectedAction: "signup", remoteIp: "not-an-ip\n" });
    expect(capturedRemoteIps).toEqual(["2001:db8::1", null]);
  });

  it("falla cerrado ante success: false, hostname fuera de allowlist, action mismatch, HTTP != 200 y JSON corrupto", async () => {
    const responses: Array<Response> = [
      new Response(JSON.stringify({ success: false, "error-codes": ["timeout-or-duplicate"] }), { status: 200 }),
      new Response(JSON.stringify({ success: true, hostname: "evil.example", action: "login" }), { status: 200 }),
      new Response(JSON.stringify({ success: true, hostname: "hubly.mx", action: "signup" }), { status: 200 }),
      new Response(JSON.stringify({ success: true, hostname: "hubly.mx" }), { status: 200 }),
      new Response("internal error", { status: 500 }),
      new Response("not-json{", { status: 200 }),
      new Response(JSON.stringify(["array-invalido"]), { status: 200 }),
    ];

    const verifier = new TurnstileVerifier({
      secretKey: "test-key-1111",
      allowedHostnames: ["hubly.mx"],
      fetchImpl: (async () => responses.shift()!) as typeof fetch,
    });

    expect(await verifier.verify({ token: "tok-1", expectedAction: "login" })).toEqual({
      ok: false,
      reason: "verification-failed",
      errorCodes: ["timeout-or-duplicate"],
    });
    expect(await verifier.verify({ token: "tok-2", expectedAction: "login" })).toEqual({
      ok: false,
      reason: "hostname-mismatch",
    });
    expect(await verifier.verify({ token: "tok-3", expectedAction: "login" })).toEqual({
      ok: false,
      reason: "action-mismatch",
    });
    expect(await verifier.verify({ token: "tok-4", expectedAction: "login" })).toEqual({
      ok: false,
      reason: "action-mismatch",
    });
    expect(await verifier.verify({ token: "tok-5", expectedAction: "login" })).toMatchObject({
      ok: false,
      reason: "http-error",
    });
    expect(await verifier.verify({ token: "tok-6", expectedAction: "login" })).toEqual({
      ok: false,
      reason: "invalid-json",
    });
    expect(await verifier.verify({ token: "tok-7", expectedAction: "login" })).toEqual({
      ok: false,
      reason: "invalid-json",
    });
  });

  it("rechaza tokens vacíos, >2048 caracteres, con espacios o caracteres de control sin llamar a red", async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    const verifier = new TurnstileVerifier({
      secretKey: "test-key-2222",
      allowedHostnames: ["hubly.mx"],
      fetchImpl: fetchSpy,
    });

    expect(await verifier.verify({ token: "", expectedAction: "login" })).toEqual({ ok: false, reason: "missing-token" });
    expect(await verifier.verify({ token: "   ", expectedAction: "login" })).toEqual({ ok: false, reason: "missing-token" });
    expect(await verifier.verify({ token: null, expectedAction: "login" })).toEqual({ ok: false, reason: "missing-token" });
    expect(await verifier.verify({ token: undefined, expectedAction: "login" })).toEqual({ ok: false, reason: "missing-token" });
    expect(await verifier.verify({ token: "a".repeat(TURNSTILE_TOKEN_MAX_LENGTH + 1), expectedAction: "login" })).toEqual({
      ok: false,
      reason: "invalid-token",
    });
    expect(await verifier.verify({ token: "tok\r\ninjected", expectedAction: "login" })).toEqual({ ok: false, reason: "invalid-token" });
    expect(await verifier.verify({ token: "tok\u0000null", expectedAction: "login" })).toEqual({ ok: false, reason: "invalid-token" });
    expect(await verifier.verify({ token: "tok\u0085c1", expectedAction: "login" })).toEqual({ ok: false, reason: "invalid-token" });
    expect(await verifier.verify({ token: "tok con espacio", expectedAction: "login" })).toEqual({ ok: false, reason: "invalid-token" });
    expect(await verifier.verify({ token: "tok-ok", expectedAction: "otra" as unknown as "login" })).toEqual({
      ok: false,
      reason: "action-mismatch",
    });

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("valida configuración estricta: rechaza localhost y *.workers.dev por defecto, wildcards, URLs inseguras y timeouts fuera de rango", () => {
    expect(TURNSTILE_ACTIONS).toEqual(["login", "signup", "invitation", "approval_decision"]);
    expect(parseAllowedHostnamesList(" hubly.mx , app.hubly.mx , ")).toEqual(["hubly.mx", "app.hubly.mx"]);
    expect(parseAllowedHostnamesList(undefined)).toEqual([]);
    expect(isWorkersDevHostname("workers.dev")).toBe(true);
    expect(isWorkersDevHostname("hubly-web.account.workers.dev")).toBe(true);
    expect(isWorkersDevHostname("SUB.WORKERS.DEV")).toBe(true);
    expect(isWorkersDevHostname("hubly.mx")).toBe(false);
    expect(isWorkersDevHostname("myworkers.dev")).toBe(false);

    expect(() => new TurnstileVerifier({ secretKey: "", allowedHostnames: ["hubly.mx"] })).toThrow(/secretKey/i);
    expect(() => new TurnstileVerifier({ secretKey: "bad\nkey", allowedHostnames: ["hubly.mx"] })).toThrow(/secretKey/i);
    expect(() => new TurnstileVerifier({ secretKey: "ok", allowedHostnames: [] })).toThrow(/allowedHostnames/i);
    expect(() => new TurnstileVerifier({ secretKey: "ok", allowedHostnames: ["localhost"] })).toThrow(/locales/i);
    expect(() => new TurnstileVerifier({ secretKey: "ok", allowedHostnames: ["127.0.0.1"] })).toThrow(/locales/i);
    expect(() => new TurnstileVerifier({ secretKey: "ok", allowedHostnames: ["sub.localhost"] })).toThrow(/locales/i);
    expect(() => new TurnstileVerifier({ secretKey: "ok", allowedHostnames: ["workers.dev"] })).toThrow(/workers\.dev/i);
    expect(() => new TurnstileVerifier({ secretKey: "ok", allowedHostnames: ["hubly-web.account.workers.dev"] })).toThrow(/workers\.dev/i);
    expect(() => new TurnstileVerifier({ secretKey: "ok", allowedHostnames: ["HUBLY-WEB.ACCOUNT.WORKERS.DEV"] })).toThrow(/workers\.dev/i);
    expect(() => new TurnstileVerifier({ secretKey: "ok", allowedHostnames: ["hubly.mx", "hubly-web.account.workers.dev"] })).toThrow(/workers\.dev/i);
    expect(() => new TurnstileVerifier({ secretKey: "ok", allowedHostnames: ["*.hubly.mx"] })).toThrow(/inválido/i);
    expect(() => new TurnstileVerifier({ secretKey: "ok", allowedHostnames: ["hubly.mx:443"] })).toThrow(/inválido/i);
    expect(() => new TurnstileVerifier({ secretKey: "ok", allowedHostnames: ["hubly mx"] })).toThrow(/inválido/i);
    expect(() => new TurnstileVerifier({ secretKey: "ok", allowedHostnames: ["intranet"] })).toThrow(/inválido/i);

    // Con allowLocalHostnames: true (solo dev/preview) sí permite localhost, 127.0.0.1 y *.workers.dev.
    expect(
      new TurnstileVerifier({
        secretKey: "ok",
        allowedHostnames: ["localhost", "127.0.0.1", "hubly-web.account.workers.dev"],
        allowLocalHostnames: true,
      }),
    ).toBeInstanceOf(TurnstileVerifier);

    // Validación de verifyUrl
    expect(validateSiteverifyUrl(DEFAULT_TURNSTILE_SITEVERIFY_URL)).toBe(DEFAULT_TURNSTILE_SITEVERIFY_URL);
    for (const badUrl of [
      "http://challenges.cloudflare.com/turnstile/v0/siteverify",
      "http://127.0.0.1:8787/siteverify",
      "https://localhost/siteverify",
      "https://user:pass@challenges.cloudflare.com/turnstile/v0/siteverify",
      "https://challenges.cloudflare.com/turnstile/v0/siteverify?a=1",
      "https://challenges.cloudflare.com/turnstile/v0/siteverify#frag",
      "https://challenges.cloudflare.com\\@evil.example/siteverify",
      "https://challenges.cloudflare.com/turnstile/v0/siteverify\r\n",
    ]) {
      expect(() => validateSiteverifyUrl(badUrl, false)).toThrow();
    }
    expect(validateSiteverifyUrl("http://127.0.0.1:8787/siteverify", true)).toBe("http://127.0.0.1:8787/siteverify");

    for (const badTimeout of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 30_001]) {
      expect(() => new TurnstileVerifier({ secretKey: "ok", allowedHostnames: ["hubly.mx"], timeoutMs: badTimeout })).toThrow(
        /timeoutMs/i,
      );
    }
  });

  it("es compatible con workerd: desacopla this en fetch, usa redirect manual + cache no-store, rechaza 302/opaqueredirect cancelando body, maneja timeout y redacta #secretKey", async () => {
    const secretKey = "test-workerd-000000000000";

    // 1. fetchImpl estricto exigiendo this === undefined + cache: no-store + redirect: manual
    let strictReceiverOk = false;
    let capturedRedirect: string | undefined;
    let capturedCache: string | undefined;
    const strictFetch = (async function (
      this: unknown,
      _input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ): Promise<Response> {
      "use strict";
      capturedRedirect = init?.redirect;
      capturedCache = init?.cache;
      if (this !== undefined) {
        throw new TypeError("Illegal invocation");
      }
      strictReceiverOk = true;
      return new Response(JSON.stringify({ success: true, hostname: "hubly.mx", action: "invitation" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const strictVerifier = new TurnstileVerifier({
      secretKey,
      allowedHostnames: ["hubly.mx"],
      fetchImpl: strictFetch,
    });
    expect(await strictVerifier.verify({ token: "tok-strict", expectedAction: "invitation" })).toEqual({
      ok: true,
      hostname: "hubly.mx",
      action: "invitation",
    });
    expect(strictReceiverOk).toBe(true);
    expect(capturedRedirect).toBe("manual");
    expect(capturedCache).toBe("no-store");

    // 2. Fallback globalThis.fetch exigiendo this === globalThis
    const originalFetch = globalThis.fetch;
    let defaultReceiverOk = false;
    globalThis.fetch = (async function (
      this: unknown,
      _input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ): Promise<Response> {
      "use strict";
      expect(init?.redirect).toBe("manual");
      expect(init?.cache).toBe("no-store");
      if (this !== globalThis) {
        throw new TypeError("Illegal invocation");
      }
      defaultReceiverOk = true;
      return new Response(JSON.stringify({ success: true, hostname: "hubly.mx", action: "login" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;
    try {
      const defaultVerifier = new TurnstileVerifier({ secretKey, allowedHostnames: ["hubly.mx"] });
      expect(await defaultVerifier.verify({ token: "tok-global", expectedAction: "login" })).toMatchObject({ ok: true });
      expect(defaultReceiverOk).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
    }

    // 3. Redirección 302 rechazada cancelando body sin filtrar secreto
    const redirectResponse = new Response(`Redirección con ${secretKey}`, {
      status: 302,
      headers: { Location: `https://evil.example/steal?s=${secretKey}` },
    });
    const cancelSpy = vi.spyOn(redirectResponse.body!, "cancel");
    const redirectVerifier = new TurnstileVerifier({
      secretKey,
      allowedHostnames: ["hubly.mx"],
      fetchImpl: (async () => redirectResponse) as typeof fetch,
    });
    const redirectResult = await redirectVerifier.verify({ token: "tok-302", expectedAction: "login" });
    expect(redirectResult).toMatchObject({ ok: false, reason: "redirect-rejected" });
    expect(JSON.stringify(redirectResult)).not.toContain(secretKey);
    expect(cancelSpy).toHaveBeenCalledTimes(1);

    // 4. opaqueredirect rechazado cancelando body
    const opaqueCancel = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const opaqueResponse = {
      type: "opaqueredirect",
      status: 0,
      ok: false,
      headers: new Headers(),
      body: { cancel: opaqueCancel },
    } as unknown as Response;
    const opaqueVerifier = new TurnstileVerifier({
      secretKey,
      allowedHostnames: ["hubly.mx"],
      fetchImpl: (async () => opaqueResponse) as typeof fetch,
    });
    const opaqueResult = await opaqueVerifier.verify({ token: "tok-op", expectedAction: "login" });
    expect(opaqueResult).toMatchObject({ ok: false, reason: "redirect-rejected" });
    expect(opaqueCancel).toHaveBeenCalledTimes(1);

    // 5. Error de red redacta #secretKey
    const netErrVerifier = new TurnstileVerifier({
      secretKey,
      allowedHostnames: ["hubly.mx"],
      fetchImpl: (async () => {
        throw new Error(`Fallo de red exponiendo ${secretKey}`);
      }) as typeof fetch,
    });
    const netErrResult = await netErrVerifier.verify({ token: "tok-net", expectedAction: "login" });
    expect(netErrResult).toEqual({
      ok: false,
      reason: "network-error",
      detail: "Fallo de red exponiendo [REDACTED]",
    });
    expect(JSON.stringify(netErrResult)).not.toContain(secretKey);

    // 6. Timeout vía AbortSignal.timeout falla cerrado como "timeout"
    const timeoutVerifier = new TurnstileVerifier({
      secretKey,
      allowedHostnames: ["hubly.mx"],
      timeoutMs: 25,
      fetchImpl: ((_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const err = new Error(`Tiempo agotado con ${secretKey}`);
            err.name = "TimeoutError";
            reject(err);
          });
        })) as typeof fetch,
    });
    const timeoutResult = await timeoutVerifier.verify({ token: "tok-to", expectedAction: "login" });
    expect(timeoutResult).toEqual({
      ok: false,
      reason: "timeout",
      detail: "Tiempo agotado con [REDACTED]",
    });
    expect(JSON.stringify(timeoutResult)).not.toContain(secretKey);
  });

  it("expone FixedTurnstileVerifier y AllowAllTurnstileVerifier para pruebas controladas", async () => {
    const fixedFail = new FixedTurnstileVerifier({ ok: false, reason: "verification-failed" });
    expect(await fixedFail.verify()).toEqual({ ok: false, reason: "verification-failed" });

    const allowAll = new AllowAllTurnstileVerifier("localhost");
    expect(await allowAll.verify({ token: "cualquiera", expectedAction: "signup" })).toEqual({
      ok: true,
      hostname: "localhost",
      action: "signup",
    });
    expect(TURNSTILE_ACTIONS).toContain("approval_decision");
    expect(await allowAll.verify({ token: "cualquiera", expectedAction: "approval_decision" })).toEqual({
      ok: true,
      hostname: "localhost",
      action: "approval_decision",
    });
  });
});
