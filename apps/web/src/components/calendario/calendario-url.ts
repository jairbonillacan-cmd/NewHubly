import { calendarDateSchema, contentChannelSchema, contentPieceStatusSchema, contentRangeFilterSchema } from "@hubly/contracts";
import type { CalendarioFiltros, CalendarioVista } from "@hubly/ui";

/** Estado del calendario que vive en la URL (#196): se puede recargar, compartir y volver atrás sin perderlo. */
export interface CalendarioUrlState {
  vista: CalendarioVista;
  /** Fecha ancla del periodo visible (YYYY-MM-DD); sin ella, hoy. */
  fecha: string | null;
  filtros: CalendarioFiltros;
  /** Texto buscado en título, marca, campaña, responsable y brief (se filtra en el navegador). */
  busqueda: string;
  /** Mostrar solo las piezas atrasadas del periodo. */
  soloAtrasadas: boolean;
}

/** Tope de la búsqueda en la URL: suficiente para cualquier título y evita URLs desmesuradas al compartir. */
export const CALENDARIO_BUSQUEDA_MAX = 100;
const PARAM_BUSQUEDA = "q";
const PARAM_ATRASADAS = "atrasadas";

const VISTAS: readonly CalendarioVista[] = ["mes", "semana", "lista"];
interface Validador { safeParse(value: unknown): { success: true; data: string } | { success: false } }

/** Cada filtro se valida con el mismo contrato que usa el servidor; un valor inválido se ignora en vez de romper la pantalla. */
const VALIDADORES: Record<keyof CalendarioFiltros, Validador> = {
  marca: contentRangeFilterSchema.shape.brandId.unwrap(),
  canal: contentChannelSchema,
  estado: contentPieceStatusSchema,
  responsable: contentRangeFilterSchema.shape.assigneeId.unwrap(),
  campana: contentRangeFilterSchema.shape.campaign.unwrap(),
};

export function parseCalendarioUrl(search: string, vistaPorDefecto: CalendarioVista = "mes"): CalendarioUrlState {
  const params = new URLSearchParams(search);
  const vista = params.get("vista");
  const fecha = calendarDateSchema.safeParse(params.get("fecha"));
  const filtros: CalendarioFiltros = {};
  for (const [clave, schema] of Object.entries(VALIDADORES) as [keyof CalendarioFiltros, Validador][]) {
    const valor = schema.safeParse(params.get(clave));
    if (valor.success && valor.data) filtros[clave] = valor.data;
  }
  return {
    vista: VISTAS.includes(vista as CalendarioVista) ? (vista as CalendarioVista) : vistaPorDefecto,
    fecha: fecha.success ? fecha.data : null,
    filtros,
    busqueda: (params.get(PARAM_BUSQUEDA) ?? "").slice(0, CALENDARIO_BUSQUEDA_MAX),
    soloAtrasadas: params.get(PARAM_ATRASADAS) === "1",
  };
}

/** Escribe el estado en la query conservando cualquier otro parámetro; omite lo que coincide con el valor por defecto. */
export function serializeCalendarioUrl(state: CalendarioUrlState, current = "", vistaPorDefecto: CalendarioVista = "mes"): string {
  const params = new URLSearchParams(current);
  for (const clave of ["vista", "fecha", PARAM_BUSQUEDA, PARAM_ATRASADAS, ...Object.keys(VALIDADORES)]) params.delete(clave);
  if (state.vista !== vistaPorDefecto) params.set("vista", state.vista);
  if (state.fecha) params.set("fecha", state.fecha);
  for (const clave of Object.keys(VALIDADORES) as (keyof typeof VALIDADORES)[]) {
    const valor = state.filtros[clave];
    if (valor) params.set(clave, valor);
  }
  if (state.busqueda.trim()) params.set(PARAM_BUSQUEDA, state.busqueda.slice(0, CALENDARIO_BUSQUEDA_MAX));
  if (state.soloAtrasadas) params.set(PARAM_ATRASADAS, "1");
  const query = params.toString();
  return query ? `?${query}` : "";
}

/** Traduce los filtros de la URL al filtro de rango del servicio editorial (ContentRangeFilterInput). */
export function toContentFilter(filtros: CalendarioFiltros, rango: { from: string; to: string }) {
  return {
    from: rango.from,
    to: rango.to,
    ...(filtros.marca ? { brandId: filtros.marca } : {}),
    ...(filtros.canal ? { channel: contentChannelSchema.parse(filtros.canal) } : {}),
    ...(filtros.estado ? { status: contentPieceStatusSchema.parse(filtros.estado) } : {}),
    ...(filtros.responsable ? { assigneeId: filtros.responsable } : {}),
    ...(filtros.campana ? { campaign: filtros.campana } : {}),
  };
}
