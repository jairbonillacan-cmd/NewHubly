// Casos de uso, puerto y formateadores de exportación del calendario editorial (ADR 0011, #192, #228).
import {
  calendarDateSchema,
  contentRangeFilterSchema,
  createBrandSchema,
  createContentCommentSchema,
  createContentPieceSchema,
  deleteContentCommentSchema,
  deleteContentPieceSchema,
  rescheduleContentPieceSchema,
  transitionContentPieceStatusSchema,
  updateBrandSchema,
  updateContentPieceSchema,
} from '@hubly/contracts';
import {
  canDeleteContentComment,
  canDeleteContentPiece,
  canIssueApprovalLink,
  canKeepPieceContentState,
  canLinkPieceToBrand,
  canManageBrands,
  canTransitionPieceWithContent,
  canWriteContentPiece,
  type ApprovalDecisionRecord,
  type ApprovalLinkSummary,
  type Brand,
  type BrandColor,
  type BrandMediaAsset,
  type ContentChannel,
  type ContentPiece,
  type ContentPieceComment,
  type ContentPieceEvent,
  type ContentPieceMediaLink,
  type ContentPieceStatus,
  type ContentV1Status,
  type HubContentSummary,
  type ItemVisibility,
  type WorkspaceKind,
  type WorkspaceMemberSummary,
  type WorkspaceRole,
} from '@hubly/domain';

export type {
  Brand,
  BrandColor,
  ContentChannel,
  ContentPiece,
  ContentPieceComment,
  ContentPieceEvent,
  ContentPieceStatus,
  ContentV1Status,
  HubContentSummary,
  WorkspaceMemberSummary,
} from '@hubly/domain';

export type ContentErrorCode = 'UNAUTHENTICATED' | 'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT' | 'VALIDATION' | 'PILOT_DISABLED';
export type ContentFailure = 'conflict' | 'invalid';

export class ContentAccessError extends Error {
  readonly code: ContentErrorCode;
  constructor(code: ContentErrorCode = 'FORBIDDEN', message?: string) {
    super(
      message ??
        (code === 'UNAUTHENTICATED'
          ? 'Sesión no autenticada.'
          : code === 'PILOT_DISABLED'
            ? 'El piloto de calendario editorial no está habilitado en este espacio.'
            : code === 'NOT_FOUND'
              ? 'El recurso de contenido solicitado no está disponible.'
              : 'No tienes permisos para realizar esta acción en el calendario editorial.'),
    );
    this.name = 'ContentAccessError';
    this.code = code;
  }
}

export class ContentRequestError extends Error {
  readonly code: ContentErrorCode;
  readonly reason: ContentFailure;
  constructor(codeOrReason: ContentErrorCode | ContentFailure = 'VALIDATION', message?: string) {
    const isConflict = codeOrReason === 'CONFLICT' || codeOrReason === 'conflict';
    super(message ?? (isConflict ? 'Conflicto en la operación de contenido.' : 'Datos inválidos para el calendario editorial.'));
    this.name = 'ContentRequestError';
    this.code = isConflict ? 'CONFLICT' : 'VALIDATION';
    this.reason = isConflict ? 'conflict' : 'invalid';
  }
}

export interface ContentServiceContext {
  userId: string | null;
  workspaceId: string;
  workspaceKind: WorkspaceKind;
  role: WorkspaceRole | null;
  enabled: boolean;
}

export interface ContentPieceFilter {
  from?: string;
  to?: string;
  brandId?: string;
  channel?: ContentChannel;
  status?: ContentPieceStatus;
  assigneeId?: string;
  campaign?: string;
  includeArchived?: boolean;
  limit?: number;
  offset?: number;
}

export interface ContentWorkspaceSnapshot {
  workspaceId: string;
  brands: Brand[];
  pieces: ContentPiece[];
  campaigns: string[];
  members: WorkspaceMemberSummary[];
}

export interface ContentBrandsOverview {
  /** Activas primero y luego archivadas, cada grupo por nombre. */
  brands: Brand[];
  canManage: boolean;
}

