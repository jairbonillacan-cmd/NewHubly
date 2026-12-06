import "server-only";
import {
  DEFAULT_DOWNLOAD_PRESIGN_EXPIRES_SECONDS,
  DEFAULT_UPLOAD_PRESIGN_EXPIRES_SECONDS,
  StoragePreconditionError,
  StorageValidationError,
  assertValidContentLength,
  assertValidContentType,
  assertValidCustomMetadata,
  assertValidPresignExpiresIn,
  assertValidStorageHeaderValue,
  assertValidStorageKey,
  buildSafeContentDisposition,
  isValidHostname,
  isValidStorageKey,
  type PresignedDownloadInput,
  type PresignedUploadInput,
  type PresignedUrlResult,
  type StorageObjectBody,
  type StorageObjectHead,
  type StoragePort,
  type StorageProvider,
  type StoragePutOptions,
} from "@hubly/application";

const CONTROL_RE = /[\u0000-\u001F\u007F-\u009F]/;
const SAFE_ENDPOINT_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const BUCKET_NAME_RE = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
const ACCOUNT_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,62}$/;
const REGION_RE = /^[a-z0-9-]{1,32}$/;
const DIGITS_RE = /^\d{1,16}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const DEFAULT_R2_REGION = "auto";
const R2_S3_SERVICE = "s3";
const R2_DELETE_BATCH_LIMIT = 1000;
const DEFAULT_MEMORY_BASE_URL = "https://storage.hubly.test";
const TEXT_ENCODER = new TextEncoder();

/** Tipado estructural 100 % compatible con `R2Bucket` de `@cloudflare/workers-types`. */
export interface R2HttpMetadataLike {
  contentType?: string;
  cacheControl?: string;
  contentDisposition?: string;
}

export interface R2ConditionalLike {
  etagMatches?: string;
  etagDoesNotMatch?: string;
  uploadedBefore?: Date;
  uploadedAfter?: Date;
  secondsGranularity?: boolean;
}

export interface R2PutOptionsLike {
  httpMetadata?: R2HttpMetadataLike;
  customMetadata?: Record<string, string>;
  onlyIf?: R2ConditionalLike;
}

export interface R2ObjectLike {
  readonly key: string;
  readonly size: number;
  readonly etag?: string;
  readonly uploaded?: Date;
  readonly httpMetadata?: R2HttpMetadataLike;
  readonly customMetadata?: Record<string, string>;
}

