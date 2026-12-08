import { describe, expect, it, vi } from 'vitest';
import {
  APPROVAL_MEDIA_URL_TTL_MS,
  APPROVAL_TOKEN_LENGTH,
  type ApprovalDecisionRecord,
  type ApprovalHubSummary,
  type ApprovalLinkSummary,
  type ContentPiece,
  type PublicApprovalMediaObject,
  type PublicApprovalPortalView,
} from '@hubly/domain';
import {
  ApprovalAccessError,
  ApprovalRequestError,
  buildSignedApprovalMediaUrl,
  createApprovalLinkService,
  createPublicApprovalService,
  generateApprovalToken,
  hashApprovalToken,
  signApprovalMediaParams,
  trimTrailingSlashes,
  verifyApprovalMediaParams,
  type ApprovalLinkRepository,
  type ApprovalPublicRepository,
  type ApprovalServiceContext,
} from './approval';

// Literales de baja entropía a propósito: gitleaks marca como `generic-api-key` cualquier cadena aleatoria.
const SECRET_A = 'a'.repeat(48);
const SECRET_B = 'b'.repeat(48);
const WS_ID = '11111111-1111-4111-8111-111111111101';
const USER_ID = '22222222-2222-4222-8222-222222222201';
const LINK_ID = '33333333-3333-4333-8333-abcdef012301';
const PIECE_ID = '44444444-4444-4444-8444-abcdef012302';
const ASSET_ID = '55555555-5555-4555-8555-abcdef012303';
const DECISION_ID = '66666666-6666-4666-8666-abcdef012304';

const fixedNow = new Date('2026-12-07T12:00:00.000Z');

const sampleLink: ApprovalLinkSummary = {
  id: LINK_ID,
  workspaceId: WS_ID,
  brandId: null,
  label: 'Entrega diciembre',
  createdBy: USER_ID,
  createdAt: fixedNow.toISOString(),
  expiresAt: '2026-12-14T12:00:00.000Z',
  revokedAt: null,
  revokedBy: null,
  pieces: [{ linkId: LINK_ID, pieceId: PIECE_ID, state: 'pendiente', decidedAt: null }],
};

const samplePiece: ContentPiece = {
  id: PIECE_ID,
  workspaceId: WS_ID,
  brandId: null,
  createdBy: USER_ID,
  title: 'Pieza 1',
  brief: '',
  body: 'Copy listo',
  campaign: '',
  channel: 'instagram',
  plannedDate: '2026-12-10',
  plannedTime: null,
  assigneeId: null,
  status: 'revision',
  clientApproved: false,
  publishedDate: null,
  visibility: 'workspace',
  archivedAt: null,
  createdAt: fixedNow.toISOString(),
  updatedAt: fixedNow.toISOString(),
};

const sampleDecision: ApprovalDecisionRecord = {
  id: DECISION_ID,
  workspaceId: WS_ID,
  linkId: LINK_ID,
  pieceId: PIECE_ID,
  decision: 'aprobada',
  reviewerName: 'María Cliente',
  comment: 'Perfecto',
  createdAt: fixedNow.toISOString(),
};

const sampleHubSummary: ApprovalHubSummary = {
  expiredPending: [],
  recentChangesRequested: [],
};

const samplePortalView: PublicApprovalPortalView = {
  linkId: LINK_ID,
  workspaceName: 'Agencia Lumen',
  brand: { name: 'Café Aurora', color: 'arena' },
  label: 'Entrega diciembre',
  expiresAt: '2026-12-14T12:00:00.000Z',
  pieces: [
    {
      id: PIECE_ID,
      title: 'Pieza 1',
      channel: 'instagram',
      plannedDate: '2026-12-10',
      plannedTime: '10:00',
      body: 'Copy listo',
      state: 'pendiente',
      decidedAt: null,
      contentSuperseded: false,
      decision: null,
      media: [
        {
          assetId: ASSET_ID,
          fileName: 'portada.png',
          mimeType: 'image/png',
          byteSize: 2048,
          width: 1080,
          height: 1080,
          position: 0,
        },
      ],
    },
  ],
};

const sampleMediaObject: PublicApprovalMediaObject = {
  linkId: LINK_ID,
  workspaceId: WS_ID,
  assetId: ASSET_ID,
  objectPath: `brands/${WS_ID}/${ASSET_ID}.png`,
  fileName: 'portada.png',
  mimeType: 'image/png',
  byteSize: 2048,
};

