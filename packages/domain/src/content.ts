// Calendario editorial, compositor /contenido y biblioteca de medios por marca (ADR 0011, ADR 0017, #189, #228, #379).

type ContentWorkspaceRole = 'owner' | 'admin' | 'editor' | 'viewer';
type ContentItemVisibility = 'private' | 'workspace';

export const DEFAULT_CONTENT_PIECES_LIMIT = 200;
export const MAX_CONTENT_PIECES_LIMIT = 500;
export const CONTENT_BODY_MAX = 65_000;
export const CONTENT_COMMENT_MAX = 4_000;

export const BRAND_MEDIA_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'video/mp4',
] as const;
export type BrandMediaMimeType = (typeof BRAND_MEDIA_MIME_TYPES)[number];
export const isBrandMediaMimeType = (value: string): value is BrandMediaMimeType =>
  (BRAND_MEDIA_MIME_TYPES as readonly string[]).includes(value);

export const BRAND_MEDIA_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const BRAND_MEDIA_VIDEO_MAX_BYTES = 15 * 1024 * 1024;
export const BRAND_MEDIA_WORKSPACE_MAX_BYTES = 250 * 1024 * 1024;
export const BRAND_MEDIA_WORKSPACE_MAX_COUNT = 500;
export const BRAND_MEDIA_RESERVATION_TTL_MS = 15 * 60 * 1000;
export const MAX_MEDIA_PER_PIECE = 10;
export const MAX_BRAND_MEDIA_TAGS = 8;
export const BRAND_MEDIA_TAG_MAX_LENGTH = 32;

export const maxBytesForBrandMediaMime = (mime: BrandMediaMimeType): number =>
  mime === 'video/mp4' ? BRAND_MEDIA_VIDEO_MAX_BYTES : BRAND_MEDIA_IMAGE_MAX_BYTES;

export const BRAND_COLORS = ['azul', 'arena', 'verde', 'lila'] as const;
export type BrandColor = (typeof BRAND_COLORS)[number];
export const isBrandColor = (value: string): value is BrandColor => (BRAND_COLORS as readonly string[]).includes(value);

export const CONTENT_CHANNELS = ['instagram', 'facebook', 'tiktok', 'linkedin', 'x', 'youtube', 'blog', 'email', 'otro'] as const;
export type ContentChannel = (typeof CONTENT_CHANNELS)[number];
export const isContentChannel = (value: string): value is ContentChannel => (CONTENT_CHANNELS as readonly string[]).includes(value);

/** Límites orientativos de copy por canal (aviso en vivo en el compositor; el tope duro global es CONTENT_BODY_MAX). */
export const CONTENT_CHANNEL_COPY_LIMITS: Record<ContentChannel, number> = {
  x: 280,
  instagram: 2_200,
  tiktok: 2_200,
  linkedin: 3_000,
  youtube: 5_000,
  otro: 10_000,
  blog: 50_000,
  email: 50_000,
  facebook: 63_206,
};

export const getChannelCopyLimit = (channel: ContentChannel): number => CONTENT_CHANNEL_COPY_LIMITS[channel];
export const isCopyOverChannelLimit = (body: string, channel: ContentChannel): boolean =>
  body.length > CONTENT_CHANNEL_COPY_LIMITS[channel];

export const CONTENT_PIECE_STATUSES = ['idea', 'borrador', 'revision', 'aprobacion_cliente', 'programada', 'aprobada', 'publicada', 'medida'] as const;
export type ContentPieceStatus = (typeof CONTENT_PIECE_STATUSES)[number];
export const CONTENT_V1_STATUSES = ['idea', 'borrador', 'revision', 'aprobada', 'publicada'] as const;
export type ContentV1Status = (typeof CONTENT_V1_STATUSES)[number];
export const PROTECTED_MEDIA_PIECE_STATUSES = ['aprobacion_cliente', 'programada'] as const;

export const ALLOWED_CONTENT_V1_TRANSITIONS: Record<ContentPieceStatus, readonly ContentV1Status[]> = {
  idea: ['borrador'],
  borrador: ['idea', 'revision'],
  revision: ['borrador', 'aprobada'],
  aprobada: ['revision', 'publicada'],
  publicada: [],
  // Retirar de aprobación del cliente solo vuelve a `revision` y exige `owner`/`admin` en servicio y D1 (ADR 0018 §1).
  aprobacion_cliente: ['revision'],
  programada: [],
  medida: [],
};

export const canTransitionContentStatus = (from: ContentPieceStatus, to: ContentPieceStatus): boolean =>
  (ALLOWED_CONTENT_V1_TRANSITIONS[from] as readonly string[] | undefined)?.includes(to) ?? false;

