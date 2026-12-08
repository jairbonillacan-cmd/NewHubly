// Puertos, criptografía Web Crypto y servicios del portal de aprobación del cliente sin cuenta (ADR 0018 §2 y §4).
import {
  approvalTokenSchema,
  createApprovalLinkSchema,
  publicApprovalDecisionSchema,
  publicApprovalViewSchema,
  revokeApprovalLinkSchema,
  withdrawFromApprovalSchema,
} from '@hubly/contracts';
import {
  APPROVAL_MEDIA_URL_TTL_MS,
  APPROVAL_TOKEN_BYTES,
  APPROVAL_TOKEN_LENGTH,
  approvalLinkExpiresAt,
  canIssueApprovalLink,
  type ApprovalDecision,
  type ApprovalDecisionRecord,
  type ApprovalHubSummary,
  type ApprovalLinkPieceState,
  type ApprovalLinkSummary,
  type ContentPiece,
  type ContentPieceStatus,
  type PublicApprovalMediaItem,
  type PublicApprovalMediaObject,
  type PublicApprovalPiece,
  type PublicApprovalPortalView,
  type WorkspaceKind,
  type WorkspaceRole,
} from '@hubly/domain';

export type {
  ApprovalDecision,
  ApprovalDecisionRecord,
  ApprovalHubChangesItem,
  ApprovalHubExpiredItem,
  ApprovalHubSummary,
  ApprovalLinkPieceRecord,
  ApprovalLinkPieceState,
  ApprovalLinkSummary,
  PublicApprovalMediaItem,
  PublicApprovalMediaObject,
  PublicApprovalPiece,
  PublicApprovalPieceDecision,
  PublicApprovalPortalView,
} from '@hubly/domain';

/** Reglas puras que la UI del equipo necesita para no ofrecer acciones que el servidor rechazaría (ADR 0018 PR 5b). */
export {
  APPROVAL_EMAIL_MAX_PER_DAY,
  APPROVAL_EMAIL_MAX_PER_HOUR,
  APPROVAL_EMAIL_USER_MAX_PER_DAY,
  APPROVAL_EMAIL_USER_MAX_PER_HOUR,
  APPROVAL_LINK_LABEL_MAX,
  APPROVAL_LINK_MAX_PIECES,
  APPROVAL_LINK_TTL_DEFAULT_DAYS,
  APPROVAL_LINK_TTL_MAX_DAYS,
  canIssueApprovalLink,
  isApprovalLinkLive,
} from '@hubly/domain';

export const APPROVAL_MEDIA_HKDF_INFO = 'hubly-approval-media-v1';
export const DEFAULT_APPROVAL_PUBLIC_PATH = '/aprobar';
export const DEFAULT_APPROVAL_MEDIA_BASE_PATH = '/api/aprobacion/media';

const MIN_SIGNING_SECRET_LENGTH = 32;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_LOWER_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EXP_DIGITS_RE = /^\d{1,15}$/;
const APPROVAL_MEDIA_CLOCK_SKEW_MS = 60_000;

/** Quita las `/` finales sin regex (CodeQL: `/\/+$/` es polinómico con muchas `/`). */
export function trimTrailingSlashes(path: string): string {
  let end = path.length;
  while (end > 0 && path.charCodeAt(end - 1) === 47) end--;
  return path.slice(0, end);
}
const HMAC_SIG_LENGTH = 43; // 32 bytes (SHA-256) en base64url sin relleno

export type ApprovalErrorCode = 'UNAUTHENTICATED' | 'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT' | 'VALIDATION' | 'PILOT_DISABLED';

export class ApprovalAccessError extends Error {
  readonly code: 'UNAUTHENTICATED' | 'FORBIDDEN' | 'NOT_FOUND' | 'PILOT_DISABLED';
  constructor(code: 'UNAUTHENTICATED' | 'FORBIDDEN' | 'NOT_FOUND' | 'PILOT_DISABLED' = 'FORBIDDEN', message?: string) {
    super(
      message ??
        (code === 'UNAUTHENTICATED'
          ? 'Sesión no autenticada.'
          : code === 'PILOT_DISABLED'
            ? 'El módulo de aprobación del cliente no está habilitado en este espacio.'
            : code === 'NOT_FOUND'
              ? 'El recurso de aprobación solicitado no está disponible.'
              : 'No tienes permisos para gestionar enlaces de aprobación del cliente.'),
    );
    this.name = 'ApprovalAccessError';
    this.code = code;
  }
}

