// Portal de aprobación del cliente sin cuenta (ADR 0018): constantes y reglas puras.
import { hasPieceContent, type ContentPieceStatus } from './content';

type ApprovalWorkspaceRole = 'owner' | 'admin' | 'editor' | 'viewer';
type ApprovalWorkspaceKind = 'personal' | 'agency';
type ApprovalItemVisibility = 'private' | 'workspace';

export const APPROVAL_TOKEN_BYTES = 32;
/** Longitud exacta de 32 bytes en base64url sin relleno. */
export const APPROVAL_TOKEN_LENGTH = 43;
export const APPROVAL_LINK_TTL_DEFAULT_DAYS = 7;
export const APPROVAL_LINK_TTL_MAX_DAYS = 14;
export const APPROVAL_LINK_MAX_PIECES = 20;
export const APPROVAL_LINKS_LIVE_MAX_PER_WORKSPACE = 50;
export const APPROVAL_LINK_LABEL_MAX = 80;
export const APPROVAL_REVIEWER_NAME_MAX = 80;
export const APPROVAL_COMMENT_MAX = 2_000;
export const APPROVAL_MEDIA_URL_TTL_MS = 15 * 60 * 1000;

/** Decisión del cliente en el portal: `cambios` devuelve la pieza a `borrador`. */
export const APPROVAL_DECISIONS = ['aprobada', 'cambios'] as const;
export type ApprovalDecision = (typeof APPROVAL_DECISIONS)[number];

export const APPROVAL_LINK_PIECE_STATES = ['pendiente', 'aprobada', 'cambios', 'retirada'] as const;
export type ApprovalLinkPieceState = (typeof APPROVAL_LINK_PIECE_STATES)[number];

/** Prefijos de `content_piece_events.actor_id` que no son IDs de usuario (ADR 0018 §3). */
export const CLIENT_ACTOR_PREFIX = 'cliente:';
export const SYSTEM_ACTOR_PREFIX = 'sistema:';
export const SYSTEM_ACTOR_APPROVAL_INVALIDATED = 'sistema:aprobacion_invalidada';

/** Emitir, revocar y retirar piezas del portal: solo `owner`/`admin` (matriz §4). */
export const canIssueApprovalLink = (role: ApprovalWorkspaceRole | null): boolean => role === 'owner' || role === 'admin';

export interface ApprovalEligiblePiece {
  status: ContentPieceStatus;
  visibility: ApprovalItemVisibility;
  createdBy: string;
  archivedAt: string | null;
  body: string;
  mediaCount: number;
}

export type ApprovalIneligibleReason = 'archived' | 'not_in_review' | 'missing_content' | 'private';

/**
 * Elegibilidad para un enlace (espejo puro del trigger `approval_piece_not_eligible`): pieza viva, en `revision`, con
 * contenido y compartida. Una pieza `private` solo entra en un espacio `personal` y si la creó quien emite el enlace.
 */
export function isPieceEligibleForApproval(
  piece: ApprovalEligiblePiece,
  ctx: { workspaceKind: ApprovalWorkspaceKind; issuerId: string },
): { eligible: true } | { eligible: false; reason: ApprovalIneligibleReason } {
  if (piece.archivedAt !== null) return { eligible: false, reason: 'archived' };
  if (piece.status !== 'revision') return { eligible: false, reason: 'not_in_review' };
  if (!hasPieceContent(piece.body, piece.mediaCount)) return { eligible: false, reason: 'missing_content' };
  if (piece.visibility === 'private' && !(ctx.workspaceKind === 'personal' && piece.createdBy === ctx.issuerId)) {
    return { eligible: false, reason: 'private' };
  }
  return { eligible: true };
}

/**
 * Salidas de `aprobacion_cliente` reservadas al cliente. El servicio del equipo nunca usa esta función: el equipo no
 * puede fingir la aprobación del cliente.
 */
export const canClientDecide = (status: ContentPieceStatus): boolean => status === 'aprobacion_cliente';

/** Estado al que pasa la pieza tras la decisión del cliente. */
export const statusAfterClientDecision = (decision: ApprovalDecision): ContentPieceStatus =>
  decision === 'aprobada' ? 'aprobada' : 'borrador';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `actor_id` del evento que registra una decisión del cliente: `cliente:<decisionId>`. */
export function approvalActorId(decisionId: string): string {
  if (!UUID_RE.test(decisionId)) throw new Error('ID de decisión inválido');
  return `${CLIENT_ACTOR_PREFIX}${decisionId.toLowerCase()}`;
}

export const isClientActor = (actorId: string): boolean => actorId.startsWith(CLIENT_ACTOR_PREFIX);
export const isSystemActor = (actorId: string): boolean => actorId.startsWith(SYSTEM_ACTOR_PREFIX);

export interface ApprovalLinkLifecycle {
  expiresAt: string;
  revokedAt: string | null;
}

/** Un enlace está vivo si no está revocado y no ha caducado. Una fecha ilegible cuenta como caducada (falla cerrado). */
export function isApprovalLinkLive(link: ApprovalLinkLifecycle, now: Date): boolean {
  if (link.revokedAt !== null) return false;
  const expires = Date.parse(link.expiresAt);
  return Number.isFinite(expires) && expires > now.getTime();
}

/** Caducidad de un enlace nuevo, con el tope duro de 14 días (también en SQL). */
export function approvalLinkExpiresAt(now: Date, ttlDays: number = APPROVAL_LINK_TTL_DEFAULT_DAYS): string {
  if (!Number.isInteger(ttlDays) || ttlDays < 1 || ttlDays > APPROVAL_LINK_TTL_MAX_DAYS) {
    throw new RangeError(`La caducidad debe estar entre 1 y ${APPROVAL_LINK_TTL_MAX_DAYS} días`);
  }
  return new Date(now.getTime() + ttlDays * 24 * 60 * 60 * 1000).toISOString();
}
