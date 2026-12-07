import type { Brand, ContentPiece, ContentPieceEvent } from "@hubly/application";
import { contentChannelSchema, type CreateContentPieceInput, type RescheduleContentPieceInput, type UpdateContentPieceInput } from "@hubly/contracts";
import {
  ESTADO_PIEZA_LABEL,
  formatCalendarioDateLong,
  type CalendarioEstadoPieza,
  type CalendarioFiltros,
  type PiezaFormValores,
  type PiezaHistorialEntrada,
} from "@hubly/ui";

/** Valores de una pieza nueva: privada, sin marca y con quien la crea como responsable. */
export function valoresNuevaPieza(fecha: string, usuarioId: string): PiezaFormValores {
  return { titulo: "", fecha, hora: "", canal: "instagram", marcaId: null, campana: "", responsableId: usuarioId, compartida: false, brief: "" };
}

/** Prellena una pieza nueva con los filtros activos del calendario sin cambiar el valor privado por defecto (ADR 0007, #228). */
export function valoresNuevaPiezaDesdeFiltros(
  fecha: string,
  usuarioId: string,
  filtros: CalendarioFiltros,
  marcas: ReadonlyMap<string, Brand>,
): PiezaFormValores {
  const base = valoresNuevaPieza(fecha, usuarioId);
  const canal = filtros.canal ? contentChannelSchema.safeParse(filtros.canal) : null;
  const marca = filtros.marca ? marcas.get(filtros.marca) : undefined;
  const marcaActiva = marca && !marca.archivedAt ? marca.id : null;
  return {
    ...base,
    canal: canal?.success ? canal.data : base.canal,
    marcaId: marcaActiva,
    campana: filtros.campana?.trim() ?? "",
  };
}

/** Prepara una copia en borrador/idea de una pieza existente, omitiendo marcas archivadas para respetar el trigger D1 (#354). */
export function valoresDuplicarPieza(
  piece: ContentPiece,
  todayDate: string,
  usuarioId: string,
  marcas: ReadonlyMap<string, Brand>,
): PiezaFormValores {
  const marca = piece.brandId ? marcas.get(piece.brandId) : undefined;
  const marcaActiva = marca && !marca.archivedAt ? marca.id : null;
  return {
    titulo: piece.title,
    fecha: piece.plannedDate >= todayDate ? piece.plannedDate : todayDate,
    hora: piece.plannedTime?.slice(0, 5) ?? "",
    canal: piece.channel,
    marcaId: marcaActiva,
    campana: piece.campaign,
    responsableId: usuarioId,
    compartida: false,
    brief: piece.brief,
  };
}

export function valoresDesdePieza(piece: ContentPiece): PiezaFormValores {
  return {
    titulo: piece.title, fecha: piece.plannedDate, hora: piece.plannedTime?.slice(0, 5) ?? "", canal: piece.channel, marcaId: piece.brandId,
    campana: piece.campaign, responsableId: piece.assigneeId, compartida: piece.visibility === "workspace", brief: piece.brief,
  };
}

export function crearPiezaInput(valores: PiezaFormValores): CreateContentPieceInput {
  return {
    title: valores.titulo, brief: valores.brief, campaign: valores.campana, channel: valores.canal, plannedDate: valores.fecha,
    plannedTime: valores.hora || null, brandId: valores.marcaId, assigneeId: valores.responsableId, status: "idea",
    visibility: valores.compartida ? "workspace" : "private",
  };
}

/**
 * Lo que cambió al editar, repartido entre las dos acciones del servicio: la fecha y la hora se mueven con
 * `reschedule` (deja su evento en el historial) y el resto con `update`. Cada parte es `null` si no hay nada que enviar.
 */
