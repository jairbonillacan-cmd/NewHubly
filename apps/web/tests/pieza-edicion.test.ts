import type { Brand, ContentPiece } from "@hubly/application";
import { createContentPieceSchema, rescheduleContentPieceSchema, updateContentPieceSchema } from "@hubly/contracts";
import { describe, expect, it } from "vitest";
import {
  cambiosDePieza,
  crearPiezaInput,
  describirEvento,
  guardarEdicionPieza,
  valoresDesdePieza,
  valoresDuplicarPieza,
  valoresNuevaPieza,
  valoresNuevaPiezaDesdeFiltros,
} from "../src/components/calendario/pieza-edicion";

const ME = "11111111-1111-4111-8111-111111111111";
const OTRA = "22222222-2222-4222-8222-222222222222";
const MARCA = "33333333-3333-4333-8333-333333333333";
const PIEZA = "44444444-4444-4444-8444-444444444444";

const pieza: ContentPiece = {
  id: PIEZA, workspaceId: "w", brandId: MARCA, createdBy: ME, title: "Reel", brief: "Guion", campaign: "Invierno", channel: "instagram",
  plannedDate: "2026-12-07", plannedTime: "09:00", assigneeId: ME, status: "borrador", publishedDate: null, visibility: "workspace",
  archivedAt: null, createdAt: "", updatedAt: "",
};