export class ApprovalRequestError extends Error {
  readonly code: 'VALIDATION' | 'CONFLICT';
  constructor(code: 'VALIDATION' | 'CONFLICT' = 'VALIDATION', message?: string) {
    super(
      message ??
        (code === 'CONFLICT'
          ? 'Conflicto con el estado actual de la aprobación del cliente.'
          : 'Datos inválidos para la operación de aprobación del cliente.'),
    );
    this.name = 'ApprovalRequestError';
    this.code = code;
  }
}

export interface ApprovalServiceContext {
  userId: string | null;
  workspaceId: string;
  workspaceKind: WorkspaceKind;
  role: WorkspaceRole | null;
  enabled: boolean;
}

export interface IssueApprovalLinkRepoInput {
  workspaceId: string;
  linkId: string;
  tokenHash: string;
  label: string | null;
  createdAt: string;
  expiresAt: string;
  pieceIds: readonly string[];
}

export interface IssuedApprovalLink {
  link: ApprovalLinkSummary;
  /** Token en claro mostrado una sola vez al emisor. Jamás se persiste ni se vuelve a devolver. */
  rawToken: string;
  approvalPath: string;
  /** Correo opcional validado para enviar el enlace vía `EmailPort` (jamás persistido en D1). */
  recipientEmail?: string;
}

export interface ListApprovalLinksOptions {
  pieceId?: string;
  onlyLive?: boolean;
  limit?: number;
}

export interface ApprovalLinkRepository {
  issueLink(input: IssueApprovalLinkRepoInput): Promise<ApprovalLinkSummary>;
  listLinks(workspaceId: string, options?: ListApprovalLinksOptions): Promise<ApprovalLinkSummary[]>;
  listLinksForPieces?(workspaceId: string, pieceIds: readonly string[]): Promise<ApprovalLinkSummary[]>;
  /** Cuenta enlaces creados en el espacio desde `sinceIso` (incluidos revocados) para limitar envíos de correo (ADR 0020). */
  countLinksCreatedSince?(workspaceId: string, sinceIso: string): Promise<number>;
  /** Cuenta enlaces creados por la persona autenticada en todos sus espacios desde `sinceIso` (cierra rotación entre agencias, ADR 0020). */
  countLinksCreatedByCurrentUserSince?(sinceIso: string): Promise<number>;
  listPieceDecisions(workspaceId: string, pieceId: string): Promise<ApprovalDecisionRecord[]>;
  listDecisionsForPieces(workspaceId: string, pieceIds: readonly string[]): Promise<Record<string, ApprovalDecisionRecord[]>>;
  listHubApprovalSummary(workspaceId: string, nowIso: string, limit?: number): Promise<ApprovalHubSummary>;
  revokeLink(input: { workspaceId: string; linkId: string; revokedAt: string }): Promise<ApprovalLinkSummary | null>;
  withdrawPiece(input: { workspaceId: string; pieceId: string; withdrawnAt: string }): Promise<ContentPiece | null>;
}

export interface RecordPublicApprovalDecisionInput {
  tokenHash: string;
  pieceId: string;
  decisionId: string;
  decision: ApprovalDecision;
  reviewerName: string;
  comment: string | null;
  decidedAt: string;
}

export type RecordPublicApprovalDecisionResult =
  | { status: 'recorded'; linkId: string; decision: ApprovalDecisionRecord; pieceStatus: ContentPieceStatus }
  | { status: 'link_unavailable' }
  | { status: 'piece_not_found' }
  | { status: 'already_decided'; currentState: ApprovalLinkPieceState };

export interface ApprovalPublicRepository {
  findLiveLinkByTokenHash(tokenHash: string): Promise<PublicApprovalPortalView | null>;
  recordDecision(input: RecordPublicApprovalDecisionInput): Promise<RecordPublicApprovalDecisionResult>;
  resolveLiveMediaObject(linkId: string, assetId: string): Promise<PublicApprovalMediaObject | null>;
}