export interface ContentRepository {
  listBrands(workspaceId: string, includeArchived?: boolean): Promise<Brand[]>;
  findBrandById(workspaceId: string, brandId: string): Promise<Brand | null>;
  createBrand(input: {
    workspaceId: string;
    createdBy: string;
    name: string;
    color: BrandColor;
    visibility: ItemVisibility;
  }): Promise<Brand>;
  updateBrand(input: {
    workspaceId: string;
    brandId: string;
    name?: string;
    color?: BrandColor;
    visibility?: ItemVisibility;
    archived?: boolean;
  }): Promise<Brand | null>;
  listPieces(workspaceId: string, filter?: ContentPieceFilter): Promise<ContentPiece[]>;
  findPieceById(workspaceId: string, pieceId: string): Promise<ContentPiece | null>;
  listPieceEvents(workspaceId: string, pieceId: string): Promise<ContentPieceEvent[]>;
  createPiece(input: {
    workspaceId: string;
    brandId: string | null;
    createdBy: string;
    title: string;
    brief: string;
    body?: string;
    campaign: string;
    channel: ContentChannel;
    plannedDate: string;
    plannedTime: string | null;
    assigneeId: string | null;
    status: 'idea' | 'borrador';
    visibility: ItemVisibility;
  }): Promise<ContentPiece>;
  updatePiece(input: {
    workspaceId: string;
    pieceId: string;
    brandId?: string | null;
    title?: string;
    brief?: string;
    body?: string;
    campaign?: string;
    channel?: ContentChannel;
    assigneeId?: string | null;
    visibility?: ItemVisibility;
    archived?: boolean;
    expectedVersion?: number;
  }): Promise<ContentPiece | null>;
  transitionPieceStatus(input: {
    workspaceId: string;
    pieceId: string;
    status: ContentV1Status;
    publishedDate: string | null;
  }): Promise<ContentPiece | null>;
  reschedulePiece(input: {
    workspaceId: string;
    pieceId: string;
    plannedDate: string;
    plannedTime?: string | null;
  }): Promise<ContentPiece | null>;
  deletePiece(workspaceId: string, pieceId: string): Promise<boolean>;
  countPiecesInRange(workspaceId: string, from: string, to: string): Promise<number>;
  listMembers(workspaceId: string): Promise<WorkspaceMemberSummary[]>;
  // Capacidades del compositor /contenido e integración /hub (ADR 0017; opcionales hasta completar migración 0007 en PR 3).
  listPieceComments?(workspaceId: string, pieceId: string): Promise<ContentPieceComment[]>;
  listCommentsForPieces?(workspaceId: string, pieceIds: readonly string[]): Promise<Record<string, ContentPieceComment[]>>;
  createPieceComment?(input: { workspaceId: string; pieceId: string; authorId: string; body: string }): Promise<ContentPieceComment>;
  deletePieceComment?(workspaceId: string, pieceId: string, commentId: string): Promise<boolean>;
  countPieceMedia?(workspaceId: string, pieceId: string): Promise<number>;
  listPieceMedia?(workspaceId: string, pieceId: string): Promise<ContentPieceMediaLink[]>;
  listHubPieces?(workspaceId: string, todayDate: string, includeReview: boolean): Promise<HubContentSummary>;
}

function translate(error: unknown): never {
  if (error instanceof ContentAccessError || error instanceof ContentRequestError) throw error;
  const failure = error as { name?: unknown; code?: unknown; message?: unknown; cause?: { code?: unknown; message?: unknown } } | null;
  const name = String(failure?.name ?? '');
  const code = String(failure?.cause?.code ?? failure?.code ?? '');
  const msg = `${typeof failure?.message === 'string' ? failure.message : ''} ${typeof failure?.cause?.message === 'string' ? failure.cause.message : ''}`;

  if (name === 'TenantAccessError' || code === '42501') {
    throw new ContentAccessError('FORBIDDEN');
  }
  // Invariantes de coherencia de la migración 0005 (#354): errores de datos con mensaje propio.
  if (msg.includes('private_piece_assignee_must_be_author')) {
    throw new ContentRequestError(
      'VALIDATION',
      'Una pieza privada solo puede tener como responsable a su autor. Hazla visible para el espacio o quita el responsable.',
    );
  }
  if (msg.includes('content_piece_brand_archived')) {
    throw new ContentRequestError('VALIDATION', 'Esa marca está archivada: restáurala para asignarle piezas.');
  }
  if (msg.includes('piece_has_shared_comments')) {
    throw new ContentRequestError('CONFLICT', 'No puedes hacer privada esta pieza porque tiene comentarios activos de otras personas.');
  }
  if (msg.includes('piece_missing_content')) {
    throw new ContentRequestError('VALIDATION', 'Escribe el copy o adjunta al menos un medio antes de aprobar o publicar esta pieza.');
  }
  if (msg.includes('content_piece_version_conflict')) {
    throw new ContentRequestError('CONFLICT', 'Alguien guardó una versión más reciente de esta pieza. Recarga antes de volver a guardar.');
  }
  if (msg.includes('brand_media_asset_protected')) {
    throw new ContentRequestError('CONFLICT', 'Este medio está protegido por el estado actual de la pieza.');
  }
  if (msg.includes('piece_awaiting_client_decision')) {
    throw new ContentRequestError(
      'CONFLICT',
      'Esta pieza está esperando aprobación del cliente. Retírala de aprobación antes de editar su contenido.',
    );
  }
  if (msg.includes('piece_has_client_approval_history')) {
    throw new ContentRequestError(
      'CONFLICT',
      'No puedes hacer privada esta pieza porque tiene historial de aprobación del cliente.',
    );
  }
  if (
    msg.includes('invalid_content_status_transition') ||
    code === 'invalid_content_status_transition' ||
    msg.includes('client_decision_required') ||
    msg.includes('client_approval_requires_link') ||
    msg.includes('UNIQUE constraint failed') ||
    code === '23505'
  ) {
    const isTransitionError =
      msg.includes('invalid_content_status_transition') ||
      code === 'invalid_content_status_transition' ||
      msg.includes('client_decision_required') ||
      msg.includes('client_approval_requires_link');
    throw new ContentRequestError('CONFLICT', isTransitionError ? 'Transición de estado de pieza no permitida.' : undefined);
  }
  if (
    msg.includes('CHECK constraint failed') ||
    msg.includes('FOREIGN KEY constraint failed') ||
    msg.includes('workspace_piece_requires_workspace_brand') ||
    code === '23503' ||
    code === '23514' ||
    code === '22023'
  ) {
    throw new ContentRequestError('VALIDATION');
  }
  throw error;
}