describe("Crear y editar piezas desde el calendario (issue 196)", () => {
  it("una pieza nueva es privada, en estado idea y con quien la crea como responsable; el contrato la acepta", () => {
    const valores = { ...valoresNuevaPieza("2026-12-10", ME), titulo: "Story", hora: "14:30" };
    const input = crearPiezaInput(valores);
    expect(input).toMatchObject({ title: "Story", plannedDate: "2026-12-10", plannedTime: "14:30", visibility: "private", status: "idea", assigneeId: ME, brandId: null });
    expect(createContentPieceSchema.safeParse(input).success).toBe(true);
    // Sin hora se envía null, no una cadena vacía que el contrato rechazaría.
    expect(crearPiezaInput(valoresNuevaPieza("2026-12-10", ME)).plannedTime).toBeNull();
  });

  it("prellena una pieza nueva con los filtros activos sin forzar visibilidad compartida y omite marcas archivadas", () => {
    const activa: Brand = { id: MARCA, workspaceId: "w", createdBy: ME, name: "Aurora", color: "arena", visibility: "workspace", archivedAt: null, createdAt: "", updatedAt: "" };
    const archId = "55555555-5555-4555-8555-555555555555";
    const archivada: Brand = { ...activa, id: archId, archivedAt: "2026-12-01T00:00:00Z" };
    const marcas = new Map<string, Brand>([[MARCA, activa], [archId, archivada]]);

    const conActiva = valoresNuevaPiezaDesdeFiltros("2026-12-12", ME, { marca: MARCA, canal: "tiktok", campana: "  Navidad  " }, marcas);
    expect(conActiva).toMatchObject({ fecha: "2026-12-12", canal: "tiktok", marcaId: MARCA, campana: "Navidad", compartida: false, responsableId: ME });

    const conArchivada = valoresNuevaPiezaDesdeFiltros("2026-12-12", ME, { marca: archId }, marcas);
    expect(conArchivada.marcaId).toBeNull();
  });

  it("duplicar una pieza conserva contenido, ajusta fechas pasadas a hoy y quita marcas archivadas", () => {
    const archivada = { id: MARCA, workspaceId: "w", createdBy: ME, name: "Vieja", color: "azul" as const, visibility: "workspace" as const, archivedAt: "2026-12-01T00:00:00Z", createdAt: "", updatedAt: "" };
    const duplicada = valoresDuplicarPieza({ ...pieza, plannedDate: "2026-12-01", assigneeId: OTRA }, "2026-12-07", ME, new Map([[MARCA, archivada]]));
    expect(duplicada).toMatchObject({
      titulo: "Reel", fecha: "2026-12-07", hora: "09:00", canal: "instagram", marcaId: null, campana: "Invierno", brief: "Guion", responsableId: ME, compartida: false,
    });
    expect(createContentPieceSchema.safeParse(crearPiezaInput(duplicada)).success).toBe(true);
  });

  it("sin cambios no se envía nada", () => {
    expect(cambiosDePieza(pieza, valoresDesdePieza(pieza))).toEqual({ update: null, reschedule: null });
    // La hora con segundos del servidor no cuenta como cambio.
    expect(cambiosDePieza({ ...pieza, plannedTime: "09:00:00" }, valoresDesdePieza(pieza)).reschedule).toBeNull();
  });

  it("la fecha y la hora van por reprogramar (que deja historial) y el resto por actualizar, solo con lo que cambió", () => {
    const valores = { ...valoresDesdePieza(pieza), fecha: "2026-12-12", hora: "", campana: "Reto", compartida: false, responsableId: null };
    const { update, reschedule } = cambiosDePieza(pieza, valores);
    expect(update).toEqual({ pieceId: PIEZA, campaign: "Reto", visibility: "private", assigneeId: null });
    expect(reschedule).toEqual({ pieceId: PIEZA, plannedDate: "2026-12-12", plannedTime: null });
    expect(updateContentPieceSchema.safeParse(update).success).toBe(true);
    expect(rescheduleContentPieceSchema.safeParse(reschedule).success).toBe(true);
  });

  it("el historial se lee en español con nombres, estados y fechas legibles, nunca con ids", () => {
    const nombres = new Map([[ME, "Tú"], [OTRA, "Bea"]]);
    const evento = (kind: "created" | "status" | "rescheduled" | "assigned", from: string | null, to: string | null) =>
      describirEvento({ id: "e", workspaceId: "w", pieceId: PIEZA, kind, from, to, actorId: OTRA, at: "2026-12-06T16:00:00Z" }, nombres).texto;

    expect(evento("created", null, "idea")).toBe("Bea: creó la pieza");
    expect(evento("status", "revision", "aprobada")).toBe("Bea: de en revisión a aprobada");
    expect(evento("rescheduled", "2026-12-07 09:00", "2026-12-12")).toBe("Bea: movió del lunes, 7 de diciembre a las 09:00 al sábado, 12 de diciembre");
    expect(evento("assigned", null, ME)).toBe("Bea: asignó a Tú");
    expect(evento("assigned", ME, null)).toBe("Bea: quitó a Tú como responsable");
    const ajena = describirEvento({ id: "e", workspaceId: "w", pieceId: PIEZA, kind: "created", from: null, to: null, actorId: "x", at: "" }, nombres).texto;
    expect(ajena).not.toContain("x:");
  });

  describe("guardar una edición con título y fecha nuevos (issue 365)", () => {
    const valores = { ...valoresDesdePieza(pieza), titulo: "Reel final", fecha: "2026-12-09" };
    const guardada = { ...pieza, title: "Reel final" };

    it("si la fecha falla tras guardar el resto, lo dice y devuelve la pieza guardada para reintentar solo la fecha", async () => {
      const resultado = await guardarEdicionPieza(pieza, valores, {
        actualizar: async () => ({ ok: true, data: guardada }),
        reprogramar: async () => ({ ok: false, message: "Sin conexión." }),
      });
      expect(resultado).toEqual({ piece: guardada, error: "Se guardaron los demás cambios, pero no la nueva fecha: Sin conexión." });
      expect(cambiosDePieza(resultado.piece, valores)).toMatchObject({ update: null, reschedule: { plannedDate: "2026-12-09" } });
    });

    it("si falla lo primero no se intenta la fecha ni se da nada por guardado", async () => {
      let reprogramada = false;
      const resultado = await guardarEdicionPieza(pieza, valores, {
        actualizar: async () => ({ ok: false, message: "No tienes permiso." }),
        reprogramar: async () => { reprogramada = true; return { ok: true, data: pieza }; },
      });
      expect(resultado).toEqual({ piece: pieza, error: "No tienes permiso." });
      expect(reprogramada).toBe(false);
    });

    it("si todo sale bien devuelve la pieza final sin error", async () => {
      const final = { ...guardada, plannedDate: "2026-12-09" };
      const resultado = await guardarEdicionPieza(pieza, valores, {
        actualizar: async () => ({ ok: true, data: guardada }),
        reprogramar: async () => ({ ok: true, data: final }),
      });
      expect(resultado).toEqual({ piece: final, error: null });
    });
  });
});
