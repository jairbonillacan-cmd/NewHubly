// Avisos de aprobación del cliente en Hoy (ADR 0018, PR 5c): orden, deduplicado, texto y color de marca.
import type { ApprovalHubSummary } from "@hubly/application";
import { describe, expect, it } from "vitest";
import { avisosDeAprobacion } from "../src/components/hub-aprobacion";

const BRANDS = [{ id: "m1", color: "arena" as const }];

const SUMMARY: ApprovalHubSummary = {
  recentChangesRequested: [
    { pieceId: "p1", pieceTitle: "Antigua", brandId: "m1", channel: "instagram", plannedDate: "2026-12-10", decisionId: "d1", linkId: "l1", reviewerName: "Lucía", comment: "Cambia\n\n la   foto", decidedAt: "2026-12-05T10:00:00.000Z" },
    { pieceId: "p2", pieceTitle: "Reciente", brandId: null, channel: "email", plannedDate: "2026-12-11", decisionId: "d2", linkId: "l1", reviewerName: "Marta", comment: "   ", decidedAt: "2026-12-06T10:00:00.000Z" },
  ],
  expiredPending: [
    { pieceId: "p3", pieceTitle: "Vence después", brandId: "m1", channel: "tiktok", plannedDate: "2026-12-12", linkId: "l2", expiresAt: "2026-12-06T12:00:00.000Z" },
    { pieceId: "p4", pieceTitle: "Vence antes", brandId: "otra", channel: "x", plannedDate: "2026-12-12", linkId: "l3", expiresAt: "2026-12-04T12:00:00.000Z" },
    { pieceId: "p1", pieceTitle: "Antigua", brandId: "m1", channel: "instagram", plannedDate: "2026-12-10", linkId: "l4", expiresAt: "2026-12-01T12:00:00.000Z" },
  ],
};

describe("avisosDeAprobacion", () => {
  it("sin resumen no hay avisos", () => {
    expect(avisosDeAprobacion(null, BRANDS)).toEqual([]);
  });

  it("pone primero los cambios recientes, luego los vencidos más antiguos y no repite piezas", () => {
    const avisos = avisosDeAprobacion(SUMMARY, BRANDS);
    expect(avisos.map((a) => `${a.tipo}:${a.pieceId}`)).toEqual(["cambios:p2", "cambios:p1", "vencido:p4", "vencido:p3"]);
    expect(new Set(avisos.map((a) => a.id)).size).toBe(avisos.length);
  });

  it("compacta el comentario, explica la ausencia de comentario y el vencimiento", () => {
    const [reciente, antigua, venceAntes] = avisosDeAprobacion(SUMMARY, BRANDS);
    expect(reciente!.detalle).toBe("Marta pidió cambios sin dejar comentario");
    expect(antigua!.detalle).toBe("Lucía: Cambia la foto");
    expect(venceAntes!.detalle).toMatch(/^Venció el \d{1,2} de diciembre sin respuesta\./);
  });

  it("solo pinta el color de marcas visibles para la persona", () => {
    const avisos = avisosDeAprobacion(SUMMARY, BRANDS);
    expect(avisos.find((a) => a.pieceId === "p1")!.marcaColor).toBe("arena");
    expect(avisos.find((a) => a.pieceId === "p4")!.marcaColor).toBeNull();
    expect(avisos.find((a) => a.pieceId === "p2")!.marcaColor).toBeNull();
  });
});
