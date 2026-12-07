// Puerto de almacenamiento privado, claves canónicas y validaciones puras (ADR 0008, ADR 0012, ADR 0015).

export type StorageProvider = "r2" | "memory";

export const STORAGE_KEY_MAX_BYTES = 1024;
export const STORAGE_MIN_PRESIGN_EXPIRES_SECONDS = 1;
export const STORAGE_MAX_PRESIGN_EXPIRES_SECONDS = 3600;
export const DEFAULT_UPLOAD_PRESIGN_EXPIRES_SECONDS = 600;
export const DEFAULT_DOWNLOAD_PRESIGN_EXPIRES_SECONDS = 3600;
export const QUARANTINE_KEY_PREFIX = "quarantine/";

export interface StorageObjectHead {
  key: string;
  size: number;
  contentType: string | null;
  etag: string | null;
  uploadedAt: string | null;
  cacheControl?: string | null;
  customMetadata?: Record<string, string>;
}

export interface StorageObjectBody extends StorageObjectHead {
  bytes: Uint8Array;
}

export interface StorageByteRange {
  offset: number;
  length?: number | undefined;
}

/** Interfaz estructural compatible con Web `ReadableStream<Uint8Array>` sin acoplar `@hubly/application` al DOM ni a Node. */
export interface StorageReadableStreamReader {
  read(): Promise<{ done: boolean; value?: Uint8Array | undefined }>;
  releaseLock(): void;
  cancel(reason?: unknown): Promise<void>;
}

export interface StorageReadableStream {
  readonly locked: boolean;
  cancel(reason?: unknown): Promise<void>;
  getReader(options?: never): StorageReadableStreamReader;
}

export interface StorageObjectStream extends StorageObjectHead {
  body: StorageReadableStream;
  /** Rango efectivamente entregado cuando se solicitó `range`. */
  range?: { offset: number; length: number } | undefined;
}

export type ParsedHttpByteRange =
  | { kind: "none" }
  | { kind: "valid"; start: number; end: number; offset: number; length: number }
  | { kind: "unsatisfiable" };

export interface StoragePutOptions {
  contentType: string;
  cacheControl?: string;
  contentDisposition?: string;
  customMetadata?: Record<string, string>;
  onlyIfNotExists?: boolean;
}

export interface PresignedUploadInput {
  key: string;
  contentType: string;
  contentLength: number;
  expiresInSeconds?: number;
}

export interface PresignedDownloadInput {
  key: string;
  expiresInSeconds?: number;
  downloadFileName?: string;
  inline?: boolean;
  responseContentType?: string;
}

export interface PresignedUrlResult {
  url: string;
  method: "PUT" | "GET";
  expiresAt: string;
  /** Cabeceras firmadas requeridas. En navegador, `content-length` se satisface con el tamaño exacto del `body` (`File`/`Blob`/`Uint8Array`). */
  requiredHeaders: Record<string, string>;
}

export interface StoragePort {
  put(key: string, body: Uint8Array, options: StoragePutOptions): Promise<StorageObjectHead>;
  get(key: string): Promise<StorageObjectBody | null>;
  getStream(key: string, range?: StorageByteRange): Promise<StorageObjectStream | null>;
  head(key: string): Promise<StorageObjectHead | null>;
  delete(key: string): Promise<void>;
  deleteMany(keys: readonly string[]): Promise<{ deleted: string[]; failed: string[] }>;
  createPresignedUploadUrl(input: PresignedUploadInput): Promise<PresignedUrlResult>;
  createPresignedDownloadUrl(input: PresignedDownloadInput): Promise<PresignedUrlResult>;
}

export class StorageValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StorageValidationError";
  }
}

export class StoragePreconditionError extends Error {
  readonly key: string;
  constructor(key: string, message = "El objeto de almacenamiento ya existe") {
    super(message);
    this.name = "StoragePreconditionError";
    this.key = key;
  }
}