function makeTeamRepo(overrides: Partial<ApprovalLinkRepository> = {}): ApprovalLinkRepository {
  return {
    issueLink: vi.fn().mockResolvedValue(sampleLink),
    listLinks: vi.fn().mockResolvedValue([sampleLink]),
    listPieceDecisions: vi.fn().mockResolvedValue([sampleDecision]),
    listDecisionsForPieces: vi.fn().mockResolvedValue({ [PIECE_ID]: [sampleDecision] }),
    listHubApprovalSummary: vi.fn().mockResolvedValue(sampleHubSummary),
    revokeLink: vi.fn().mockResolvedValue({ ...sampleLink, revokedAt: fixedNow.toISOString(), revokedBy: USER_ID }),
    withdrawPiece: vi.fn().mockResolvedValue(samplePiece),
    ...overrides,
  };
}

function makePublicRepo(overrides: Partial<ApprovalPublicRepository> = {}): ApprovalPublicRepository {
  return {
    findLiveLinkByTokenHash: vi.fn().mockResolvedValue(samplePortalView),
    recordDecision: vi.fn().mockResolvedValue({
      status: 'recorded',
      linkId: LINK_ID,
      decision: sampleDecision,
      pieceStatus: 'aprobada',
    }),
    resolveLiveMediaObject: vi.fn().mockResolvedValue(sampleMediaObject),
    ...overrides,
  };
}

const ownerCtx: ApprovalServiceContext = {
  userId: USER_ID,
  workspaceId: WS_ID,
  workspaceKind: 'agency',
  role: 'owner',
  enabled: true,
};