const guarded = <T>(run: () => Promise<T>) => run().catch(translate);
const stripUndefined = <T extends Record<string, unknown>>(obj: T) =>
  Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));

export {
  CONTENT_BODY_MAX,
  CONTENT_CHANNEL_COPY_LIMITS,
  CONTENT_COMMENT_MAX,
  canDeleteContentComment,
  canKeepPieceContentState,
  canTransitionPieceWithContent,
  getChannelCopyLimit,
  getNextContentStatuses,
  isCopyOverChannelLimit,
} from '@hubly/domain';

/**
 * Qué puede hacer una persona con una pieza que ya ve. Es la misma regla que aplica el servicio en cada caso de uso;
 * la interfaz la usa solo para no ofrecer acciones que el servidor va a rechazar.
 */
export function contentPiecePermissions(
  piece: { visibility: ItemVisibility; createdBy: string },
  actor: { userId: string; role: WorkspaceRole | null },
): { canEdit: boolean; canDelete: boolean; canChangeVisibility: boolean } {
  const isAuthor = piece.createdBy === actor.userId;
  const canWrite = canWriteContentPiece(actor.role);
  if (piece.visibility === 'private') {
    const own = isAuthor && canWrite;
    return { canEdit: own, canDelete: isAuthor, canChangeVisibility: own };
  }
  return {
    canEdit: canWrite,
    canDelete: canDeleteContentPiece(actor.role, isAuthor),
    canChangeVisibility: canWrite && isAuthor,
  };
}

