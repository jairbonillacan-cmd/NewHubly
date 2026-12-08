import "server-only";
import { isValidHostname } from "@hubly/application";

const CONTROL_RE = /[\u0000-\u001F\u007F-\u009F]/;
const WHITESPACE_RE = /\s/;
const IPV4_OCTET_RE = /^(?:0|[1-9]\d{0,2})$/;
const IPV6_GROUP_RE = /^[0-9a-fA-F]{1,4}$/;

export const DEFAULT_TURNSTILE_SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
export const TURNSTILE_ACTIONS = ["login", "signup", "invitation", "approval_decision"] as const;
export type TurnstileAction = (typeof TURNSTILE_ACTIONS)[number];
export const TURNSTILE_TOKEN_MAX_LENGTH = 2048;

const DEFAULT_TIMEOUT_MS = 10_000;
const MIN_TIMEOUT_MS = 1;
const MAX_TIMEOUT_MS = 30_000;

export type TurnstileFailureReason =
  | "missing-token"
  | "invalid-token"
  | "network-error"
  | "timeout"
  | "redirect-rejected"
  | "http-error"
  | "invalid-json"
  | "verification-failed"
  | "hostname-mismatch"
  | "action-mismatch";

export type TurnstileVerifyResult =
  | {
      ok: true;
      hostname: string;
      action: TurnstileAction;
      challengeTs?: string;
    }
  | {
      ok: false;
      reason: TurnstileFailureReason;
      errorCodes?: readonly string[];
      detail?: string;
    };

export interface TurnstileVerifyInput {
  token: string | null | undefined;
  expectedAction: TurnstileAction;
  remoteIp?: string | null;
}

export interface TurnstileVerifierPort {
  verify(input: TurnstileVerifyInput): Promise<TurnstileVerifyResult>;
}

export interface TurnstileVerifierOptions {
  secretKey: string;
  allowedHostnames: readonly string[];
  verifyUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  allowLocalHostnames?: boolean;
  allowInsecureLocalEndpoint?: boolean;
}

export function isTurnstileAction(value: unknown): value is TurnstileAction {
  return typeof value === "string" && (TURNSTILE_ACTIONS as readonly string[]).includes(value);
}

export function isLocalHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return (
    lower === "localhost" ||
    lower === "0.0.0.0" ||
    lower === "::1" ||
    lower === "[::1]" ||
    lower.endsWith(".localhost") ||
    (isValidIpv4(lower) && lower.startsWith("127."))
  );
}

export function isWorkersDevHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === "workers.dev" || lower.endsWith(".workers.dev");
}