describe('Criptografía y servicios del portal de aprobación del cliente (ADR 0018)', () => {
  it('quita las barras finales en tiempo lineal (alerta CodeQL de regex polinómica)', () => {
    expect(trimTrailingSlashes('/api/aprobacion/media///')).toBe('/api/aprobacion/media');
    expect(trimTrailingSlashes('/a')).toBe('/a');
    expect(trimTrailingSlashes('///')).toBe('');
    const hostile = `/x${'/'.repeat(200_000)}y`;
    const started = Date.now();
    expect(trimTrailingSlashes(hostile)).toBe(hostile);
    expect(Date.now() - started).toBeLessThan(100);
  });

  it('genera tokens CSPRNG de 43 caracteres base64url y calcula SHA-256 hex de 64 caracteres', async () => {
    const a = generateApprovalToken();
    const b = generateApprovalToken();
    expect(a).toHaveLength(APPROVAL_TOKEN_LENGTH);
    expect(b).toHaveLength(APPROVAL_TOKEN_LENGTH);
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);

    const hashA = await hashApprovalToken(a);
    const hashA2 = await hashApprovalToken(a);
    const hashB = await hashApprovalToken(b);
    expect(hashA).toMatch(/^[0-9a-f]{64}$/);
    expect(hashA).toBe(hashA2);
    expect(hashA).not.toBe(hashB);
  });

  it('firma y verifica URLs de medios con HKDF+HMAC-SHA256 y rechaza alteraciones, secretos distintos y caducidad', async () => {
    const nowMs = fixedNow.getTime();
    const expiresAtMs = nowMs + APPROVAL_MEDIA_URL_TTL_MS;
    const { exp, sig } = await signApprovalMediaParams({
      secret: SECRET_A,
      linkId: LINK_ID.toUpperCase(),
      assetId: ASSET_ID.toUpperCase(),
      expiresAtMs,
    });

    expect(exp).toBe(String(expiresAtMs));
    expect(sig).toMatch(/^[A-Za-z0-9_-]{43}$/);

    // Firma válida dentro de vigencia.
    expect(
      await verifyApprovalMediaParams({
        secret: SECRET_A,
        linkId: LINK_ID,
        assetId: ASSET_ID,
        exp,
        sig,
        nowMs: nowMs + 60_000,
      }),
    ).toEqual({ ok: true, linkId: LINK_ID, assetId: ASSET_ID, expiresAtMs });

    // Caducada en el instante exacto o posterior.
    expect(
      await verifyApprovalMediaParams({
        secret: SECRET_A,
        linkId: LINK_ID,
        assetId: ASSET_ID,
        exp,
        sig,
        nowMs: expiresAtMs,
      }),
    ).toEqual({ ok: false, reason: 'expired' });

    // NB6 de #406: una firma válida con `exp` más allá del TTL (+1 min de margen) no se acepta.
    const farExp = await signApprovalMediaParams({
      secret: SECRET_A,
      linkId: LINK_ID,
      assetId: ASSET_ID,
      expiresAtMs: nowMs + 365 * 24 * 60 * 60 * 1000,
    });
    expect(
      await verifyApprovalMediaParams({ secret: SECRET_A, linkId: LINK_ID, assetId: ASSET_ID, ...farExp, nowMs }),
    ).toEqual({ ok: false, reason: 'invalid_params' });

    // Alterar un solo carácter de la firma (incluido último carácter / bits de relleno).
    const flippedFirst = `${sig[0] === 'A' ? 'B' : 'A'}${sig.slice(1)}`;
    const flippedLast = `${sig.slice(0, -1)}${sig.endsWith('A') ? 'B' : 'A'}`;
    for (const badSig of [flippedFirst, flippedLast, sig.slice(0, 42), `${sig}x`]) {
      expect(
        await verifyApprovalMediaParams({
          secret: SECRET_A,
          linkId: LINK_ID,
          assetId: ASSET_ID,
          exp,
          sig: badSig,
          nowMs,
        }),
      ).toEqual({ ok: false, reason: 'invalid_signature' });
    }

    // Alterar linkId, assetId, exp, mayúsculas o secreto.
    expect(
      await verifyApprovalMediaParams({
        secret: SECRET_A,
        linkId: '99999999-9999-4999-8999-999999999999',
        assetId: ASSET_ID,
        exp,
        sig,
        nowMs,
      }),
    ).toEqual({ ok: false, reason: 'invalid_signature' });
    expect(
      await verifyApprovalMediaParams({
        secret: SECRET_A,
        linkId: LINK_ID,
        assetId: ASSET_ID,
        exp: String(expiresAtMs + 1000),
        sig,
        nowMs,
      }),
    ).toEqual({ ok: false, reason: 'invalid_signature' });
    expect(
      await verifyApprovalMediaParams({
        secret: SECRET_B,
        linkId: LINK_ID,
        assetId: ASSET_ID,
        exp,
        sig,
        nowMs,
      }),
    ).toEqual({ ok: false, reason: 'invalid_signature' });
    expect(
      await verifyApprovalMediaParams({
        secret: SECRET_A,
        linkId: LINK_ID.toUpperCase(),
        assetId: ASSET_ID,
        exp,
        sig,
        nowMs,
      }),
    ).toEqual({ ok: false, reason: 'invalid_params' });

    // Secreto demasiado corto falla cerrado.
    await expect(
      buildSignedApprovalMediaUrl({ secret: 'muy-corto', linkId: LINK_ID, assetId: ASSET_ID, nowMs }),
    ).rejects.toThrow();
  });

  it('createApprovalLinkService aplica RBAC, hashea antes de llamar al repo y devuelve el enlace una sola vez', async () => {
    const repo = makeTeamRepo();
    const fixedToken = 'a'.repeat(APPROVAL_TOKEN_LENGTH);
    const service = createApprovalLinkService(ownerCtx, repo, {
      clock: () => fixedNow,
      generateToken: () => fixedToken,
      generateId: () => LINK_ID,
    });

    const issued = await service.issueLink({ pieceIds: [PIECE_ID.toUpperCase()], ttlDays: 10, label: '  Entrega  ' });
    expect(issued.rawToken).toBe(fixedToken);
    expect(issued.approvalPath).toBe(`/aprobar#${fixedToken}`);
    expect(issued.link).toEqual(sampleLink);

    const expectedHash = await hashApprovalToken(fixedToken);
    expect(repo.issueLink).toHaveBeenCalledWith({
      workspaceId: WS_ID,
      linkId: LINK_ID,
      tokenHash: expectedHash,
      label: 'Entrega',
      createdAt: '2026-12-07T12:00:00.000Z',
      expiresAt: '2026-12-17T12:00:00.000Z',
      pieceIds: [PIECE_ID],
    });
    // El token en claro nunca entra al repositorio.
    expect(JSON.stringify(vi.mocked(repo.issueLink).mock.calls)).not.toContain(fixedToken);

    // Editor y viewer pueden leer pero jamás emitir, revocar ni retirar.
    for (const role of ['editor', 'viewer'] as const) {
      const restricted = createApprovalLinkService({ ...ownerCtx, role }, makeTeamRepo());
      expect(await restricted.listLinks()).toHaveLength(1);
      expect(await restricted.listPieceDecisions(PIECE_ID)).toHaveLength(1);
      expect(await restricted.listHubApprovalSummary()).toEqual(sampleHubSummary);
      await expect(restricted.issueLink({ pieceIds: [PIECE_ID] })).rejects.toMatchObject({
        name: 'ApprovalAccessError',
        code: 'FORBIDDEN',
      });
      await expect(restricted.revokeLink({ linkId: LINK_ID })).rejects.toMatchObject({
        name: 'ApprovalAccessError',
        code: 'FORBIDDEN',
      });
      await expect(restricted.withdrawPiece({ pieceId: PIECE_ID })).rejects.toMatchObject({
        name: 'ApprovalAccessError',
        code: 'FORBIDDEN',
      });
    }

    // Piloto desactivado y sin sesión fallan cerrado.
    await expect(
      createApprovalLinkService({ ...ownerCtx, enabled: false }, makeTeamRepo()).listLinks(),
    ).rejects.toMatchObject({ name: 'ApprovalAccessError', code: 'PILOT_DISABLED' });
    await expect(
      createApprovalLinkService({ ...ownerCtx, userId: null }, makeTeamRepo()).listLinks(),
    ).rejects.toMatchObject({ name: 'ApprovalAccessError', code: 'UNAUTHENTICATED' });

    // Revocar/retirar inexistente → NOT_FOUND; entrada inválida → VALIDATION.
    await expect(
      createApprovalLinkService(ownerCtx, makeTeamRepo({ revokeLink: vi.fn().mockResolvedValue(null) })).revokeLink({
        linkId: LINK_ID,
      }),
    ).rejects.toMatchObject({ name: 'ApprovalAccessError', code: 'NOT_FOUND' });
    await expect(service.issueLink({ pieceIds: [PIECE_ID, PIECE_ID] })).rejects.toThrow(ApprovalRequestError);
    await expect(service.issueLink({ pieceIds: [PIECE_ID], ttlDays: 15 })).rejects.toThrow(ApprovalRequestError);
  });

  it('createPublicApprovalService adjunta URLs firmadas, ejecuta onLinkResolved antes de escribir y valida HMAC antes de D1', async () => {
    const repo = makePublicRepo();
    const order: string[] = [];
    const onLinkResolved = vi.fn(async (id: string) => {
      order.push(`limit:${id}`);
    });
    vi.mocked(repo.recordDecision).mockImplementation(async () => {
      order.push('write:decision');
      return { status: 'recorded', linkId: LINK_ID, decision: sampleDecision, pieceStatus: 'aprobada' };
    });

    const service = createPublicApprovalService(repo, {
      mediaSigningSecret: SECRET_A,
      clock: () => fixedNow,
      generateId: () => DECISION_ID,
      onLinkResolved,
    });

    const token = generateApprovalToken();
    const view = await service.viewByToken({ token });
    expect(view).not.toBeNull();
    expect(onLinkResolved).toHaveBeenCalledWith(LINK_ID);
    const mediaUrl = view!.pieces[0]!.media[0]!.url;
    expect(mediaUrl).toContain(`/api/aprobacion/media/${LINK_ID}/${ASSET_ID}?exp=`);
    const queryString = mediaUrl.split('?')[1] ?? '';
    const params = Object.fromEntries(queryString.split('&').map((kv) => kv.split('=')));
    const verified = await service.resolveVerifiedMedia({
      linkId: LINK_ID,
      assetId: ASSET_ID,
      exp: params.exp,
      sig: params.sig,
    });
    expect(verified).toEqual({ status: 'ok', media: sampleMediaObject });

    // Firma alterada rechaza con forbidden SIN tocar repo.resolveLiveMediaObject.
    vi.mocked(repo.resolveLiveMediaObject).mockClear();
    const forged = await service.resolveVerifiedMedia({
      linkId: LINK_ID,
      assetId: ASSET_ID,
      exp: params.exp,
      sig: 'A'.repeat(43),
    });
    expect(forged).toEqual({ status: 'forbidden', reason: 'invalid_signature' });
    expect(repo.resolveLiveMediaObject).not.toHaveBeenCalled();

    // submitDecision llama onLinkResolved(linkId) ANTES de recordDecision (escritura D1).
    order.length = 0;
    const dec = await service.submitDecision({
      token,
      pieceId: PIECE_ID,
      decision: 'aprobada',
      reviewerName: 'María Cliente',
      turnstileToken: 'turnstile-ok',
    });
    expect(dec.status).toBe('recorded');
    expect(order).toEqual([`limit:${LINK_ID}`, 'write:decision']);

    // Validación Zod de decisión (cambios sin comentario).
    await expect(
      service.submitDecision({
        token,
        pieceId: PIECE_ID,
        decision: 'cambios',
        reviewerName: 'María Cliente',
        turnstileToken: 'turnstile-ok',
      }),
    ).rejects.toThrow(ApprovalRequestError);
    expect(ApprovalAccessError).toBeDefined();
  });
});