export function cambiosDePieza(piece: ContentPiece, valores: PiezaFormValores): { update: UpdateContentPieceInput | null; reschedule: RescheduleContentPieceInput | null } {
  const update: UpdateContentPieceInput = { pieceId: piece.id };
  if (valores.titulo !== piece.title) update.title = valores.titulo;
  if (valores.brief !== piece.brief) update.brief = valores.brief;
  if (valores.campana !== piece.campaign) update.campaign = valores.campana;
  if (valores.canal !== piece.channel) update.channel = valores.canal;
  if (valores.marcaId !== piece.brandId) update.brandId = valores.marcaId;
  if (valores.responsableId !== piece.assigneeId) update.assigneeId = valores.responsableId;
  const visibilidad = valores.compartida ? "workspace" : "private";
  if (visibilidad !== piece.visibility) update.visibility = visibilidad;
  const hora = valores.hora || null;
  const horaActual = piece.plannedTime?.slice(0, 5) ?? null;
  return {
    update: Object.keys(update).length > 1 ? update : null,
    reschedule: valores.fecha !== piece.plannedDate || hora !== horaActual ? { pieceId: piece.id, plannedDate: valores.fecha, plannedTime: hora } : null,
  };
}

type Resultado<T> = { ok: true; data: T } | { ok: false; message: string };

export interface GuardadoEdicion {
  /** La pieza como quedó en el servidor (la original si no se guardó nada). */
  piece: ContentPiece;
  /** `null` si se guardó todo; si no, qué falló, diciendo si una parte sí quedó guardada. */
  error: string | null;
}

/**
 * Guarda una edición con las dos acciones del servicio. Si el resto se guarda pero la fecha no, no se presenta como
 * un fallo total: se dice qué quedó guardado y se devuelve la pieza nueva para que reintentar solo envíe la fecha.
 */
export async function guardarEdicionPieza(
  piece: ContentPiece,
  valores: PiezaFormValores,
  acciones: {
    actualizar: (input: UpdateContentPieceInput) => Promise<Resultado<ContentPiece>>;
    reprogramar: (input: RescheduleContentPieceInput) => Promise<Resultado<ContentPiece>>;
  },
): Promise<GuardadoEdicion> {
  const { update, reschedule } = cambiosDePieza(piece, valores);
  let actual = piece;
  if (update) {
    const result = await acciones.actualizar(update);
    if (!result.ok) return { piece, error: result.message };
    actual = result.data;
  }
  if (reschedule) {
    const result = await acciones.reprogramar(reschedule);
    if (!result.ok) return { piece: actual, error: update ? `Se guardaron los demás cambios, pero no la nueva fecha: ${result.message}` : result.message };
    actual = result.data;
  }
  return { piece: actual, error: null };
}

const estado = (valor: string | null) => (valor && valor in ESTADO_PIEZA_LABEL ? ESTADO_PIEZA_LABEL[valor as CalendarioEstadoPieza].toLowerCase() : "otro estado");

/** «2026-12-08 10:00» o «2026-12-08», como los guarda el historial al reprogramar. */
function fechaHistorial(valor: string | null): string {
  if (!valor) return "sin fecha";
  const [fecha = "", hora] = valor.split(" ");
  const larga = /^\d{4}-\d{2}-\d{2}$/.test(fecha) ? formatCalendarioDateLong(fecha).toLowerCase() : fecha;
  return hora ? `${larga} a las ${hora.slice(0, 5)}` : larga;
}

/** Texto legible de un evento del historial; `nombres` traduce ids de personas («Tú» para quien mira). */
export function describirEvento(event: ContentPieceEvent, nombres: ReadonlyMap<string, string>): PiezaHistorialEntrada {
  const quien = (id: string | null) => (id ? nombres.get(id) ?? "Alguien que ya no está en el espacio" : "nadie");
  const actor = quien(event.actorId);
  const texto =
    event.kind === "created" ? `${actor}: creó la pieza`
    : event.kind === "status" ? `${actor}: de ${estado(event.from)} a ${estado(event.to)}`
    : event.kind === "rescheduled" ? `${actor}: movió del ${fechaHistorial(event.from)} al ${fechaHistorial(event.to)}`
    : event.to ? `${actor}: asignó a ${quien(event.to)}`
    : `${actor}: quitó a ${quien(event.from)} como responsable`;
  return { id: event.id, texto, momento: event.at };
}