export interface R2ObjectBodyLike extends R2ObjectLike {
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface R2BucketBinding {
  head(key: string): Promise<R2ObjectLike | null>;
  get(key: string): Promise<R2ObjectBodyLike | null>;
  put(key: string, value: Uint8Array, options?: R2PutOptionsLike): Promise<R2ObjectLike | null>;
  delete(keys: string | string[]): Promise<void>;
}

export interface R2PresignConfig {
  bucketName: string;
  accessKeyId: string;
  secretAccessKey: string;
  accountId?: string;
  endpointUrl?: string;
  region?: string;
  allowInsecureLocalEndpoint?: boolean;
}

export interface R2StorageAdapterOptions {
  bucket: R2BucketBinding;
  presign?: R2PresignConfig;
  now?: () => Date;
}

export interface SignR2PresignedUrlBaseInput {
  bucketName: string;
  key: string;
  accessKeyId: string;
  secretAccessKey: string;
  accountId?: string;
  endpointUrl?: string;
  region?: string;
  expiresInSeconds?: number;
  now?: Date;
  allowInsecureLocalEndpoint?: boolean;
}

export interface SignR2PresignedPutInput extends SignR2PresignedUrlBaseInput {
  method: "PUT";
  contentType: string;
  contentLength: number;
}

export interface SignR2PresignedGetInput extends SignR2PresignedUrlBaseInput {
  method: "GET";
  downloadFileName?: string;
  inline?: boolean;
  responseContentType?: string;
}

export type SignR2PresignedUrlInput = SignR2PresignedPutInput | SignR2PresignedGetInput;

export interface InMemoryStorageAdapterOptions {
  baseUrl?: string;
  signingSecret?: string;
  now?: () => Date;
}

export interface VerifiedInMemoryPresignedUrl {
  valid: boolean;
  reason?: string;
  key?: string;
  method?: "PUT" | "GET";
  expiresAt?: string;
  contentType?: string;
  contentLength?: number;
  contentDisposition?: string;
  responseContentType?: string;
}

export interface StorageAdapterConfig {
  provider: StorageProvider;
  r2Bucket?: R2BucketBinding;
  r2Presign?: R2PresignConfig;
  memoryBaseUrl?: string;
  memorySigningSecret?: string;
  now?: () => Date;
}

function toBufferSource(data: Uint8Array | string): Uint8Array<ArrayBuffer> {
  const raw = typeof data === "string" ? TEXT_ENCODER.encode(data) : data;
  const copy = new Uint8Array(new ArrayBuffer(raw.byteLength));
  copy.set(raw);
  return copy;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", toBufferSource(data));
  return bytesToHex(new Uint8Array(digest));
}

async function hmacSha256Raw(key: Uint8Array | string, data: string): Promise<Uint8Array> {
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

async function hmacSha256Hex(key: Uint8Array | string, data: string): Promise<string> {
  return bytesToHex(await hmacSha256Raw(key, data));
}

function timingSafeEqualAscii(a: string, b: string): boolean {
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i += 1) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

function redactSecrets(message: string, secrets: readonly (string | null)[]): string {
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

function validateBucketName(raw: string): string {
  if (typeof raw !== "string" || CONTROL_RE.test(raw)) {
    throw new StorageValidationError("Nombre de bucket R2 inválido");
  }
  const name = raw.trim();
  if (!BUCKET_NAME_RE.test(name)) {
    throw new StorageValidationError("Nombre de bucket R2 inválido");
  }
  return name;
}

function validateAccountId(raw: string): string {
  if (typeof raw !== "string" || CONTROL_RE.test(raw)) {
    throw new StorageValidationError("accountId de Cloudflare R2 inválido");
  }
  const id = raw.trim();
  if (!ACCOUNT_ID_RE.test(id) || id.endsWith("-")) {
    throw new StorageValidationError("accountId de Cloudflare R2 inválido");
  }
  return id.toLowerCase();
}

function validateCredential(raw: string, label: string): string {
  if (typeof raw !== "string" || CONTROL_RE.test(raw)) {
    throw new StorageValidationError(`Credencial ${label} inválida para R2`);
  }
  const value = raw.trim();
  if (value.length === 0) {
    throw new StorageValidationError(`Falta credencial ${label} para R2`);
  }
  return value;
}

function validateRegion(raw: string | undefined): string {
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

function resolveR2Endpoint(input: {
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

function formatAmzDate(date: Date): { amzDate: string; dateStamp: string; epochSeconds: number } {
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

function resolveDownloadDisposition(input: { downloadFileName?: string; inline?: boolean }): string | undefined {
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

function toStorageObjectHead(obj: R2ObjectLike): StorageObjectHead {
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

function validatePutInputs(key: string, body: Uint8Array, options: StoragePutOptions): {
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

function deduplicateValidatedKeys(keys: readonly string[]): string[] {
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

export class R2StorageAdapter implements StoragePort {
  readonly #bucket: R2BucketBinding;
  readonly #accessKeyId: string | null;
  readonly #secretAccessKey: string | null;
  readonly #bucketName: string | null;
  readonly #endpoint: URL | null;
  readonly #region: string;
  readonly #allowInsecureLocalEndpoint: boolean;
  readonly #now: () => Date;

  constructor(options: R2StorageAdapterOptions) {
    const bucket = options?.bucket;
    if (
      !bucket ||
      typeof bucket.put !== "function" ||
      typeof bucket.get !== "function" ||
      typeof bucket.head !== "function" ||
      typeof bucket.delete !== "function"
    ) {
      throw new StorageValidationError("Falta el binding de Cloudflare R2 válido");
    }
    this.#bucket = bucket;
    this.#now = options.now ?? (() => new Date());

    if (options.presign !== undefined) {
      this.#bucketName = validateBucketName(options.presign.bucketName);
      this.#accessKeyId = validateCredential(options.presign.accessKeyId, "accessKeyId");
      this.#secretAccessKey = validateCredential(options.presign.secretAccessKey, "secretAccessKey");
      this.#region = validateRegion(options.presign.region);
      this.#allowInsecureLocalEndpoint = options.presign.allowInsecureLocalEndpoint === true;
      this.#endpoint = resolveR2Endpoint({
        ...(options.presign.accountId !== undefined ? { accountId: options.presign.accountId } : {}),
        ...(options.presign.endpointUrl !== undefined ? { endpointUrl: options.presign.endpointUrl } : {}),
        allowInsecureLocalEndpoint: this.#allowInsecureLocalEndpoint,
      });
    } else {
      this.#bucketName = null;
      this.#accessKeyId = null;
      this.#secretAccessKey = null;
      this.#region = DEFAULT_R2_REGION;
      this.#allowInsecureLocalEndpoint = false;
      this.#endpoint = null;
    }
  }

  #rethrowRedacted(action: string, error: unknown): never {
    if (error instanceof StorageValidationError || error instanceof StoragePreconditionError) {
      throw error;
    }
    const raw = error instanceof Error ? error.message : "error inesperado";
    const safe = redactSecrets(raw, [this.#accessKeyId, this.#secretAccessKey]);
    throw new Error(`Error de almacenamiento R2 al ${action}: ${safe}`);
  }

  #requirePresignCredentials(): {
    bucketName: string;
    accessKeyId: string;
    secretAccessKey: string;
    endpointUrl: string;
  } {
    if (!this.#bucketName || !this.#accessKeyId || !this.#secretAccessKey || !this.#endpoint) {
      throw new Error("Faltan las credenciales de firma R2 para generar URLs prefirmadas");
    }
    return {
      bucketName: this.#bucketName,
      accessKeyId: this.#accessKeyId,
      secretAccessKey: this.#secretAccessKey,
      endpointUrl: this.#endpoint.toString(),
    };
  }

  async put(key: string, body: Uint8Array, options: StoragePutOptions): Promise<StorageObjectHead> {
    const valid = validatePutInputs(key, body, options);
    const putOptions: R2PutOptionsLike = {
      httpMetadata: valid.httpMetadata,
      ...(valid.customMetadata !== undefined ? { customMetadata: valid.customMetadata } : {}),
      ...(options.onlyIfNotExists ? { onlyIf: { etagDoesNotMatch: "*" } } : {}),
    };
    try {
      const stored = await this.#bucket.put(valid.key, body, putOptions);
      if (stored === null) {
        if (options.onlyIfNotExists) {
          throw new StoragePreconditionError(valid.key);
        }
        throw new Error("R2 no devolvió metadatos tras guardar el objeto");
      }
      return toStorageObjectHead(stored);
    } catch (error) {
      this.#rethrowRedacted("guardar objeto", error);
    }
  }

  async get(key: string): Promise<StorageObjectBody | null> {
    const validKey = assertValidStorageKey(key);
    try {
      const obj = await this.#bucket.get(validKey);
      if (obj === null) return null;
      const bytes = new Uint8Array(await obj.arrayBuffer());
      return { ...toStorageObjectHead(obj), bytes };
    } catch (error) {
      this.#rethrowRedacted("leer objeto", error);
    }
  }

  async head(key: string): Promise<StorageObjectHead | null> {
    const validKey = assertValidStorageKey(key);
    try {
      const obj = await this.#bucket.head(validKey);
      return obj === null ? null : toStorageObjectHead(obj);
    } catch (error) {
      this.#rethrowRedacted("consultar metadatos", error);
    }
  }

  async delete(key: string): Promise<void> {
    const validKey = assertValidStorageKey(key);
    try {
      await this.#bucket.delete(validKey);
    } catch (error) {
      this.#rethrowRedacted("borrar objeto", error);
    }
  }

  async deleteMany(keys: readonly string[]): Promise<{ deleted: string[]; failed: string[] }> {
    const unique = deduplicateValidatedKeys(keys);
    const deleted: string[] = [];
    const failed: string[] = [];
    for (let i = 0; i < unique.length; i += R2_DELETE_BATCH_LIMIT) {
      const batch = unique.slice(i, i + R2_DELETE_BATCH_LIMIT);
      try {
        await this.#bucket.delete(batch);
        deleted.push(...batch);
      } catch {
        failed.push(...batch);
      }
    }
    return { deleted, failed };
  }

  async createPresignedUploadUrl(input: PresignedUploadInput): Promise<PresignedUrlResult> {
    const creds = this.#requirePresignCredentials();
    return signR2PresignedUrl({
      method: "PUT",
      bucketName: creds.bucketName,
      accessKeyId: creds.accessKeyId,
      secretAccessKey: creds.secretAccessKey,
      endpointUrl: creds.endpointUrl,
      region: this.#region,
      allowInsecureLocalEndpoint: this.#allowInsecureLocalEndpoint,
      key: input.key,
      contentType: input.contentType,
      contentLength: input.contentLength,
      ...(input.expiresInSeconds !== undefined ? { expiresInSeconds: input.expiresInSeconds } : {}),
      now: this.#now(),
    });
  }

  async createPresignedDownloadUrl(input: PresignedDownloadInput): Promise<PresignedUrlResult> {
    const creds = this.#requirePresignCredentials();
    return signR2PresignedUrl({
      method: "GET",
      bucketName: creds.bucketName,
      accessKeyId: creds.accessKeyId,
      secretAccessKey: creds.secretAccessKey,
      endpointUrl: creds.endpointUrl,
      region: this.#region,
      allowInsecureLocalEndpoint: this.#allowInsecureLocalEndpoint,
      key: input.key,
      ...(input.expiresInSeconds !== undefined ? { expiresInSeconds: input.expiresInSeconds } : {}),
      ...(input.downloadFileName !== undefined ? { downloadFileName: input.downloadFileName } : {}),
      ...(input.inline !== undefined ? { inline: input.inline } : {}),
      ...(input.responseContentType !== undefined ? { responseContentType: input.responseContentType } : {}),
      now: this.#now(),
    });
  }
}

interface StoredMemoryObject {
  key: string;
  bytes: Uint8Array;
  contentType: string;
  etag: string;
  uploadedAt: string;
  cacheControl?: string;
  contentDisposition?: string;
  customMetadata?: Record<string, string>;
}

function generateRandomSecretHex(): string {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

export class InMemoryStorageAdapter implements StoragePort {
  readonly #objects = new Map<string, StoredMemoryObject>();
  readonly #baseUrl: URL;
  readonly #basePathPrefix: string;
  readonly #signingSecret: string;
  readonly #now: () => Date;

  constructor(options?: InMemoryStorageAdapterOptions) {
    this.#baseUrl = validateR2EndpointUrl(options?.baseUrl ?? DEFAULT_MEMORY_BASE_URL, true);
    const trimmedPath = this.#baseUrl.pathname.replace(/\/+$/, "");
    this.#basePathPrefix = trimmedPath === "/" ? "" : trimmedPath;
    if (options?.signingSecret !== undefined) {
      this.#signingSecret = validateCredential(options.signingSecret, "signingSecret");
    } else {
      this.#signingSecret = generateRandomSecretHex();
    }
    this.#now = options?.now ?? (() => new Date());
  }

  clear(): void {
    this.#objects.clear();
  }

  keys(): string[] {
    return Array.from(this.#objects.keys());
  }

  has(key: string): boolean {
    return this.#objects.has(assertValidStorageKey(key));
  }

  #toHead(entry: StoredMemoryObject): StorageObjectHead {
    return {
      key: entry.key,
      size: entry.bytes.byteLength,
      contentType: entry.contentType,
      etag: entry.etag,
      uploadedAt: entry.uploadedAt,
      ...(entry.cacheControl !== undefined ? { cacheControl: entry.cacheControl } : {}),
      ...(entry.customMetadata !== undefined ? { customMetadata: { ...entry.customMetadata } } : {}),
    };
  }

  #signPayload(parts: {
    method: "PUT" | "GET";
    key: string;
    exp: string;
    contentType: string;
    contentLength: string;
    disposition: string;
    responseContentType: string;
  }): Promise<string> {
    const canonical = [
      parts.method,
      parts.key,
      parts.exp,
      parts.contentType,
      parts.contentLength,
      parts.disposition,
      parts.responseContentType,
    ].join("\n");
    return hmacSha256Hex(this.#signingSecret, canonical);
  }

  async put(key: string, body: Uint8Array, options: StoragePutOptions): Promise<StorageObjectHead> {
    const valid = validatePutInputs(key, body, options);
    if (options.onlyIfNotExists && this.#objects.has(valid.key)) {
      throw new StoragePreconditionError(valid.key);
    }
    const copy = new Uint8Array(body.byteLength);
    copy.set(body);
    const etag = await sha256Hex(copy);
    if (options.onlyIfNotExists && this.#objects.has(valid.key)) {
      throw new StoragePreconditionError(valid.key);
    }
    const nowDate = this.#now();
    if (!(nowDate instanceof Date) || !Number.isFinite(nowDate.getTime())) {
      throw new StorageValidationError("Fecha inválida para objeto de almacenamiento");
    }
    const entry: StoredMemoryObject = {
      key: valid.key,
      bytes: copy,
      contentType: valid.httpMetadata.contentType!,
      etag,
      uploadedAt: nowDate.toISOString(),
      ...(valid.httpMetadata.cacheControl !== undefined ? { cacheControl: valid.httpMetadata.cacheControl } : {}),
      ...(valid.httpMetadata.contentDisposition !== undefined
        ? { contentDisposition: valid.httpMetadata.contentDisposition }
        : {}),
      ...(valid.customMetadata !== undefined ? { customMetadata: { ...valid.customMetadata } } : {}),
    };
    this.#objects.set(valid.key, entry);
    return this.#toHead(entry);
  }

  async get(key: string): Promise<StorageObjectBody | null> {
    const entry = this.#objects.get(assertValidStorageKey(key));
    if (!entry) return null;
    const copy = new Uint8Array(entry.bytes.byteLength);
    copy.set(entry.bytes);
    return { ...this.#toHead(entry), bytes: copy };
  }

  async head(key: string): Promise<StorageObjectHead | null> {
    const entry = this.#objects.get(assertValidStorageKey(key));
    return entry ? this.#toHead(entry) : null;
  }

  async delete(key: string): Promise<void> {
    this.#objects.delete(assertValidStorageKey(key));
  }

  async deleteMany(keys: readonly string[]): Promise<{ deleted: string[]; failed: string[] }> {
    const unique = deduplicateValidatedKeys(keys);
    for (const key of unique) {
      this.#objects.delete(key);
    }
    return { deleted: unique, failed: [] };
  }

  async createPresignedUploadUrl(input: PresignedUploadInput): Promise<PresignedUrlResult> {
    const key = assertValidStorageKey(input.key);
    const contentType = assertValidContentType(input.contentType);
    const contentLength = assertValidContentLength(input.contentLength);
    const expiresInSeconds = assertValidPresignExpiresIn(
      input.expiresInSeconds,
      DEFAULT_UPLOAD_PRESIGN_EXPIRES_SECONDS,
    );
    const { epochSeconds } = formatAmzDate(this.#now());
    const expSec = epochSeconds + expiresInSeconds;
    const exp = String(expSec);
    const sig = await this.#signPayload({
      method: "PUT",
      key,
      exp,
      contentType,
      contentLength: String(contentLength),
      disposition: "",
      responseContentType: "",
    });
    const encodedPath = `${this.#basePathPrefix}/${key.split("/").map(encodeRfc3986).join("/")}`;
    const query = `method=PUT&exp=${exp}&ct=${encodeRfc3986(contentType)}&cl=${contentLength}&sig=${sig}`;
    return {
      url: `${this.#baseUrl.origin}${encodedPath}?${query}`,
      method: "PUT",
      expiresAt: new Date(expSec * 1000).toISOString(),
      requiredHeaders: { "content-type": contentType, "content-length": String(contentLength) },
    };
  }

  async createPresignedDownloadUrl(input: PresignedDownloadInput): Promise<PresignedUrlResult> {
    const key = assertValidStorageKey(input.key);
    const expiresInSeconds = assertValidPresignExpiresIn(
      input.expiresInSeconds,
      DEFAULT_DOWNLOAD_PRESIGN_EXPIRES_SECONDS,
    );
    const disposition = resolveDownloadDisposition({
      ...(input.downloadFileName !== undefined ? { downloadFileName: input.downloadFileName } : {}),
      ...(input.inline !== undefined ? { inline: input.inline } : {}),
    });
    const responseContentType =
      input.responseContentType !== undefined ? assertValidContentType(input.responseContentType) : undefined;
    const { epochSeconds } = formatAmzDate(this.#now());
    const expSec = epochSeconds + expiresInSeconds;
    const exp = String(expSec);
    const sig = await this.#signPayload({
      method: "GET",
      key,
      exp,
      contentType: "",
      contentLength: "",
      disposition: disposition ?? "",
      responseContentType: responseContentType ?? "",
    });
    const encodedPath = `${this.#basePathPrefix}/${key.split("/").map(encodeRfc3986).join("/")}`;
    const params = [`method=GET`, `exp=${exp}`];
    if (disposition !== undefined) params.push(`disposition=${encodeRfc3986(disposition)}`);
    if (responseContentType !== undefined) params.push(`rct=${encodeRfc3986(responseContentType)}`);
    params.push(`sig=${sig}`);
    return {
      url: `${this.#baseUrl.origin}${encodedPath}?${params.join("&")}`,
      method: "GET",
      expiresAt: new Date(expSec * 1000).toISOString(),
      requiredHeaders: {},
    };
  }

  async verifyPresignedUrl(
    rawUrl: string,
    method: "PUT" | "GET",
    headers?: Record<string, string>,
    now?: Date,
  ): Promise<VerifiedInMemoryPresignedUrl> {
    if (
      typeof rawUrl !== "string" ||
      rawUrl.length === 0 ||
      rawUrl !== rawUrl.trim() ||
      CONTROL_RE.test(rawUrl) ||
      rawUrl.includes("\\")
    ) {
      return { valid: false, reason: "URL prefirmada inválida" };
    }
    const schemeEnd = rawUrl.indexOf("://");
    if (schemeEnd === -1) {
      return { valid: false, reason: "URL prefirmada inválida" };
    }
    const hashIdx = rawUrl.indexOf("#", schemeEnd + 3);
    if (hashIdx !== -1) {
      return { valid: false, reason: "La URL prefirmada no puede contener fragmentos" };
    }
    const queryIdx = rawUrl.indexOf("?", schemeEnd + 3);
    const pathStart = rawUrl.indexOf("/", schemeEnd + 3);
    if (pathStart === -1 || (queryIdx !== -1 && pathStart > queryIdx)) {
      return { valid: false, reason: "Ruta de URL prefirmada no coincide" };
    }
    const rawAuthority = rawUrl.slice(schemeEnd + 3, pathStart);
    if (rawAuthority.includes("@")) {
      return { valid: false, reason: "La URL prefirmada no puede contener credenciales" };
    }
    const rawPath = queryIdx === -1 ? rawUrl.slice(pathStart) : rawUrl.slice(pathStart, queryIdx);
    if (rawPath.includes("//") || rawPath.includes("..") || /%2e/i.test(rawPath)) {
      return { valid: false, reason: "Clave de almacenamiento inválida" };
    }
    for (const seg of rawPath.split("/")) {
      if (seg === "." || seg === "..") {
        return { valid: false, reason: "Clave de almacenamiento inválida" };
      }
    }
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return { valid: false, reason: "URL prefirmada inválida" };
    }
    if (parsed.username !== "" || parsed.password !== "") {
      return { valid: false, reason: "La URL prefirmada no puede contener credenciales" };
    }
    if (parsed.origin !== this.#baseUrl.origin || parsed.hash) {
      return { valid: false, reason: "Origen de URL prefirmada no coincide" };
    }
    const prefix = `${this.#basePathPrefix}/`;
    if (rawPath !== parsed.pathname || !parsed.pathname.startsWith(prefix)) {
      return { valid: false, reason: "Ruta de URL prefirmada no coincide" };
    }
    let key: string;
    try {
      const decodedSegments: string[] = [];
      for (const segment of parsed.pathname.slice(prefix.length).split("/")) {
        const decoded = decodeURIComponent(segment);
        if (decoded === "." || decoded === ".." || decoded.includes("/") || decoded.includes("\\")) {
          return { valid: false, reason: "Clave de almacenamiento inválida" };
        }
        decodedSegments.push(decoded);
      }
      key = decodedSegments.join("/");
    } catch {
      return { valid: false, reason: "Clave codificada inválida" };
    }
    if (!isValidStorageKey(key)) {
      return { valid: false, reason: "Clave de almacenamiento inválida" };
    }
    const expectedPath = `${this.#basePathPrefix}/${key.split("/").map(encodeRfc3986).join("/")}`;
    if (rawPath !== expectedPath || parsed.pathname !== expectedPath) {
      return { valid: false, reason: "Ruta de URL prefirmada no coincide" };
    }
    const urlMethod = parsed.searchParams.get("method");
    if (urlMethod !== method) {
      return { valid: false, reason: "Método HTTP no coincide con la firma" };
    }
    const exp = parsed.searchParams.get("exp") ?? "";
    const sig = parsed.searchParams.get("sig") ?? "";
    if (!DIGITS_RE.test(exp) || !HEX64_RE.test(sig)) {
      return { valid: false, reason: "Parámetros de firma inválidos" };
    }
    const expSec = Number(exp);
    const checkNow = now === undefined ? this.#now() : now;
    if (!Number.isSafeInteger(expSec) || !(checkNow instanceof Date) || !Number.isFinite(checkNow.getTime())) {
      return { valid: false, reason: "Fecha de verificación inválida" };
    }
    if (checkNow.getTime() >= expSec * 1000) {
      return { valid: false, reason: "URL prefirmada caducada" };
    }

    const ct = parsed.searchParams.get("ct") ?? "";
    const cl = parsed.searchParams.get("cl") ?? "";
    const disposition = parsed.searchParams.get("disposition") ?? "";
    const rct = parsed.searchParams.get("rct") ?? "";

    const allowedKeys = new Set(
      method === "PUT" ? ["method", "exp", "ct", "cl", "sig"] : ["method", "exp", "disposition", "rct", "sig"],
    );
    const seenKeys = new Set<string>();
    for (const paramKey of parsed.searchParams.keys()) {
      if (!allowedKeys.has(paramKey) || seenKeys.has(paramKey)) {
        return { valid: false, reason: "Parámetro de consulta no autorizado o duplicado" };
      }
      seenKeys.add(paramKey);
    }

    const expectedSig = await this.#signPayload({
      method,
      key,
      exp,
      contentType: ct,
      contentLength: cl,
      disposition,
      responseContentType: rct,
    });
    if (!timingSafeEqualAscii(sig, expectedSig)) {
      return { valid: false, reason: "Firma HMAC inválida" };
    }

    const expiresAt = new Date(expSec * 1000).toISOString();
    if (method === "PUT") {
      if (!ct || !DIGITS_RE.test(cl)) {
        return { valid: false, reason: "Faltan restricciones de tipo o tamaño en la URL PUT" };
      }
      const normalizedHeaders = new Map<string, string>();
      if (headers) {
        for (const [k, v] of Object.entries(headers)) {
          normalizedHeaders.set(k.toLowerCase(), v.trim());
        }
      }
      const reqContentType = normalizedHeaders.get("content-type");
      if (!reqContentType || reqContentType.toLowerCase() !== ct.toLowerCase()) {
        return { valid: false, reason: "Cabecera content-type no coincide con la reserva firmada" };
      }
      const reqContentLength = normalizedHeaders.get("content-length");
      if (!reqContentLength || reqContentLength !== cl) {
        return { valid: false, reason: "Cabecera content-length no coincide con la reserva firmada" };
      }
      return {
        valid: true,
        key,
        method,
        expiresAt,
        contentType: ct,
        contentLength: Number(cl),
      };
    }

    return {
      valid: true,
      key,
      method,
      expiresAt,
      ...(disposition ? { contentDisposition: disposition } : {}),
      ...(rct ? { responseContentType: rct } : {}),
    };
  }
}

export function createStorageAdapter(config: StorageAdapterConfig): StoragePort {
  switch (config.provider) {
    case "r2":
      if (!config.r2Bucket) {
        throw new Error("Falta r2Bucket para el proveedor r2");
      }
      return new R2StorageAdapter({
        bucket: config.r2Bucket,
        ...(config.r2Presign !== undefined ? { presign: config.r2Presign } : {}),
        ...(config.now !== undefined ? { now: config.now } : {}),
      });
    case "memory":
      return new InMemoryStorageAdapter({
        ...(config.memoryBaseUrl !== undefined ? { baseUrl: config.memoryBaseUrl } : {}),
        ...(config.memorySigningSecret !== undefined ? { signingSecret: config.memorySigningSecret } : {}),
        ...(config.now !== undefined ? { now: config.now } : {}),
      });
    default: {
      const unknownProvider: never = config.provider;
      throw new Error(`Proveedor de almacenamiento no soportado: ${String(unknownProvider)}`);
    }
  }
}