const CONTROL_RE = /[\u0000-\u001F\u007F-\u009F]/;
const ASCII_HEADER_VALUE_RE = /^[ -~]+$/;
const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MIME_TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}$/;
const MIME_PARAM_VALUE_RE = /^[A-Za-z0-9._+-]{1,128}$/;
const METADATA_KEY_RE = /^[A-Za-z0-9._-]{1,128}$/;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const HEADER_VALUE_MAX_BYTES = 1024;
const FILENAME_MAX_LENGTH = 255;

function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export function isValidStorageUuid(value: string): boolean {
  return typeof value === "string" && value.length === 36 && UUID_RE.test(value);
}

function assertUuid(value: string, label: string): string {
  if (!isValidStorageUuid(value)) {
    throw new StorageValidationError(`Identificador ${label} inválido para clave de almacenamiento`);
  }
  return value.toLowerCase();
}

export function isValidStorageKey(key: string): boolean {
  if (typeof key !== "string" || key.length === 0) return false;
  if (CONTROL_RE.test(key)) return false;
  if (key.startsWith("/") || key.endsWith("/") || key.includes("\\")) return false;
  const byteLen = utf8ByteLength(key);
  if (byteLen === 0 || byteLen > STORAGE_KEY_MAX_BYTES) return false;
  const segments = key.split("/");
  for (const segment of segments) {
    if (segment.length === 0 || segment === "." || segment === ".." || !SAFE_SEGMENT_RE.test(segment)) {
      return false;
    }
  }
  return true;
}

export function assertValidStorageKey(key: string): string {
  if (!isValidStorageKey(key)) {
    throw new StorageValidationError("La clave de almacenamiento no es válida");
  }
  return key;
}

/** Prefijo raíz `quarantine/` compatible con una única Object Lifecycle Rule de 24 h en R2 (ADR 0015). */
export function chatAttachmentQuarantineKey(
  workspaceId: string,
  conversationId: string,
  attachmentId: string,
): string {
  const ws = assertUuid(workspaceId, "workspaceId");
  const conv = assertUuid(conversationId, "conversationId");
  const att = assertUuid(attachmentId, "attachmentId");
  return `${QUARANTINE_KEY_PREFIX}${ws}/${conv}/${att}`;
}

/** Ruta definitiva de adjunto, idéntica a la restricción `CHECK` en `0002_chat_d1.sql`. */
export function chatAttachmentFinalKey(
  workspaceId: string,
  conversationId: string,
  attachmentId: string,
): string {
  const ws = assertUuid(workspaceId, "workspaceId");
  const conv = assertUuid(conversationId, "conversationId");
  const att = assertUuid(attachmentId, "attachmentId");
  return `${ws}/${conv}/${att}`;
}

export function userAvatarKey(userId: string): string {
  return `avatars/${assertUuid(userId, "userId")}/foto`;
}

export function userWallpaperKey(userId: string): string {
  return `wallpapers/${assertUuid(userId, "userId")}/fondo`;
}

/** Prefijo de cuarentena para biblioteca de medios por marca, cubierto por la Object Lifecycle Rule de 24 h (ADR 0015, ADR 0017). */
export function brandMediaQuarantineKey(workspaceId: string, assetId: string): string {
  const ws = assertUuid(workspaceId, "workspaceId");
  const id = assertUuid(assetId, "assetId");
  return `${QUARANTINE_KEY_PREFIX}${ws}/media/${id}`;
}

/** Clave definitiva de activo de medio por marca en R2 (ADR 0017 §2). */
export function brandMediaFinalKey(workspaceId: string, assetId: string): string {
  const ws = assertUuid(workspaceId, "workspaceId");
  const id = assertUuid(assetId, "assetId");
  return `media/${ws}/${id}`;
}

/** Valida `StorageByteRange` antes de pedir un tramo a R2 o memoria. */
export function assertValidStorageByteRange(range: StorageByteRange): { offset: number; length?: number } {
  if (!Number.isSafeInteger(range.offset) || range.offset < 0) {
    throw new StorageValidationError("El desplazamiento de rango (offset) debe ser un entero >= 0");
  }
  if (range.length !== undefined && (!Number.isSafeInteger(range.length) || range.length < 1)) {
    throw new StorageValidationError("La longitud de rango (length) debe ser un entero >= 1");
  }
  return range.length !== undefined ? { offset: range.offset, length: range.length } : { offset: range.offset };
}

