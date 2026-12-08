import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import type { PublicApprovalPieceView } from "@hubly/application";
import {
  APROBACION_NO_DISPONIBLE,
  APROBACION_PATH,
  consumeApprovalHashToken,
  piezaPortalDesdeVista,
} from "../src/components/aprobacion/AprobacionScreen";
import { APPROVAL_LINK_UNAVAILABLE_MESSAGE } from "../src/server/composition/approval-public";

const PIEZA: PublicApprovalPieceView = {
  id: "44444444-4444-4444-8444-444444444401",
  title: "Reel de lanzamiento",
  channel: "instagram",
  plannedDate: "2026-12-14",
  plannedTime: "18:30",
  body: "Copy de la pieza",
  state: "aprobada",
  decidedAt: "2026-12-08T10:00:00.000Z",
  contentSuperseded: false,
  decision: { decision: "aprobada", reviewerName: "Ana", comment: null, createdAt: "2026-12-08T10:00:00.000Z" },
  media: [
    { assetId: "a1", fileName: "portada.jpg", mimeType: "image/jpeg", byteSize: 10, width: 1080, height: 1350, position: 0, url: "/api/aprobacion/media/l/a1?exp=1&sig=s" },
    { assetId: "a2", fileName: "reel.mp4", mimeType: "video/mp4", byteSize: 20, width: null, height: null, position: 1, url: "/api/aprobacion/media/l/a2?exp=1&sig=t" },
  ],
};

describe("Pantalla pública /aprobar (ADR 0018 §4, PR 5)", () => {
  it("lee el token del fragmento y lo borra de la barra y del historial antes de usarlo", () => {
    const replaceState = vi.fn();
    expect(consumeApprovalHashToken({ hash: "#abc_DEF-123" }, { replaceState })).toBe("abc_DEF-123");
    expect(replaceState).toHaveBeenCalledWith(null, "", APROBACION_PATH);
    expect(APROBACION_PATH).toBe("/aprobar");

    const sinHash = vi.fn();
    expect(consumeApprovalHashToken({ hash: "" }, { replaceState: sinHash })).toBe("");
    expect(sinHash).not.toHaveBeenCalled();
  });

  it("el mensaje de enlace no disponible es idéntico al 404 uniforme del servidor (sin oráculo)", () => {
    expect(APROBACION_NO_DISPONIBLE).toBe(APPROVAL_LINK_UNAVAILABLE_MESSAGE);
  });

  it("traduce la vista pública a la forma del portal sin perder la decisión ni el tipo de medio", () => {
    expect(piezaPortalDesdeVista(PIEZA)).toEqual({
      id: PIEZA.id,
      titulo: "Reel de lanzamiento",
      canal: "instagram",
      fecha: "2026-12-14",
      hora: "18:30",
      copy: "Copy de la pieza",
      estado: "aprobada",
      decision: { tipo: "aprobada", nombre: "Ana", comentario: null },
      contenidoReemplazado: false,
      medios: [
        { id: "a1", url: PIEZA.media[0]!.url, tipo: "imagen", nombre: "portada.jpg", ancho: 1080, alto: 1350 },
        { id: "a2", url: PIEZA.media[1]!.url, tipo: "video", nombre: "reel.mp4", ancho: null, alto: null },
      ],
    });
  });
});
