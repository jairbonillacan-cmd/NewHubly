import "server-only";
import {
  DEFAULT_EMAIL_FROM,
  isValidEmailAddress,
  isValidHostname,
  type EmailMessage,
  type EmailPort,
  type EmailProvider,
  type EmailSendResult,
} from "@hubly/application";

const CONTROL_RE = /[\u0000-\u001F\u007F-\u009F]/;
const RFC5322_SPECIALS_RE = /[()<>[\]:;@\\,."]/;
const DEFAULT_RESEND_BASE_URL = "https://api.resend.com";
const DEFAULT_TIMEOUT_MS = 10_000;
const MIN_TIMEOUT_MS = 1;
const MAX_TIMEOUT_MS = 60_000;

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

function parseQuotedDisplayName(rawName: string): string {
  if (rawName.length < 2 || !rawName.endsWith('"')) {
    throw new Error("Dirección de remitente inválida");
  }
  const chars: string[] = [];
  for (let i = 1; i < rawName.length - 1; i += 1) {
    const ch = rawName.charAt(i);
    if (ch === "\\") {
      const nextIndex = i + 1;
      if (nextIndex >= rawName.length - 1) {
        throw new Error("Dirección de remitente inválida");
      }
      const next = rawName.charAt(nextIndex);
      if (next !== '"' && next !== "\\") {
        throw new Error("Dirección de remitente inválida");
      }
      chars.push(next);
      i = nextIndex;
      continue;
    }
    if (ch === '"') {
      throw new Error("Dirección de remitente inválida");
    }
    chars.push(ch);
  }
  return chars.join("").trim();
}

export function formatMailbox(parsed: ParsedMailbox): string {
  if (!isValidEmailAddress(parsed.email)) throw new Error("Dirección de remitente inválida");
  if (parsed.name === undefined) return parsed.email;
  if (CONTROL_RE.test(parsed.name)) throw new Error("Dirección de remitente inválida");
  const name = parsed.name.trim();
  if (name.length === 0) return parsed.email;
  if (name.includes("<") || name.includes(">")) throw new Error("Dirección de remitente inválida");
  if (RFC5322_SPECIALS_RE.test(name)) {
    const escaped = name.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    return `"${escaped}" <${parsed.email}>`;
  }
  return `${name} <${parsed.email}>`;
}

export function parseMailbox(raw: string): ParsedMailbox {
  if (CONTROL_RE.test(raw)) throw new Error("Dirección de remitente inválida");
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("Dirección de remitente inválida");
  const lt = trimmed.indexOf("<");
  const gt = trimmed.lastIndexOf(">");
  if (lt === -1 && gt === -1) {
    if (!isValidEmailAddress(trimmed)) throw new Error("Dirección de remitente inválida");
    return { email: trimmed };
  }
  if (
    lt === -1 ||
    gt === -1 ||
    lt >= gt ||
    !trimmed.endsWith(">") ||
    trimmed.indexOf("<", lt + 1) !== -1 ||
    trimmed.indexOf(">") !== gt
  ) {
    throw new Error("Dirección de remitente inválida");
  }
  const email = trimmed.slice(lt + 1, gt).trim();
  if (!isValidEmailAddress(email)) throw new Error("Dirección de remitente inválida");
  const rawName = trimmed.slice(0, lt).trim();
  if (rawName.length === 0) return { email };
  let name: string;
  if (rawName.startsWith('"')) {
    name = parseQuotedDisplayName(rawName);
  } else {
    if (RFC5322_SPECIALS_RE.test(rawName)) {
      throw new Error("Dirección de remitente inválida");
    }
    name = rawName;
  }
  return name.length > 0 ? { email, name } : { email };
}

function validateApiBaseUrl(rawUrl: string): string {
  if (CONTROL_RE.test(rawUrl)) throw new Error("URL base de Resend inválida");
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.includes("\\")) throw new Error("URL base de Resend inválida");
  let parsed: URL;
  try { parsed = new URL(trimmed); } catch { throw new Error("URL base de Resend inválida"); }
  if (parsed.username || parsed.password || parsed.search || parsed.hash || trimmed.includes("?") || trimmed.includes("#")) {
    throw new Error("URL base de Resend inválida");
  }
  const host = parsed.hostname.toLowerCase();
  if (!isValidHostname(host)) throw new Error("URL base de Resend inválida");
  const isHttps = parsed.protocol === "https:" && (host.includes(".") || host === "localhost");
  const isLocalHttp = parsed.protocol === "http:" && (host === "127.0.0.1" || host === "localhost");
  if (!isHttps && !isLocalHttp) throw new Error("URL base de Resend debe usar HTTPS o localhost");
  let url = parsed.toString();
  while (url.endsWith("/")) url = url.slice(0, -1);
  return url;
}

