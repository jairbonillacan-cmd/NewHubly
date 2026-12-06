import "server-only";
import { DEFAULT_EMAIL_FROM, type EmailMessage, type EmailPort, type EmailProvider, type EmailSendResult } from "@hubly/application";

const CONTROL_RE = /[\u0000-\u001F\u007F]/;
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const NAMED_MAILBOX_RE = /^([^<>]+?)\s*<\s*([^\s@<>]+@[^\s@<>]+\.[^\s@<>]+)\s*>$/;
const DEFAULT_RESEND_BASE_URL = "https://api.resend.com";
const DEFAULT_TIMEOUT_MS = 10_000;

export interface ParsedMailbox { email: string; name?: string; }
export interface CloudflareSendEmailMessage {
  from: { email: string; name: string } | string;
  to: string | string[];
  subject: string;
  html?: string;
  text?: string;
  replyTo?: string;
}
export interface CloudflareSendEmailBinding {
  send(message: CloudflareSendEmailMessage): Promise<{ messageId?: string } | void>;
}
export interface ResendEmailAdapterOptions { apiKey: string; from?: string; apiBaseUrl?: string; timeoutMs?: number; fetchImpl?: typeof fetch; }
export interface CloudflareEmailAdapterOptions { binding: CloudflareSendEmailBinding; from?: string; }
export interface InMemoryEmailAdapterOptions { from?: string; }
export interface RecordedEmail extends EmailMessage { id: string; from: string; }
export interface EmailAdapterConfig {
  provider: EmailProvider;
  from?: string;
  resendApiKey?: string;
  resendApiBaseUrl?: string;
  cloudflareBinding?: CloudflareSendEmailBinding;
  fetchImpl?: typeof fetch;
}

export function parseMailbox(raw: string): ParsedMailbox {
  const trimmed = raw.trim();
  if (!trimmed || CONTROL_RE.test(trimmed)) throw new Error("Dirección de remitente inválida");
  const named = NAMED_MAILBOX_RE.exec(trimmed);
  if (named?.[2]) {
    const cleanName = (named[1] ?? "").trim().replace(/^"(.*)"$/, "$1").trim();
    return cleanName.length > 0 ? { email: named[2], name: cleanName } : { email: named[2] };
  }
  const bare = trimmed.replace(/^<\s*|\s*>$/g, "");
  if (EMAIL_RE.test(bare)) return { email: bare };
  throw new Error("Dirección de remitente inválida");
}

