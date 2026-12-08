// Contratos Zod del portal de aprobación del cliente (ADR 0018 §2).
import {
  APPROVAL_COMMENT_MAX,
  APPROVAL_DECISIONS,
  APPROVAL_LINK_LABEL_MAX,
  APPROVAL_LINK_MAX_PIECES,
  APPROVAL_LINK_TTL_DEFAULT_DAYS,
  APPROVAL_LINK_TTL_MAX_DAYS,
  APPROVAL_REVIEWER_NAME_MAX,
  APPROVAL_TOKEN_LENGTH,
} from '@hubly/domain';
import { z } from 'zod';

const CONTROL_CHARS_RE = /\p{Cc}/u;
/** Controles salvo salto de línea y tabulador, que un comentario sí puede llevar. */
const COMMENT_CONTROL_CHARS_RE = /[^\P{Cc}\n\r\t]/u;
const APPROVAL_TOKEN_RE = new RegExp(`^[A-Za-z0-9_-]{${APPROVAL_TOKEN_LENGTH}}$`);
const EMAIL_LOCAL_RE = /^[a-zA-Z0-9._%+-]+$/;
const EMAIL_DOMAIN_LABEL_RE = /^[a-zA-Z0-9-]+$/;
const EMAIL_TLD_RE = /^[a-zA-Z]{2,63}$/;

/** Validación lineal O(n) paritaria con `isValidEmailAddress` de `@hubly/application` para rechazar correos inválidos antes de escribir en D1. */
function isStrictApprovalRecipientEmail(email: string): boolean {
  if (email.length === 0 || email.length > 254 || CONTROL_CHARS_RE.test(email)) return false;
  const at = email.indexOf('@');
  if (at <= 0 || at !== email.lastIndexOf('@')) return false;
  const local = email.slice(0, at);
  if (local.length > 64 || local.startsWith('.') || local.endsWith('.') || local.includes('..') || !EMAIL_LOCAL_RE.test(local)) {
    return false;
  }
  const domain = email.slice(at + 1);
  if (domain.length < 3 || domain.length > 253) return false;
  const labels = domain.split('.');
  if (labels.length < 2) return false;
  for (const label of labels) {
    if (label.length === 0 || label.length > 63 || label.startsWith('-') || label.endsWith('-') || !EMAIL_DOMAIN_LABEL_RE.test(label)) {
      return false;
    }
  }
  return EMAIL_TLD_RE.test(labels[labels.length - 1] ?? '');
}

const pieceId = z.uuid('ID de pieza inválido');
const linkId = z.uuid('ID de enlace inválido');

/** Token en claro del fragmento `#…`: base64url de 32 bytes, 43 caracteres exactos. */
export const approvalTokenSchema = z.string().regex(APPROVAL_TOKEN_RE, 'Enlace de aprobación inválido');

export const createApprovalLinkSchema = z.object({
  pieceIds: z
    .array(pieceId)
    .min(1, 'Elige al menos una pieza')
    .max(APPROVAL_LINK_MAX_PIECES, `Máximo ${APPROVAL_LINK_MAX_PIECES} piezas por enlace`)
    .refine((ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length, 'Hay piezas repetidas'),
  ttlDays: z.number().int().min(1).max(APPROVAL_LINK_TTL_MAX_DAYS).default(APPROVAL_LINK_TTL_DEFAULT_DAYS),
  label: z
    .string()
    .trim()
    .max(APPROVAL_LINK_LABEL_MAX, `Máximo ${APPROVAL_LINK_LABEL_MAX} caracteres`)
    .refine((v) => !CONTROL_CHARS_RE.test(v), 'La etiqueta tiene caracteres no válidos')
    .transform((v) => (v.length === 0 ? undefined : v))
    .optional(),
  recipientEmail: z
    .string()
    .refine((v) => !CONTROL_CHARS_RE.test(v), 'El correo del cliente tiene caracteres no válidos')
    .transform((v) => v.trim())
    .refine((v) => v.length === 0 || isStrictApprovalRecipientEmail(v), 'Escribe un correo válido para el cliente')
    .transform((v) => (v.length === 0 ? undefined : v))
    .optional(),
});
export type CreateApprovalLinkInput = z.infer<typeof createApprovalLinkSchema>;

export const revokeApprovalLinkSchema = z.object({ linkId });
export type RevokeApprovalLinkInput = z.infer<typeof revokeApprovalLinkSchema>;

export const withdrawFromApprovalSchema = z.object({ pieceId });
export type WithdrawFromApprovalInput = z.infer<typeof withdrawFromApprovalSchema>;

export const publicApprovalViewSchema = z.object({ token: approvalTokenSchema });
export type PublicApprovalViewInput = z.infer<typeof publicApprovalViewSchema>;

export const publicApprovalDecisionSchema = z
  .object({
    token: approvalTokenSchema,
    pieceId,
    decision: z.enum(APPROVAL_DECISIONS),
    reviewerName: z
      .string()
      .trim()
      .min(1, 'Escribe tu nombre')
      .max(APPROVAL_REVIEWER_NAME_MAX, `Máximo ${APPROVAL_REVIEWER_NAME_MAX} caracteres`)
      .refine((v) => !CONTROL_CHARS_RE.test(v), 'El nombre tiene caracteres no válidos'),
    comment: z
      .string()
      .trim()
      .max(APPROVAL_COMMENT_MAX, `Máximo ${APPROVAL_COMMENT_MAX} caracteres`)
      .refine((v) => !COMMENT_CONTROL_CHARS_RE.test(v), 'El comentario tiene caracteres no válidos')
      .transform((v) => (v.length === 0 ? undefined : v))
      .optional(),
    turnstileToken: z.string().min(1, 'Falta la verificación').max(2_048),
  })
  .refine((input) => input.decision === 'aprobada' || input.comment !== undefined, {
    message: 'Cuenta qué cambios necesitas',
    path: ['comment'],
  });
export type PublicApprovalDecisionInput = z.infer<typeof publicApprovalDecisionSchema>;