export interface PublicApprovalMediaViewItem extends PublicApprovalMediaItem {
  url: string;
}

export interface PublicApprovalPieceView extends Omit<PublicApprovalPiece, 'media'> {
  media: PublicApprovalMediaViewItem[];
}

export interface PublicApprovalSignedPortalView extends Omit<PublicApprovalPortalView, 'pieces'> {
  pieces: PublicApprovalPieceView[];
}

/** Interfaz estructural mínima de Web Crypto (estándar en Node 20+, workerd y navegadores) sin acoplar `@hubly/application` al DOM ni a Node. */
interface WebCryptoKeyLike {
  readonly type: string;
}

interface WebCryptoSubtleLike {
  digest(algorithm: 'SHA-256', data: Uint8Array): Promise<ArrayBuffer>;
  importKey(
    format: 'raw',
    keyData: Uint8Array,
    algorithm: 'HKDF',
    extractable: false,
    keyUsages: readonly ['deriveKey'],
  ): Promise<WebCryptoKeyLike>;
  deriveKey(
    algorithm: { name: 'HKDF'; hash: 'SHA-256'; salt: Uint8Array; info: Uint8Array },
    baseKey: WebCryptoKeyLike,
    derivedKeyType: { name: 'HMAC'; hash: 'SHA-256'; length: 256 },
    extractable: false,
    keyUsages: readonly ['sign', 'verify'],
  ): Promise<WebCryptoKeyLike>;
  sign(algorithm: 'HMAC', key: WebCryptoKeyLike, data: Uint8Array): Promise<ArrayBuffer>;
  verify(algorithm: 'HMAC', key: WebCryptoKeyLike, signature: Uint8Array, data: Uint8Array): Promise<boolean>;
}

interface WebCryptoLike {
  getRandomValues<T extends Uint8Array>(array: T): T;
  randomUUID(): string;
  readonly subtle: WebCryptoSubtleLike;
}

function getWebCrypto(): WebCryptoLike {
  const api = (globalThis as unknown as { crypto?: WebCryptoLike }).crypto;
  if (!api || typeof api.getRandomValues !== 'function' || typeof api.randomUUID !== 'function' || !api.subtle) {
    throw new Error('Web Crypto API no disponible en este entorno');
  }
  return api;
}

/** Codificación UTF-8 pura (sin depender de tipos DOM/Node). */
function utf8Encode(input: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < input.length; i += 1) {
    let cp = input.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < input.length) {
      const next = input.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (next - 0xdc00);
        i += 1;
      }
    }
    if (cp <= 0x7f) {
      bytes.push(cp);
    } else if (cp <= 0x7ff) {
      bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    } else if (cp <= 0xffff) {
      bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else {
      bytes.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f),
      );
    }
  }
  return new Uint8Array(bytes);
}

const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const BASE64URL_LOOKUP = new Int8Array(128).fill(-1);
for (let i = 0; i < BASE64URL_ALPHABET.length; i += 1) {
  BASE64URL_LOOKUP[BASE64URL_ALPHABET.charCodeAt(i)] = i;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!;
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1]! : 0;
    const b2 = has2 ? bytes[i + 2]! : 0;
    out += BASE64URL_ALPHABET[b0 >> 2]!;
    out += BASE64URL_ALPHABET[((b0 & 0x03) << 4) | (b1 >> 4)]!;
    if (has1) out += BASE64URL_ALPHABET[((b1 & 0x0f) << 2) | (b2 >> 6)]!;
    if (has2) out += BASE64URL_ALPHABET[b2 & 0x3f]!;
  }
  return out;
}

