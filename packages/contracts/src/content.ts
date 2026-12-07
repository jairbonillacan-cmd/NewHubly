// Contratos Zod del calendario editorial, compositor /contenido y biblioteca de medios (ADR 0011, ADR 0017, #192, #228, #379).
import {
  BRAND_COLORS,
  BRAND_MEDIA_MIME_TYPES,
  BRAND_MEDIA_TAG_MAX_LENGTH,
  CONTENT_BODY_MAX,
  CONTENT_CHANNELS,
  CONTENT_COMMENT_MAX,
  CONTENT_PIECE_STATUSES,
  CONTENT_V1_STATUSES,
  MAX_BRAND_MEDIA_TAGS,
  MAX_CONTENT_PIECES_LIMIT,
  maxBytesForBrandMediaMime,
} from '@hubly/domain';
import { z } from 'zod';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const TIME_SEC_RE = /^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/;

export function isValidCalendarDate(v: string): boolean {
  const [y = 0, m = 0, d = 0] = v.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCFullYear(y);
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export const isValidTimeOfDay = (v: string): boolean => TIME_RE.test(TIME_SEC_RE.test(v) ? v.slice(0, 5) : v);

export const calendarDateSchema = z
  .string()
  .regex(DATE_RE, 'Formato de fecha inválido (debe ser YYYY-MM-DD)')
  .refine(isValidCalendarDate, 'Fecha de calendario inválida');

export const timeOfDaySchema = z
  .string()
  .trim()
  .transform((v) => (TIME_SEC_RE.test(v) ? v.slice(0, 5) : v))
  .refine(isValidTimeOfDay, 'Formato de hora inválido (debe ser HH:MM)');

const visibilitySchema = z.enum(['private', 'workspace'] as const, { message: 'Visibilidad inválida' });

export const brandColorSchema = z.enum(BRAND_COLORS, { message: 'Color de marca inválido' });
export const contentChannelSchema = z.enum(CONTENT_CHANNELS, { message: 'Canal inválido' });
export const contentPieceStatusSchema = z.enum(CONTENT_PIECE_STATUSES, { message: 'Estado de pieza inválido' });
export const contentV1StatusSchema = z.enum(CONTENT_V1_STATUSES, { message: 'Estado de pieza inválido en v1' });
export const contentExportFormatSchema = z.enum(['json', 'md', 'ics'] as const, { message: 'Formato de exportación inválido' });
export const brandMediaMimeTypeSchema = z.enum(BRAND_MEDIA_MIME_TYPES, { message: 'Tipo de archivo de medio inválido' });

export const createBrandSchema = z.object({
  name: z.string().trim().min(1, 'El nombre de la marca es obligatorio').max(120, 'El nombre no puede superar los 120 caracteres'),
  color: brandColorSchema.default('azul'),
  visibility: visibilitySchema.default('workspace'),
});

export const updateBrandSchema = z.object({
  brandId: z.uuid('ID de marca inválido'),
  name: z.string().trim().min(1, 'El nombre de la marca es obligatorio').max(120, 'El nombre no puede superar los 120 caracteres').optional(),
  color: brandColorSchema.optional(),
  visibility: visibilitySchema.optional(),
  archived: z.boolean().optional(),
});

export const createContentPieceSchema = z.object({
  brandId: z.uuid('ID de marca inválido').nullable().optional().default(null),
  title: z.string().trim().min(1, 'El título es obligatorio').max(280, 'El título no puede superar los 280 caracteres'),
  brief: z.string().max(10000, 'El brief no puede superar los 10000 caracteres').default(''),
  body: z.string().max(CONTENT_BODY_MAX, `El copy no puede superar los ${CONTENT_BODY_MAX} caracteres`).optional().default(''),
  campaign: z.string().trim().max(120, 'La campaña no puede superar los 120 caracteres').default(''),
  channel: contentChannelSchema.default('instagram'),
  plannedDate: calendarDateSchema,
  plannedTime: timeOfDaySchema.nullable().optional().default(null),
  assigneeId: z.uuid('ID de responsable inválido').nullable().optional().default(null),
  status: z.enum(['idea', 'borrador'] as const, { message: 'Estado inicial inválido' }).default('idea'),
  visibility: visibilitySchema.default('private'),
});

export const updateContentPieceSchema = z.object({
  pieceId: z.uuid('ID de pieza inválido'),
  brandId: z.uuid('ID de marca inválido').nullable().optional(),
  title: z.string().trim().min(1, 'El título es obligatorio').max(280, 'El título no puede superar los 280 caracteres').optional(),
  brief: z.string().max(10000, 'El brief no puede superar los 10000 caracteres').optional(),
  body: z.string().max(CONTENT_BODY_MAX, `El copy no puede superar los ${CONTENT_BODY_MAX} caracteres`).optional(),
  campaign: z.string().trim().max(120, 'La campaña no puede superar los 120 caracteres').optional(),
  channel: contentChannelSchema.optional(),
  assigneeId: z.uuid('ID de responsable inválido').nullable().optional(),
  visibility: visibilitySchema.optional(),
  archived: z.boolean().optional(),
  expectedVersion: z.number().int('La versión debe ser un entero').positive('La versión debe ser positiva').optional(),
});

export const transitionContentPieceStatusSchema = z
  .object({
    pieceId: z.uuid('ID de pieza inválido'),
    status: contentV1StatusSchema,
    publishedDate: calendarDateSchema.nullable().optional(),
  })
  .refine((v) => v.status === 'publicada' || !v.publishedDate, {
    message: 'La fecha de publicación solo se permite al pasar a estado publicada',
    path: ['publishedDate'],
  });

export const rescheduleContentPieceSchema = z.object({
  pieceId: z.uuid('ID de pieza inválido'),
  plannedDate: calendarDateSchema,
  plannedTime: timeOfDaySchema.nullable().optional(),
});

export const deleteContentPieceSchema = z.object({
  pieceId: z.uuid('ID de pieza inválido'),
});

export const createContentCommentSchema = z.object({
  pieceId: z.uuid('ID de pieza inválido'),
  body: z
    .string()
    .trim()
    .min(1, 'El comentario no puede estar vacío')
    .max(CONTENT_COMMENT_MAX, `El comentario no puede superar los ${CONTENT_COMMENT_MAX} caracteres`),
});

export const deleteContentCommentSchema = z.object({
  pieceId: z.uuid('ID de pieza inválido'),
  commentId: z.uuid('ID de comentario inválido'),
});

export const brandMediaTagsSchema = z
  .array(
    z
      .string()
      .trim()
      .min(1, 'Cada etiqueta debe tener al menos 1 carácter')
      .max(BRAND_MEDIA_TAG_MAX_LENGTH, `Cada etiqueta no puede superar los ${BRAND_MEDIA_TAG_MAX_LENGTH} caracteres`),
  )
  .max(MAX_BRAND_MEDIA_TAGS, `Máximo ${MAX_BRAND_MEDIA_TAGS} etiquetas por archivo`)
  .transform((tags) => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const tag of tags) {
      const key = tag.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(tag);
      }
    }
    return out;
  });

