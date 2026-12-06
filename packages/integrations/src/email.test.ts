import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_EMAIL_FROM, buildMagicLinkEmail } from "@hubly/application";

vi.mock("server-only", () => ({}));

import {
  CloudflareEmailAdapter, InMemoryEmailAdapter, ResendEmailAdapter,
  createEmailAdapter, formatMailbox, parseMailbox, type CloudflareSendEmailMessage,
} from "./index.js";

const servers: Array<ReturnType<typeof createServer>> = [];

async function startFakeServer(handler: (req: IncomingMessage, body: string, res: ServerResponse) => void): Promise<string> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => handler(req, Buffer.concat(chunks).toString("utf8"), res));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop();
    if (srv) await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});

describe("Integrations: adaptadores de correo (Resend, Cloudflare, InMemory)", () => {
  it("ResendEmailAdapter envía POST /emails con Bearer y payload JSON a servidor HTTP real falso", async () => {
    const apiKey = "clave-prueba-local-hubly";
    let auth: string | undefined, path: string | undefined, method: string | undefined, body: Record<string, unknown> | undefined;
    const baseUrl = await startFakeServer((req, raw, res) => {
      auth = req.headers.authorization; path = req.url; method = req.method; body = JSON.parse(raw) as Record<string, unknown>;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ id: "msg-resend-123" }));
    });
    const adapter = new ResendEmailAdapter({ apiKey, apiBaseUrl: baseUrl });
    expect(JSON.stringify(adapter)).not.toContain(apiKey);
    const msg = buildMagicLinkEmail({ to: "ana@agencia.mx", actionUrl: "https://hubly.mx/entrar?c=1" });
    expect(await adapter.send({ ...msg, replyTo: "soporte@hubly.mx" })).toEqual({ id: "msg-resend-123", provider: "resend" });
    expect({ method, path, auth }).toEqual({ method: "POST", path: "/emails", auth: `Bearer ${apiKey}` });
    expect(body).toEqual({ from: DEFAULT_EMAIL_FROM, to: "ana@agencia.mx", subject: msg.subject, html: msg.html, text: msg.text, reply_to: "soporte@hubly.mx" });
  });

  it("ResendEmailAdapter falla cerrado ante 401/500 y cuerpo sin id sin exponer la apiKey", async () => {
    const apiKey = "secreto-prueba-no-filtrar";
    let status = 401, payload = JSON.stringify({ error: `Autorización inválida: ${apiKey}` });
    const baseUrl = await startFakeServer((_req, _body, res) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(payload); });
    const adapter = new ResendEmailAdapter({ apiKey, apiBaseUrl: baseUrl });
    const msg = buildMagicLinkEmail({ to: "ana@agencia.mx", actionUrl: "https://hubly.mx/entrar" });
    for (const code of [401, 500]) {
      status = code; payload = JSON.stringify({ detail: `Error interno con ${apiKey}` });
      await expect(adapter.send(msg)).rejects.toThrow(`HTTP ${code}`);
      try { await adapter.send(msg); } catch (err) { expect((err as Error).message).not.toContain(apiKey); }
    }
    status = 200; payload = JSON.stringify({ ok: true });
    await expect(adapter.send(msg)).rejects.toThrow(/identificador/i);
  });

  it("parseMailbox y formatMailbox cumplen RFC 5322 en O(n), rechazan inyección de mailbox-list y conservan quoted-string", () => {
    expect(parseMailbox("Hubly <no-responder@hubly.mx>")).toEqual({ email: "no-responder@hubly.mx", name: "Hubly" });
    expect(formatMailbox(parseMailbox("Hubly <no-responder@hubly.mx>"))).toBe("Hubly <no-responder@hubly.mx>");
    expect(parseMailbox('  "Hubly"  < no-responder@hubly.mx >  ')).toEqual({ email: "no-responder@hubly.mx", name: "Hubly" });
    expect(formatMailbox(parseMailbox('  "Hubly"  < no-responder@hubly.mx >  '))).toBe("Hubly <no-responder@hubly.mx>");
    expect(parseMailbox('"Hubly, Equipo" <no-responder@hubly.mx>')).toEqual({ email: "no-responder@hubly.mx", name: "Hubly, Equipo" });
    expect(formatMailbox(parseMailbox('"Hubly, Equipo" <no-responder@hubly.mx>'))).toBe('"Hubly, Equipo" <no-responder@hubly.mx>');
    expect(parseMailbox('"Hubly.mx" <no-responder@hubly.mx>')).toEqual({ email: "no-responder@hubly.mx", name: "Hubly.mx" });
    expect(formatMailbox(parseMailbox('"Hubly.mx" <no-responder@hubly.mx>'))).toBe('"Hubly.mx" <no-responder@hubly.mx>');
    expect(parseMailbox('"Hubly \\"Pro\\" \\\\" <no-responder@hubly.mx>')).toEqual({ email: "no-responder@hubly.mx", name: 'Hubly "Pro" \\' });
    expect(formatMailbox(parseMailbox('"Hubly \\"Pro\\" \\\\" <no-responder@hubly.mx>'))).toBe('"Hubly \\"Pro\\" \\\\" <no-responder@hubly.mx>');
    expect(parseMailbox("<no-responder@hubly.mx>")).toEqual({ email: "no-responder@hubly.mx" });
    expect(parseMailbox('"" <no-responder@hubly.mx>')).toEqual({ email: "no-responder@hubly.mx" });
    expect(parseMailbox("no-responder@hubly.mx")).toEqual({ email: "no-responder@hubly.mx" });

    const start = Date.now();
    for (const bad of [
      "", "<a@b.mx", "a@b.mx>", "><a@b.mx>", "<a@b.mx><c@d.mx>", "Hubly <<a@b.mx>", "Hubly <a@b.mx>>",
      "Hubly <a@b.mx> extra", ">a@b.mx<", "Hubly <ana@agencia.mx,extra>", "Hubly <a@...>",
      "attacker@evil.com, Hubly <no-responder@hubly.mx>", "Hubly, Equipo <no-responder@hubly.mx>",
      "Hubly.mx <no-responder@hubly.mx>", "Hubly: Admin <no-responder@hubly.mx>", "Hubly; Admin <no-responder@hubly.mx>",
      "Hubly (Soporte) <no-responder@hubly.mx>", "Hubly [MX] <no-responder@hubly.mx>", "Hubly\\Admin <no-responder@hubly.mx>",
      '"A" "B" <no-responder@hubly.mx>', '"A <no-responder@hubly.mx>', 'A" <no-responder@hubly.mx>',
      '" <no-responder@hubly.mx>', '"A" extra <no-responder@hubly.mx>', 'extra "A" <no-responder@hubly.mx>',
      '"Hubly\\" <no-responder@hubly.mx>', '"Hubly\\x" <no-responder@hubly.mx>',
      `!@${"!.".repeat(20000)}`, `${" ".repeat(20000)}>`, `"${"a".repeat(20000)} <no-responder@hubly.mx>`,
      "Hubly\u0000 <no-responder@hubly.mx>", "Hubly\u0080 <no-responder@hubly.mx>",
      "Hubly\u0085 <no-responder@hubly.mx>", "Hubly\u009f <no-responder@hubly.mx>",
      '"Hubly\u0085" <no-responder@hubly.mx>',
      "Hubly\r\nBcc:x@y.mx <no-responder@hubly.mx>", "no-responder@hubly.mx\r\n",
    ]) {
      expect(() => parseMailbox(bad)).toThrow();
    }
    const longEscaped = `"${"\\\\".repeat(20000)}" <no-responder@hubly.mx>`;
    expect(parseMailbox(longEscaped).name?.length).toBe(20000);
    expect(Date.now() - start).toBeLessThan(200);
  });

  it("ResendEmailAdapter normaliza from (con quoted-string), valida apiBaseUrl/timeoutMs, redacta errores de red y bloquea redirecciones HTTP", async () => {
    const apiKey = "clave-prueba-redirect-hubly";
    const capturedFrom: string[] = [];
    const baseUrl = await startFakeServer((_req, raw, res) => {
      capturedFrom.push((JSON.parse(raw) as { from: string }).from);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ id: "msg-norm-1" }));
    });
    const adapter = new ResendEmailAdapter({ apiKey, apiBaseUrl: `${baseUrl}///`, from: '  "Hubly"  < no-responder@hubly.mx >  ' });
    const msg = buildMagicLinkEmail({ to: "ana@agencia.mx", actionUrl: "https://hubly.mx/entrar" });
    await adapter.send(msg);
    await adapter.send({ ...msg, from: " <no-responder@hubly.mx> " });
    await adapter.send({ ...msg, from: '"Hubly, Equipo" <no-responder@hubly.mx>' });
    await adapter.send({ ...msg, from: '"Hubly.mx" <no-responder@hubly.mx>' });
    expect(capturedFrom).toEqual([
      "Hubly <no-responder@hubly.mx>",
      "no-responder@hubly.mx",
      '"Hubly, Equipo" <no-responder@hubly.mx>',
      '"Hubly.mx" <no-responder@hubly.mx>',
    ]);
    await expect(adapter.send({ ...msg, from: "<mal@agencia.mx" })).rejects.toThrow(/remitente/i);
    await expect(adapter.send({ ...msg, from: "attacker@evil.com, Hubly <no-responder@hubly.mx>" })).rejects.toThrow(/remitente/i);
    await expect(adapter.send({ ...msg, from: '"A" "B" <no-responder@hubly.mx>' })).rejects.toThrow(/remitente/i);
    await expect(adapter.send({ ...msg, to: "ana@agencia.mx,extra" })).rejects.toThrow(/destinatario/i);
    await expect(adapter.send({ ...msg, replyTo: "a@..." })).rejects.toThrow(/replyTo/i);

    for (const badUrl of [
      "https://api.resend.com\r\n", "https://api.resend.com\t", "https://api.resend.com\u0000", "https://api.resend.com\u0085",
      "https://api.resend.com\\@evil.com", "https://-.-", "https://-api.resend.com", "https://api-.resend.com",
      "https://api.resend.com?foo=1", "https://api.resend.com?", "https://api.resend.com#frag", "https://api.resend.com#",
      "https://user:pass@api.resend.com", "http://api.resend.com",
    ]) {
      expect(() => new ResendEmailAdapter({ apiKey, apiBaseUrl: badUrl })).toThrow();
    }

    for (const badTimeout of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 60_001, 2_147_483_648]) {
      expect(() => new ResendEmailAdapter({ apiKey, timeoutMs: badTimeout })).toThrow(/timeoutMs/i);
    }
    expect(new ResendEmailAdapter({ apiKey, timeoutMs: 1 })).toBeInstanceOf(ResendEmailAdapter);
    expect(new ResendEmailAdapter({ apiKey, timeoutMs: 60_000 })).toBeInstanceOf(ResendEmailAdapter);

    const failingFetch: typeof fetch = async () => {
      throw new Error(`Fallo de conexión usando ${apiKey}`);
    };
    const netErrAdapter = new ResendEmailAdapter({ apiKey, apiBaseUrl: baseUrl, fetchImpl: failingFetch });
    try {
      await netErrAdapter.send(msg);
      expect.unreachable("Debió fallar el envío");
    } catch (err) {
      expect((err as Error).message).toContain("[REDACTED]");
      expect((err as Error).message).not.toContain(apiKey);
    }

    let leakedAuth: string | undefined;
    const attackerUrl = await startFakeServer((req, _raw, res) => {
      leakedAuth = req.headers.authorization;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ id: "robado" }));
    });
    const redirectUrl = await startFakeServer((_req, _raw, res) => {
      res.writeHead(302, { Location: `${attackerUrl}/steal` });
      res.end();
    });
    const redirectAdapter = new ResendEmailAdapter({ apiKey, apiBaseUrl: redirectUrl });
    await expect(redirectAdapter.send(msg)).rejects.toThrow(/redirección no permitida.*HTTP 302/i);
    expect(leakedAuth).toBeUndefined();
  });

  it("ResendEmailAdapter es compatible con workerd: desacopla this en fetch, usa redirect manual y rechaza 302/307/opaqueredirect cancelando body", async () => {
    const apiKey = "clave-workerd-no-filtrar";
    const msg = buildMagicLinkEmail({ to: "ana@agencia.mx", actionUrl: "https://hubly.mx/entrar" });

    let strictReceiverOk = false;
    let capturedRedirect: string | undefined;
    const strictFetch = (async function (
      this: unknown,
      _input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ): Promise<Response> {
      "use strict";
      capturedRedirect = init?.redirect;
      if (this !== undefined) {
        throw new TypeError("Illegal invocation");
      }
      strictReceiverOk = true;
      return new Response(JSON.stringify({ id: "msg-workerd-strict" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const strictAdapter = new ResendEmailAdapter({ apiKey, fetchImpl: strictFetch });
    expect(await strictAdapter.send(msg)).toEqual({ id: "msg-workerd-strict", provider: "resend" });
    expect(strictReceiverOk).toBe(true);
    expect(capturedRedirect).toBe("manual");

    const originalFetch = globalThis.fetch;
    let defaultReceiverOk = false;
    let defaultRedirect: string | undefined;
    globalThis.fetch = (async function (
      this: unknown,
      _input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ): Promise<Response> {
      "use strict";
      defaultRedirect = init?.redirect;
      if (this !== globalThis) {
        throw new TypeError("Illegal invocation");
      }
      defaultReceiverOk = true;
      return new Response(JSON.stringify({ id: "msg-workerd-global" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;
    try {
      const defaultAdapter = new ResendEmailAdapter({ apiKey });
      expect(await defaultAdapter.send(msg)).toEqual({ id: "msg-workerd-global", provider: "resend" });
      expect(defaultReceiverOk).toBe(true);
      expect(defaultRedirect).toBe("manual");
    } finally {
      globalThis.fetch = originalFetch;
    }

    for (const status of [302, 307] as const) {
      const redirectResponse = new Response(`Redirección con ${apiKey}`, {
        status,
        headers: { Location: `https://evil.example/steal?k=${apiKey}` },
      });
      const responseBody = redirectResponse.body;
      if (!responseBody) {
        expect.unreachable("La respuesta de redirección debe tener body");
      }
      const cancelSpy = vi.spyOn(responseBody, "cancel");
      const adapter = new ResendEmailAdapter({
        apiKey,
        fetchImpl: (async (_input, init) => {
          expect(init?.redirect).toBe("manual");
          return redirectResponse;
        }) as typeof fetch,
      });
      try {
        await adapter.send(msg);
        expect.unreachable(`Debió rechazar redirección HTTP ${status}`);
      } catch (err) {
        const message = (err as Error).message;
        expect(message).toMatch(new RegExp(`redirección no permitida.*HTTP ${status}`, "i"));
        expect(message).not.toContain(apiKey);
      }
      expect(cancelSpy).toHaveBeenCalledTimes(1);
    }

    const opaqueCancel = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const opaqueResponse = {
      type: "opaqueredirect",
      status: 0,
      ok: false,
      headers: new Headers({ Location: `https://evil.example/steal?k=${apiKey}` }),
      body: { cancel: opaqueCancel },
    } as unknown as Response;
    const opaqueAdapter = new ResendEmailAdapter({
      apiKey,
      fetchImpl: (async (_input, init) => {
        expect(init?.redirect).toBe("manual");
        return opaqueResponse;
      }) as typeof fetch,
    });
    try {
      await opaqueAdapter.send(msg);
      expect.unreachable("Debió rechazar opaqueredirect");
    } catch (err) {
      const message = (err as Error).message;
      expect(message).toMatch(/redirección no permitida/i);
      expect(message).not.toContain(apiKey);
    }
    expect(opaqueCancel).toHaveBeenCalledTimes(1);
  });

  it("CloudflareEmailAdapter formatea remitente { email, name }, replyTo y falla si falta binding", async () => {
    expect(parseMailbox("Hubly <no-responder@hubly.mx>")).toEqual({ email: "no-responder@hubly.mx", name: "Hubly" });
    expect(parseMailbox("no-responder@hubly.mx")).toEqual({ email: "no-responder@hubly.mx" });
    const captured: CloudflareSendEmailMessage[] = [];
    const adapter = new CloudflareEmailAdapter({ binding: { async send(m) { captured.push(m); return { messageId: "cf-msg-42" }; } } });
    const msg = buildMagicLinkEmail({ to: "equipo@agencia.mx", actionUrl: "https://hubly.mx/entrar" });
    expect(await adapter.send({ ...msg, replyTo: "hola@hubly.mx" })).toEqual({ id: "cf-msg-42", provider: "cloudflare" });
    expect(captured[0]).toEqual({ from: { email: "no-responder@send.hubly.mx", name: "Hubly" }, to: "equipo@agencia.mx", subject: msg.subject, html: msg.html, text: msg.text, replyTo: "hola@hubly.mx" });
    const quotedAdapter = new CloudflareEmailAdapter({ from: '"Hubly, Equipo" <no-responder@hubly.mx>', binding: { async send(m) { captured.push(m); } } });
    await quotedAdapter.send(msg);
    expect(captured[1]?.from).toEqual({ email: "no-responder@hubly.mx", name: "Hubly, Equipo" });
    const bareRes = await new CloudflareEmailAdapter({ from: "no-responder@hubly.mx", binding: { async send(m) { captured.push(m); } } }).send(msg);
    expect(bareRes.provider).toBe("cloudflare");
    expect(bareRes.id.length).toBeGreaterThan(0);
    expect(captured[2]?.from).toBe("no-responder@hubly.mx");
    expect(() => new CloudflareEmailAdapter({ binding: undefined as unknown as never })).toThrow(/binding/i);
  });

  it("InMemoryEmailAdapter guarda copias defensivas y createEmailAdapter valida configuración cerrada", async () => {
    const memory = new InMemoryEmailAdapter();
    const msg = buildMagicLinkEmail({ to: "luis@agencia.mx", actionUrl: "https://hubly.mx/entrar" });
    expect(await memory.send(msg)).toEqual({ id: "mem-1", provider: "memory" });
    expect(memory.sent).toHaveLength(1);
    expect(memory.sent[0]?.from).toBe(DEFAULT_EMAIL_FROM);
    memory.clear();
    expect(memory.sent).toHaveLength(0);
    expect(createEmailAdapter({ provider: "memory" })).toBeInstanceOf(InMemoryEmailAdapter);
    expect(createEmailAdapter({ provider: "resend", resendApiKey: "clave-local-demo" })).toBeInstanceOf(ResendEmailAdapter);
    expect(createEmailAdapter({ provider: "cloudflare", cloudflareBinding: { async send() { return; } } })).toBeInstanceOf(CloudflareEmailAdapter);
    expect(() => createEmailAdapter({ provider: "resend" })).toThrow(/resendApiKey/i);
    expect(() => createEmailAdapter({ provider: "cloudflare" })).toThrow(/cloudflareBinding/i);
    expect(() => createEmailAdapter({ provider: "smtp" as unknown as "memory" })).toThrow(/no soportado/i);
  });
});