export function createContentService(ctx: ContentServiceContext, repo: ContentRepository) {
  function requireAccess(): { userId: string; role: WorkspaceRole } {
    if (!ctx.enabled) throw new ContentAccessError('PILOT_DISABLED');
    if (!ctx.userId || !ctx.role || !ctx.workspaceId) throw new ContentAccessError('UNAUTHENTICATED');
    return { userId: ctx.userId, role: ctx.role };
  }
  function requireManageBrands() {
    const actor = requireAccess();
    if (!canManageBrands(actor.role)) throw new ContentAccessError('FORBIDDEN');
    return actor;
  }
  function requireWritePiece() {
    const actor = requireAccess();
    if (!canWriteContentPiece(actor.role)) throw new ContentAccessError('FORBIDDEN');
    return actor;
  }

  function canReadItem(item: { visibility: ItemVisibility; createdBy: string }, actorUserId: string): boolean {
    return item.visibility === 'workspace' || item.createdBy === actorUserId;
  }

  function canEditItem(item: { visibility: ItemVisibility; createdBy: string }, actor: { userId: string; role: WorkspaceRole }): boolean {
    return contentPiecePermissions(item, actor).canEdit;
  }

  async function validateBrandLink(
    brandId: string | null,
    pieceVisibility: ItemVisibility,
    actorUserId: string,
  ): Promise<void> {
    if (brandId === null) return;
    const brand = await guarded(() => repo.findBrandById(ctx.workspaceId, brandId));
    if (!brand || !canReadItem(brand, actorUserId)) {
      throw new ContentAccessError('NOT_FOUND', 'La marca indicada no existe en este espacio.');
    }
    if (!canLinkPieceToBrand(pieceVisibility, brand.visibility, brand.createdBy, actorUserId)) {
      throw new ContentRequestError(
        'VALIDATION',
        'Una pieza compartida con la agencia solo puede vincularse a una marca visible para toda la agencia.',
      );
    }
  }

  return {
    async getSnapshot(filter?: unknown): Promise<ContentWorkspaceSnapshot> {
      const actor = requireAccess();
      let cleanFilter: ContentPieceFilter | undefined;
      if (filter !== undefined) {
        const parsed = contentRangeFilterSchema.safeParse(filter);
        if (!parsed.success) throw new ContentRequestError('VALIDATION');
        cleanFilter = stripUndefined(parsed.data) as ContentPieceFilter;
      }
      const [rawBrands, rawPieces, members] = await guarded(() =>
        Promise.all([
          repo.listBrands(ctx.workspaceId, true),
          repo.listPieces(ctx.workspaceId, cleanFilter),
          repo.listMembers(ctx.workspaceId),
        ]),
      );
      const pieces = rawPieces.filter((p) => canReadItem(p, actor.userId));
      const referencedBrandIds = new Set(pieces.map((p) => p.brandId).filter((id): id is string => id !== null));
      if (cleanFilter?.brandId) referencedBrandIds.add(cleanFilter.brandId);
      const brands = rawBrands.filter(
        (b) => canReadItem(b, actor.userId) && (cleanFilter?.includeArchived || b.archivedAt === null || referencedBrandIds.has(b.id)),
      );
      const campaigns = Array.from(new Set(pieces.map((p) => p.campaign.trim()).filter(Boolean))).sort((a, b) =>
        a.localeCompare(b, 'es'),
      );
      return { workspaceId: ctx.workspaceId, brands, pieces, campaigns, members };
    },
    async getPieceDetail(pieceId: string): Promise<{
      piece: ContentPiece;
      events: ContentPieceEvent[];
      comments: ContentPieceComment[];
      media: ContentPieceMediaLink[];
    }> {
      const actor = requireAccess();
      if (!deleteContentPieceSchema.safeParse({ pieceId }).success) throw new ContentRequestError('VALIDATION');
      const piece = await guarded(() => repo.findPieceById(ctx.workspaceId, pieceId));
      if (!piece || !canReadItem(piece, actor.userId)) throw new ContentAccessError('NOT_FOUND');
      const [events, comments, media] = await guarded(() =>
        Promise.all([
          repo.listPieceEvents(ctx.workspaceId, pieceId),
          repo.listPieceComments ? repo.listPieceComments(ctx.workspaceId, pieceId) : Promise.resolve([]),
          repo.listPieceMedia ? repo.listPieceMedia(ctx.workspaceId, pieceId) : Promise.resolve([]),
        ]),
      );
      return { piece, events, comments, media };
    },
    async listPieceComments(pieceId: string): Promise<ContentPieceComment[]> {
      const actor = requireAccess();
      if (!deleteContentPieceSchema.safeParse({ pieceId }).success) throw new ContentRequestError('VALIDATION');
      const piece = await guarded(() => repo.findPieceById(ctx.workspaceId, pieceId));
      if (!piece || !canReadItem(piece, actor.userId)) throw new ContentAccessError('NOT_FOUND');
      if (!repo.listPieceComments) return [];
      return await guarded(() => repo.listPieceComments!(ctx.workspaceId, pieceId));
    },
    async createPieceComment(raw: unknown): Promise<ContentPieceComment> {
      const actor = requireWritePiece();
      const parsed = createContentCommentSchema.safeParse(raw);
      if (!parsed.success) throw new ContentRequestError('VALIDATION', parsed.error.issues[0]?.message);
      const piece = await guarded(() => repo.findPieceById(ctx.workspaceId, parsed.data.pieceId));
      if (!piece || !canReadItem(piece, actor.userId)) throw new ContentAccessError('NOT_FOUND');
      if (!canEditItem(piece, actor)) throw new ContentAccessError('FORBIDDEN');
      if (!repo.createPieceComment) throw new ContentRequestError('VALIDATION', 'Comentarios no disponibles todavía.');
      return await guarded(() =>
        repo.createPieceComment!({
          workspaceId: ctx.workspaceId,
          pieceId: parsed.data.pieceId,
          authorId: actor.userId,
          body: parsed.data.body,
        }),
      );
    },
    async deletePieceComment(raw: unknown): Promise<void> {
      const actor = requireAccess();
      const parsed = deleteContentCommentSchema.safeParse(raw);
      if (!parsed.success) throw new ContentRequestError('VALIDATION');
      const piece = await guarded(() => repo.findPieceById(ctx.workspaceId, parsed.data.pieceId));
      if (!piece || !canReadItem(piece, actor.userId)) throw new ContentAccessError('NOT_FOUND');
      if (!repo.listPieceComments || !repo.deletePieceComment) throw new ContentAccessError('NOT_FOUND');
      const comments = await guarded(() => repo.listPieceComments!(ctx.workspaceId, parsed.data.pieceId));
      const target = comments.find((c) => c.id === parsed.data.commentId);
      if (!target) throw new ContentAccessError('NOT_FOUND');
      const allowed = canDeleteContentComment(
        actor.role,
        target.authorId === actor.userId,
        piece.visibility,
        piece.createdBy === actor.userId,
      );
      if (!allowed) throw new ContentAccessError('FORBIDDEN');
      const deleted = await guarded(() => repo.deletePieceComment!(ctx.workspaceId, parsed.data.pieceId, parsed.data.commentId));
      if (!deleted) throw new ContentAccessError('NOT_FOUND');
    },
    async getHubContentSummary(todayDate: string): Promise<HubContentSummary> {
      const actor = requireAccess();
      if (!calendarDateSchema.safeParse(todayDate).success) throw new ContentRequestError('VALIDATION');
      const includeReview = ctx.workspaceKind === 'agency' && canWriteContentPiece(actor.role);
      if (!repo.listHubPieces) return { dueTodayOrOverdue: [], pendingReview: [] };
      const summary = await guarded(() => repo.listHubPieces!(ctx.workspaceId, todayDate, includeReview));
      return {
        dueTodayOrOverdue: summary.dueTodayOrOverdue.filter((p) => canReadItem(p, actor.userId)),
        pendingReview: includeReview ? summary.pendingReview.filter((p) => canReadItem(p, actor.userId)) : [],
      };
    },
    async countPiecesForWeek(from: string, to: string): Promise<number> {
      requireAccess();
      if (!calendarDateSchema.safeParse(from).success || !calendarDateSchema.safeParse(to).success || from > to) {
        throw new ContentRequestError('VALIDATION');
      }
      return await guarded(() => repo.countPiecesInRange(ctx.workspaceId, from, to));
    },
    /**
     * Marcas del espacio para la pantalla de Clientes: las visibles para la persona (compartidas y sus privadas),
     * incluidas las archivadas, y si puede gestionarlas (owner/admin). Sin piezas: no depende de rangos ni límites.
     */
    async getBrandsOverview(): Promise<ContentBrandsOverview> {
      const actor = requireAccess();
      const rawBrands = await guarded(() => repo.listBrands(ctx.workspaceId, true));
      const brands = rawBrands
        .filter((b) => canReadItem(b, actor.userId))
        .sort((a, b) => Number(a.archivedAt !== null) - Number(b.archivedAt !== null) || a.name.localeCompare(b.name, 'es'));
      return { brands, canManage: canManageBrands(actor.role) };
    },
    async createBrand(raw: unknown): Promise<Brand> {
      const actor = requireManageBrands();
      const parsed = createBrandSchema.safeParse(raw);
      if (!parsed.success) throw new ContentRequestError('VALIDATION');
      return await guarded(() => repo.createBrand({ workspaceId: ctx.workspaceId, createdBy: actor.userId, ...parsed.data }));
    },
    async updateBrand(raw: unknown): Promise<Brand> {
      const actor = requireManageBrands();
      const parsed = updateBrandSchema.safeParse(raw);
      if (!parsed.success) throw new ContentRequestError('VALIDATION');
      const existing = await guarded(() => repo.findBrandById(ctx.workspaceId, parsed.data.brandId));
      if (!existing || !canReadItem(existing, actor.userId)) throw new ContentAccessError('NOT_FOUND');
      if (parsed.data.visibility !== undefined && parsed.data.visibility !== existing.visibility && existing.createdBy !== actor.userId) {
        throw new ContentAccessError('FORBIDDEN');
      }
      const updated = await guarded(() =>
        repo.updateBrand({
          ...(stripUndefined(parsed.data) as Parameters<ContentRepository['updateBrand']>[0]),
          workspaceId: ctx.workspaceId,
          brandId: parsed.data.brandId,
        }),
      );
      if (!updated) throw new ContentAccessError('NOT_FOUND');
      return updated;
    },
    async createPiece(raw: unknown): Promise<ContentPiece> {
      const actor = requireWritePiece();
      const parsed = createContentPieceSchema.safeParse(raw);
      if (!parsed.success) throw new ContentRequestError('VALIDATION');
      await validateBrandLink(parsed.data.brandId, parsed.data.visibility, actor.userId);
      return await guarded(() => repo.createPiece({ workspaceId: ctx.workspaceId, createdBy: actor.userId, ...parsed.data }));
    },
    async updatePiece(raw: unknown): Promise<ContentPiece> {
      const actor = requireWritePiece();
      const parsed = updateContentPieceSchema.safeParse(raw);
      if (!parsed.success) throw new ContentRequestError('VALIDATION');
      const current = await guarded(() => repo.findPieceById(ctx.workspaceId, parsed.data.pieceId));
      if (!current || !canReadItem(current, actor.userId)) throw new ContentAccessError('NOT_FOUND');
      if (!canEditItem(current, actor)) throw new ContentAccessError('FORBIDDEN');
      // ADR 0018 §1: retirar de `aprobacion_cliente` a `revision` está reservado a `owner`/`admin`.
      if (current.status === 'aprobacion_cliente' && !canIssueApprovalLink(actor.role)) {
        throw new ContentAccessError(
          'FORBIDDEN',
          'Solo propietarios y administradores pueden retirar piezas de aprobación del cliente.',
        );
      }
      if (parsed.data.visibility !== undefined && parsed.data.visibility !== current.visibility && current.createdBy !== actor.userId) {
        throw new ContentAccessError('FORBIDDEN');
      }
      if (parsed.data.brandId !== undefined || parsed.data.visibility !== undefined) {
        const nextVisibility = parsed.data.visibility ?? current.visibility;
        const nextBrandId = parsed.data.brandId !== undefined ? parsed.data.brandId : current.brandId;
        await validateBrandLink(nextBrandId, nextVisibility, actor.userId);
      }
      if (parsed.data.expectedVersion !== undefined && current.version !== undefined && current.version !== parsed.data.expectedVersion) {
        throw new ContentRequestError('CONFLICT', 'Alguien guardó una versión más reciente de esta pieza. Recarga antes de volver a guardar.');
      }
      if (parsed.data.body !== undefined && current.body !== undefined && parsed.data.body !== current.body) {
        const mediaCount = repo.countPieceMedia ? await guarded(() => repo.countPieceMedia!(ctx.workspaceId, current.id)) : 0;
        if (!canKeepPieceContentState(current.status, { body: parsed.data.body, mediaCount })) {
          throw new ContentRequestError('VALIDATION', 'Una pieza aprobada o publicada necesita copy o al menos un medio vinculado.');
        }
      }
      const updated = await guarded(() =>
        repo.updatePiece({
          ...(stripUndefined(parsed.data) as Parameters<ContentRepository['updatePiece']>[0]),
          workspaceId: ctx.workspaceId,
          pieceId: parsed.data.pieceId,
        }),
      );
      if (!updated) throw new ContentAccessError('NOT_FOUND');
      return updated;
    },
    async transitionPieceStatus(raw: unknown): Promise<ContentPiece> {
      const actor = requireWritePiece();
      const parsed = transitionContentPieceStatusSchema.safeParse(raw);
      if (!parsed.success) throw new ContentRequestError('VALIDATION');
      const current = await guarded(() => repo.findPieceById(ctx.workspaceId, parsed.data.pieceId));
      if (!current || !canReadItem(current, actor.userId)) throw new ContentAccessError('NOT_FOUND');
      if (!canEditItem(current, actor)) throw new ContentAccessError('FORBIDDEN');
      // ADR 0018 §1: retirar de `aprobacion_cliente` a `revision` está reservado a `owner`/`admin`.
      if (current.status === 'aprobacion_cliente' && !canIssueApprovalLink(actor.role)) {
        throw new ContentAccessError(
          'FORBIDDEN',
          'Solo propietarios y administradores pueden retirar piezas de aprobación del cliente.',
        );
      }
      const enforceContentReadiness = current.body !== undefined || repo.countPieceMedia !== undefined;
      const mediaCount = enforceContentReadiness && (parsed.data.status === 'aprobada' || parsed.data.status === 'publicada') && repo.countPieceMedia
        ? await guarded(() => repo.countPieceMedia!(ctx.workspaceId, current.id))
        : 0;
      const check = canTransitionPieceWithContent(current.status, parsed.data.status, {
        body: enforceContentReadiness ? (current.body ?? '') : 'legacy-pre-0007',
        mediaCount,
      });
      if (!check.allowed) {
        if (check.reason === 'missing_content') {
          throw new ContentRequestError('VALIDATION', 'Escribe el copy o adjunta al menos un medio antes de aprobar o publicar esta pieza.');
        }
        throw new ContentRequestError('CONFLICT', 'Transición de estado de pieza no permitida.');
      }
      const publishedDate =
        parsed.data.status === 'publicada' ? (parsed.data.publishedDate ?? new Date().toISOString().slice(0, 10)) : null;
      const updated = await guarded(() =>
        repo.transitionPieceStatus({
          workspaceId: ctx.workspaceId,
          pieceId: parsed.data.pieceId,
          status: parsed.data.status,
          publishedDate,
        }),
      );
      if (!updated) throw new ContentAccessError('NOT_FOUND');
      return updated;
    },
    async reschedulePiece(raw: unknown): Promise<ContentPiece> {
      const actor = requireWritePiece();
      const parsed = rescheduleContentPieceSchema.safeParse(raw);
      if (!parsed.success) throw new ContentRequestError('VALIDATION');
      const current = await guarded(() => repo.findPieceById(ctx.workspaceId, parsed.data.pieceId));
      if (!current || !canReadItem(current, actor.userId)) throw new ContentAccessError('NOT_FOUND');
      if (!canEditItem(current, actor)) throw new ContentAccessError('FORBIDDEN');
      // ADR 0018 §1: retirar de `aprobacion_cliente` a `revision` está reservado a `owner`/`admin`.
      if (current.status === 'aprobacion_cliente' && !canIssueApprovalLink(actor.role)) {
        throw new ContentAccessError(
          'FORBIDDEN',
          'Solo propietarios y administradores pueden retirar piezas de aprobación del cliente.',
        );
      }
      const updated = await guarded(() =>
        repo.reschedulePiece({
          workspaceId: ctx.workspaceId,
          pieceId: parsed.data.pieceId,
          plannedDate: parsed.data.plannedDate,
          ...(parsed.data.plannedTime !== undefined ? { plannedTime: parsed.data.plannedTime } : {}),
        }),
      );
      if (!updated) throw new ContentAccessError('NOT_FOUND');
      return updated;
    },
    async deletePiece(raw: unknown): Promise<void> {
      const actor = requireAccess();
      const parsed = deleteContentPieceSchema.safeParse(raw);
      if (!parsed.success) throw new ContentRequestError('VALIDATION');
      const current = await guarded(() => repo.findPieceById(ctx.workspaceId, parsed.data.pieceId));
      if (!current || !canReadItem(current, actor.userId)) throw new ContentAccessError('NOT_FOUND');
      if (!contentPiecePermissions(current, actor).canDelete) {
        throw new ContentAccessError('FORBIDDEN');
      }
      if (!(await guarded(() => repo.deletePiece(ctx.workspaceId, parsed.data.pieceId)))) {
        throw new ContentAccessError('NOT_FOUND');
      }
    },
  };
}

