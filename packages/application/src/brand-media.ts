// Casos de uso y puerto de la biblioteca de medios privada por marca (ADR 0017, Issue #379).
import {
  attachPieceMediaSchema,
  brandMediaFilterSchema,
  commitBrandMediaSchema,
  deleteBrandMediaSchema,
  detachPieceMediaSchema,
  reserveBrandMediaSchema,
  updateBrandMediaSchema,
} from '@hubly/contracts';
import {
  canRoleWrite,
  type BrandMediaAsset,
  type BrandMediaMimeType,
  type BrandMediaReservation,
  type BrandMediaWorkspaceUsage,
  type ContentPieceMediaLink,
  type ItemVisibility,
  type WorkspaceKind,
  type WorkspaceRole,
} from '@hubly/domain';
import { ContentAccessError, ContentRequestError } from './content';

export type {
  BrandMediaAsset,
  BrandMediaMimeType,
  BrandMediaReservation,
  BrandMediaWorkspaceUsage,
  ContentPieceMediaLink,
} from '@hubly/domain';

export interface BrandMediaServiceContext {
  userId: string | null;
  workspaceId: string;
  workspaceKind: WorkspaceKind;
  role: WorkspaceRole | null;
  enabled: boolean;
}

export interface BrandMediaFilter {
  brandId?: string | null;
  usage?: 'all' | 'used' | 'unused';
  includeArchived?: boolean;
  limit?: number;
  offset?: number;
}

export interface BrandMediaRecordWithPath extends BrandMediaAsset {
  objectPath: string;
}

export interface BrandMediaRepository {
  getWorkspaceUsage(workspaceId: string): Promise<BrandMediaWorkspaceUsage>;
  listAssets(workspaceId: string, filter?: BrandMediaFilter): Promise<BrandMediaAsset[]>;
  findAssetById(workspaceId: string, assetId: string): Promise<BrandMediaRecordWithPath | null>;
  listExpiredReservationPaths(workspaceId: string): Promise<string[]>;
  findActiveReservation(workspaceId: string, reservationId: string): Promise<BrandMediaReservation | null>;
  reserveAsset(input: {
    workspaceId: string;
    brandId: string | null;
    visibility: ItemVisibility;
    fileName: string;
    mimeType: BrandMediaMimeType;
    byteSize: number;
  }): Promise<BrandMediaReservation>;
  deleteReservation(workspaceId: string, reservationId: string): Promise<boolean>;
  commitAsset(input: {
    workspaceId: string;
    reservationId: string;
    fileName: string;
    mimeType: BrandMediaMimeType;
    byteSize: number;
    width: number | null;
    height: number | null;
    tags: string[];
  }): Promise<BrandMediaRecordWithPath>;
  updateAsset(input: {
    workspaceId: string;
    assetId: string;
    brandId?: string | null;
    visibility?: ItemVisibility;
    tags?: string[];
    archived?: boolean;
  }): Promise<BrandMediaAsset | null>;
  /** Ejecuta `DELETE ... RETURNING object_path` en D1 antes de borrar R2 (ADR 0017 §3). */
  deleteAsset(workspaceId: string, assetId: string): Promise<{ deleted: true; objectPath: string } | null>;
  listPieceMedia(workspaceId: string, pieceId: string): Promise<ContentPieceMediaLink[]>;
  listMediaForPieces(workspaceId: string, pieceIds: readonly string[]): Promise<Record<string, ContentPieceMediaLink[]>>;
  attachAssetToPiece(input: {
    workspaceId: string;
    pieceId: string;
    assetId: string;
    position?: number;
  }): Promise<ContentPieceMediaLink>;
  detachAssetFromPiece(workspaceId: string, pieceId: string, assetId: string): Promise<boolean>;
}

