import "server-only";
import {
  DEFAULT_DOWNLOAD_PRESIGN_EXPIRES_SECONDS,
  DEFAULT_UPLOAD_PRESIGN_EXPIRES_SECONDS,
  StoragePreconditionError,
  StorageValidationError,
  assertValidContentLength,
  assertValidContentType,
  assertValidPresignExpiresIn,
  assertValidStorageByteRange,
  assertValidStorageKey,
  isValidStorageKey,
  type PresignedDownloadInput,
  type PresignedUploadInput,
  type PresignedUrlResult,
  type StorageByteRange,
  type StorageObjectBody,
  type StorageObjectHead,
  type StorageObjectStream,
  type StoragePort,
  type StoragePutOptions,
} from "@hubly/application";
import {
  CONTROL_RE,
  DEFAULT_MEMORY_BASE_URL,
  DIGITS_RE,
  HEX64_RE,
  bytesToHex,
  deduplicateValidatedKeys,
  encodeRfc3986,
  formatAmzDate,
  hmacSha256Hex,
  resolveDownloadDisposition,
  sha256Hex,
  timingSafeEqualAscii,
  validateCredential,
  validatePutInputs,
  validateR2EndpointUrl,
} from "./presign";
import type {
  InMemoryStorageAdapterOptions,
  VerifiedInMemoryPresignedUrl,
} from "./types";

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

  async getStream(key: string, range?: StorageByteRange): Promise<StorageObjectStream | null> {
    const validKey = assertValidStorageKey(key);
    const validRange = range !== undefined ? assertValidStorageByteRange(range) : undefined;
    const entry = this.#objects.get(validKey);
    if (!entry) return null;
    const head = this.#toHead(entry);
    let slice: Uint8Array;
    let effectiveRange: { offset: number; length: number } | undefined;
    if (validRange !== undefined) {
      const start = Math.min(validRange.offset, entry.bytes.byteLength);
      const end = validRange.length !== undefined
        ? Math.min(start + validRange.length, entry.bytes.byteLength)
        : entry.bytes.byteLength;
      slice = entry.bytes.slice(start, end);
      effectiveRange = { offset: start, length: slice.byteLength };
    } else {
      slice = entry.bytes.slice();
    }
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        if (slice.byteLength > 0) controller.enqueue(slice);
        controller.close();
      },
    });
    return {
      ...head,
      body,
      ...(effectiveRange !== undefined ? { range: effectiveRange } : {}),
    };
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