/**
 * Parsea una cabecera HTTP `Range` de un solo rango (`bytes=start-end`, `bytes=start-`, `bytes=-suffix`) conforme a RFC 9110.
 * Rechaza multi-rangos o formatos inválidos devolviendo `unsatisfiable` para fallar cerrado con `416`.
 */
export function parseHttpByteRange(header: string | null | undefined, totalSize: number): ParsedHttpByteRange {
  if (header === null || header === undefined || header.trim() === "") return { kind: "none" };
  if (!Number.isSafeInteger(totalSize) || totalSize <= 0) return { kind: "unsatisfiable" };
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match) return { kind: "unsatisfiable" };
  const [, rawStart = "", rawEnd = ""] = match;
  if (!rawStart && !rawEnd) return { kind: "unsatisfiable" };
  if (!rawStart) {
    const suffix = Number(rawEnd);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { kind: "unsatisfiable" };
    const start = Math.max(0, totalSize - suffix);
    const end = totalSize - 1;
    return { kind: "valid", start, end, offset: start, length: end - start + 1 };
  }
  const start = Number(rawStart);
  if (!Number.isSafeInteger(start) || start < 0 || start >= totalSize) return { kind: "unsatisfiable" };
  const end = rawEnd ? Math.min(Number(rawEnd), totalSize - 1) : totalSize - 1;
  if (!Number.isSafeInteger(end) || end < start) return { kind: "unsatisfiable" };
  return { kind: "valid", start, end, offset: start, length: end - start + 1 };
}

export function isQuarantineKey(key: string): boolean {
  return isValidStorageKey(key) && key.startsWith(QUARANTINE_KEY_PREFIX);
}

export function assertValidPresignExpiresIn(
  expiresInSeconds: number | undefined,
  defaultSeconds: number,
): number {
  const resolved = expiresInSeconds ?? defaultSeconds;
  if (
    typeof resolved !== "number" ||
    !Number.isInteger(resolved) ||
    resolved < STORAGE_MIN_PRESIGN_EXPIRES_SECONDS ||
    resolved > STORAGE_MAX_PRESIGN_EXPIRES_SECONDS
  ) {
    throw new StorageValidationError(
      `expiresInSeconds debe ser un entero entre ${STORAGE_MIN_PRESIGN_EXPIRES_SECONDS} y ${STORAGE_MAX_PRESIGN_EXPIRES_SECONDS}`,
    );
  }
  return resolved;
}

export function assertValidContentLength(contentLength: number): number {
  if (typeof contentLength !== "number" || !Number.isSafeInteger(contentLength) || contentLength < 1) {
    throw new StorageValidationError("contentLength debe ser un entero positivo válido");
  }
  return contentLength;
}

export function assertValidContentType(rawContentType: string): string {
  if (typeof rawContentType !== "string" || CONTROL_RE.test(rawContentType)) {
    throw new StorageValidationError("El tipo de contenido (contentType) no es válido");
  }
  const trimmed = rawContentType.trim();
  if (trimmed.length === 0 || trimmed.length > 255) {
    throw new StorageValidationError("El tipo de contenido (contentType) no es válido");
  }
  const parts = trimmed.split(";");
  const mediaType = (parts[0] ?? "").trim();
  const slash = mediaType.indexOf("/");
  if (slash <= 0 || slash !== mediaType.lastIndexOf("/")) {
    throw new StorageValidationError("El tipo de contenido (contentType) no es válido");
  }
  const type = mediaType.slice(0, slash);
  const subtype = mediaType.slice(slash + 1);
  if (!MIME_TOKEN_RE.test(type) || !MIME_TOKEN_RE.test(subtype)) {
    throw new StorageValidationError("El tipo de contenido (contentType) no es válido");
  }
  const normalizedParams: string[] = [];
  for (let i = 1; i < parts.length; i += 1) {
    const param = (parts[i] ?? "").trim();
    const eq = param.indexOf("=");
    if (eq <= 0 || eq === param.length - 1) {
      throw new StorageValidationError("El tipo de contenido (contentType) no es válido");
    }
    const pName = param.slice(0, eq).trim();
    const pVal = param.slice(eq + 1).trim();
    if (!MIME_TOKEN_RE.test(pName) || !MIME_PARAM_VALUE_RE.test(pVal)) {
      throw new StorageValidationError("El tipo de contenido (contentType) no es válido");
    }
    normalizedParams.push(`${pName.toLowerCase()}=${pVal}`);
  }
  const base = `${type.toLowerCase()}/${subtype.toLowerCase()}`;
  return normalizedParams.length > 0 ? `${base}; ${normalizedParams.join("; ")}` : base;
}