function translateMediaError(error: unknown): never {
  if (error instanceof ContentAccessError || error instanceof ContentRequestError) throw error;
  const failure = error as { name?: unknown; code?: unknown; message?: unknown; cause?: { code?: unknown; message?: unknown } } | null;
  const name = String(failure?.name ?? '');
  const code = String(failure?.cause?.code ?? failure?.code ?? '');
  const msg = `${typeof failure?.message === 'string' ? failure.message : ''} ${typeof failure?.cause?.message === 'string' ? failure.cause.message : ''}`;

  if (name === 'TenantAccessError' || code === '42501') {
    throw new ContentAccessError('FORBIDDEN');
  }
  if (msg.includes('brand_media_quota_exceeded')) {
    throw new ContentRequestError('CONFLICT', 'Se alcanzó la cuota de almacenamiento de medios de este espacio.');
  }
  if (msg.includes('brand_media_asset_protected')) {
    throw new ContentRequestError(
      'CONFLICT',
      'Este medio está protegido por una pieza en aprobación, programada o sin copy. Añade copy o cambia el estado de la pieza primero.',
    );
  }
  if (msg.includes('brand_media_asset_archived')) {
    throw new ContentRequestError('VALIDATION', 'Ese archivo está archivado: restáuralo para vincularlo a una pieza.');
  }
  if (msg.includes('content_piece_media_limit')) {
    throw new ContentRequestError('VALIDATION', 'Una pieza puede tener como máximo 10 medios vinculados.');
  }
  if (msg.includes('content_piece_brand_archived') || msg.includes('brand_media_brand_archived')) {
    throw new ContentRequestError('VALIDATION', 'Esa marca está archivada: restáurala para asignarle medios.');
  }
  if (
    msg.includes('workspace_media_requires_workspace_brand') ||
    msg.includes('workspace_piece_requires_workspace_media') ||
    msg.includes('CHECK constraint failed') ||
    msg.includes('FOREIGN KEY constraint failed')
  ) {
    throw new ContentRequestError('VALIDATION', 'Los datos o permisos de visibilidad del medio no son válidos.');
  }
  if (msg.includes('UNIQUE constraint failed')) {
    throw new ContentRequestError('CONFLICT', 'Ese archivo ya está vinculado o reservado.');
  }
  throw error;
}

const guarded = <T>(run: () => Promise<T>) => run().catch(translateMediaError);
const stripUndefined = <T extends Record<string, unknown>>(obj: T) =>
  Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));