function validateApiBaseUrl(rawUrl: string): string {
  let parsed: URL;
  try { parsed = new URL(rawUrl.trim()); } catch { throw new Error("URL base de Resend inválida"); }
  if (parsed.username || parsed.password) throw new Error("URL base de Resend inválida");
  const ok = parsed.protocol === "https:" || (parsed.protocol === "http:" && (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost"));
  if (!ok) throw new Error("URL base de Resend debe usar HTTPS o localhost");
  return parsed.toString().replace(/\/+$/, "");
}

function validateMessage(message: EmailMessage, defaultFrom: string) {
  const to = message.to.trim(), subject = message.subject.trim(), from = (message.from ?? defaultFrom).trim();
  if (!to || CONTROL_RE.test(to) || !EMAIL_RE.test(to)) throw new Error("Destinatario de correo inválido");
  if (!subject || CONTROL_RE.test(subject)) throw new Error("Asunto de correo inválido");
  if (!message.html.trim() || !message.text.trim()) throw new Error("El correo debe incluir cuerpo HTML y texto plano");
  const parsedFrom = parseMailbox(from);
  const replyTo = message.replyTo !== undefined ? message.replyTo.trim() : undefined;
  if (replyTo !== undefined && (!replyTo || CONTROL_RE.test(replyTo) || !EMAIL_RE.test(replyTo))) throw new Error("Dirección replyTo inválida");
  return { to, subject, from, parsedFrom, html: message.html, text: message.text, replyTo };
}

export class ResendEmailAdapter implements EmailPort {
  readonly #apiKey: string;
  private readonly defaultFrom: string;
  private readonly apiBaseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: ResendEmailAdapterOptions) {
    const key = options.apiKey.trim();
    if (!key || CONTROL_RE.test(key)) throw new Error("Falta apiKey válida para ResendEmailAdapter");
    this.#apiKey = key;
    this.defaultFrom = (options.from ?? DEFAULT_EMAIL_FROM).trim();
    parseMailbox(this.defaultFrom);
    this.apiBaseUrl = validateApiBaseUrl(options.apiBaseUrl ?? DEFAULT_RESEND_BASE_URL);
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error("timeoutMs inválido para ResendEmailAdapter");
    this.timeoutMs = timeoutMs;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async send(message: EmailMessage): Promise<EmailSendResult> {
    const valid = validateMessage(message, this.defaultFrom);
    const payload: Record<string, string> = {
      from: valid.from, to: valid.to, subject: valid.subject, html: valid.html, text: valid.text,
      ...(valid.replyTo !== undefined ? { reply_to: valid.replyTo } : {}),
    };
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.apiBaseUrl}/emails`, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.#apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message.split(this.#apiKey).join("[REDACTED]") : "error de red";
      throw new Error(`Error al enviar correo con Resend: ${reason}`);
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`Resend rechazó el envío de correo (HTTP ${response.status})`);
    }
    let body: unknown;
    try { body = await response.json(); } catch { throw new Error("Resend devolvió una respuesta JSON inválida"); }
    const id = typeof body === "object" && body !== null && "id" in body ? (body as { id?: unknown }).id : undefined;
    if (typeof id !== "string" || id.trim().length === 0) throw new Error("Resend devolvió una respuesta sin identificador de envío");
    return { id: id.trim(), provider: "resend" };
  }
}

export class CloudflareEmailAdapter implements EmailPort {
  private readonly binding: CloudflareSendEmailBinding;
  private readonly defaultFrom: string;

  constructor(options: CloudflareEmailAdapterOptions) {
    if (!options.binding || typeof options.binding.send !== "function") throw new Error("Falta el binding de Cloudflare Email Sending");
    this.binding = options.binding;
    this.defaultFrom = (options.from ?? DEFAULT_EMAIL_FROM).trim();
    parseMailbox(this.defaultFrom);
  }

  async send(message: EmailMessage): Promise<EmailSendResult> {
    const valid = validateMessage(message, this.defaultFrom);
    const from = valid.parsedFrom.name !== undefined ? { email: valid.parsedFrom.email, name: valid.parsedFrom.name } : valid.parsedFrom.email;
    const result = await this.binding.send({
      from, to: valid.to, subject: valid.subject, html: valid.html, text: valid.text,
      ...(valid.replyTo !== undefined ? { replyTo: valid.replyTo } : {}),
    });
    const rawId = result && typeof result === "object" ? result.messageId : undefined;
    return { id: typeof rawId === "string" && rawId.trim().length > 0 ? rawId.trim() : globalThis.crypto.randomUUID(), provider: "cloudflare" };
  }
}

export class InMemoryEmailAdapter implements EmailPort {
  private readonly defaultFrom: string;
  private readonly records: RecordedEmail[] = [];
  private seq = 0;

  constructor(options?: InMemoryEmailAdapterOptions) {
    this.defaultFrom = (options?.from ?? DEFAULT_EMAIL_FROM).trim();
    parseMailbox(this.defaultFrom);
  }

  get sent(): readonly RecordedEmail[] { return this.records.map((entry) => ({ ...entry })); }
  clear(): void { this.records.length = 0; }

  async send(message: EmailMessage): Promise<EmailSendResult> {
    const valid = validateMessage(message, this.defaultFrom);
    const id = `mem-${++this.seq}`;
    this.records.push({ id, from: valid.from, to: valid.to, subject: valid.subject, html: valid.html, text: valid.text, ...(valid.replyTo !== undefined ? { replyTo: valid.replyTo } : {}) });
    return { id, provider: "memory" };
  }
}

export function createEmailAdapter(config: EmailAdapterConfig): EmailPort {
  switch (config.provider) {
    case "resend":
      if (!config.resendApiKey?.trim()) throw new Error("Falta resendApiKey para el proveedor resend");
      return new ResendEmailAdapter({ apiKey: config.resendApiKey, ...(config.from !== undefined ? { from: config.from } : {}), ...(config.resendApiBaseUrl !== undefined ? { apiBaseUrl: config.resendApiBaseUrl } : {}), ...(config.fetchImpl !== undefined ? { fetchImpl: config.fetchImpl } : {}) });
    case "cloudflare":
      if (!config.cloudflareBinding) throw new Error("Falta cloudflareBinding para el proveedor cloudflare");
      return new CloudflareEmailAdapter({ binding: config.cloudflareBinding, ...(config.from !== undefined ? { from: config.from } : {}) });
    case "memory":
      return new InMemoryEmailAdapter(config.from !== undefined ? { from: config.from } : undefined);
    default: {
      const unknownProvider: never = config.provider;
      throw new Error(`Proveedor de correo no soportado: ${String(unknownProvider)}`);
    }
  }
}

export const createEmailAdapterFromConfig = createEmailAdapter;
