import type { ApprovalDecisionRecord, ApprovalLinkSummary, ContentPiece } from "@hubly/application";
import { describe, expect, it } from "vitest";
import { decisionesDePieza, enlacesDePieza, piezasParaEnviar } from "../src/components/contenido/aprobacion-equipo";

const NOW = new Date("2026-12-07T12:00:00.000Z");
const P1 = "11111111-1111-4111-8111-111111111111";
const P2 = "22222222-2222-4222-8222-222222222222";

const link = (over: Partial<ApprovalLinkSummary>): ApprovalLinkSummary => ({
  id: "l", workspaceId: "w", brandId: "b", label: null, createdBy: "u",
  createdAt: "2026-12-01T00:00:00.000Z", expiresAt: "2026-12-10T00:00:00.000Z", revokedAt: null, revokedBy: null,
  pieces: [{ linkId: "l", pieceId: P1, state: "pendiente", decidedAt: null }],
  ...over,
});

const piece = (over: Partial<ContentPiece>): ContentPiece => ({
  id: P1, workspaceId: "w", brandId: "b", createdBy: "u", title: "Pieza", brief: "", body: "Copy", campaign: "",
  channel: "instagram", plannedDate: "2026-12-14", plannedTime: null, assigneeId: null, status: "revision",
  publishedDate: null, visibility: "workspace", archivedAt: null, createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z",
  ...over,
});

describe("aprobación del cliente para el equipo en /contenido (ADR 0018 PR 5b)", () => {
  it("clasifica cada enlace por vigencia, ignora los que no incluyen la pieza y ordena del más reciente", () => {
    const items = enlacesDePieza([
      link({ id: "vivo", createdAt: "2026-12-05T00:00:00.000Z" }),
      link({ id: "vencido", createdAt: "2026-11-01T00:00:00.000Z", expiresAt: "2026-11-08T00:00:00.000Z" }),
      link({ id: "revocado", createdAt: "2026-12-02T00:00:00.000Z", revokedAt: "2026-12-03T00:00:00.000Z",
        pieces: [{ linkId: "revocado", pieceId: P1.toUpperCase(), state: "retirada", decidedAt: null }] }),
      link({ id: "otra", pieces: [{ linkId: "otra", pieceId: P2, state: "pendiente", decidedAt: null }] }),
    ], P1, NOW);
    expect(items.map((i) => [i.id, i.vigencia, i.estadoPieza])).toEqual([
      ["vivo", "vivo", "pendiente"],
      ["revocado", "revocado", "retirada"],
      ["vencido", "vencido", "pendiente"],
    ]);
  });

  it("una caducidad ilegible cuenta como vencida (falla cerrado, igual que el servidor)", () => {
    expect(enlacesDePieza([link({ expiresAt: "no-es-fecha" })], P1, NOW)[0]?.vigencia).toBe("vencido");
  });

  it("lista las respuestas del cliente de la más reciente a la más antigua", () => {
    const base: Omit<ApprovalDecisionRecord, "id" | "createdAt"> = {
      workspaceId: "w", linkId: "l", pieceId: P1, decision: "cambios", reviewerName: "Ana", comment: "Otra foto",
    };
    const items = decisionesDePieza([
      { ...base, id: "a", createdAt: "2026-12-01T00:00:00.000Z" },
      { ...base, id: "b", createdAt: "2026-12-03T00:00:00.000Z", decision: "aprobada", comment: null },
    ]);
    expect(items.map((i) => [i.id, i.tipo, i.comentario])).toEqual([["b", "aprobada", null], ["a", "cambios", "Otra foto"]]);
  });

  it("solo ofrece piezas vivas en revisión de la misma marca y explica por qué otras no entran", () => {
    const ctx = { workspaceKind: "agency" as const, currentUserId: "u", brandId: "b", mediaCountById: new Map([[P2, 0]]) };
    const lista = piezasParaEnviar([
      piece({ id: P1 }),
      piece({ id: P2, body: "  " }),
      piece({ id: "privada", visibility: "private" }),
      piece({ id: "otra-marca", brandId: "x" }),
      piece({ id: "borrador", status: "borrador" }),
      piece({ id: "archivada", archivedAt: "2026-12-02T00:00:00.000Z" }),
      piece({ id: "sin-medios-conocidos", body: "" }),
    ], ctx);
    expect(lista.map((p) => [p.id, p.motivo])).toEqual([
      [P1, null],
      [P2, "Sin copy ni medios"],
      ["privada", "Privada: compártela con la agencia"],
      ["sin-medios-conocidos", null],
    ]);
  });

  it("en un espacio personal la pieza privada propia sí se puede enviar", () => {
    const ctx = { workspaceKind: "personal" as const, currentUserId: "u", brandId: null, mediaCountById: new Map<string, number>() };
    const lista = piezasParaEnviar([piece({ brandId: null, visibility: "private" }), piece({ id: "ajena", brandId: null, visibility: "private", createdBy: "otro" })], ctx);
    expect(lista.map((p) => p.motivo)).toEqual([null, "Privada: compártela con la agencia"]);
  });
});
