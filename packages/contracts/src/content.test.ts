import { describe, expect, it } from 'vitest';
import {
  calendarDateSchema,
  commitBrandMediaSchema,
  contentExportQuerySchema,
  contentRangeFilterSchema,
  createBrandSchema,
  createContentCommentSchema,
  createContentPieceSchema,
  createTodoSchema,
  reserveBrandMediaSchema,
  timeOfDaySchema,
  transitionContentPieceStatusSchema,
  updateContentPieceSchema,
} from './index';

const BRAND_ID = '22222222-2222-4222-8222-222222222222';
const PIECE_ID = '33333333-3333-4333-8333-333333333333';

describe('Contratos Zod del calendario editorial (ADR 0011, #192, #228)', () => {
  it('valida fechas reales de calendario (incluyendo años bisiestos) y normaliza HH:MM:SS a HH:MM', () => {
    expect(calendarDateSchema.safeParse('2028-02-29').success).toBe(true);
    expect(calendarDateSchema.safeParse('2026-02-29').success).toBe(false);
    expect(calendarDateSchema.safeParse('2026-13-01').success).toBe(false);

    expect(timeOfDaySchema.parse('09:30:00')).toBe('09:30');
    expect(timeOfDaySchema.parse('23:59')).toBe('23:59');
    expect(timeOfDaySchema.safeParse('24:00').success).toBe(false);
  });

  it('valida creación de marcas y piezas con brandId opcional/nulo (#228)', () => {
    expect(createBrandSchema.parse({ name: '  Café Aurora  ' })).toEqual({
      name: 'Café Aurora',
      color: 'azul',
      visibility: 'workspace',
    });
    expect(createBrandSchema.safeParse({ name: '   ' }).success).toBe(false);

    const sinMarca = createContentPieceSchema.parse({ title: 'Guía rápida', plannedDate: '2026-12-10' });
    expect(sinMarca.brandId).toBeNull();
    expect(sinMarca.status).toBe('idea');
    expect(sinMarca.channel).toBe('instagram');
    expect(sinMarca.visibility).toBe('private');

    const conMarca = createContentPieceSchema.parse({
      brandId: BRAND_ID,
      title: 'Reel lanzamiento',
      plannedDate: '2026-12-10',
      plannedTime: '14:15:00',
      status: 'borrador',
    });
    expect(conMarca.brandId).toBe(BRAND_ID);
    expect(conMarca.plannedTime).toBe('14:15');

    expect(updateContentPieceSchema.parse({ pieceId: PIECE_ID, brandId: null }).brandId).toBeNull();
  });

  it('impide publishedDate fuera del estado publicada y valida rangos y límites de paginación', () => {
    expect(
      transitionContentPieceStatusSchema.safeParse({
        pieceId: PIECE_ID,
        status: 'aprobada',
        publishedDate: '2026-12-10',
      }).success,
    ).toBe(false);
    expect(
      transitionContentPieceStatusSchema.safeParse({
        pieceId: PIECE_ID,
        status: 'publicada',
        publishedDate: '2026-12-10',
      }).success,
    ).toBe(true);

    expect(contentRangeFilterSchema.safeParse({ from: '2026-12-20', to: '2026-12-10' }).success).toBe(false);
    expect(contentRangeFilterSchema.safeParse({ from: '2026-12-01', to: '2026-12-31', limit: 100, offset: 0 }).success).toBe(true);
    expect(contentRangeFilterSchema.safeParse({ limit: 501 }).success).toBe(false);
    expect(contentExportQuerySchema.parse({ from: '2026-12-01', to: '2026-12-31' }).format).toBe('json');
  });

  it('valida contratos del compositor /contenido, comentarios, biblioteca de medios y todos vinculados (ADR 0017)', () => {
    expect(createContentPieceSchema.parse({ title: 'Post', plannedDate: '2026-12-10', body: 'Texto principal' }).body).toBe('Texto principal');
    expect(updateContentPieceSchema.parse({ pieceId: PIECE_ID, body: 'Nuevo copy', expectedVersion: 2 }).expectedVersion).toBe(2);
    expect(updateContentPieceSchema.safeParse({ pieceId: PIECE_ID, expectedVersion: 0 }).success).toBe(false);

    expect(createContentCommentSchema.safeParse({ pieceId: PIECE_ID, body: '   ' }).success).toBe(false);
    expect(createContentCommentSchema.parse({ pieceId: PIECE_ID, body: '  @Ana revisa el cierre  ' }).body).toBe('@Ana revisa el cierre');

    // Límites por MIME: imagen <= 10 MiB, video/mp4 <= 15 MiB.
    expect(reserveBrandMediaSchema.safeParse({ fileName: 'foto.jpg', mimeType: 'image/jpeg', byteSize: 10 * 1024 * 1024 + 1 }).success).toBe(false);
    expect(reserveBrandMediaSchema.safeParse({ fileName: 'reel.mp4', mimeType: 'video/mp4', byteSize: 15 * 1024 * 1024 }).success).toBe(true);
    expect(reserveBrandMediaSchema.safeParse({ fileName: 'reel.mp4', mimeType: 'video/mp4', byteSize: 15 * 1024 * 1024 + 1 }).success).toBe(false);
    expect(reserveBrandMediaSchema.safeParse({ fileName: 'doc.pdf', mimeType: 'application/pdf', byteSize: 100 }).success).toBe(false);

    const committed = commitBrandMediaSchema.parse({
      reservationId: PIECE_ID,
      fileName: 'hero.webp',
      mimeType: 'image/webp',
      byteSize: 2048,
      width: 1080,
      height: 1080,
      tags: [' Producto ', 'producto', 'Invierno'],
    });
    expect(committed.tags).toEqual(['Producto', 'Invierno']);

    const todo = createTodoSchema.parse({ title: 'Revisar video', brandId: BRAND_ID, pieceId: PIECE_ID });
    expect(todo.brandId).toBe(BRAND_ID);
    expect(todo.pieceId).toBe(PIECE_ID);
  });
});