function base64UrlToBytes(input: string): Uint8Array | null {
  const rem = input.length % 4;
  if (input.length === 0 || rem === 1) return null;
  const outLen = Math.floor((input.length * 3) / 4);
  const bytes = new Uint8Array(outLen);
  let outPos = 0;
  for (let i = 0; i < input.length; i += 4) {
    const c0 = input.charCodeAt(i);
    const c1 = input.charCodeAt(i + 1);
    const v0 = c0 < 128 ? BASE64URL_LOOKUP[c0]! : -1;
    const v1 = c1 < 128 ? BASE64URL_LOOKUP[c1]! : -1;
    if (v0 < 0 || v1 < 0) return null;

    const has2 = i + 2 < input.length;
    const has3 = i + 3 < input.length;
    const c2 = has2 ? input.charCodeAt(i + 2) : -1;
    const c3 = has3 ? input.charCodeAt(i + 3) : -1;
    const v2 = has2 ? (c2 < 128 ? BASE64URL_LOOKUP[c2]! : -1) : 0;
    const v3 = has3 ? (c3 < 128 ? BASE64URL_LOOKUP[c3]! : -1) : 0;
    if ((has2 && v2 < 0) || (has3 && v3 < 0)) return null;

    bytes[outPos++] = (v0 << 2) | (v1 >> 4);
    if (has2) bytes[outPos++] = ((v1 & 0x0f) << 4) | (v2 >> 2);
    if (has3) bytes[outPos++] = ((v2 & 0x03) << 6) | v3;
  }
  // Comprueba forma canónica para rechazar alteraciones en los bits de relleno no usados.
  return bytesToBase64Url(bytes) === input ? bytes : null;
}

function bytesToHexLower(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i]!.toString(16).padStart(2, '0');
  }
  return hex;
}

/** Genera un token CSPRNG de 32 bytes codificado en base64url sin relleno (43 caracteres exactos). */
export function generateApprovalToken(): string {
  const bytes = new Uint8Array(APPROVAL_TOKEN_BYTES);
  getWebCrypto().getRandomValues(bytes);
  const token = bytesToBase64Url(bytes);
  if (token.length !== APPROVAL_TOKEN_LENGTH) {
    throw new Error('Longitud inesperada del token de aprobación');
  }
  return token;
}

/** Calcula el hash SHA-256 hexadecimal en minúsculas (64 caracteres) de un token en claro. */
export async function hashApprovalToken(rawToken: string): Promise<string> {
  const digest = await getWebCrypto().subtle.digest('SHA-256', utf8Encode(rawToken));
  return bytesToHexLower(new Uint8Array(digest));
}

async function deriveApprovalMediaHmacKey(secret: string): Promise<WebCryptoKeyLike> {
  if (typeof secret !== 'string' || secret.trim().length < MIN_SIGNING_SECRET_LENGTH) {
    throw new Error('Secreto insuficiente para firmar URLs de medios del portal de aprobación');
  }
  const subtle = getWebCrypto().subtle;
  const keyMaterial = await subtle.importKey('raw', utf8Encode(secret), 'HKDF', false, ['deriveKey']);
  return subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(0),
      info: utf8Encode(APPROVAL_MEDIA_HKDF_INFO),
    },
    keyMaterial,
    { name: 'HMAC', hash: 'SHA-256', length: 256 },
    false,
    ['sign', 'verify'],
  );
}

async function signMediaPayloadWithKey(
  key: WebCryptoKeyLike,
  linkId: string,
  assetId: string,
  expiresAtMs: number,
): Promise<{ exp: string; sig: string }> {
  if (!UUID_RE.test(linkId) || !UUID_RE.test(assetId)) {
    throw new ApprovalRequestError('VALIDATION', 'Identificadores inválidos para firmar URL de medio.');
  }
  if (!Number.isSafeInteger(expiresAtMs) || expiresAtMs <= 0) {
    throw new ApprovalRequestError('VALIDATION', 'Caducidad inválida para URL de medio.');
  }
  const normLinkId = linkId.toLowerCase();
  const normAssetId = assetId.toLowerCase();
  const exp = String(expiresAtMs);
  const payload = `${normLinkId}:${normAssetId}:${exp}`;
  const mac = await getWebCrypto().subtle.sign('HMAC', key, utf8Encode(payload));
  return { exp, sig: bytesToBase64Url(new Uint8Array(mac)) };
}

/** Firma los parámetros `exp` y `sig` con HMAC-SHA256 derivado vía HKDF (`info = "hubly-approval-media-v1"`). */
export async function signApprovalMediaParams(input: {
  secret: string;
  linkId: string;
  assetId: string;
  expiresAtMs: number;
}): Promise<{ exp: string; sig: string }> {
  const key = await deriveApprovalMediaHmacKey(input.secret);
  return signMediaPayloadWithKey(key, input.linkId, input.assetId, input.expiresAtMs);
}

