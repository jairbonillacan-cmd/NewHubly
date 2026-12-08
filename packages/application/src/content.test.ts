import { describe, expect, it, vi } from 'vitest';
import {
  ContentAccessError,
  ContentRequestError,
  contentPiecePermissions,
  createContentService,
  formatContentIcs,
  formatContentMarkdown,
  type Brand,
  type ContentPiece,
  type ContentRepository,
  type ContentServiceContext,
} from './index';

const workspaceId = '11111111-1111-4111-8111-111111111111';
const brandId = '22222222-2222-4222-8222-222222222222';
const privateBrandId = '22222222-2222-4222-8222-222222222229';
const pieceId = '33333333-3333-4333-8333-333333333333';
const userId = '44444444-4444-4444-8444-444444444444';
const otherUserId = '55555555-5555-4555-8555-555555555555';

const baseBrand: Brand = {
  id: brandId,
  workspaceId,
  createdBy: userId,
  name: 'Lumen',
  color: 'azul',
  visibility: 'workspace',
  archivedAt: null,
  createdAt: '2026-11-06T10:00:00Z',
  updatedAt: '2026-11-06T10:00:00Z',
};

const privateBrand: Brand = {
  ...baseBrand,
  id: privateBrandId,
  name: 'Borrador Privado',
  visibility: 'private',
};

const basePiece: ContentPiece = {
  id: pieceId,
  workspaceId,
  brandId,
  createdBy: userId,
  title: 'Reel de temporada',
  brief: 'Guion breve, claro; con gancho.',
  campaign: 'Invierno',
  channel: 'instagram',
  plannedDate: '2026-11-10',
  plannedTime: '09:30',
  assigneeId: userId,
  status: 'idea',
  publishedDate: null,
  visibility: 'workspace',
  archivedAt: null,
  createdAt: '2026-11-06T10:00:00Z',
  updatedAt: '2026-11-06T10:00:00Z',
};

const baseCtx: ContentServiceContext = {
  userId,
  workspaceId,
  workspaceKind: 'agency',
  role: 'owner',
  enabled: true,
};

function makeRepo(overrides: Partial<ContentRepository> = {}): ContentRepository {
  return {
    listBrands: vi.fn().mockResolvedValue([baseBrand]),
    findBrandById: vi.fn().mockImplementation(async (_wsId, id) => (id === privateBrandId ? privateBrand : baseBrand)),
    createBrand: vi.fn().mockImplementation(async (i) => ({ ...baseBrand, ...i })),
    updateBrand: vi.fn().mockImplementation(async (i) => ({ ...baseBrand, ...i })),
    listPieces: vi.fn().mockResolvedValue([basePiece]),
    findPieceById: vi.fn().mockResolvedValue(basePiece),
    listPieceEvents: vi
      .fn()
      .mockResolvedValue([{ id: 'e-1', workspaceId, pieceId, kind: 'created', from: null, to: 'idea', actorId: userId, at: '2026-11-06T10:00:00Z' }]),
    createPiece: vi.fn().mockImplementation(async (i) => ({ ...basePiece, ...i })),
    updatePiece: vi.fn().mockImplementation(async (i) => ({ ...basePiece, ...i })),
    transitionPieceStatus: vi.fn().mockImplementation(async (i) => ({ ...basePiece, status: i.status, publishedDate: i.publishedDate })),
    reschedulePiece: vi.fn().mockImplementation(async (i) => ({ ...basePiece, plannedDate: i.plannedDate, plannedTime: i.plannedTime ?? null })),
    deletePiece: vi.fn().mockResolvedValue(true),
    countPiecesInRange: vi.fn().mockResolvedValue(3),
    listMembers: vi.fn().mockResolvedValue([{ userId, role: 'owner', displayName: 'Ana' }]),
    ...overrides,
  };
}

