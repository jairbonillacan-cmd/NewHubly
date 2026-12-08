// Traducción de los datos de aprobación del cliente (ADR 0018) a lo que pinta /contenido. Sin efectos: se prueba aparte.
import {
  isApprovalLinkLive,
  type ApprovalDecisionRecord,
  type ApprovalLinkSummary,
  type ContentPiece,
} from "@hubly/application";
import type { AprobacionDecisionItem, AprobacionEnlaceItem, EnviarAprobacionPieza } from "@hubly/ui";

/** Enlaces que incluyen la pieza, del más reciente al más antiguo, con su vigencia y el estado de esa pieza en cada uno. */
export function enlacesDePieza(links: readonly ApprovalLinkSummary[], pieceId: string, now: Date): AprobacionEnlaceItem[] {
  const id = pieceId.toLowerCase();
  return links
    .flatMap((link) => {
      const registro = link.pieces.find((p) => p.pieceId.toLowerCase() === id);
      if (!registro) return [];
      const vigencia = link.revokedAt !== null ? "revocado" : isApprovalLinkLive(link, now) ? "vivo" : "vencido";
      return [{
        id: link.id,
        etiqueta: link.label,
        creadoEl: link.createdAt,
        caducaEl: link.expiresAt,
        vigencia,
        estadoPieza: registro.state,
      } satisfies AprobacionEnlaceItem];
    })
    .sort((a, b) => b.creadoEl.localeCompare(a.creadoEl));
}

export function decisionesDePieza(records: readonly ApprovalDecisionRecord[]): AprobacionDecisionItem[] {
  return [...records]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((r) => ({ id: r.id, tipo: r.decision, nombre: r.reviewerName, comentario: r.comment, fecha: r.createdAt }));
}

export interface PiezasParaEnviarContexto {
  workspaceKind: "personal" | "agency";
  currentUserId: string;
  /** Marca de la pieza desde la que se abre el envío: un enlace solo admite una marca (trigger y repositorio D1). */
  brandId: string | null;
  /** Medios ya conocidos por pieza (la activa); las demás las valida el servidor. */
  mediaCountById: ReadonlyMap<string, number>;
}

/**
 * Piezas de la misma marca en `revision`. Espejo de `isPieceEligibleForApproval`: marca como no disponibles las privadas en
 * agencia y las que sabemos sin copy ni medios. El servidor sigue siendo la autoridad.
 */
export function piezasParaEnviar(pieces: readonly ContentPiece[], ctx: PiezasParaEnviarContexto): EnviarAprobacionPieza[] {
  return pieces
    .filter((p) => p.archivedAt === null && p.status === "revision" && (p.brandId ?? null) === ctx.brandId)
    .map((p) => {
      const privadaNoPermitida = p.visibility === "private" && !(ctx.workspaceKind === "personal" && p.createdBy === ctx.currentUserId);
      const medios = ctx.mediaCountById.get(p.id);
      const sinContenido = medios !== undefined && medios === 0 && !(p.body ?? "").trim();
      return {
        id: p.id,
        titulo: p.title,
        canal: p.channel,
        fecha: p.plannedDate,
        marcaNombre: null,
        motivo: privadaNoPermitida ? "Privada: compártela con la agencia" : sinContenido ? "Sin copy ni medios" : null,
      };
    });
}