export const getNextContentStatuses = (current: ContentPieceStatus): readonly ContentV1Status[] =>
  ALLOWED_CONTENT_V1_TRANSITIONS[current] ?? [];

export const hasPieceContent = (body: string, mediaCount: number): boolean =>
  body.trim().length > 0 || mediaCount > 0;

/** Regla de preparación (ADR 0017 §1): aprobar o publicar exige copy no vacío o al menos un medio vinculado. */
export function canTransitionPieceWithContent(
  from: ContentPieceStatus,
  to: ContentPieceStatus,
  content: { body: string; mediaCount: number },
): { allowed: true } | { allowed: false; reason: 'invalid_transition' | 'missing_content' } {
  if (!canTransitionContentStatus(from, to)) return { allowed: false, reason: 'invalid_transition' };
  if ((to === 'aprobada' || to === 'publicada') && !hasPieceContent(content.body, content.mediaCount)) {
    return { allowed: false, reason: 'missing_content' };
  }
  return { allowed: true };
}

export const canKeepPieceContentState = (
  status: ContentPieceStatus,
  content: { body: string; mediaCount: number },
): boolean => (status !== 'aprobada' && status !== 'publicada') || hasPieceContent(content.body, content.mediaCount);

export const CONTENT_PIECE_EVENT_KINDS = ['created', 'status', 'rescheduled', 'assigned'] as const;
export type ContentPieceEventKind = (typeof CONTENT_PIECE_EVENT_KINDS)[number];

export const canRoleWrite = (role: ContentWorkspaceRole | null): boolean =>
  role === 'owner' || role === 'admin' || role === 'editor';

export const canManageBrands = (role: ContentWorkspaceRole | null): boolean =>
  role === 'owner' || role === 'admin';

export const canWriteContentPiece = (role: ContentWorkspaceRole | null): boolean => canRoleWrite(role);

export const canDeleteContentPiece = (role: ContentWorkspaceRole | null, isAuthor: boolean): boolean =>
  role === 'owner' || role === 'admin' || (role === 'editor' && isAuthor);

/**
 * Permiso de borrado de comentario (ADR 0017 §3):
 * - owner/admin: cualquiera en pieza `workspace` o propios en sus piezas `private`.
 * - editor: solo propios.
 * - viewer degradado: solo propios en sus propias piezas `private` previas (`false` en `workspace`).
 */
export function canDeleteContentComment(
  role: ContentWorkspaceRole | null,
  isCommentAuthor: boolean,
  pieceVisibility: ContentItemVisibility,
  isPieceAuthor: boolean,
): boolean {
  if (role === null) return false;
  if (pieceVisibility === 'private') {
    return isPieceAuthor && isCommentAuthor;
  }
  if (role === 'owner' || role === 'admin') return true;
  if (role === 'editor') return isCommentAuthor;
  return false;
}

/**
 * Invariante #228: una pieza compartida con la agencia (`workspace`) solo puede apuntar a una marca `workspace`;
 * una pieza `private` puede apuntar a una marca `workspace` o a una marca `private` del mismo autor.
 */
export const canLinkPieceToBrand = (
  pieceVisibility: ContentItemVisibility,
  brandVisibility: ContentItemVisibility,
  brandCreatedBy: string,
  actorUserId: string,
): boolean => brandVisibility === 'workspace' || (pieceVisibility === 'private' && brandCreatedBy === actorUserId);

/** Invariante #228 entre activo de medio y marca (idéntico a pieza ↔ marca). */
export const canLinkMediaToBrand = (
  assetVisibility: ContentItemVisibility,
  assetCreatedBy: string,
  brandVisibility: ContentItemVisibility,
  brandCreatedBy: string,
): boolean => brandVisibility === 'workspace' || (assetVisibility === 'private' && brandCreatedBy === assetCreatedBy);

/** Invariante #228 entre pieza y activo de medio en `content_piece_media`. */
export const canLinkMediaToPiece = (
  pieceVisibility: ContentItemVisibility,
  pieceCreatedBy: string,
  assetVisibility: ContentItemVisibility,
  assetCreatedBy: string,
): boolean => assetVisibility === 'workspace' || (pieceVisibility === 'private' && assetCreatedBy === pieceCreatedBy);

