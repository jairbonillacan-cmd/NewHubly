import { describe, expect, it } from 'vitest';
import {
  canDeleteContentPiece,
  canLinkPieceToBrand,
  canManageBrands,
  canTransitionContentStatus,
  canWriteContentPiece,
  getNextContentStatuses,
  isBrandColor,
  isContentChannel,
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
    expect(canTransitionContentStatus('publicada', 'borrador')).toBe(false);
    expect(getNextContentStatuses('publicada')).toEqual([]);
    expect(getNextContentStatuses('revision')).toEqual(['borrador', 'aprobada']);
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
});