/** Construye la URL firmada `GET /api/aprobacion/media/{linkId}/{assetId}?exp=…&sig=…` (caduca en 15 min por defecto). */
export async function buildSignedApprovalMediaUrl(input: {
  secret: string;
  linkId: string;
  assetId: string;
  basePath?: string;
  nowMs?: number;
  ttlMs?: number;
}): Promise<string> {
  const basePath = trimTrailingSlashes(input.basePath ?? DEFAULT_APPROVAL_MEDIA_BASE_PATH);
  const ttlMs = input.ttlMs ?? APPROVAL_MEDIA_URL_TTL_MS;
  const nowMs = input.nowMs ?? Date.now();
  const expiresAtMs = Math.trunc(nowMs + ttlMs);
  const { exp, sig } = await signApprovalMediaParams({
    secret: input.secret,
    linkId: input.linkId,
    assetId: input.assetId,
    expiresAtMs,
  });
  return `${basePath}/${input.linkId.toLowerCase()}/${input.assetId.toLowerCase()}?exp=${exp}&sig=${sig}`;
}

export type VerifyApprovalMediaParamsResult =
  | { ok: true; linkId: string; assetId: string; expiresAtMs: number }
  | { ok: false; reason: 'invalid_params' | 'invalid_signature' | 'expired' };

/**
 * Verifica la firma HMAC-SHA256 en tiempo constante (`crypto.subtle.verify`) sobre `linkId:assetId:exp`
 * antes de comprobar la caducidad y antes de consultar D1 o R2.
 */
export async function verifyApprovalMediaParams(input: {
  secret: string;
  linkId: string;
  assetId: string;
  exp: string | null | undefined;
  sig: string | null | undefined;
  nowMs?: number;
}): Promise<VerifyApprovalMediaParamsResult> {
  if (
    typeof input.linkId !== 'string' ||
    typeof input.assetId !== 'string' ||
    !UUID_LOWER_RE.test(input.linkId) ||
    !UUID_LOWER_RE.test(input.assetId)
  ) {
    return { ok: false, reason: 'invalid_params' };
  }
  if (typeof input.exp !== 'string' || !EXP_DIGITS_RE.test(input.exp)) {
    return { ok: false, reason: 'invalid_params' };
  }
  const expMs = Number(input.exp);
  if (!Number.isSafeInteger(expMs) || expMs <= 0) {
    return { ok: false, reason: 'invalid_params' };
  }
  if (typeof input.sig !== 'string' || input.sig.length !== HMAC_SIG_LENGTH) {
    return { ok: false, reason: 'invalid_signature' };
  }
  const sigBytes = base64UrlToBytes(input.sig);
  if (!sigBytes || sigBytes.byteLength !== 32) {
    return { ok: false, reason: 'invalid_signature' };
  }

  const key = await deriveApprovalMediaHmacKey(input.secret);
  const payload = `${input.linkId}:${input.assetId}:${input.exp}`;
  const valid = await getWebCrypto().subtle.verify('HMAC', key, sigBytes, utf8Encode(payload));
  if (!valid) {
    return { ok: false, reason: 'invalid_signature' };
  }

  const nowMs = input.nowMs ?? Date.now();
  if (expMs <= nowMs) {
    return { ok: false, reason: 'expired' };
  }
  // Defensa en profundidad (NB6 de #406): ninguna URL emitida vive más que el TTL; un `exp` lejano es una firma ajena.
  if (expMs > nowMs + APPROVAL_MEDIA_URL_TTL_MS + APPROVAL_MEDIA_CLOCK_SKEW_MS) {
    return { ok: false, reason: 'invalid_params' };
  }
  return { ok: true, linkId: input.linkId, assetId: input.assetId, expiresAtMs: expMs };
}

