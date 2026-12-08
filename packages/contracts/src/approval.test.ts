import { describe, expect, it } from 'vitest';
import {
  createApprovalLinkSchema,
  publicApprovalDecisionSchema,
  publicApprovalViewSchema,
  revokeApprovalLinkSchema,
  withdrawFromApprovalSchema,
} from './index';

const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;
const TOKEN = 'A'.repeat(42) + '_';
const decision = (overrides: Record<string, unknown> = {}) => ({
  token: TOKEN,
  pieceId: uuid(1),
  decision: 'aprobada',
  reviewerName: 'Ana Cliente',
  turnstileToken: 'tt',
  ...overrides,
});

describe('contratos del portal de aprobación (ADR 0018)', () => {
  it('token: base64url de 43 caracteres exactos', () => {
    expect(publicApprovalViewSchema.safeParse({ token: TOKEN }).success).toBe(true);
    expect(publicApprovalViewSchema.safeParse({ token: 'A'.repeat(42) }).success).toBe(false);
    expect(publicApprovalViewSchema.safeParse({ token: 'A'.repeat(44) }).success).toBe(false);
    expect(publicApprovalViewSchema.safeParse({ token: 'A'.repeat(42) + '=' }).success).toBe(false);
    expect(publicApprovalViewSchema.safeParse({ token: 'A'.repeat(42) + '+' }).success).toBe(false);
  });

  it('crear enlace: 1..20 piezas únicas, ttl 1..14 (7 por defecto) y etiqueta opcional', () => {
    const ok = createApprovalLinkSchema.parse({ pieceIds: [uuid(1), uuid(2)], label: '  Campaña diciembre  ' });
    expect(ok).toEqual({ pieceIds: [uuid(1), uuid(2)], ttlDays: 7, label: 'Campaña diciembre' });
    expect(createApprovalLinkSchema.parse({ pieceIds: [uuid(1)], label: '   ' }).label).toBeUndefined();
    expect(createApprovalLinkSchema.safeParse({ pieceIds: [] }).success).toBe(false);
    expect(createApprovalLinkSchema.safeParse({ pieceIds: Array.from({ length: 21 }, (_, i) => uuid(i)) }).success).toBe(false);
    expect(createApprovalLinkSchema.safeParse({ pieceIds: Array.from({ length: 20 }, (_, i) => uuid(i)) }).success).toBe(true);
    expect(createApprovalLinkSchema.safeParse({ pieceIds: [uuid(1), uuid(1).toUpperCase()] }).success).toBe(false);
    expect(createApprovalLinkSchema.safeParse({ pieceIds: ['no-uuid'] }).success).toBe(false);
    for (const ttlDays of [0, 15, 2.5]) expect(createApprovalLinkSchema.safeParse({ pieceIds: [uuid(1)], ttlDays }).success).toBe(false);
    expect(createApprovalLinkSchema.safeParse({ pieceIds: [uuid(1)], label: 'x'.repeat(81) }).success).toBe(false);
    expect(createApprovalLinkSchema.safeParse({ pieceIds: [uuid(1)], label: 'a\u0007b' }).success).toBe(false);
  });

  it('crear enlace: correo opcional del cliente válido, vacío ignorado e inyecciones rechazadas', () => {
    expect(createApprovalLinkSchema.parse({ pieceIds: [uuid(1)], recipientEmail: '  cliente@ejemplo.com  ' }).recipientEmail).toBe(
      'cliente@ejemplo.com',
    );
    expect(createApprovalLinkSchema.parse({ pieceIds: [uuid(1)], recipientEmail: '   ' }).recipientEmail).toBeUndefined();
    for (const bad of [
      'no-es-correo',
      'cliente@localhost',
      'cliente@ejemplo.12',
      'cliente@ejemplo.com\r\nBcc:otro@ejemplo.com',
      'cliente@ejemplo.com\u0000',
      'cliente@ejemplo.com,extra@ejemplo.com',
      'a..b@ejemplo.com',
      `${'a'.repeat(65)}@ejemplo.com`,
      `a@${'b.'.repeat(127)}mx`,
    ]) {
      expect(createApprovalLinkSchema.safeParse({ pieceIds: [uuid(1)], recipientEmail: bad }).success).toBe(false);
    }
  });

  it('revocar y retirar exigen UUID', () => {
    expect(revokeApprovalLinkSchema.safeParse({ linkId: uuid(1) }).success).toBe(true);
    expect(revokeApprovalLinkSchema.safeParse({ linkId: 'x' }).success).toBe(false);
    expect(withdrawFromApprovalSchema.safeParse({ pieceId: uuid(1) }).success).toBe(true);
    expect(withdrawFromApprovalSchema.safeParse({ pieceId: '' }).success).toBe(false);
  });

  it('decisión: aprobar sin comentario y pedir cambios con comentario obligatorio', () => {
    expect(publicApprovalDecisionSchema.parse(decision()).comment).toBeUndefined();
    expect(publicApprovalDecisionSchema.safeParse(decision({ decision: 'cambios' })).success).toBe(false);
    expect(publicApprovalDecisionSchema.safeParse(decision({ decision: 'cambios', comment: '   ' })).success).toBe(false);
    expect(publicApprovalDecisionSchema.parse(decision({ decision: 'cambios', comment: 'Cambia el\ncierre' })).comment).toBe('Cambia el\ncierre');
    expect(publicApprovalDecisionSchema.safeParse(decision({ decision: 'cambios', comment: 'x'.repeat(2001) })).success).toBe(false);
    expect(publicApprovalDecisionSchema.safeParse(decision({ comment: 'a\u0000b' })).success).toBe(false);
    expect(publicApprovalDecisionSchema.safeParse(decision({ decision: 'publicada' })).success).toBe(false);
  });

  it('nombre del revisor: 1..80 y sin caracteres de control', () => {
    expect(publicApprovalDecisionSchema.parse(decision({ reviewerName: '  Ana  ' })).reviewerName).toBe('Ana');
    expect(publicApprovalDecisionSchema.safeParse(decision({ reviewerName: '   ' })).success).toBe(false);
    expect(publicApprovalDecisionSchema.safeParse(decision({ reviewerName: 'x'.repeat(81) })).success).toBe(false);
    expect(publicApprovalDecisionSchema.safeParse(decision({ reviewerName: 'Ana\u001b[31m' })).success).toBe(false);
    expect(publicApprovalDecisionSchema.safeParse(decision({ reviewerName: 'Ana\nBeto' })).success).toBe(false);
  });

  it('la decisión exige Turnstile', () => {
    expect(publicApprovalDecisionSchema.safeParse(decision({ turnstileToken: '' })).success).toBe(false);
  });
});
