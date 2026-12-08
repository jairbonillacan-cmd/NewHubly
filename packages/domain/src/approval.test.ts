import { describe, expect, it } from 'vitest';
import {
  APPROVAL_LINK_TTL_MAX_DAYS,
  APPROVAL_TOKEN_BYTES,
  APPROVAL_TOKEN_LENGTH,
  approvalActorId,
  approvalLinkExpiresAt,
  canClientDecide,
  canIssueApprovalLink,
  canTransitionContentStatus,
  CONTENT_PIECE_STATUSES,
  isApprovalLinkLive,
  isClientActor,
  isPieceEligibleForApproval,
  isSystemActor,
  statusAfterClientDecision,
  SYSTEM_ACTOR_APPROVAL_INVALIDATED,
  type ApprovalEligiblePiece,
} from './index';

const ISSUER = 'user-owner';
const piece = (overrides: Partial<ApprovalEligiblePiece> = {}): ApprovalEligiblePiece => ({
  status: 'revision',
  visibility: 'workspace',
  createdBy: 'user-editor',
  archivedAt: null,
  body: 'Copy listo para el cliente',
  mediaCount: 0,
  ...overrides,
});

describe('portal de aprobación del cliente: reglas puras (ADR 0018)', () => {
  it('la longitud del token cuadra con 32 bytes en base64url sin relleno', () => {
    expect(APPROVAL_TOKEN_LENGTH).toBe(Math.ceil((APPROVAL_TOKEN_BYTES * 4) / 3));
  });

  it('solo owner/admin emiten enlaces', () => {
    expect(canIssueApprovalLink('owner')).toBe(true);
    expect(canIssueApprovalLink('admin')).toBe(true);
    expect(canIssueApprovalLink('editor')).toBe(false);
    expect(canIssueApprovalLink('viewer')).toBe(false);
    expect(canIssueApprovalLink(null)).toBe(false);
  });

  it('elegibilidad: pieza viva, en revision, con contenido y compartida', () => {
    const agency = { workspaceKind: 'agency' as const, issuerId: ISSUER };
    expect(isPieceEligibleForApproval(piece(), agency)).toEqual({ eligible: true });
    expect(isPieceEligibleForApproval(piece({ body: '', mediaCount: 1 }), agency)).toEqual({ eligible: true });
    expect(isPieceEligibleForApproval(piece({ archivedAt: '2026-12-01T00:00:00.000Z' }), agency)).toEqual({ eligible: false, reason: 'archived' });
    expect(isPieceEligibleForApproval(piece({ body: '   ', mediaCount: 0 }), agency)).toEqual({ eligible: false, reason: 'missing_content' });
    for (const status of CONTENT_PIECE_STATUSES.filter((s) => s !== 'revision')) {
      expect(isPieceEligibleForApproval(piece({ status }), agency)).toEqual({ eligible: false, reason: 'not_in_review' });
    }
  });

  it('una pieza private nunca entra en una agencia, ni la del propio emisor', () => {
    const agency = { workspaceKind: 'agency' as const, issuerId: ISSUER };
    expect(isPieceEligibleForApproval(piece({ visibility: 'private', createdBy: ISSUER }), agency)).toEqual({ eligible: false, reason: 'private' });
    expect(isPieceEligibleForApproval(piece({ visibility: 'private' }), agency)).toEqual({ eligible: false, reason: 'private' });
  });

  it('en el espacio personal solo entra la pieza private del emisor', () => {
    const personal = { workspaceKind: 'personal' as const, issuerId: ISSUER };
    expect(isPieceEligibleForApproval(piece({ visibility: 'private', createdBy: ISSUER }), personal)).toEqual({ eligible: true });
    expect(isPieceEligibleForApproval(piece({ visibility: 'private', createdBy: 'otro' }), personal)).toEqual({ eligible: false, reason: 'private' });
  });

  it('el equipo no puede fingir la decisión del cliente', () => {
    expect(canClientDecide('aprobacion_cliente')).toBe(true);
    for (const status of CONTENT_PIECE_STATUSES.filter((s) => s !== 'aprobacion_cliente')) {
      expect(canClientDecide(status)).toBe(false);
    }
    // La tabla del equipo solo permite retirar (`aprobacion_cliente → revision`), nunca `aprobada` ni `borrador`.
    expect(canTransitionContentStatus('aprobacion_cliente', 'revision')).toBe(true);
    expect(canTransitionContentStatus('aprobacion_cliente', 'aprobada')).toBe(false);
    expect(canTransitionContentStatus('aprobacion_cliente', 'borrador')).toBe(false);
    // Ni entra a `aprobacion_cliente` a mano: solo al emitir un enlace.
    for (const from of CONTENT_PIECE_STATUSES) {
      expect(canTransitionContentStatus(from, 'aprobacion_cliente')).toBe(false);
    }
    expect(statusAfterClientDecision('aprobada')).toBe('aprobada');
    expect(statusAfterClientDecision('cambios')).toBe('borrador');
  });

  it('actor del cliente: cliente:<uuid> en minúsculas y solo con UUID válido', () => {
    const id = '3F2504E0-4F89-41D3-9A0C-0305E82C3301';
    expect(approvalActorId(id)).toBe('cliente:3f2504e0-4f89-41d3-9a0c-0305e82c3301');
    expect(() => approvalActorId('cliente:x')).toThrow();
    expect(() => approvalActorId('')).toThrow();
    expect(isClientActor(approvalActorId(id))).toBe(true);
    expect(isClientActor('user-1')).toBe(false);
    expect(isSystemActor(SYSTEM_ACTOR_APPROVAL_INVALIDATED)).toBe(true);
    expect(isClientActor(SYSTEM_ACTOR_APPROVAL_INVALIDATED)).toBe(false);
  });

  it('enlace vivo: no revocado y sin caducar; una fecha ilegible falla cerrado', () => {
    const now = new Date('2026-12-07T12:00:00.000Z');
    expect(isApprovalLinkLive({ expiresAt: '2026-12-08T00:00:00.000Z', revokedAt: null }, now)).toBe(true);
    expect(isApprovalLinkLive({ expiresAt: '2026-12-07T12:00:00.000Z', revokedAt: null }, now)).toBe(false);
    expect(isApprovalLinkLive({ expiresAt: '2026-12-08T00:00:00.000Z', revokedAt: '2026-12-07T11:00:00.000Z' }, now)).toBe(false);
    expect(isApprovalLinkLive({ expiresAt: 'no-es-fecha', revokedAt: null }, now)).toBe(false);
  });

  it('caducidad: 7 días por defecto y tope duro de 14', () => {
    const now = new Date('2026-12-07T12:00:00.000Z');
    expect(approvalLinkExpiresAt(now)).toBe('2026-12-14T12:00:00.000Z');
    expect(approvalLinkExpiresAt(now, APPROVAL_LINK_TTL_MAX_DAYS)).toBe('2026-12-21T12:00:00.000Z');
    for (const bad of [0, 15, 1.5, Number.NaN]) expect(() => approvalLinkExpiresAt(now, bad)).toThrow(RangeError);
  });
});