export function canPrivatizeBrandMediaAsset(params: {
  role: ContentWorkspaceRole | null;
  isAuthor: boolean;
  linkedWorkspaceStatuses: readonly ContentPieceStatus[];
  wouldEmptyWorkspaceApproved: boolean;
}): { allowed: true } | { allowed: false; reason: 'forbidden' | 'protected' } {
  if (!canRoleWrite(params.role) || !params.isAuthor) return { allowed: false, reason: 'forbidden' };
  const hasProtectedWorkspace = params.linkedWorkspaceStatuses.some(
    (s) => s === 'aprobacion_cliente' || s === 'programada' || s === 'publicada',
  );
  if (hasProtectedWorkspace || params.wouldEmptyWorkspaceApproved) {
    return { allowed: false, reason: 'protected' };
  }
  return { allowed: true };
}

export function canDeleteBrandMediaAsset(params: {
  role: ContentWorkspaceRole | null;
  isAuthor: boolean;
  visibility: ContentItemVisibility;
  linkedWorkspaceStatuses: readonly ContentPieceStatus[];
  linkedOwnPrivateStatuses: readonly ContentPieceStatus[];
  wouldEmptyProtectedPiece: boolean;
}): { allowed: true } | { allowed: false; reason: 'forbidden' | 'protected' } {
  if (params.role === null) return { allowed: false, reason: 'forbidden' };
  if (params.visibility === 'private') {
    if (!params.isAuthor) return { allowed: false, reason: 'forbidden' };
    const hasProtectedPrivate = params.linkedOwnPrivateStatuses.some(
      (s) => s === 'aprobacion_cliente' || s === 'programada',
    );
    if (hasProtectedPrivate || params.wouldEmptyProtectedPiece) {
      return { allowed: false, reason: 'protected' };
    }
    return { allowed: true };
  }
  // Activo `workspace`: `viewer` nunca borra; `editor` solo propios; `owner`/`admin` cualquiera.
  if (params.role === 'viewer') return { allowed: false, reason: 'forbidden' };
  if (params.role === 'editor' && !params.isAuthor) return { allowed: false, reason: 'forbidden' };
  const hasProtectedWorkspace = params.linkedWorkspaceStatuses.some(
    (s) => s === 'aprobacion_cliente' || s === 'programada' || (params.role === 'editor' && s === 'publicada'),
  );
  if (hasProtectedWorkspace || params.wouldEmptyProtectedPiece) {
    return { allowed: false, reason: 'protected' };
  }
  return { allowed: true };
}

export interface Brand {
  id: string;
  workspaceId: string;
  createdBy: string;
  name: string;
  color: BrandColor;
  visibility: ContentItemVisibility;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ContentPiece {
  id: string;
  workspaceId: string;
  brandId: string | null;
  createdBy: string;
  title: string;
  brief: string;
  body?: string | undefined;
  version?: number | undefined;
  campaign: string;
  channel: ContentChannel;
  plannedDate: string;
  plannedTime: string | null;
  assigneeId: string | null;
  status: ContentPieceStatus;
  clientApproved?: boolean | undefined;
  publishedDate: string | null;
  visibility: ContentItemVisibility;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ContentPieceEvent {
  id: string;
  workspaceId: string;
  pieceId: string;
  kind: ContentPieceEventKind;
  from: string | null;
  to: string | null;
  actorId: string;
  at: string;
}

export interface ContentPieceComment {
  id: string;
  workspaceId: string;
  pieceId: string;
  authorId: string;
  body: string;
  createdAt: string;
}

export interface BrandMediaAsset {
  id: string;
  workspaceId: string;
  brandId: string | null;
  createdBy: string;
  visibility: ContentItemVisibility;
  fileName: string;
  mimeType: BrandMediaMimeType;
  byteSize: number;
  width: number | null;
  height: number | null;
  tags: string[];
  usageCount: number;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ContentPieceMediaLink {
  pieceId: string;
  assetId: string;
  position: number;
  createdAt: string;
  asset: BrandMediaAsset;
}

export interface BrandMediaReservation {
  id: string;
  workspaceId: string;
  brandId: string | null;
  authorId: string;
  visibility: ContentItemVisibility;
  fileName: string;
  mimeType: BrandMediaMimeType;
  byteSize: number;
  quarantinePath: string;
  finalPath: string;
  expiresAt: string;
  createdAt: string;
}

export interface BrandMediaWorkspaceUsage {
  usedBytes: number;
  assetCount: number;
  maxBytes: number;
  maxCount: number;
}

export interface HubContentSummary {
  dueTodayOrOverdue: ContentPiece[];
  pendingReview: ContentPiece[];
}

export interface WorkspaceMemberSummary {
  userId: string;
  role: ContentWorkspaceRole;
  displayName?: string | null;
  email?: string | null;
}
