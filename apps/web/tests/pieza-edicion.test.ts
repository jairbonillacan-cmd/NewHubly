import type { ContentPiece } from "@hubly/application";
import { createContentPieceSchema, rescheduleContentPieceSchema, updateContentPieceSchema } from "@hubly/contracts";
import { describe, expect, it } from "vitest";
import { cambiosDePieza, crearPiezaInput, describirEvento, valoresDesdePieza, valoresNuevaPieza } from "../src/components/calendario/pieza-edicion";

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
});
