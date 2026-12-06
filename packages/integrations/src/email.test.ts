import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_EMAIL_FROM, buildMagicLinkEmail } from "@hubly/application";

vi.mock("server-only", () => ({}));

import {
  CloudflareEmailAdapter, InMemoryEmailAdapter, ResendEmailAdapter,
  createEmailAdapter, parseMailbox, type CloudflareSendEmailMessage,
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

  it("CloudflareEmailAdapter formatea remitente { email, name }, replyTo y falla si falta binding", async () => {
    expect(parseMailbox("Hubly <no-responder@hubly.mx>")).toEqual({ email: "no-responder@hubly.mx", name: "Hubly" });
    expect(parseMailbox("no-responder@hubly.mx")).toEqual({ email: "no-responder@hubly.mx" });
    const captured: CloudflareSendEmailMessage[] = [];
    const adapter = new CloudflareEmailAdapter({ binding: { async send(m) { captured.push(m); return { messageId: "cf-msg-42" }; } } });
    const msg = buildMagicLinkEmail({ to: "equipo@agencia.mx", actionUrl: "https://hubly.mx/entrar" });
    expect(await adapter.send({ ...msg, replyTo: "hola@hubly.mx" })).toEqual({ id: "cf-msg-42", provider: "cloudflare" });
    expect(captured[0]).toEqual({ from: { email: "no-responder@hubly.mx", name: "Hubly" }, to: "equipo@agencia.mx", subject: msg.subject, html: msg.html, text: msg.text, replyTo: "hola@hubly.mx" });
    const bareRes = await new CloudflareEmailAdapter({ from: "no-responder@hubly.mx", binding: { async send(m) { captured.push(m); } } }).send(msg);
    expect(bareRes.provider).toBe("cloudflare");
    expect(bareRes.id.length).toBeGreaterThan(0);
    expect(captured[1]?.from).toBe("no-responder@hubly.mx");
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