export function parseAllowedHostnamesList(raw: string | null | undefined): string[] {
  if (typeof raw !== "string") return [];
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

export function validateAllowedHostnames(
  hostnames: readonly string[],
  allowLocalHostnames = false,
): ReadonlySet<string> {
  if (!Array.isArray(hostnames) || hostnames.length === 0) {
    throw new Error("allowedHostnames debe contener al menos un hostname permitido");
  }
  const normalized = new Set<string>();
  for (const raw of hostnames) {
    if (typeof raw !== "string" || CONTROL_RE.test(raw)) {
      throw new Error("Hostname permitido de Turnstile inválido");
    }
    const candidate = raw.trim().toLowerCase();
    if (
      candidate.length === 0 ||
      WHITESPACE_RE.test(candidate) ||
      candidate.includes("*") ||
      candidate.includes(":") ||
      candidate.includes("/") ||
      !isValidHostname(candidate)
    ) {
      throw new Error("Hostname permitido de Turnstile inválido");
    }
    const local = isLocalHostname(candidate);
    if (local && !allowLocalHostnames) {
      throw new Error("No se permiten hostnames locales en la lista blanca de Turnstile");
    }
    if (isWorkersDevHostname(candidate) && !allowLocalHostnames) {
      throw new Error("No se permiten hostnames workers.dev en la lista blanca de Turnstile");
    }
    if (!local && !candidate.includes(".")) {
      throw new Error("Hostname permitido de Turnstile inválido");
    }
    normalized.add(candidate);
  }
  if (normalized.size === 0) {
    throw new Error("allowedHostnames debe contener al menos un hostname permitido");
  }
  return normalized;
}

export function validateSiteverifyUrl(
  rawUrl: string,
  allowInsecureLocalEndpoint = false,
): string {
  if (typeof rawUrl !== "string" || CONTROL_RE.test(rawUrl)) {
    throw new Error("URL de siteverify de Turnstile inválida");
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.includes("\\") || trimmed.includes("?") || trimmed.includes("#")) {
    throw new Error("URL de siteverify de Turnstile inválida");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("URL de siteverify de Turnstile inválida");
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("URL de siteverify de Turnstile inválida");
  }
  const host = parsed.hostname.toLowerCase();
  if (!isValidHostname(host)) {
    throw new Error("URL de siteverify de Turnstile inválida");
  }
  const local = isLocalHostname(host);
  if (parsed.protocol === "https:") {
    if (local && !allowInsecureLocalEndpoint) {
      throw new Error("URL de siteverify de Turnstile no puede apuntar a un host local");
    }
    if (!local && !host.includes(".")) {
      throw new Error("URL de siteverify de Turnstile inválida");
    }
    return parsed.toString();
  }
  if (parsed.protocol === "http:") {
    if (allowInsecureLocalEndpoint && (host === "127.0.0.1" || host === "localhost")) {
      return parsed.toString();
    }
    throw new Error("URL de siteverify de Turnstile debe usar HTTPS");
  }
  throw new Error("URL de siteverify de Turnstile debe usar HTTPS");
}

function isValidIpv4(ip: string): boolean {
  const parts = ip.split(".");
  if (parts.length !== 4) return false;
  for (const part of parts) {
    if (!IPV4_OCTET_RE.test(part)) return false;
    const value = Number(part);
    if (value < 0 || value > 255) return false;
  }
  return true;
}

function isValidIpv6(ip: string): boolean {
  if (!ip.includes(":") || ip.length > 45) return false;
  const doubleColonParts = ip.split("::");
  if (doubleColonParts.length > 2) return false;
  const expandSide = (side: string, allowEmbeddedIpv4: boolean): number | null => {
    if (side === "") return 0;
    const groups = side.split(":");
    let count = 0;
    for (let i = 0; i < groups.length; i += 1) {
      const group = groups[i] ?? "";
      if (allowEmbeddedIpv4 && i === groups.length - 1 && group.includes(".")) {
        if (!isValidIpv4(group)) return null;
        count += 2;
      } else {
        if (!IPV6_GROUP_RE.test(group)) return null;
        count += 1;
      }
    }
    return count;
  };
  if (doubleColonParts.length === 1) {
    return expandSide(doubleColonParts[0] ?? "", true) === 8;
  }
  const leftCount = expandSide(doubleColonParts[0] ?? "", false);
  const rightCount = expandSide(doubleColonParts[1] ?? "", true);
  if (leftCount === null || rightCount === null) return false;
  return leftCount + rightCount < 8;
}

export function sanitizeRemoteIp(rawIp: string | null | undefined): string | undefined {
  if (typeof rawIp !== "string" || CONTROL_RE.test(rawIp)) return undefined;
  const trimmed = rawIp.trim();
  if (trimmed.length === 0 || trimmed.length > 45 || WHITESPACE_RE.test(trimmed)) return undefined;
  if (isValidIpv4(trimmed) || isValidIpv6(trimmed)) return trimmed;
  return undefined;
}

function redactSecret(message: string, secret: string): string {
  return secret.length > 0 ? message.split(secret).join("[REDACTED]") : message;
}

function extractErrorCodes(data: Record<string, unknown>, secret: string): readonly string[] | undefined {
  const raw = data["error-codes"];
  if (!Array.isArray(raw)) return undefined;
  const codes = raw
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .map((item) => redactSecret(item.trim(), secret));
  return codes.length > 0 ? codes : undefined;
}

export class TurnstileVerifier implements TurnstileVerifierPort {
  readonly #secretKey: string;
  private readonly allowedHostnames: ReadonlySet<string>;
  private readonly verifyUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: TurnstileVerifierOptions) {
    if (typeof options.secretKey !== "string" || CONTROL_RE.test(options.secretKey)) {
      throw new Error("Falta secretKey válida para TurnstileVerifier");
    }
    const key = options.secretKey.trim();
    if (key.length === 0) {
      throw new Error("Falta secretKey válida para TurnstileVerifier");
    }
    this.#secretKey = key;
    this.allowedHostnames = validateAllowedHostnames(
      options.allowedHostnames,
      options.allowLocalHostnames === true,
    );
    this.verifyUrl = validateSiteverifyUrl(
      options.verifyUrl ?? DEFAULT_TURNSTILE_SITEVERIFY_URL,
      options.allowInsecureLocalEndpoint === true,
    );
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs < MIN_TIMEOUT_MS || timeoutMs > MAX_TIMEOUT_MS) {
      throw new Error(
        `timeoutMs inválido para TurnstileVerifier (debe estar entre ${MIN_TIMEOUT_MS} y ${MAX_TIMEOUT_MS} ms)`,
      );
    }
    this.timeoutMs = Math.trunc(timeoutMs);
    this.fetchImpl = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  }

  async verify(input: TurnstileVerifyInput): Promise<TurnstileVerifyResult> {
    if (!isTurnstileAction(input.expectedAction)) {
      return { ok: false, reason: "action-mismatch" };
    }
    if (typeof input.token !== "string" || input.token.trim().length === 0) {
      return { ok: false, reason: "missing-token" };
    }
    const token = input.token;
    if (
      token.length > TURNSTILE_TOKEN_MAX_LENGTH ||
      CONTROL_RE.test(token) ||
      WHITESPACE_RE.test(token)
    ) {
      return { ok: false, reason: "invalid-token" };
    }

    const body = new URLSearchParams();
    body.set("secret", this.#secretKey);
    body.set("response", token);
    const remoteIp = sanitizeRemoteIp(input.remoteIp);
    if (remoteIp !== undefined) {
      body.set("remoteip", remoteIp);
    }

    let response: Response;
    try {
      const fetchFn = this.fetchImpl;
      response = await fetchFn(this.verifyUrl, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
        redirect: "manual",
        cache: "no-store",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const isTimeout =
        error instanceof Error &&
        (error.name === "TimeoutError" || error.name === "AbortError");
      const rawMessage = error instanceof Error ? error.message : "error de red";
      return {
        ok: false,
        reason: isTimeout ? "timeout" : "network-error",
        detail: redactSecret(rawMessage, this.#secretKey),
      };
    }

    if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
      await response.body?.cancel().catch(() => undefined);
      const suffix = response.status >= 300 && response.status < 400 ? ` (HTTP ${response.status})` : "";
      return {
        ok: false,
        reason: "redirect-rejected",
        detail: `Turnstile devolvió una redirección no permitida${suffix}`,
      };
    }

    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined);
      return {
        ok: false,
        reason: "http-error",
        detail: `Turnstile respondió con estado HTTP ${response.status}`,
      };
    }

    let rawJson: unknown;
    try {
      rawJson = await response.json();
    } catch {
      return { ok: false, reason: "invalid-json" };
    }

    if (!rawJson || typeof rawJson !== "object" || Array.isArray(rawJson)) {
      return { ok: false, reason: "invalid-json" };
    }

    const data = rawJson as Record<string, unknown>;
    const errorCodes = extractErrorCodes(data, this.#secretKey);

    if (data.success !== true) {
      return {
        ok: false,
        reason: "verification-failed",
        ...(errorCodes ? { errorCodes } : {}),
      };
    }

    if (typeof data.hostname !== "string" || !this.allowedHostnames.has(data.hostname.toLowerCase())) {
      return {
        ok: false,
        reason: "hostname-mismatch",
        ...(errorCodes ? { errorCodes } : {}),
      };
    }

    if (typeof data.action !== "string" || data.action !== input.expectedAction) {
      return {
        ok: false,
        reason: "action-mismatch",
        ...(errorCodes ? { errorCodes } : {}),
      };
    }

    const challengeTs = typeof data.challenge_ts === "string" ? data.challenge_ts : undefined;
    return {
      ok: true,
      hostname: data.hostname.toLowerCase(),
      action: input.expectedAction,
      ...(challengeTs !== undefined ? { challengeTs } : {}),
    };
  }
}

export class FixedTurnstileVerifier implements TurnstileVerifierPort {
  private readonly fixedResult: TurnstileVerifyResult;

  constructor(result: TurnstileVerifyResult) {
    this.fixedResult = result;
  }

  async verify(): Promise<TurnstileVerifyResult> {
    return this.fixedResult;
  }
}

export class AllowAllTurnstileVerifier implements TurnstileVerifierPort {
  private readonly hostname: string;

  constructor(hostname = "localhost") {
    this.hostname = hostname;
  }

  async verify(input: TurnstileVerifyInput): Promise<TurnstileVerifyResult> {
    if (!isTurnstileAction(input.expectedAction)) {
      return { ok: false, reason: "action-mismatch" };
    }
    return { ok: true, hostname: this.hostname, action: input.expectedAction };
  }
}