export function createBrandMediaService(ctx: BrandMediaServiceContext, repo: BrandMediaRepository) {
  function requireAccess(): { userId: string; role: WorkspaceRole } {
    if (!ctx.enabled) throw new ContentAccessError('PILOT_DISABLED');
    if (!ctx.userId || !ctx.role || !ctx.workspaceId) throw new ContentAccessError('UNAUTHENTICATED');
    return { userId: ctx.userId, role: ctx.role };
  }
  function requireWrite(): { userId: string; role: WorkspaceRole } {
    const actor = requireAccess();
    if (!canRoleWrite(actor.role)) throw new ContentAccessError('FORBIDDEN');
    return actor;
  }
  function canReadAsset(asset: { visibility: ItemVisibility; createdBy: string }, userId: string): boolean {
    return asset.visibility === 'workspace' || asset.createdBy === userId;
  }

  return {
    async getWorkspaceUsage(): Promise<BrandMediaWorkspaceUsage> {
      requireAccess();
      return await guarded(() => repo.getWorkspaceUsage(ctx.workspaceId));
    },

    async listAssets(filter?: unknown): Promise<BrandMediaAsset[]> {
      const actor = requireAccess();
      let clean: BrandMediaFilter | undefined;
      if (filter !== undefined) {
        const parsed = brandMediaFilterSchema.safeParse(filter);
        if (!parsed.success) throw new ContentRequestError('VALIDATION');
        clean = stripUndefined(parsed.data) as BrandMediaFilter;
      }
      const rows = await guarded(() => repo.listAssets(ctx.workspaceId, clean));
      return rows.filter((a) => canReadAsset(a, actor.userId));
    },

    async getAccessibleAsset(assetId: string): Promise<BrandMediaRecordWithPath> {
      const actor = requireAccess();
      if (!deleteBrandMediaSchema.safeParse({ assetId }).success) throw new ContentRequestError('VALIDATION');
      const asset = await guarded(() => repo.findAssetById(ctx.workspaceId, assetId));
      if (!asset || !canReadAsset(asset, actor.userId)) throw new ContentAccessError('NOT_FOUND');
      return asset;
    },

    async reserveUpload(raw: unknown): Promise<BrandMediaReservation> {
      requireWrite();
      const parsed = reserveBrandMediaSchema.safeParse(raw);
      if (!parsed.success) throw new ContentRequestError('VALIDATION', parsed.error.issues[0]?.message);
      const visibility: ItemVisibility = ctx.workspaceKind === 'personal' ? 'private' : parsed.data.visibility;
      return await guarded(() =>
        repo.reserveAsset({
          workspaceId: ctx.workspaceId,
          brandId: parsed.data.brandId,
          visibility,
          fileName: parsed.data.fileName,
          mimeType: parsed.data.mimeType,
          byteSize: parsed.data.byteSize,
        }),
      );
    },

    async commitUpload(raw: unknown): Promise<BrandMediaRecordWithPath> {
      requireWrite();
      const parsed = commitBrandMediaSchema.safeParse(raw);
      if (!parsed.success) throw new ContentRequestError('VALIDATION', parsed.error.issues[0]?.message);
      return await guarded(() =>
        repo.commitAsset({
          workspaceId: ctx.workspaceId,
          reservationId: parsed.data.reservationId,
          fileName: parsed.data.fileName,
          mimeType: parsed.data.mimeType,
          byteSize: parsed.data.byteSize,
          width: parsed.data.width,
          height: parsed.data.height,
          tags: parsed.data.tags,
        }),
      );
    },

    async updateAsset(raw: unknown): Promise<BrandMediaAsset> {
      const actor = requireWrite();
      const parsed = updateBrandMediaSchema.safeParse(raw);
      if (!parsed.success) throw new ContentRequestError('VALIDATION', parsed.error.issues[0]?.message);
      const existing = await guarded(() => repo.findAssetById(ctx.workspaceId, parsed.data.assetId));
      if (!existing || !canReadAsset(existing, actor.userId)) throw new ContentAccessError('NOT_FOUND');
      if (existing.visibility === 'private' && existing.createdBy !== actor.userId) {
        throw new ContentAccessError('NOT_FOUND');
      }
      if (parsed.data.visibility !== undefined && parsed.data.visibility !== existing.visibility && existing.createdBy !== actor.userId) {
        throw new ContentAccessError('FORBIDDEN', 'Solo quien subió este medio puede cambiar su visibilidad.');
      }
      const updated = await guarded(() =>
        repo.updateAsset({
          ...(stripUndefined(parsed.data) as Parameters<BrandMediaRepository['updateAsset']>[0]),
          workspaceId: ctx.workspaceId,
          assetId: parsed.data.assetId,
        }),
      );
      if (!updated) throw new ContentAccessError('NOT_FOUND');
      return updated;
    },

    async deleteAsset(raw: unknown): Promise<{ deleted: true; objectPath: string }> {
      const actor = requireAccess();
      const parsed = deleteBrandMediaSchema.safeParse(raw);
      if (!parsed.success) throw new ContentRequestError('VALIDATION');
      const existing = await guarded(() => repo.findAssetById(ctx.workspaceId, parsed.data.assetId));
      if (!existing || !canReadAsset(existing, actor.userId)) throw new ContentAccessError('NOT_FOUND');
      const isAuthor = existing.createdBy === actor.userId;
      // Viewer degradado puede borrar únicamente sus propios activos `private` (ADR 0017 §3); `workspace` exige owner/admin o editor autor.
      if (existing.visibility === 'private') {
        if (!isAuthor) throw new ContentAccessError('FORBIDDEN');
      } else if (actor.role === 'viewer' || (actor.role === 'editor' && !isAuthor)) {
        throw new ContentAccessError('FORBIDDEN', 'No tienes permisos para eliminar este archivo del espacio.');
      }
      const result = await guarded(() => repo.deleteAsset(ctx.workspaceId, parsed.data.assetId));
      if (!result) throw new ContentAccessError('NOT_FOUND');
      return result;
    },

    async listPieceMedia(pieceId: string): Promise<ContentPieceMediaLink[]> {
      const actor = requireAccess();
      if (!deleteBrandMediaSchema.safeParse({ assetId: pieceId }).success) throw new ContentRequestError('VALIDATION');
      const links = await guarded(() => repo.listPieceMedia(ctx.workspaceId, pieceId));
      return links.filter((l) => canReadAsset(l.asset, actor.userId));
    },

    async attachToPiece(raw: unknown): Promise<ContentPieceMediaLink> {
      requireWrite();
      const parsed = attachPieceMediaSchema.safeParse(raw);
      if (!parsed.success) throw new ContentRequestError('VALIDATION');
      return await guarded(() =>
        repo.attachAssetToPiece({
          workspaceId: ctx.workspaceId,
          pieceId: parsed.data.pieceId,
          assetId: parsed.data.assetId,
          ...(parsed.data.position !== undefined ? { position: parsed.data.position } : {}),
        }),
      );
    },

    async detachFromPiece(raw: unknown): Promise<void> {
      requireWrite();
      const parsed = detachPieceMediaSchema.safeParse(raw);
      if (!parsed.success) throw new ContentRequestError('VALIDATION');
      const removed = await guarded(() => repo.detachAssetFromPiece(ctx.workspaceId, parsed.data.pieceId, parsed.data.assetId));
      if (!removed) throw new ContentAccessError('NOT_FOUND');
    },
  };
}

export {
  BRAND_MEDIA_IMAGE_MAX_BYTES,
  BRAND_MEDIA_MIME_TYPES,
  BRAND_MEDIA_VIDEO_MAX_BYTES,
  BRAND_MEDIA_WORKSPACE_MAX_BYTES,
  BRAND_MEDIA_WORKSPACE_MAX_COUNT,
  MAX_BRAND_MEDIA_TAGS,
  MAX_MEDIA_PER_PIECE,
  canDeleteBrandMediaAsset,
  canLinkMediaToBrand,
  canLinkMediaToPiece,
  canRoleWrite,
  maxBytesForBrandMediaMime,
} from '@hubly/domain';