const sanitizeInlineMd = (v: string): string => v.replace(/[\r\n]+/g, ' ').trim();
const indentMdBlock = (v: string): string =>
  v
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => `    ${line}`)
    .join('\n');

export function formatContentMarkdown(data: {
  brands: Brand[];
  pieces: ContentPiece[];
  exportedAt: string;
  mediaByPiece?: Record<string, readonly BrandMediaAsset[]> | undefined;
  commentsByPiece?: Record<string, readonly ContentPieceComment[]> | undefined;
  approvalDecisionsByPiece?: Record<string, readonly ApprovalDecisionRecord[]> | undefined;
  approvalLinks?: readonly ApprovalLinkSummary[] | undefined;
}): string {
  const brandById = new Map(data.brands.map((b) => [b.id, sanitizeInlineMd(b.name)]));
  const pieceTitleById = new Map(data.pieces.map((p) => [p.id, sanitizeInlineMd(p.title)]));
  const mdBrands = data.brands
    .map((b) => `- **${sanitizeInlineMd(b.name)}** (${b.color})${b.archivedAt ? ' [Archivada]' : ''}`)
    .join('\n');
  const mdPieces = data.pieces
    .map((p) => {
      const when = p.plannedTime ? `${p.plannedDate} ${p.plannedTime}` : p.plannedDate;
      const brandLabel = p.brandId ? (brandById.get(p.brandId) ?? 'Sin marca') : 'Sin marca';
      const meta = [`Marca: ${brandLabel}`, `Canal: ${p.channel}`, `Estado: ${p.status}`, `Fecha: ${when}`];
      if (p.clientApproved) meta.push('Aprobada por cliente');
      if (p.campaign) meta.push(`Campaña: ${sanitizeInlineMd(p.campaign)}`);
      if (p.publishedDate) meta.push(`Publicada: ${p.publishedDate}`);
      const sections = [`### ${sanitizeInlineMd(p.title)}\n- ${meta.join(' · ')}`];
      if (p.body && p.body.trim()) {
        sections.push(`#### Copy\n${indentMdBlock(p.body)}`);
      }
      if (p.brief) {
        sections.push(p.body && p.body.trim() ? `#### Brief\n${indentMdBlock(p.brief)}` : indentMdBlock(p.brief));
      }
      const media = data.mediaByPiece?.[p.id] ?? [];
      if (media.length > 0) {
        const lines = media.map((m) => `- ${sanitizeInlineMd(m.fileName)} (${m.mimeType}, ${m.byteSize} B${m.tags.length > 0 ? ` · ${m.tags.map(sanitizeInlineMd).join(', ')}` : ''})`);
        sections.push(`#### Medios\n${lines.join('\n')}`);
      }
      const comments = data.commentsByPiece?.[p.id] ?? [];
      if (comments.length > 0) {
        const lines = comments.map((c) => `- (${sanitizeInlineMd(c.createdAt)}): ${sanitizeInlineMd(c.body)}`);
        sections.push(`#### Comentarios\n${lines.join('\n')}`);
      }
      const decisions = data.approvalDecisionsByPiece?.[p.id] ?? [];
      if (decisions.length > 0) {
        const lines = decisions.map((d) => {
          const verdict = d.decision === 'aprobada' ? 'Aprobada' : 'Cambios pedidos';
          const commentSuffix = d.comment ? `: ${sanitizeInlineMd(d.comment)}` : '';
          return `- (${sanitizeInlineMd(d.createdAt)}) ${sanitizeInlineMd(d.reviewerName)} — ${verdict}${commentSuffix}`;
        });
        sections.push(`#### Decisiones del cliente\n${lines.join('\n')}`);
      }
      return sections.join('\n\n');
    })
    .join('\n\n');
  const links = data.approvalLinks ?? [];
  const mdLinksSection =
    links.length > 0
      ? `\n\n## Enlaces de aprobación\n${links
          .map((link) => {
            const title = sanitizeInlineMd(link.label ?? link.id);
            const brandLabel = link.brandId ? (brandById.get(link.brandId) ?? link.brandId) : 'Sin marca';
            const parts = [
              `Marca: ${brandLabel}`,
              `Emisor: ${sanitizeInlineMd(link.createdBy)}`,
              `Creado: ${sanitizeInlineMd(link.createdAt)}`,
              `Caduca: ${sanitizeInlineMd(link.expiresAt)}`,
            ];
            if (link.revokedAt) parts.push(`Revocado: ${sanitizeInlineMd(link.revokedAt)}`);
            const pieceSummary =
              link.pieces.length > 0
                ? link.pieces.map((lp) => `${pieceTitleById.get(lp.pieceId) ?? lp.pieceId} (${lp.state})`).join(', ')
                : 'Sin piezas';
            parts.push(`Piezas: ${pieceSummary}`);
            return `- **${title}** · ${parts.join(' · ')}`;
          })
          .join('\n')}`
      : '';
  return `# Calendario editorial\n\nExportado: ${sanitizeInlineMd(data.exportedAt)}\n\n## Marcas\n${mdBrands || 'Sin marcas.'}\n\n## Piezas\n${mdPieces || 'Sin piezas.'}${mdLinksSection}\n`;
}