export function assertValidStorageHeaderValue(value: string, fieldName: string): string {
  if (typeof value !== "string" || !ASCII_HEADER_VALUE_RE.test(value)) {
    throw new StorageValidationError(`Valor inválido para ${fieldName}`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > HEADER_VALUE_MAX_BYTES) {
    throw new StorageValidationError(`Valor inválido para ${fieldName}`);
  }
  return trimmed;
}

export function assertValidCustomMetadata(
  metadata: Record<string, string>,
): Record<string, string> {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    throw new StorageValidationError("customMetadata debe ser un diccionario de texto");
  }
  const clean: Record<string, string> = {};
  for (const key of Object.keys(metadata)) {
    if (FORBIDDEN_KEYS.has(key) || !METADATA_KEY_RE.test(key)) {
      throw new StorageValidationError("Clave inválida en customMetadata");
    }
    const value = metadata[key];
    if (typeof value !== "string" || CONTROL_RE.test(value) || utf8ByteLength(value) > HEADER_VALUE_MAX_BYTES) {
      throw new StorageValidationError("Valor inválido en customMetadata");
    }
    clean[key] = value;
  }
  return clean;
}

function encodeRfc5987(value: string): string {
  let encoded: string;
  try {
    encoded = encodeURIComponent(value);
  } catch {
    throw new StorageValidationError("El nombre de archivo no es válido");
  }
  return encoded.replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function sanitizeAsciiFallbackFileName(name: string): string {
  let out = "";
  for (let i = 0; i < name.length; i += 1) {
    const code = name.charCodeAt(i);
    const ch = name.charAt(i);
    if (
      code >= 0x20 &&
      code <= 0x7e &&
      ch !== '"' &&
      ch !== "\\" &&
      ch !== ";" &&
      ch !== "/" &&
      ch !== "<" &&
      ch !== ">" &&
      ch !== ":" &&
      ch !== "|" &&
      ch !== "?" &&
      ch !== "*"
    ) {
      out += ch;
    } else {
      out += "_";
    }
  }
  const cleaned = out.trim();
  return cleaned.length > 0 && cleaned !== "." && cleaned !== ".." ? cleaned : "archivo";
}

/** Construye `Content-Disposition` seguro (RFC 6266 + RFC 5987) rechazando controles C0/DEL/C1 y CRLF. */
export function buildSafeContentDisposition(fileName: string, inline = false): string {
  if (typeof fileName !== "string" || CONTROL_RE.test(fileName)) {
    throw new StorageValidationError("El nombre de archivo no es válido");
  }
  const trimmed = fileName.trim();
  if (trimmed.length === 0 || trimmed.length > FILENAME_MAX_LENGTH || trimmed === "." || trimmed === "..") {
    throw new StorageValidationError("El nombre de archivo no es válido");
  }
  const safeUtf8 = trimmed.replace(/[/\\]/g, "_");
  const fallback = sanitizeAsciiFallbackFileName(safeUtf8);
  const encoded = encodeRfc5987(safeUtf8);
  const disposition = inline ? "inline" : "attachment";
  return `${disposition}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
