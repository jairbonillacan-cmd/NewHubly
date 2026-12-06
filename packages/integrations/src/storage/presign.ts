import "server-only";
import {
  DEFAULT_DOWNLOAD_PRESIGN_EXPIRES_SECONDS,
  DEFAULT_UPLOAD_PRESIGN_EXPIRES_SECONDS,
  StorageValidationError,
  assertValidContentLength,
  assertValidContentType,
  assertValidCustomMetadata,
  assertValidPresignExpiresIn,
  assertValidStorageHeaderValue,
  assertValidStorageKey,
  buildSafeContentDisposition,
  isValidHostname,
  type PresignedUrlResult,
  type StorageObjectHead,
  type StoragePutOptions,
} from "@hubly/application";
import type {
  R2HttpMetadataLike,
  R2ObjectLike,
  SignR2PresignedUrlInput,
} from "./types";

export const CONTROL_RE = /[\u0000-\u001F\u007F-\u009F]/;
const SAFE_ENDPOINT_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const BUCKET_NAME_RE = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
const ACCOUNT_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,62}$/;
const REGION_RE = /^[a-z0-9-]{1,32}$/;
export const DIGITS_RE = /^\d{1,16}$/;
export const HEX64_RE = /^[0-9a-f]{64}$/;
export const DEFAULT_R2_REGION = "auto";
const R2_S3_SERVICE = "s3";
export const R2_DELETE_BATCH_LIMIT = 1000;
export const DEFAULT_MEMORY_BASE_URL = "https://storage.hubly.test";
const TEXT_ENCODER = new TextEncoder();

function toBufferSource(data: Uint8Array | string): Uint8Array<ArrayBuffer> {
  const raw = typeof data === "string" ? TEXT_ENCODER.encode(data) : data;
  const copy = new Uint8Array(new ArrayBuffer(raw.byteLength));
  copy.set(raw);
  return copy;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", toBufferSource(data));
  return bytesToHex(new Uint8Array(digest));
}