function translateApprovalError(error: unknown): never {
  if (error instanceof ApprovalAccessError || error instanceof ApprovalRequestError) throw error;
  const failure = error as { name?: unknown; code?: unknown; message?: unknown; cause?: { code?: unknown; message?: unknown } } | null;
  const name = String(failure?.name ?? '');
  const code = String(failure?.cause?.code ?? failure?.code ?? '');
  const msg = `${typeof failure?.message === 'string' ? failure.message : ''} ${typeof failure?.cause?.message === 'string' ? failure.cause.message : ''}`;

  if (name === 'TenantAccessError' || code === '42501') {
    throw new ApprovalAccessError('FORBIDDEN');
  }
  if (msg.includes('approval_links_live_limit_exceeded')) {
    throw new ApprovalRequestError('CONFLICT', 'Este espacio ya alcanzó el límite de 50 enlaces de aprobación activos.');
  }
  if (msg.includes('approval_link_pieces_limit_exceeded')) {
    throw new ApprovalRequestError('VALIDATION', 'Cada enlace puede incluir como máximo 20 piezas.');
  }
  if (msg.includes('approval_piece_already_pending') || msg.includes('UNIQUE constraint failed')) {
    throw new ApprovalRequestError('CONFLICT', 'Una o más piezas ya están en un enlace de aprobación pendiente.');
  }
  if (msg.includes('approval_link_brand_mismatch')) {
    throw new ApprovalRequestError('VALIDATION', 'Todas las piezas de un enlace deben pertenecer a la misma marca.');
  }
  if (msg.includes('approval_piece_not_eligible')) {
    throw new ApprovalRequestError('VALIDATION', 'Una o más piezas no son elegibles para enviar a aprobación del cliente.');
  }
  throw error;
}

const guarded = <T>(run: () => Promise<T>) => run().catch(translateApprovalError);

export interface ApprovalLinkServiceDeps {
  clock?: () => Date;
  generateToken?: () => string;
  generateId?: () => string;
  publicBasePath?: string;
}

/**
 * Servicio autenticado del equipo para emitir, consultar, revocar enlaces y retirar piezas (ADR 0018 §2 y §4).
 * El token en claro se genera aquí y solo se devuelve una vez en `issueLink`; el repositorio únicamente recibe su hash.
 */
