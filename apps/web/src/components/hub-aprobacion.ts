// Avisos de aprobación del cliente para Hoy (ADR 0018, PR 5c): traduce el resumen del servicio a filas listas para la interfaz.
import type { ApprovalHubSummary, Brand } from "@hubly/application";
import type { EspacioAprobacionAviso } from "@hubly/ui";

const FECHA_VENCIMIENTO = new Intl.DateTimeFormat("es", { day: "numeric", month: "long" });

function resumirComentario(nombre: string, comentario: string | null): string {
  const texto = comentario?.replace(/\s+/g, " ").trim();
  return texto ? `${nombre}: ${texto}` : `${nombre} pidió cambios sin dejar comentario`;
}

/**
 * Primero los cambios pedidos (más recientes arriba) y después los enlaces vencidos sin respuesta (el que venció antes, arriba).
 * Una pieza aparece una sola vez: si tiene ambos avisos, gana el de cambios pedidos porque exige trabajo.
 */
export function avisosDeAprobacion(
  summary: ApprovalHubSummary | null,
  brands: readonly Pick<Brand, "id" | "color">[],
): EspacioAprobacionAviso[] {
  if (!summary) return [];
  const colorPorMarca = new Map(brands.map((b) => [b.id, b.color]));
  const vistas = new Set<string>();
  const avisos: EspacioAprobacionAviso[] = [];

  const cambios = [...summary.recentChangesRequested].sort((a, b) => b.decidedAt.localeCompare(a.decidedAt));
  for (const c of cambios) {
    if (vistas.has(c.pieceId)) continue;
    vistas.add(c.pieceId);
    avisos.push({
      id: `cambios-${c.decisionId}`,
      pieceId: c.pieceId,
      tipo: "cambios",
      titulo: c.pieceTitle,
      canal: c.channel,
      marcaColor: c.brandId ? colorPorMarca.get(c.brandId) ?? null : null,
      detalle: resumirComentario(c.reviewerName, c.comment),
    });
  }

  const vencidos = [...summary.expiredPending].sort((a, b) => a.expiresAt.localeCompare(b.expiresAt));
  for (const v of vencidos) {
    if (vistas.has(v.pieceId)) continue;
    vistas.add(v.pieceId);
    avisos.push({
      id: `vencido-${v.linkId}-${v.pieceId}`,
      pieceId: v.pieceId,
      tipo: "vencido",
      titulo: v.pieceTitle,
      canal: v.channel,
      marcaColor: v.brandId ? colorPorMarca.get(v.brandId) ?? null : null,
      detalle: `Venció el ${FECHA_VENCIMIENTO.format(new Date(v.expiresAt))} sin respuesta. Reenvíalo o retírala de aprobación.`,
    });
  }
  return avisos;
}
