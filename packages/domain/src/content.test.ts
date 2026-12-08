import { describe, expect, it } from 'vitest';
import {
  BRAND_MEDIA_IMAGE_MAX_BYTES,
  BRAND_MEDIA_VIDEO_MAX_BYTES,
  canDeleteBrandMediaAsset,
  canDeleteContentComment,
  canDeleteContentPiece,
  canKeepPieceContentState,
  canLinkMediaToBrand,
  canLinkMediaToPiece,
  canLinkPieceToBrand,
  canLinkTodoToBrand,
  canLinkTodoToPiece,
  canManageBrands,
  canPrivatizeBrandMediaAsset,
  canTransitionContentStatus,
  canTransitionPieceWithContent,
  canWriteContentPiece,
  getChannelCopyLimit,
  getNextContentStatuses,
  isBrandColor,
  isBrandMediaMimeType,
  isContentChannel,
  isCopyOverChannelLimit,
  maxBytesForBrandMediaMime,
} from './index';

describe('Dominio de calendario editorial (ADR 0011, #192, #228)', () => {
  it('valida colores semánticos de marca y canales editoriales', () => {
    expect(isBrandColor('azul')).toBe(true);
    expect(isBrandColor('lila')).toBe(true);
    expect(isBrandColor('#2563eb')).toBe(false);

    expect(isContentChannel('instagram')).toBe(true);
    expect(isContentChannel('email')).toBe(true);
    expect(isContentChannel('podcast')).toBe(false);
  });

  it('respeta la máquina de estados v1 sin saltos ni regresiones tras publicar', () => {
    expect(canTransitionContentStatus('idea', 'borrador')).toBe(true);
    expect(canTransitionContentStatus('idea', 'publicada')).toBe(false);
    expect(canTransitionContentStatus('borrador', 'idea')).toBe(true);
    expect(canTransitionContentStatus('borrador', 'revision')).toBe(true);
    expect(canTransitionContentStatus('revision', 'borrador')).toBe(true);
    expect(canTransitionContentStatus('revision', 'aprobada')).toBe(true);
    expect(canTransitionContentStatus('aprobada', 'revision')).toBe(true);
    expect(canTransitionContentStatus('aprobada', 'publicada')).toBe(true);
    expect(canTransitionContentStatus('aprobacion_cliente', 'revision')).toBe(true);
    expect(canTransitionContentStatus('aprobacion_cliente', 'aprobada')).toBe(false);
    expect(canTransitionContentStatus('aprobacion_cliente', 'borrador')).toBe(false);
    expect(canTransitionContentStatus('publicada', 'borrador')).toBe(false);
    expect(getNextContentStatuses('publicada')).toEqual([]);
    expect(getNextContentStatuses('revision')).toEqual(['borrador', 'aprobada']);
    expect(getNextContentStatuses('aprobacion_cliente')).toEqual(['revision']);
  });

  it('aplica reglas puras de permisos por rol para marcas y piezas', () => {
    expect(canManageBrands('owner')).toBe(true);
    expect(canManageBrands('admin')).toBe(true);
    expect(canManageBrands('editor')).toBe(false);
    expect(canManageBrands('viewer')).toBe(false);
    expect(canManageBrands(null)).toBe(false);

    expect(canWriteContentPiece('editor')).toBe(true);
    expect(canWriteContentPiece('viewer')).toBe(false);

    expect(canDeleteContentPiece('owner', false)).toBe(true);
    expect(canDeleteContentPiece('admin', false)).toBe(true);
    expect(canDeleteContentPiece('editor', true)).toBe(true);
    expect(canDeleteContentPiece('editor', false)).toBe(false);
    expect(canDeleteContentPiece('viewer', true)).toBe(false);
  });

  it('garantiza la invariante #228: una pieza workspace nunca puede vincularse a una marca private', () => {
    expect(canLinkPieceToBrand('workspace', 'workspace', 'u1', 'u2')).toBe(true);
    expect(canLinkPieceToBrand('workspace', 'private', 'u1', 'u1')).toBe(false);
    expect(canLinkPieceToBrand('private', 'workspace', 'u1', 'u2')).toBe(true);
    expect(canLinkPieceToBrand('private', 'private', 'u1', 'u1')).toBe(true);
    expect(canLinkPieceToBrand('private', 'private', 'u1', 'u2')).toBe(false);
  });

  it('valida límites por canal, preparación para aprobar/publicar y reglas de medios/comentarios (ADR 0017)', () => {
    expect(getChannelCopyLimit('x')).toBe(280);
    expect(getChannelCopyLimit('instagram')).toBe(2_200);
    expect(isCopyOverChannelLimit('a'.repeat(281), 'x')).toBe(true);
    expect(isCopyOverChannelLimit('a'.repeat(280), 'x')).toBe(false);

    expect(canTransitionPieceWithContent('revision', 'aprobada', { body: '   ', mediaCount: 0 })).toEqual({
      allowed: false,
      reason: 'missing_content',
    });
    expect(canTransitionPieceWithContent('revision', 'aprobada', { body: 'Copy listo', mediaCount: 0 })).toEqual({ allowed: true });
    expect(canTransitionPieceWithContent('revision', 'aprobada', { body: '', mediaCount: 1 })).toEqual({ allowed: true });
    expect(canKeepPieceContentState('aprobada', { body: '  ', mediaCount: 0 })).toBe(false);
    expect(canKeepPieceContentState('borrador', { body: '', mediaCount: 0 })).toBe(true);

    expect(isBrandMediaMimeType('video/mp4')).toBe(true);
    expect(isBrandMediaMimeType('application/pdf')).toBe(false);
    expect(maxBytesForBrandMediaMime('image/png')).toBe(BRAND_MEDIA_IMAGE_MAX_BYTES);
    expect(maxBytesForBrandMediaMime('video/mp4')).toBe(BRAND_MEDIA_VIDEO_MAX_BYTES);

    // Comentarios: viewer degradado solo borra propios en sus piezas private, jamás en workspace.
    expect(canDeleteContentComment('viewer', true, 'private', true)).toBe(true);
    expect(canDeleteContentComment('viewer', true, 'workspace', true)).toBe(false);
    expect(canDeleteContentComment('owner', false, 'workspace', false)).toBe(true);
    expect(canDeleteContentComment('editor', false, 'workspace', false)).toBe(false);

    // Visibilidad #228 medios ↔ marca y pieza ↔ medio.
    expect(canLinkMediaToBrand('workspace', 'u1', 'private', 'u1')).toBe(false);
    expect(canLinkMediaToBrand('private', 'u1', 'private', 'u1')).toBe(true);
    expect(canLinkMediaToPiece('workspace', 'u1', 'private', 'u1')).toBe(false);
    expect(canLinkMediaToPiece('private', 'u1', 'private', 'u1')).toBe(true);

    // Protección anti-bypass de activos: privatizar o borrar bloqueado si está en pieza workspace protegida.
    expect(
      canPrivatizeBrandMediaAsset({ role: 'editor', isAuthor: true, linkedWorkspaceStatuses: ['programada'], wouldEmptyWorkspaceApproved: false }),
    ).toEqual({ allowed: false, reason: 'protected' });
    expect(
      canDeleteBrandMediaAsset({ role: 'viewer', isAuthor: true, visibility: 'private', linkedWorkspaceStatuses: [], linkedOwnPrivateStatuses: [], wouldEmptyProtectedPiece: false }),
    ).toEqual({ allowed: true });
    expect(
      canDeleteBrandMediaAsset({ role: 'viewer', isAuthor: true, visibility: 'workspace', linkedWorkspaceStatuses: [], linkedOwnPrivateStatuses: [], wouldEmptyProtectedPiece: false }),
    ).toEqual({ allowed: false, reason: 'forbidden' });
    expect(
      canDeleteBrandMediaAsset({ role: 'editor', isAuthor: true, visibility: 'workspace', linkedWorkspaceStatuses: ['publicada'], linkedOwnPrivateStatuses: [], wouldEmptyProtectedPiece: false }),
    ).toEqual({ allowed: false, reason: 'protected' });

    // Vínculos todos ↔ marca/pieza.
    const wsBrand = { workspaceId: 'w1', createdBy: 'u1', visibility: 'workspace' as const, archivedAt: null };
    const privBrand = { workspaceId: 'w1', createdBy: 'u1', visibility: 'private' as const, archivedAt: null };
    const archivedBrand = { ...wsBrand, archivedAt: '2026-12-01T00:00:00Z' };
    expect(canLinkTodoToBrand('u2', 'workspace', wsBrand, 'w1')).toBe(true);
    expect(canLinkTodoToBrand('u1', 'workspace', privBrand, 'w1')).toBe(false);
    expect(canLinkTodoToBrand('u1', 'private', privBrand, 'w1')).toBe(true);
    expect(canLinkTodoToBrand('u2', 'private', privBrand, 'w1')).toBe(false);
    expect(canLinkTodoToBrand('u1', 'workspace', archivedBrand, 'w1')).toBe(false);
    expect(canLinkTodoToBrand('u1', 'workspace', archivedBrand, 'w1', true)).toBe(true);
    expect(canLinkTodoToPiece('u1', 'workspace', privBrand, 'w1')).toBe(false);
    expect(canLinkTodoToPiece('u1', 'private', privBrand, 'w1')).toBe(true);
  });
});