const CONTROL_ICS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const escapeIcsText = (v: string): string =>
  v.replace(CONTROL_ICS_RE, '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
function utf8Bytes(s: string): number {
  let bytes = 0;
  for (const ch of s) {
    const cp = ch.codePointAt(0) ?? 0;
    bytes += cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
  }
  return bytes;
}

function foldIcsLine(line: string): string {
  if (utf8Bytes(line) <= 75) return line;
  const parts: string[] = [];
  let current = '';
  let limit = 75;
  for (const ch of line) {
    if (utf8Bytes(current + ch) > limit) {
      parts.push(current);
      current = ch;
      limit = 74;
    } else {
      current += ch;
    }
  }
  if (current) parts.push(current);
  return parts.join('\r\n ');
}

export function formatContentIcs(data: { brands: Brand[]; pieces: ContentPiece[]; exportedAt: string }): string {
  const brandById = new Map(data.brands.map((b) => [b.id, b.name]));
  const parsedDate = new Date(data.exportedAt);
  const dtStamp = (Number.isNaN(parsedDate.getTime()) ? new Date() : parsedDate)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Hubly//Calendario Editorial//ES', 'CALSCALE:GREGORIAN'];
  for (const p of data.pieces) {
    const brandName = p.brandId ? brandById.get(p.brandId) : undefined;
    const ymd = p.plannedDate.replace(/-/g, '');
    const dtStart = p.plannedTime ? `DTSTART:${ymd}T${p.plannedTime.slice(0, 5).replace(':', '')}00` : `DTSTART;VALUE=DATE:${ymd}`;
    const descParts = [
      `Canal: ${p.channel}`,
      `Estado: ${p.status}`,
      ...(p.campaign ? [`Campaña: ${p.campaign}`] : []),
      ...(p.brief ? [p.brief] : []),
    ];
    lines.push(
      'BEGIN:VEVENT',
      `UID:${p.id}@hubly.mx`,
      `DTSTAMP:${dtStamp}`,
      dtStart,
      `SUMMARY:${escapeIcsText(brandName ? `[${brandName}] ${p.title}` : p.title)}`,
      `DESCRIPTION:${escapeIcsText(descParts.join('\n'))}`,
      `CATEGORIES:${[p.channel, p.campaign].filter(Boolean).map(escapeIcsText).join(',')}`,
      `STATUS:${p.status === 'aprobada' || p.status === 'publicada' ? 'CONFIRMED' : 'TENTATIVE'}`,
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return `${lines.map(foldIcsLine).join('\r\n')}\r\n`;
}