export function createApprovalLinkService(
  ctx: ApprovalServiceContext,
  repo: ApprovalLinkRepository,
  deps: ApprovalLinkServiceDeps = {},
) {
  const clock = deps.clock ?? (() => new Date());
  const generateToken = deps.generateToken ?? generateApprovalToken;
  const generateId = deps.generateId ?? (() => getWebCrypto().randomUUID());
  const publicBasePath = trimTrailingSlashes(deps.publicBasePath ?? DEFAULT_APPROVAL_PUBLIC_PATH);

  function requireAccess(): { userId: string; role: WorkspaceRole } {
    if (!ctx.enabled) throw new ApprovalAccessError('PILOT_DISABLED');
    if (!ctx.userId || !ctx.role || !ctx.workspaceId) throw new ApprovalAccessError('UNAUTHENTICATED');
    return { userId: ctx.userId, role: ctx.role };
  }

  function requireManage(): { userId: string; role: WorkspaceRole } {
    const actor = requireAccess();
    if (!canIssueApprovalLink(actor.role)) {
      throw new ApprovalAccessError('FORBIDDEN', 'Solo propietarios y administradores pueden gestionar enlaces de aprobación.');
    }
    return actor;
  }

  return {
    async issueLink(rawInput: unknown): Promise<IssuedApprovalLink> {
      requireManage();
      const parsed = createApprovalLinkSchema.safeParse(rawInput);
      if (!parsed.success) {
        throw new ApprovalRequestError('VALIDATION', parsed.error.issues[0]?.message);
      }

      const rawToken = generateToken();
      if (!approvalTokenSchema.safeParse(rawToken).success) {
        throw new Error('Generador de tokens de aprobación devolvió un formato inválido');
      }
      const tokenHash = await hashApprovalToken(rawToken);
      const linkId = generateId().toLowerCase();
      if (!UUID_LOWER_RE.test(linkId)) {
        throw new Error('Generador de IDs devolvió un UUID inválido');
      }
      const now = clock();
      const createdAt = now.toISOString();
      const expiresAt = approvalLinkExpiresAt(now, parsed.data.ttlDays);
      const pieceIds = parsed.data.pieceIds.map((id) => id.toLowerCase());

      const link = await guarded(() =>
        repo.issueLink({
          workspaceId: ctx.workspaceId,
          linkId,
          tokenHash,
          label: parsed.data.label ?? null,
          createdAt,
          expiresAt,
          pieceIds,
        }),
      );
      return {
        link,
        rawToken,
        approvalPath: `${publicBasePath}#${rawToken}`,
        ...(parsed.data.recipientEmail ? { recipientEmail: parsed.data.recipientEmail } : {}),
      };
    },

    async listLinks(options?: ListApprovalLinksOptions): Promise<ApprovalLinkSummary[]> {
      requireAccess();
      if (options?.pieceId !== undefined && !UUID_RE.test(options.pieceId)) {
        throw new ApprovalRequestError('VALIDATION', 'ID de pieza inválido.');
      }
      return await guarded(() =>
        repo.listLinks(ctx.workspaceId, {
          ...(options?.pieceId !== undefined ? { pieceId: options.pieceId.toLowerCase() } : {}),
          ...(options?.onlyLive !== undefined ? { onlyLive: options.onlyLive } : {}),
          ...(options?.limit !== undefined ? { limit: options.limit } : {}),
        }),
      );
    },

    async listPieceDecisions(pieceId: string): Promise<ApprovalDecisionRecord[]> {
      requireAccess();
      if (!UUID_RE.test(pieceId)) {
        throw new ApprovalRequestError('VALIDATION', 'ID de pieza inválido.');
      }
      return await guarded(() => repo.listPieceDecisions(ctx.workspaceId, pieceId.toLowerCase()));
    },

    async listDecisionsForPieces(pieceIds: readonly string[]): Promise<Record<string, ApprovalDecisionRecord[]>> {
      requireAccess();
      if (pieceIds.length === 0) return {};
      const normalized: string[] = [];
      for (const id of pieceIds) {
        if (!UUID_RE.test(id)) throw new ApprovalRequestError('VALIDATION', 'ID de pieza inválido.');
        normalized.push(id.toLowerCase());
      }
      return await guarded(() => repo.listDecisionsForPieces(ctx.workspaceId, normalized));
    },

    async listHubApprovalSummary(limit?: number): Promise<ApprovalHubSummary> {
      requireAccess();
      return await guarded(() => repo.listHubApprovalSummary(ctx.workspaceId, clock().toISOString(), limit));
    },

    async revokeLink(rawInput: unknown): Promise<ApprovalLinkSummary> {
      requireManage();
      const parsed = revokeApprovalLinkSchema.safeParse(rawInput);
      if (!parsed.success) {
        throw new ApprovalRequestError('VALIDATION', parsed.error.issues[0]?.message);
      }
      const revoked = await guarded(() =>
        repo.revokeLink({
          workspaceId: ctx.workspaceId,
          linkId: parsed.data.linkId.toLowerCase(),
          revokedAt: clock().toISOString(),
        }),
      );
      if (!revoked) {
        throw new ApprovalAccessError('NOT_FOUND', 'El enlace de aprobación no existe en este espacio.');
      }
      return revoked;
    },

    async withdrawPiece(rawInput: unknown): Promise<ContentPiece> {
      requireManage();
      const parsed = withdrawFromApprovalSchema.safeParse(rawInput);
      if (!parsed.success) {
        throw new ApprovalRequestError('VALIDATION', parsed.error.issues[0]?.message);
      }
      const piece = await guarded(() =>
        repo.withdrawPiece({
          workspaceId: ctx.workspaceId,
          pieceId: parsed.data.pieceId.toLowerCase(),
          withdrawnAt: clock().toISOString(),
        }),
      );
      if (!piece) {
        throw new ApprovalAccessError('NOT_FOUND', 'La pieza solicitada no está disponible en este espacio.');
      }
      return piece;
    },
  };
}

export interface PublicApprovalServiceDeps {
  mediaSigningSecret: string;
  mediaBasePath?: string;
  mediaUrlTtlMs?: number;
  clock?: () => Date;
  generateId?: () => string;
  /** Gancho ejecutado tras resolver `linkId` en lectura y antes de firmar URLs o escribir en D1 (p. ej. `APPROVAL_LIMITER` por `link:<id>`). */
  onLinkResolved?: (linkId: string) => Promise<void>;
}

/**
 * Servicio público sin sesión para ver el portal `/aprobar`, emitir decisiones y resolver medios firmados (ADR 0018 §2 y §4).
 */