export const reserveBrandMediaSchema = z
  .object({
    brandId: z.uuid('ID de marca inválido').nullable().optional().default(null),
    visibility: visibilitySchema.optional().default('workspace'),
    fileName: z.string().trim().min(1, 'El nombre de archivo es obligatorio').max(120, 'El nombre de archivo no puede superar los 120 caracteres'),
    mimeType: brandMediaMimeTypeSchema,
    byteSize: z.number().int('El tamaño debe ser un número entero').positive('El tamaño debe ser mayor a 0'),
  })
  .refine((v) => v.byteSize <= maxBytesForBrandMediaMime(v.mimeType), {
    message: 'El archivo supera el tamaño máximo permitido para su tipo',
    path: ['byteSize'],
  });

export const commitBrandMediaSchema = z
  .object({
    reservationId: z.uuid('ID de reserva inválido'),
    fileName: z.string().trim().min(1, 'El nombre de archivo es obligatorio').max(120, 'El nombre de archivo no puede superar los 120 caracteres'),
    mimeType: brandMediaMimeTypeSchema,
    byteSize: z.number().int('El tamaño debe ser un número entero').positive('El tamaño debe ser mayor a 0'),
    width: z.number().int().positive().nullable().optional().default(null),
    height: z.number().int().positive().nullable().optional().default(null),
    tags: brandMediaTagsSchema.optional().default([]),
  })
  .refine((v) => v.byteSize <= maxBytesForBrandMediaMime(v.mimeType), {
    message: 'El archivo saneado supera el tamaño máximo permitido para su tipo',
    path: ['byteSize'],
  });