function validateMessage(message: EmailMessage, defaultFrom: string) {
  if (CONTROL_RE.test(message.to)) throw new Error("Destinatario de correo inválido");
  const to = message.to.trim();
  if (!isValidEmailAddress(to)) throw new Error("Destinatario de correo inválido");
  if (CONTROL_RE.test(message.subject)) throw new Error("Asunto de correo inválido");
  const subject = message.subject.trim();
  if (!subject) throw new Error("Asunto de correo inválido");
  if (!message.html.trim() || !message.text.trim()) throw new Error("El correo debe incluir cuerpo HTML y texto plano");
  const parsedFrom = parseMailbox(message.from ?? defaultFrom);
  const from = formatMailbox(parsedFrom);
  let replyTo: string | undefined;
  if (message.replyTo !== undefined) {
    if (CONTROL_RE.test(message.replyTo)) throw new Error("Dirección replyTo inválida");
    const trimmedReplyTo = message.replyTo.trim();
    if (!isValidEmailAddress(trimmedReplyTo)) throw new Error("Dirección replyTo inválida");
    replyTo = trimmedReplyTo;
  }
  return { to, subject, from, parsedFrom, html: message.html, text: message.text, replyTo };
}

export class ResendEmailAdapter implements EmailPort {
  readonly #apiKey: string;
  private readonly defaultFrom: string;
  private readonly apiBaseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: ResendEmailAdapterOptions) {
    if (CONTROL_RE.test(options.apiKey)) throw new Error("Falta apiKey válida para ResendEmailAdapter");
    const key = options.apiKey.trim();
    if (!key) throw new Error("Falta apiKey válida para ResendEmailAdapter");
    this.#apiKey = key;
    this.defaultFrom = formatMailbox(parseMailbox(options.from ?? DEFAULT_EMAIL_FROM));
    this.apiBaseUrl = validateApiBaseUrl(options.apiBaseUrl ?? DEFAULT_RESEND_BASE_URL);
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs < MIN_TIMEOUT_MS || timeoutMs > MAX_TIMEOUT_MS) {
      throw new Error(`timeoutMs inválido para ResendEmailAdapter (debe estar entre ${MIN_TIMEOUT_MS} y ${MAX_TIMEOUT_MS} ms)`);
    }
    this.timeoutMs = Math.trunc(timeoutMs);
    this.fetchImpl = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  }

  async send(message: EmailMessage): Promise<EmailSendResult> {
    const valid = validateMessage(message, this.defaultFrom);
    const payload: Record<string, string> = {
      from: valid.from, to: valid.to, subject: valid.subject, html: valid.html, text: valid.text,
      ...(valid.replyTo !== undefined ? { reply_to: valid.replyTo } : {}),
    };
    let response: Response;
    try {
      const fetchFn = this.fetchImpl;
      response = await fetchFn(`${this.apiBaseUrl}/emails`, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.#apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message.split(this.#apiKey).join("[REDACTED]") : "error de red";
      throw new Error(`Error al enviar correo con Resend: ${reason}`);
    }
    if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
      await response.body?.cancel().catch(() => undefined);
      const detail = response.status >= 300 && response.status < 400 ? ` (HTTP ${response.status})` : "";
      throw new Error(`Resend devolvió una redirección no permitida${detail}`);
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
    this.defaultFrom = formatMailbox(parseMailbox(options.from ?? DEFAULT_EMAIL_FROM));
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
    this.defaultFrom = formatMailbox(parseMailbox(options?.from ?? DEFAULT_EMAIL_FROM));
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