describe('Servicio de calendario editorial (ADR 0011, #192, #228)', () => {
  it('opera en espacio personal y agencia cuando el piloto está habilitado y falla cerrado si no lo está', async () => {
    const personal = createContentService({ ...baseCtx, workspaceKind: 'personal' }, makeRepo());
    const snap = await personal.getSnapshot({ from: '2026-11-01', to: '2026-11-30', limit: 50 });
    expect(snap.campaigns).toEqual(['Invierno']);
    expect(await personal.countPiecesForWeek('2026-11-09', '2026-11-15')).toBe(3);

    const disabled = createContentService({ ...baseCtx, enabled: false }, makeRepo());
    await expect(disabled.getSnapshot()).rejects.toMatchObject({ code: 'PILOT_DISABLED' });
    const unauth = createContentService({ ...baseCtx, userId: null }, makeRepo());
    await expect(unauth.getSnapshot()).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('aplica permisos por rol en marcas y piezas (owner/admin vs editor vs viewer)', async () => {
    const editorSvc = createContentService({ ...baseCtx, role: 'editor' }, makeRepo());
    await expect(editorSvc.createBrand({ name: 'Nueva' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect((await editorSvc.createPiece({ brandId, title: 'Post', plannedDate: '2026-11-10' })).title).toBe('Post');
    await expect(editorSvc.deletePiece({ pieceId })).resolves.toBeUndefined();

    const editorNotAuthor = createContentService(
      { ...baseCtx, role: 'editor', userId: otherUserId },
      makeRepo({ findPieceById: vi.fn().mockResolvedValue(basePiece) }),
    );
    await expect(editorNotAuthor.deletePiece({ pieceId })).rejects.toMatchObject({ code: 'FORBIDDEN' });

    const viewerSvc = createContentService({ ...baseCtx, role: 'viewer' }, makeRepo());
    await expect(viewerSvc.createPiece({ brandId, title: 'Post', plannedDate: '2026-11-10' })).rejects.toBeInstanceOf(ContentAccessError);
  });

  it('impide vincular una pieza workspace a una marca private tanto al crear como al actualizar (#228)', async () => {
    const svc = createContentService(baseCtx, makeRepo());

    await expect(
      svc.createPiece({ brandId: privateBrandId, title: 'Pieza compartida', plannedDate: '2026-11-10', visibility: 'workspace' }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });

    const privateOnPrivate = await svc.createPiece({
      brandId: privateBrandId,
      title: 'Borrador propio',
      plannedDate: '2026-11-10',
      visibility: 'private',
    });
    expect(privateOnPrivate.brandId).toBe(privateBrandId);

    const sinMarca = await svc.createPiece({ title: 'Idea libre', plannedDate: '2026-11-10' });
    expect(sinMarca.brandId).toBeNull();
    expect(sinMarca.visibility).toBe('private');

    const svcWithPrivatePiece = createContentService(
      baseCtx,
      makeRepo({ findPieceById: vi.fn().mockResolvedValue({ ...basePiece, brandId: privateBrandId, visibility: 'private' }) }),
    );
    await expect(svcWithPrivatePiece.updatePiece({ pieceId, visibility: 'workspace' })).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('impide a otros miembros (incluido otro owner) leer, modificar, reprogramar, transicionar o borrar piezas privadas ajenas', async () => {
    const privatePieceOfOther: ContentPiece = { ...basePiece, createdBy: otherUserId, visibility: 'private' };
    const privateBrandOfOther: Brand = { ...privateBrand, createdBy: otherUserId, visibility: 'private' };
    const listPieceEvents = vi.fn().mockResolvedValue([]);
    const repo = makeRepo({
      listBrands: vi.fn().mockResolvedValue([baseBrand, privateBrandOfOther]),
      listPieces: vi.fn().mockResolvedValue([basePiece, privatePieceOfOther]),
      findPieceById: vi.fn().mockResolvedValue(privatePieceOfOther),
      findBrandById: vi.fn().mockResolvedValue(privateBrandOfOther),
      listPieceEvents,
    });
    const otherOwnerSvc = createContentService(baseCtx, repo);

    const snap = await otherOwnerSvc.getSnapshot();
    expect(snap.brands.map((b) => b.id)).toEqual([brandId]);
    expect(snap.pieces.map((p) => p.id)).toEqual([pieceId]);
    expect(snap.pieces.every((p) => p.visibility === 'workspace')).toBe(true);

    await expect(otherOwnerSvc.getPieceDetail(pieceId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(listPieceEvents).not.toHaveBeenCalled();

    await expect(otherOwnerSvc.updatePiece({ pieceId, title: 'Secuestrada' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(otherOwnerSvc.transitionPieceStatus({ pieceId, status: 'borrador' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(otherOwnerSvc.reschedulePiece({ pieceId, plannedDate: '2026-11-20' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(otherOwnerSvc.deletePiece({ pieceId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(otherOwnerSvc.updateBrand({ brandId: privateBrandId, name: 'Ajena' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('valida transiciones de estado v1, asigna publishedDate y traduce errores D1/SQLite y TenantAccessError', async () => {
    const repo = makeRepo({
      findPieceById: vi.fn().mockResolvedValueOnce(basePiece).mockResolvedValueOnce({ ...basePiece, status: 'aprobada' }),
    });
    const svc = createContentService(baseCtx, repo);
    await expect(svc.transitionPieceStatus({ pieceId, status: 'publicada' })).rejects.toMatchObject({ code: 'CONFLICT' });

    const published = await svc.transitionPieceStatus({ pieceId, status: 'publicada' });
    expect(published.status === 'publicada' && /^\d{4}-\d{2}-\d{2}$/.test(published.publishedDate ?? '')).toBe(true);

    const failing = (err: unknown) =>
      createContentService(baseCtx, makeRepo({ createBrand: vi.fn().mockRejectedValue(err) })).createBrand({ name: 'Marca' });

    const tenantErr = Object.assign(new Error('Sin permiso'), { name: 'TenantAccessError' });
    await expect(failing(tenantErr)).rejects.toBeInstanceOf(ContentAccessError);
    await expect(failing(new Error('D1_ERROR: UNIQUE constraint failed'))).rejects.toMatchObject({ code: 'CONFLICT', reason: 'conflict' });
    await expect(failing(new Error('D1_ERROR: CHECK constraint failed'))).rejects.toMatchObject({ code: 'VALIDATION', reason: 'invalid' });
    await expect(failing(new Error('invalid_content_status_transition'))).rejects.toBeInstanceOf(ContentRequestError);
  });

  it('formatea exportaciones Markdown e ICS conforme a RFC 5545 tolerando piezas sin marca (#228)', () => {
    const sinMarca: ContentPiece = { ...basePiece, id: '33333333-3333-4333-8333-333333333399', brandId: null, title: 'Idea libre' };
    const payload = { brands: [baseBrand], pieces: [basePiece, sinMarca], exportedAt: '2026-11-06T12:00:00Z' };
    const md = formatContentMarkdown(payload);
    expect(md).toContain('# Calendario editorial');
    expect(md).toContain('### Reel de temporada');
    expect(md).toContain('Marca: Sin marca');

    const ics = formatContentIcs(payload);
    expect(ics.includes('\r\n') && ics.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
    expect(ics).toContain('PRODID:-//Hubly//Calendario Editorial//ES');
    expect(ics).toContain(`UID:${pieceId}@hubly.mx`);
    expect(ics).toContain('DTSTART:20261110T093000');
    expect(ics).toContain('SUMMARY:[Lumen] Reel de temporada');
    expect(ics).toContain('SUMMARY:Idea libre');
    expect(ics).toContain('\r\n ');
    expect(ics.replace(/\r\n /g, '')).toContain('Guion breve\\, claro\\; con gancho.');
  });
});

describe('Permisos de pieza que la interfaz ofrece (issue 196)', () => {
  const ok = (promise: Promise<unknown>) => promise.then(() => true, () => false);

  // La interfaz solo ofrece lo que el servidor acepta: se contrasta el helper con el servicio real en cada combinación visible.
  it.each(
    (['owner', 'admin', 'editor', 'viewer'] as const).flatMap((role) => [
      { role, visibility: 'workspace' as const, author: true },
      { role, visibility: 'workspace' as const, author: false },
      { role, visibility: 'private' as const, author: true },
    ]),
  )('$role · $visibility · autor=$author coincide con el servicio', async ({ role, visibility, author }) => {
    const piece: ContentPiece = { ...basePiece, visibility, createdBy: author ? userId : otherUserId };
    const svc = createContentService({ ...baseCtx, role }, makeRepo({ findPieceById: vi.fn().mockResolvedValue(piece) }));
    const permisos = contentPiecePermissions(piece, { userId, role });

    expect(await ok(svc.updatePiece({ pieceId, title: 'Otro título' }))).toBe(permisos.canEdit);
    expect(await ok(svc.updatePiece({ pieceId, visibility: visibility === 'private' ? 'workspace' : 'private' }))).toBe(permisos.canChangeVisibility);
    expect(await ok(svc.deletePiece({ pieceId }))).toBe(permisos.canDelete);
  });
});

describe('Resumen de marcas para Clientes', () => {
  const archived: Brand = { ...baseBrand, id: '22222222-2222-4222-8222-222222222223', name: 'Aurora', archivedAt: '2026-11-20T10:00:00Z' };
  const otherPrivate: Brand = { ...privateBrand, id: '22222222-2222-4222-8222-222222222224', name: 'Ajena', createdBy: otherUserId };
  const active: Brand = { ...baseBrand, name: 'Zeta' };

  it('incluye archivadas al final, oculta privadas ajenas y ordena por nombre', async () => {
    const listBrands = vi.fn().mockResolvedValue([active, otherPrivate, archived, privateBrand]);
    const overview = await createContentService(baseCtx, makeRepo({ listBrands })).getBrandsOverview();
    expect(listBrands).toHaveBeenCalledWith(workspaceId, true);
    expect(overview.brands.map((b) => b.name)).toEqual(['Borrador Privado', 'Zeta', 'Aurora']);
    expect(overview.canManage).toBe(true);
  });

  it('indica que editor y viewer no gestionan marcas y respeta el piloto', async () => {
    expect((await createContentService({ ...baseCtx, role: 'editor' }, makeRepo()).getBrandsOverview()).canManage).toBe(false);
    expect((await createContentService({ ...baseCtx, role: 'viewer' }, makeRepo()).getBrandsOverview()).canManage).toBe(false);
    await expect(createContentService({ ...baseCtx, enabled: false }, makeRepo()).getBrandsOverview()).rejects.toMatchObject({ code: 'PILOT_DISABLED' });
  });

  it('getSnapshot conserva marcas archivadas referenciadas por piezas o por filtro brandId sin exponer archivadas privadas ajenas ni huérfanas', async () => {
    const usedArchived: Brand = { ...baseBrand, id: '22222222-2222-4222-8222-222222222230', name: 'Vieja en uso', archivedAt: '2026-11-01T10:00:00Z' };
    const filteredArchived: Brand = { ...baseBrand, id: '22222222-2222-4222-8222-222222222231', name: 'Filtrada archivada', archivedAt: '2026-11-01T10:00:00Z' };
    const unusedArchived: Brand = { ...baseBrand, id: '22222222-2222-4222-8222-222222222232', name: 'Sin uso', archivedAt: '2026-11-01T10:00:00Z' };
    const otherPrivateArchived: Brand = { ...privateBrand, id: '22222222-2222-4222-8222-222222222233', name: 'Ajena archivada', createdBy: otherUserId, archivedAt: '2026-11-01T10:00:00Z' };
    const pieceOnArchived: ContentPiece = { ...basePiece, brandId: usedArchived.id };
    const repo = makeRepo({
      listBrands: vi.fn().mockResolvedValue([baseBrand, usedArchived, filteredArchived, unusedArchived, otherPrivateArchived]),
      listPieces: vi.fn().mockResolvedValue([pieceOnArchived]),
    });
    const svc = createContentService(baseCtx, repo);

    const snap = await svc.getSnapshot({ from: '2026-11-01', to: '2026-11-30', brandId: filteredArchived.id });
    expect(snap.brands.map((b) => b.name)).toEqual(['Lumen', 'Vieja en uso', 'Filtrada archivada']);
  });

  it('transitionPieceStatus reserva la retirada aprobacion_cliente -> revision a owner/admin (ADR 0018 §1)', async () => {
    const waitingPiece: ContentPiece = { ...basePiece, status: 'aprobacion_cliente', body: 'Listo para cliente' };
    const editorRepo = makeRepo({ findPieceById: vi.fn().mockResolvedValue(waitingPiece) });
    const editorSvc = createContentService({ ...baseCtx, role: 'editor' }, editorRepo);
    await expect(editorSvc.transitionPieceStatus({ pieceId: basePiece.id, status: 'revision' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(editorRepo.transitionPieceStatus).not.toHaveBeenCalled();

    const adminRepo = makeRepo({
      findPieceById: vi.fn().mockResolvedValue(waitingPiece),
      transitionPieceStatus: vi.fn().mockResolvedValue({ ...waitingPiece, status: 'revision' }),
    });
    const adminSvc = createContentService({ ...baseCtx, role: 'admin' }, adminRepo);
    const withdrawn = await adminSvc.transitionPieceStatus({ pieceId: basePiece.id, status: 'revision' });
    expect(withdrawn.status).toBe('revision');
  });

  it('un editor puede reprogramar y reasignar una pieza en aprobacion_cliente (ADR 0018 §1, regresión B1 de #406)', async () => {
    const waitingPiece: ContentPiece = { ...basePiece, status: 'aprobacion_cliente', body: 'Listo para cliente' };
    const repo = makeRepo({
      findPieceById: vi.fn().mockResolvedValue(waitingPiece),
      reschedulePiece: vi.fn().mockResolvedValue({ ...waitingPiece, plannedDate: '2026-11-28' }),
      updatePiece: vi.fn().mockResolvedValue({ ...waitingPiece, assigneeId: baseCtx.userId }),
    });
    const editorSvc = createContentService({ ...baseCtx, role: 'editor' }, repo);
    await expect(editorSvc.reschedulePiece({ pieceId: basePiece.id, plannedDate: '2026-11-28' })).resolves.toMatchObject({
      plannedDate: '2026-11-28',
    });
    await expect(editorSvc.updatePiece({ pieceId: basePiece.id, assigneeId: baseCtx.userId })).resolves.toMatchObject({
      status: 'aprobacion_cliente',
    });
    expect(repo.reschedulePiece).toHaveBeenCalledTimes(1);
    expect(repo.updatePiece).toHaveBeenCalledTimes(1);
  });

  it('formatContentMarkdown exporta decisiones del cliente y metadatos de enlaces sin token_hash ni URLs firmadas (ADR 0018 §4)', () => {
    const linkId = '33333333-3333-4333-8333-333333333399';
    const md = formatContentMarkdown({
      brands: [baseBrand],
      pieces: [{ ...basePiece, status: 'aprobada', clientApproved: true }],
      exportedAt: '2026-12-07T12:00:00.000Z',
      approvalDecisionsByPiece: {
        [basePiece.id]: [
          {
            id: '66666666-6666-4666-8666-666666666699',
            workspaceId: baseCtx.workspaceId,
            linkId,
            pieceId: basePiece.id,
            decision: 'aprobada',
            reviewerName: 'Lucía Cliente',
            comment: 'Se ve genial',
            createdAt: '2026-12-07T11:30:00.000Z',
          },
        ],
      },
      approvalLinks: [
        {
          id: linkId,
          workspaceId: baseCtx.workspaceId,
          brandId: baseBrand.id,
          label: 'Entrega Semana 2',
          createdBy: baseCtx.userId!,
          createdAt: '2026-12-07T10:00:00.000Z',
          expiresAt: '2026-12-14T10:00:00.000Z',
          revokedAt: null,
          revokedBy: null,
          pieces: [{ linkId, pieceId: basePiece.id, state: 'aprobada', decidedAt: '2026-12-07T11:30:00.000Z' }],
        },
      ],
    });
    expect(md).toContain('Aprobada por cliente');
    expect(md).toContain('#### Decisiones del cliente');
    expect(md).toContain('Lucía Cliente — Aprobada: Se ve genial');
    expect(md).toContain('## Enlaces de aprobación');
    expect(md).toContain('**Entrega Semana 2**');
    expect(md).toContain('Caduca: 2026-12-14T10:00:00.000Z');
    expect(md).not.toContain('token_hash');
    expect(md).not.toContain('/api/aprobacion/media');
  });
});