export const updateBrandMediaSchema = z.object({
  assetId: z.uuid('ID de activo inválido'),
  brandId: z.uuid('ID de marca inválido').nullable().optional(),
  visibility: visibilitySchema.optional(),
  tags: brandMediaTagsSchema.optional(),
  archived: z.boolean().optional(),
});

export const deleteBrandMediaSchema = z.object({
  assetId: z.uuid('ID de activo inválido'),
});

export const attachPieceMediaSchema = z.object({
  pieceId: z.uuid('ID de pieza inválido'),
  assetId: z.uuid('ID de activo inválido'),
  position: z.number().int().min(0).max(100).optional(),
});

export const detachPieceMediaSchema = z.object({
  pieceId: z.uuid('ID de pieza inválido'),
  assetId: z.uuid('ID de activo inválido'),
});

export const brandMediaFilterSchema = z.object({
  brandId: z.uuid('ID de marca inválido').nullable().optional(),
  usage: z.enum(['all', 'used', 'unused'] as const).optional(),
  includeArchived: z.boolean().optional(),
  limit: z.number().int().min(1).max(200).optional(),
  offset: z.number().int().min(0).optional(),
});

const contentRangeFilterBaseSchema = z.object({
  from: calendarDateSchema.optional(),
  to: calendarDateSchema.optional(),
  brandId: z.uuid('ID de marca inválido').optional(),
  channel: contentChannelSchema.optional(),
  status: contentPieceStatusSchema.optional(),
  assigneeId: z.uuid('ID de responsable inválido').optional(),
  campaign: z.string().trim().max(120, 'La campaña no puede superar los 120 caracteres').optional(),
  includeArchived: z.boolean().optional(),
  limit: z.number().int('El límite debe ser un número entero').min(1, 'El límite mínimo es 1').max(MAX_CONTENT_PIECES_LIMIT, `El límite máximo es ${MAX_CONTENT_PIECES_LIMIT}`).optional(),
  offset: z.number().int('El desplazamiento debe ser un número entero').min(0, 'El desplazamiento no puede ser negativo').optional(),
});

const isValidRange = (v: { from?: string | undefined; to?: string | undefined }) => !v.from || !v.to || v.from <= v.to;
const rangeError = { message: 'La fecha inicial no puede ser posterior a la fecha final', path: ['to'] };

export const contentRangeFilterSchema = contentRangeFilterBaseSchema.refine(isValidRange, rangeError);
export const contentExportQuerySchema = contentRangeFilterBaseSchema
  .extend({ format: contentExportFormatSchema.default('json') })
  .refine(isValidRange, rangeError);

export type ContentExportFormat = z.infer<typeof contentExportFormatSchema>;
export type CreateBrandInput = z.input<typeof createBrandSchema>;
export type UpdateBrandInput = z.input<typeof updateBrandSchema>;
export type CreateContentPieceInput = z.input<typeof createContentPieceSchema>;
export type UpdateContentPieceInput = z.input<typeof updateContentPieceSchema>;
export type TransitionContentPieceStatusInput = z.input<typeof transitionContentPieceStatusSchema>;
export type RescheduleContentPieceInput = z.input<typeof rescheduleContentPieceSchema>;
export type DeleteContentPieceInput = z.input<typeof deleteContentPieceSchema>;
export type CreateContentCommentInput = z.input<typeof createContentCommentSchema>;
export type DeleteContentCommentInput = z.input<typeof deleteContentCommentSchema>;
export type ReserveBrandMediaInput = z.input<typeof reserveBrandMediaSchema>;
export type CommitBrandMediaInput = z.input<typeof commitBrandMediaSchema>;
export type UpdateBrandMediaInput = z.input<typeof updateBrandMediaSchema>;
export type DeleteBrandMediaInput = z.input<typeof deleteBrandMediaSchema>;
export type AttachPieceMediaInput = z.input<typeof attachPieceMediaSchema>;
export type DetachPieceMediaInput = z.input<typeof detachPieceMediaSchema>;
export type BrandMediaFilterInput = z.input<typeof brandMediaFilterSchema>;
export type ContentRangeFilterInput = z.input<typeof contentRangeFilterSchema>;
export type ContentExportQueryInput = z.input<typeof contentExportQuerySchema>;