export async function hmacSha256Raw(key: Uint8Array | string, data: string): Promise<Uint8Array> {
  const cryptoKey = await globalThis.crypto.subtle.importKey(
    "raw",
    toBufferSource(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await globalThis.crypto.subtle.sign("HMAC", cryptoKey, toBufferSource(data));
  return new Uint8Array(signature);
}

export async function hmacSha256Hex(key: Uint8Array | string, data: string): Promise<string> {
  return bytesToHex(await hmacSha256Raw(key, data));
}

export function timingSafeEqualAscii(a: string, b: string): boolean {
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i += 1) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

export function redactSecrets(message: string, secrets: readonly (string | null)[]): string {
  let out = message;
  for (const secret of secrets) {
    if (secret && secret.length > 0) {
      out = out.split(secret).join("[REDACTED]");
    }
  }
  return out;
}

/** Codificación RFC 3986 estricta en tiempo lineal O(n), compatible con AWS SigV4. */
export function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

export function validateBucketName(raw: string): string {
  if (typeof raw !== "string" || CONTROL_RE.test(raw)) {
    throw new StorageValidationError("Nombre de bucket R2 inválido");
  }
  const name = raw.trim();
  if (!BUCKET_NAME_RE.test(name)) {
    throw new StorageValidationError("Nombre de bucket R2 inválido");
  }
  return name;
}

export function validateAccountId(raw: string): string {
  if (typeof raw !== "string" || CONTROL_RE.test(raw)) {
    throw new StorageValidationError("accountId de Cloudflare R2 inválido");
  }
  const id = raw.trim();
  if (!ACCOUNT_ID_RE.test(id) || id.endsWith("-")) {
    throw new StorageValidationError("accountId de Cloudflare R2 inválido");
  }
  return id.toLowerCase();
}

export function validateCredential(raw: string, label: string): string {
  if (typeof raw !== "string" || CONTROL_RE.test(raw)) {
    throw new StorageValidationError(`Credencial ${label} inválida para R2`);
  }
  const value = raw.trim();
  if (value.length === 0) {
    throw new StorageValidationError(`Falta credencial ${label} para R2`);
  }
  return value;
}

export function validateRegion(raw: string | undefined): string {
  if (raw === undefined) return DEFAULT_R2_REGION;
  if (typeof raw !== "string" || CONTROL_RE.test(raw)) {
    throw new StorageValidationError("Región de firma R2 inválida");
  }
  const region = raw.trim().toLowerCase();
  if (!REGION_RE.test(region)) {
    throw new StorageValidationError("Región de firma R2 inválida");
  }
  return region;
}

function isValidEndpointPath(path: string): boolean {
  if (!path.startsWith("/") || path.includes("%") || path.includes("//")) {
    return false;
  }
  const withoutLeading = path.slice(1);
  if (withoutLeading.length === 0) {
    return true;
  }
  const withoutTrailing = withoutLeading.endsWith("/") ? withoutLeading.slice(0, -1) : withoutLeading;
  if (withoutTrailing.length === 0) {
    return false;
  }
  for (const seg of withoutTrailing.split("/")) {
    if (seg.length === 0 || seg === "." || seg === ".." || !SAFE_ENDPOINT_SEGMENT_RE.test(seg)) {
      return false;
    }
  }
  return true;
}

export function validateR2EndpointUrl(rawUrl: string, allowInsecureLocalEndpoint = false): URL {
  if (typeof rawUrl !== "string" || CONTROL_RE.test(rawUrl)) {
    throw new StorageValidationError("URL de endpoint R2 inválida");
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.includes("\\") || trimmed.includes("?") || trimmed.includes("#")) {
    throw new StorageValidationError("URL de endpoint R2 inválida");
  }
  const schemeEnd = trimmed.indexOf("://");
  if (schemeEnd === -1) {
    throw new StorageValidationError("URL de endpoint R2 inválida");
  }
  const pathStart = trimmed.indexOf("/", schemeEnd + 3);
  const rawAuthority = pathStart === -1 ? trimmed.slice(schemeEnd + 3) : trimmed.slice(schemeEnd + 3, pathStart);
  if (rawAuthority.includes("@")) {
    throw new StorageValidationError("URL de endpoint R2 inválida");
  }
  const rawPath = pathStart === -1 ? "/" : trimmed.slice(pathStart);
  if (!isValidEndpointPath(rawPath)) {
    throw new StorageValidationError("URL de endpoint R2 inválida");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new StorageValidationError("URL de endpoint R2 inválida");
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new StorageValidationError("URL de endpoint R2 inválida");
  }
  if (!isValidEndpointPath(parsed.pathname) || parsed.pathname !== rawPath) {
    throw new StorageValidationError("URL de endpoint R2 inválida");
  }
  const host = parsed.hostname.toLowerCase();
  if (!isValidHostname(host)) {
    throw new StorageValidationError("URL de endpoint R2 inválida");
  }
  const isHttps = parsed.protocol === "https:" && (host.includes(".") || host === "localhost");
  const isLocalHttp =
    allowInsecureLocalEndpoint && parsed.protocol === "http:" && (host === "127.0.0.1" || host === "localhost");
  if (!isHttps && !isLocalHttp) {
    throw new StorageValidationError("El endpoint R2 debe usar HTTPS");
  }
  return parsed;
}

export function resolveR2Endpoint(input: {
  accountId?: string;
  endpointUrl?: string;
  allowInsecureLocalEndpoint?: boolean;
}): URL {
  if (input.endpointUrl !== undefined) {
    return validateR2EndpointUrl(input.endpointUrl, input.allowInsecureLocalEndpoint === true);
  }
  if (input.accountId !== undefined) {
    const accountId = validateAccountId(input.accountId);
    return new URL(`https://${accountId}.r2.cloudflarestorage.com`);
  }
  throw new StorageValidationError("Se requiere accountId o endpointUrl para firmar URLs de R2");
}

export function formatAmzDate(date: Date): { amzDate: string; dateStamp: string; epochSeconds: number } {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new StorageValidationError("Fecha inválida para firma SigV4");
  }
  const ms = date.getTime();
  if (!Number.isFinite(ms)) {
    throw new StorageValidationError("Fecha inválida para firma SigV4");
  }
  const year = date.getUTCFullYear();
  if (year < 1970 || year > 9999) {
    throw new StorageValidationError("Fecha fuera de rango para firma SigV4");
  }
  const pad2 = (n: number) => String(n).padStart(2, "0");
  const dateStamp = `${String(year).padStart(4, "0")}${pad2(date.getUTCMonth() + 1)}${pad2(date.getUTCDate())}`;
  const amzDate = `${dateStamp}T${pad2(date.getUTCHours())}${pad2(date.getUTCMinutes())}${pad2(date.getUTCSeconds())}Z`;
  return { amzDate, dateStamp, epochSeconds: Math.floor(ms / 1000) };
}

function compareCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function resolveDownloadDisposition(input: { downloadFileName?: string; inline?: boolean }): string | undefined {
  if (input.downloadFileName !== undefined) {
    return buildSafeContentDisposition(input.downloadFileName, input.inline === true);
  }
  if (input.inline !== undefined) {
    return input.inline ? "inline" : "attachment";
  }
  return undefined;
}

/** Firma AWS SigV4 (Web Crypto HMAC-SHA256) sin SDK externo para URLs prefirmadas de Cloudflare R2. */
export async function signR2PresignedUrl(input: SignR2PresignedUrlInput): Promise<PresignedUrlResult> {
  const key = assertValidStorageKey(input.key);
  const bucketName = validateBucketName(input.bucketName);
  const accessKeyId = validateCredential(input.accessKeyId, "accessKeyId");
  const secretAccessKey = validateCredential(input.secretAccessKey, "secretAccessKey");
  const region = validateRegion(input.region);
  const endpoint = resolveR2Endpoint({
    ...(input.accountId !== undefined ? { accountId: input.accountId } : {}),
    ...(input.endpointUrl !== undefined ? { endpointUrl: input.endpointUrl } : {}),
    ...(input.allowInsecureLocalEndpoint !== undefined
      ? { allowInsecureLocalEndpoint: input.allowInsecureLocalEndpoint }
      : {}),
  });
  const defaultExpires =
    input.method === "PUT" ? DEFAULT_UPLOAD_PRESIGN_EXPIRES_SECONDS : DEFAULT_DOWNLOAD_PRESIGN_EXPIRES_SECONDS;
  const expiresInSeconds = assertValidPresignExpiresIn(input.expiresInSeconds, defaultExpires);
  const now = input.now === undefined ? new Date() : input.now;
  const { amzDate, dateStamp, epochSeconds } = formatAmzDate(now);
  const credentialScope = `${dateStamp}/${region}/${R2_S3_SERVICE}/aws4_request`;

  const signedHeaderMap = new Map<string, string>([["host", endpoint.host.toLowerCase()]]);
  const requiredHeaders: Record<string, string> = {};
  const extraQueryParams: Array<[string, string]> = [];

  if (input.method === "PUT") {
    const contentType = assertValidContentType(input.contentType);
    const contentLength = assertValidContentLength(input.contentLength);
    signedHeaderMap.set("content-type", contentType);
    signedHeaderMap.set("content-length", String(contentLength));
    requiredHeaders["content-type"] = contentType;
    requiredHeaders["content-length"] = String(contentLength);
  } else {
    const disposition = resolveDownloadDisposition({
      ...(input.downloadFileName !== undefined ? { downloadFileName: input.downloadFileName } : {}),
      ...(input.inline !== undefined ? { inline: input.inline } : {}),
    });
    if (disposition !== undefined) {
      extraQueryParams.push(["response-content-disposition", disposition]);
    }
    if (input.responseContentType !== undefined) {
      extraQueryParams.push(["response-content-type", assertValidContentType(input.responseContentType)]);
    }
  }

  const sortedHeaders = Array.from(signedHeaderMap.entries()).sort(([a], [b]) => compareCodePoint(a, b));
  const signedHeaders = sortedHeaders.map(([name]) => name).join(";");
  const canonicalHeaders = sortedHeaders.map(([name, value]) => `${name}:${value}\n`).join("");

  const baseSegments = endpoint.pathname.split("/").filter(Boolean);
  const pathSegments = [...baseSegments, bucketName, ...key.split("/")];
  const canonicalUri = `/${pathSegments.map(encodeRfc3986).join("/")}`;

  const queryParams: Array<[string, string]> = [
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", `${accessKeyId}/${credentialScope}`],
    ["X-Amz-Date", amzDate],
    ["X-Amz-Expires", String(expiresInSeconds)],
    ["X-Amz-SignedHeaders", signedHeaders],
    ...extraQueryParams,
  ];
  const encodedQuery = queryParams
    .map(([k, v]): [string, string] => [encodeRfc3986(k), encodeRfc3986(v)])
    .sort(([ka, va], [kb, vb]) => compareCodePoint(ka, kb) || compareCodePoint(va, vb));
  const canonicalQueryString = encodedQuery.map(([k, v]) => `${k}=${v}`).join("&");

  const canonicalRequest = [
    input.method,
    canonicalUri,
    canonicalQueryString,
    canonicalHeaders,
    signedHeaders,
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  try {
    const hashedCanonicalRequest = await sha256Hex(canonicalRequest);
    const stringToSign = ["AWS4-HMAC-SHA256", amzDate, credentialScope, hashedCanonicalRequest].join("\n");
    const kDate = await hmacSha256Raw(`AWS4${secretAccessKey}`, dateStamp);
    const kRegion = await hmacSha256Raw(kDate, region);
    const kService = await hmacSha256Raw(kRegion, R2_S3_SERVICE);
    const kSigning = await hmacSha256Raw(kService, "aws4_request");
    const signature = await hmacSha256Hex(kSigning, stringToSign);

    return {
      url: `${endpoint.origin}${canonicalUri}?${canonicalQueryString}&X-Amz-Signature=${signature}`,
      method: input.method,
      expiresAt: new Date((epochSeconds + expiresInSeconds) * 1000).toISOString(),
      requiredHeaders,
    };
  } catch (error) {
    if (error instanceof StorageValidationError) throw error;
    const rawReason = error instanceof Error ? error.message : "error criptográfico";
    throw new Error(`No se pudo firmar la URL de R2: ${redactSecrets(rawReason, [accessKeyId, secretAccessKey])}`);
  }
}

export function toStorageObjectHead(obj: R2ObjectLike): StorageObjectHead {
  const cacheControl = obj.httpMetadata?.cacheControl;
  const customMetadata = obj.customMetadata ? { ...obj.customMetadata } : undefined;
  return {
    key: obj.key,
    size: obj.size,
    contentType: obj.httpMetadata?.contentType ?? null,
    etag: obj.etag ?? null,
    uploadedAt: obj.uploaded instanceof Date ? obj.uploaded.toISOString() : null,
    ...(cacheControl !== undefined ? { cacheControl } : {}),
    ...(customMetadata !== undefined ? { customMetadata } : {}),
  };
}

export function validatePutInputs(key: string, body: Uint8Array, options: StoragePutOptions): {
  key: string;
  httpMetadata: R2HttpMetadataLike;
  customMetadata?: Record<string, string>;
} {
  const validKey = assertValidStorageKey(key);
  if (!(body instanceof Uint8Array)) {
    throw new StorageValidationError("El cuerpo del objeto debe ser un Uint8Array");
  }
  const contentType = assertValidContentType(options.contentType);
  const httpMetadata: R2HttpMetadataLike = { contentType };
  if (options.cacheControl !== undefined) {
    httpMetadata.cacheControl = assertValidStorageHeaderValue(options.cacheControl, "cacheControl");
  }
  if (options.contentDisposition !== undefined) {
    httpMetadata.contentDisposition = assertValidStorageHeaderValue(options.contentDisposition, "contentDisposition");
  }
  const customMetadata =
    options.customMetadata !== undefined ? assertValidCustomMetadata(options.customMetadata) : undefined;
  return {
    key: validKey,
    httpMetadata,
    ...(customMetadata !== undefined ? { customMetadata } : {}),
  };
}

export function deduplicateValidatedKeys(keys: readonly string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const rawKey of keys) {
    const validKey = assertValidStorageKey(rawKey);
    if (!seen.has(validKey)) {
      seen.add(validKey);
      unique.push(validKey);
    }
  }
  return unique;
}
