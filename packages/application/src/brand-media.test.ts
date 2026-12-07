import { describe, expect, it, vi } from 'vitest';
import {
  brandMediaFinalKey,
  brandMediaQuarantineKey,
  createBrandMediaService,
  createContentService,
  createTodo,
  exportWorkspaceData,
  formatContentMarkdown,
  InMemoryNoteRepository,
  InMemoryTodoRepository,
  parseHttpByteRange,
  updateTodo,
  type Brand,
  type BrandMediaAsset,
  type BrandMediaRepository,
  type ContentPiece,
  type ContentPieceComment,
  type ContentRepository,
} from './index';

const WS_ID = '11111111-1111-4111-8111-111111111111';
const BRAND_ID = '22222222-2222-4222-8222-222222222222';
const PIECE_ID = '33333333-3333-4333-8333-333333333333';
const ASSET_ID = '44444444-4444-4444-8444-444444444444';
const COMMENT_ID = '55555555-5555-4555-8555-555555555555';
const U_OWNER = '66666666-6666-4666-8666-666666666666';
const U_EDITOR = '77777777-7777-4777-8777-777777777777';
const U_VIEWER = '88888888-8888-4888-8888-888888888888';

describe('ADR 0017: claves R2 de medios, parseHttpByteRange, BrandMediaService, compositor y todos vinculados', () => {
  it('genera claves canónicas R2 y parsea cabeceras HTTP Range conforme a RFC 9110', () => {
    expect(brandMediaQuarantineKey(WS_ID, ASSET_ID)).toBe(`quarantine/${WS_ID}/media/${ASSET_ID}`);
    expect(brandMediaFinalKey(WS_ID, ASSET_ID)).toBe(`media/${WS_ID}/${ASSET_ID}`);

    expect(parseHttpByteRange(null, 1000)).toEqual({ kind: 'none' });
    expect(parseHttpByteRange('bytes=0-99', 1000)).toEqual({ kind: 'valid', start: 0, end: 99, offset: 0, length: 100 });
    expect(parseHttpByteRange('bytes=500-', 1000)).toEqual({ kind: 'valid', start: 500, end: 999, offset: 500, length: 500 });
    expect(parseHttpByteRange('bytes=-200', 1000)).toEqual({ kind: 'valid', start: 800, end: 999, offset: 800, length: 200 });
    expect(parseHttpByteRange('bytes=900-5000', 1000)).toEqual({ kind: 'valid', start: 900, end: 999, offset: 900, length: 100 });
    expect(parseHttpByteRange('bytes=1000-1200', 1000)).toEqual({ kind: 'unsatisfiable' });
    expect(parseHttpByteRange('bytes=0-10, 20-30', 1000)).toEqual({ kind: 'unsatisfiable' });
    expect(parseHttpByteRange('bytes=50-10', 1000)).toEqual({ kind: 'unsatisfiable' });
    expect(parseHttpByteRange('items=0-10', 1000)).toEqual({ kind: 'unsatisfiable' });
  });

  it('aplica permisos RBAC en BrandMediaService (incluyendo viewer degradado borrando solo sus private)', async () => {
    const privAsset: BrandMediaAsset & { objectPath: string } = {
      id: ASSET_ID,
      workspaceId: WS_ID,
      brandId: null,
      createdBy: U_VIEWER,
      visibility: 'private',
      objectPath: brandMediaFinalKey(WS_ID, ASSET_ID),
      fileName: 'borrador.png',
      mimeType: 'image/png',
      byteSize: 1024,
      width: 100,
      height: 100,
      tags: ['borrador'],
      usageCount: 0,
      archivedAt: null,
      createdAt: '2026-12-07T00:00:00.000Z',
      updatedAt: '2026-12-07T00:00:00.000Z',
    };
    const wsAsset = { ...privAsset, id: PIECE_ID, createdBy: U_OWNER, visibility: 'workspace' as const };
    const repo: BrandMediaRepository = {
      getWorkspaceUsage: vi.fn().mockResolvedValue({ usedBytes: 1024, assetCount: 1, maxBytes: 262144000, maxCount: 500 }),
      listAssets: vi.fn().mockResolvedValue([privAsset, wsAsset]),
      findAssetById: vi.fn().mockImplementation(async (_ws, id) => (id === ASSET_ID ? privAsset : id === PIECE_ID ? wsAsset : null)),
      listExpiredReservationPaths: vi.fn().mockResolvedValue([]),
      findActiveReservation: vi.fn().mockResolvedValue(null),
      reserveAsset: vi.fn(),
      deleteReservation: vi.fn().mockResolvedValue(true),
      commitAsset: vi.fn(),
      updateAsset: vi.fn().mockResolvedValue(wsAsset),
      deleteAsset: vi.fn().mockResolvedValue({ deleted: true, objectPath: privAsset.objectPath }),
      listPieceMedia: vi.fn().mockResolvedValue([]),
      listMediaForPieces: vi.fn().mockResolvedValue({}),
      attachAssetToPiece: vi.fn(),
      detachAssetFromPiece: vi.fn().mockResolvedValue(true),
    };

    const viewerSvc = createBrandMediaService(
      { userId: U_VIEWER, workspaceId: WS_ID, workspaceKind: 'agency', role: 'viewer', enabled: true },
      repo,
    );
    await expect(viewerSvc.reserveUpload({ fileName: 'a.png', mimeType: 'image/png', byteSize: 100 })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(viewerSvc.deleteAsset({ assetId: PIECE_ID })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(viewerSvc.deleteAsset({ assetId: ASSET_ID })).resolves.toEqual({ deleted: true, objectPath: privAsset.objectPath });

    // Editor no puede cambiar visibilidad de un activo subido por otro.
    const editorSvc = createBrandMediaService(
      { userId: U_EDITOR, workspaceId: WS_ID, workspaceKind: 'agency', role: 'editor', enabled: true },
      repo,
    );
    await expect(editorSvc.updateAsset({ assetId: PIECE_ID, visibility: 'private' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('valida concurrencia optimista, readiness al aprobar, comentarios y exportación Markdown extendida', async () => {
    const piece: ContentPiece = {
      id: PIECE_ID,
      workspaceId: WS_ID,
      brandId: BRAND_ID,
      createdBy: U_OWNER,
      title: 'Campaña invierno',
      brief: 'Brief de prueba',
      body: '',
      version: 2,
      campaign: 'Invierno',
      channel: 'instagram',
      plannedDate: '2026-12-07',
      plannedTime: '10:00',
      assigneeId: U_OWNER,
      status: 'revision',
      publishedDate: null,
      visibility: 'workspace',
      archivedAt: null,
      createdAt: '2026-12-07T00:00:00.000Z',
      updatedAt: '2026-12-07T00:00:00.000Z',
    };
    const comment: ContentPieceComment = {
      id: COMMENT_ID,
      workspaceId: WS_ID,
      pieceId: PIECE_ID,
      authorId: U_EDITOR,
      body: '@Ana listo para revisar',
      createdAt: '2026-12-07T09:00:00.000Z',
    };
    const repo: ContentRepository = {
      listBrands: vi.fn().mockResolvedValue([]),
      findBrandById: vi.fn().mockResolvedValue(null),
      createBrand: vi.fn(),
      updateBrand: vi.fn(),
      listPieces: vi.fn().mockResolvedValue([piece]),
      findPieceById: vi.fn().mockResolvedValue(piece),
      listPieceEvents: vi.fn().mockResolvedValue([]),
      createPiece: vi.fn().mockResolvedValue(piece),
      updatePiece: vi.fn().mockResolvedValue({ ...piece, version: 3 }),
      transitionPieceStatus: vi.fn().mockResolvedValue({ ...piece, status: 'aprobada' }),
      reschedulePiece: vi.fn().mockResolvedValue(piece),
      deletePiece: vi.fn().mockResolvedValue(true),
      countPiecesInRange: vi.fn().mockResolvedValue(1),
      listMembers: vi.fn().mockResolvedValue([]),
      listPieceComments: vi.fn().mockResolvedValue([comment]),
      createPieceComment: vi.fn().mockResolvedValue(comment),
      deletePieceComment: vi.fn().mockResolvedValue(true),
      countPieceMedia: vi.fn().mockResolvedValue(0),
      listPieceMedia: vi.fn().mockResolvedValue([]),
      listHubPieces: vi.fn().mockResolvedValue({ dueTodayOrOverdue: [piece], pendingReview: [piece] }),
    };

    const ownerSvc = createContentService(
      { userId: U_OWNER, workspaceId: WS_ID, workspaceKind: 'agency', role: 'owner', enabled: true },
      repo,
    );
    // expectedVersion obsoleto -> CONFLICT (409)
    await expect(ownerSvc.updatePiece({ pieceId: PIECE_ID, body: 'Nuevo', expectedVersion: 1 })).rejects.toMatchObject({ code: 'CONFLICT' });
    // Aprobar sin copy ni medios -> VALIDATION
    await expect(ownerSvc.transitionPieceStatus({ pieceId: PIECE_ID, status: 'aprobada' })).rejects.toMatchObject({ code: 'VALIDATION' });
    // Resumen en /hub para owner en agencia incluye revision; viewer no incluye revision.
    const hubOwner = await ownerSvc.getHubContentSummary('2026-12-07');
    expect(hubOwner.pendingReview).toHaveLength(1);
    const viewerSvc = createContentService(
      { userId: U_VIEWER, workspaceId: WS_ID, workspaceKind: 'agency', role: 'viewer', enabled: true },
      repo,
    );
    const hubViewer = await viewerSvc.getHubContentSummary('2026-12-07');
    expect(hubViewer.pendingReview).toHaveLength(0);
    await expect(viewerSvc.deletePieceComment({ pieceId: PIECE_ID, commentId: COMMENT_ID })).rejects.toMatchObject({ code: 'FORBIDDEN' });

    const brand: Brand = {
      id: BRAND_ID,
      workspaceId: WS_ID,
      createdBy: U_OWNER,
      name: 'Café Aurora',
      color: 'arena',
      visibility: 'workspace',
      archivedAt: null,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    };
    const md = formatContentMarkdown({
      brands: [brand],
      pieces: [{ ...piece, body: 'Copy final de invierno' }],
      exportedAt: '2026-12-07T10:00:00.000Z',
      commentsByPiece: { [PIECE_ID]: [comment] },
    });
    expect(md).toContain('#### Copy');
    expect(md).toContain('Copy final de invierno');
    expect(md).toContain('#### Comentarios');
    expect(md).toContain('@Ana listo para revisar');
  });

  it('bloquea brandId/pieceId en todos fuera del piloto y los incluye en exportación cuando está activo', async () => {
    const todoRepo = new InMemoryTodoRepository();
    const noteRepo = new InMemoryNoteRepository();
    const clock = { now: () => new Date('2026-12-07T12:00:00.000Z'), todayString: () => '2026-12-07' };
    const idGen = { generate: () => '99999999-9999-4999-8999-999999999999' };
    const ctx = { workspaceId: WS_ID, userId: U_OWNER, role: 'owner' as const };

    // Piloto desactivado -> rechaza brandId/pieceId
    await expect(
      createTodo(todoRepo, clock, idGen, { title: 'Tarea', detail: '', priority: 'medium', brandId: BRAND_ID }, ctx, noteRepo, { enabled: false }),
    ).rejects.toThrow(/no está disponible/);

    const contentLinks = {
      enabled: true,
      findBrand: async (id: string) =>
        id === BRAND_ID ? { workspaceId: WS_ID, createdBy: U_OWNER, visibility: 'workspace' as const, archivedAt: null } : null,
      findPiece: async (id: string) =>
        id === PIECE_ID ? { workspaceId: WS_ID, createdBy: U_OWNER, visibility: 'private' as const, archivedAt: null } : null,
    };

    // Todo workspace no puede apuntar a pieza private
    await expect(
      createTodo(todoRepo, clock, idGen, { title: 'Tarea', detail: '', priority: 'medium', visibility: 'workspace', pieceId: PIECE_ID }, ctx, noteRepo, contentLinks),
    ).rejects.toThrow(/no puede vincularse/);

    // Todo private sí puede apuntar a marca workspace + pieza private propia
    const created = await createTodo(
      todoRepo,
      clock,
      idGen,
      { title: 'Revisar reel', detail: '', priority: 'high', visibility: 'private', brandId: BRAND_ID, pieceId: PIECE_ID },
      ctx,
      noteRepo,
      contentLinks,
    );
    expect(created.brandId).toBe(BRAND_ID);
    expect(created.pieceId).toBe(PIECE_ID);

    // Exportación incluye referencias brandId y pieceId
    const exported = await exportWorkspaceData(noteRepo, todoRepo, clock, ctx);
    expect(exported.markdown).toContain(`(Marca: ${BRAND_ID})`);
    expect(exported.markdown).toContain(`(Pieza: ${PIECE_ID})`);

    // Desvincular pieceId a null funciona
    const unlinked = await updateTodo(todoRepo, clock, { id: created.id, pieceId: null }, ctx, noteRepo, contentLinks);
    expect(unlinked.pieceId).toBeNull();
    expect(unlinked.brandId).toBe(BRAND_ID);
  });
});