export function createPublicApprovalService(repo: ApprovalPublicRepository, deps: PublicApprovalServiceDeps) {
  const clock = deps.clock ?? (() => new Date());
  const generateId = deps.generateId ?? (() => getWebCrypto().randomUUID());
  const mediaBasePath = trimTrailingSlashes(deps.mediaBasePath ?? DEFAULT_APPROVAL_MEDIA_BASE_PATH);
  const mediaUrlTtlMs = deps.mediaUrlTtlMs ?? APPROVAL_MEDIA_URL_TTL_MS;

  return {
    async viewByToken(rawInput: unknown): Promise<PublicApprovalSignedPortalView | null> {
      const parsed = publicApprovalViewSchema.safeParse(rawInput);
      if (!parsed.success) {
        throw new ApprovalRequestError('VALIDATION', parsed.error.issues[0]?.message);
      }
      const tokenHash = await hashApprovalToken(parsed.data.token);
      const view = await guarded(() => repo.findLiveLinkByTokenHash(tokenHash));
      if (!view) return null;

      if (deps.onLinkResolved) {
        await deps.onLinkResolved(view.linkId);
      }

      const hasMedia = view.pieces.some((p) => p.media.length > 0);
      const signingKey = hasMedia ? await deriveApprovalMediaHmacKey(deps.mediaSigningSecret) : null;
      const expiresAtMs = Math.trunc(clock().getTime() + mediaUrlTtlMs);

      const pieces: PublicApprovalPieceView[] = await Promise.all(
        view.pieces.map(async (piece) => {
          const media: PublicApprovalMediaViewItem[] =
            signingKey && piece.media.length > 0
              ? await Promise.all(
                  piece.media.map(async (item) => {
                    const { exp, sig } = await signMediaPayloadWithKey(signingKey, view.linkId, item.assetId, expiresAtMs);
                    return {
                      ...item,
                      url: `${mediaBasePath}/${view.linkId.toLowerCase()}/${item.assetId.toLowerCase()}?exp=${exp}&sig=${sig}`,
                    };
                  }),
                )
              : [];
          return {
            ...piece,
            media,
          };
        }),
      );

      return {
        ...view,
        pieces,
      };
    },

    async submitDecision(rawInput: unknown): Promise<RecordPublicApprovalDecisionResult> {
      const parsed = publicApprovalDecisionSchema.safeParse(rawInput);
      if (!parsed.success) {
        throw new ApprovalRequestError('VALIDATION', parsed.error.issues[0]?.message);
      }
      const tokenHash = await hashApprovalToken(parsed.data.token);

      if (deps.onLinkResolved) {
        const liveView = await guarded(() => repo.findLiveLinkByTokenHash(tokenHash));
        if (!liveView) return { status: 'link_unavailable' };
        await deps.onLinkResolved(liveView.linkId);
      }

      const decisionId = generateId().toLowerCase();
      if (!UUID_LOWER_RE.test(decisionId)) {
        throw new Error('Generador de IDs devolvió un UUID inválido');
      }

      return await guarded(() =>
        repo.recordDecision({
          tokenHash,
          pieceId: parsed.data.pieceId.toLowerCase(),
          decisionId,
          decision: parsed.data.decision,
          reviewerName: parsed.data.reviewerName,
          comment: parsed.data.comment ?? null,
          decidedAt: clock().toISOString(),
        }),
      );
    },

    async resolveVerifiedMedia(input: {
      linkId: string;
      assetId: string;
      exp: string | null | undefined;
      sig: string | null | undefined;
    }): Promise<
      | { status: 'ok'; media: PublicApprovalMediaObject }
      | { status: 'forbidden'; reason: 'invalid_params' | 'invalid_signature' | 'expired' }
      | { status: 'not_found' }
    > {
      const verification = await verifyApprovalMediaParams({
        secret: deps.mediaSigningSecret,
        linkId: input.linkId,
        assetId: input.assetId,
        exp: input.exp,
        sig: input.sig,
        nowMs: clock().getTime(),
      });
      if (!verification.ok) {
        return { status: 'forbidden', reason: verification.reason };
      }
      const media = await guarded(() => repo.resolveLiveMediaObject(verification.linkId, verification.assetId));
      if (!media) {
        return { status: 'not_found' };
      }
      return { status: 'ok', media };
    },
  };
}
