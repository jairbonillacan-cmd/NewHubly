import { type CalendarDate, endOfMonth, endOfWeek, getDayOfWeek, isSameDay, isSameMonth, parseDate, startOfMonth, startOfWeek } from "@internationalized/date";

export type CalendarioColorMarca = "azul" | "arena" | "verde" | "lila";
export type CalendarioCanal = "instagram" | "facebook" | "tiktok" | "linkedin" | "x" | "youtube" | "blog" | "email" | "otro";
export type CalendarioEstadoPieza = "idea" | "borrador" | "revision" | "aprobacion_cliente" | "programada" | "aprobada" | "publicada" | "medida";
export type CalendarioVista = "mes" | "semana" | "lista";

export interface CalendarioPiezaItem {
  id: string;
  titulo: string;
  marcaId: string | null;
  marcaNombre?: string | null | undefined;
  marcaColor?: CalendarioColorMarca | null | undefined;
  canal: CalendarioCanal;
  estado: CalendarioEstadoPieza;
  fecha: string;
  hora?: string | null | undefined;
  campana?: string | null | undefined;
  responsableNombre?: string | null | undefined;
  visibilidad?: "private" | "workspace" | undefined;
  /** La persona puede reprogramarla; `false` la deja fija aunque la vista permita arrastrar. */
  movible?: boolean | undefined;
}

export interface CalendarioMonthCell { date: string; dayNumber: number; inCurrentMonth: boolean; isToday: boolean }
export interface CalendarioWeekDay { date: string; dayNumber: number; weekdayLabel: string; isToday: boolean }

export const CALENDARIO_LOCALE = "es-MX";
export const CALENDARIO_WEEKDAYS_SHORT = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"] as const;
export const MARCA_COLOR_TOKEN: Record<CalendarioColorMarca, string> = {
  azul: "var(--tint-blue)",
  arena: "var(--tint-sand)",
  verde: "var(--tint-green)",
  lila: "var(--tint-lilac)",
};
export const MARCA_COLOR_BG: Record<CalendarioColorMarca, string> = {
  azul: "bg-(--tint-blue)",
  arena: "bg-(--tint-sand)",
  verde: "bg-(--tint-green)",
  lila: "bg-(--tint-lilac)",
};

export const CANAL_INFO: Record<CalendarioCanal, { abbr: string; label: string }> = {
  instagram: { abbr: "IG", label: "Instagram" },
  facebook: { abbr: "FB", label: "Facebook" },
  tiktok: { abbr: "TT", label: "TikTok" },
  linkedin: { abbr: "IN", label: "LinkedIn" },
  x: { abbr: "X", label: "X" },
  youtube: { abbr: "YT", label: "YouTube" },
  blog: { abbr: "Blog", label: "Blog" },
  email: { abbr: "Email", label: "Email" },
  otro: { abbr: "Otro", label: "Otro" },
};

export const ESTADO_PIEZA_LABEL: Record<CalendarioEstadoPieza, string> = {
  idea: "Idea",
  borrador: "Borrador",
  revision: "En revisión",
  aprobacion_cliente: "Aprobación cliente",
  programada: "Programada",
  aprobada: "Aprobada",
  publicada: "Publicada",
  medida: "Medida",
};

export const ESTADO_BADGE_CLASS: Record<CalendarioEstadoPieza, string> = {
  idea: "bg-(--surface-raised) text-(--text-secondary)",
  borrador: "bg-(--surface-raised) text-(--text-secondary)",
  revision: "bg-(--status-warning-bg) text-(--status-warning-text)",
  aprobacion_cliente: "bg-(--status-warning-bg) text-(--status-warning-text)",
  programada: "bg-(--accent-primary-subtle) text-(--accent-primary)",
  aprobada: "bg-(--accent-primary-subtle) text-(--accent-primary)",
  publicada: "bg-(--status-success-bg) text-(--status-success-text)",
  medida: "bg-(--status-success-bg) text-(--status-success-text)",
};

/** Construye la cuadrícula mensual con semana iniciando en lunes (es-MX) sobre @internationalized/date. */
export function buildMonthGrid(anchorIsoDate: string, todayIsoDate: string = anchorIsoDate): CalendarioMonthCell[][] {
  const anchor: CalendarDate = parseDate(anchorIsoDate);
  const todayDate: CalendarDate = parseDate(todayIsoDate);
  const gridStart = startOfWeek(startOfMonth(anchor), CALENDARIO_LOCALE, "mon");
  const gridEnd = endOfWeek(endOfMonth(anchor), CALENDARIO_LOCALE, "mon");
  const weeks: CalendarioMonthCell[][] = [];
  for (let cursor = gridStart; cursor.compare(gridEnd) <= 0; ) {
    const week: CalendarioMonthCell[] = [];
    for (let i = 0; i < 7; i++, cursor = cursor.add({ days: 1 })) {
      if (getDayOfWeek(cursor, CALENDARIO_LOCALE, "mon") === i) {
        week.push({
          date: cursor.toString(),
          dayNumber: cursor.day,
          inCurrentMonth: isSameMonth(cursor, anchor),
          isToday: isSameDay(cursor, todayDate),
        });
      }
    }
    weeks.push(week);
  }
  return weeks;
}

/** Construye los 7 días de la semana (lunes a domingo en es-MX) a partir de una fecha ancla. */
export function buildWeekDays(anchorIsoDate: string, todayIsoDate: string = anchorIsoDate): CalendarioWeekDay[] {
  const anchor = parseDate(anchorIsoDate);
  const todayDate = parseDate(todayIsoDate);
  const weekStart = startOfWeek(anchor, CALENDARIO_LOCALE, "mon");
  return CALENDARIO_WEEKDAYS_SHORT.map((weekdayLabel, index) => {
    const current = weekStart.add({ days: index });
    return { date: current.toString(), dayNumber: current.day, weekdayLabel, isToday: isSameDay(current, todayDate) };
  });
}

export function sortPiezasByHora(items: readonly CalendarioPiezaItem[]): CalendarioPiezaItem[] {
  return [...items].sort((a, b) => {
    const horaA = a.hora?.slice(0, 5) ?? "99:99";
    const horaB = b.hora?.slice(0, 5) ?? "99:99";
    return horaA !== horaB ? horaA.localeCompare(horaB) : a.titulo.localeCompare(b.titulo, CALENDARIO_LOCALE);
  });
}

export function formatCalendarioDateLong(isoDate: string): string {
  const formatted = new Intl.DateTimeFormat(CALENDARIO_LOCALE, {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(`${isoDate}T00:00:00Z`));
  return formatted.charAt(0).toUpperCase() + formatted.slice(1);
}

/** Nombre accesible del botón «+» de un día: el lector de pantalla dice «lunes, 7 de diciembre», no «2026-12-07». */
export function etiquetaCrearPieza(isoDate: string): string {
  return `Crear pieza el ${formatCalendarioDateLong(isoDate).toLowerCase()}`;
}

/** Rango de fechas (inclusivo) que cubre cada vista: el mes completo en su cuadrícula de lunes a domingo, la semana o el mes para la lista. */
export function calendarioRango(vista: CalendarioVista, anchorIsoDate: string): { from: string; to: string } {
  const anchor = parseDate(anchorIsoDate);
  if (vista === "semana") {
    return { from: startOfWeek(anchor, CALENDARIO_LOCALE, "mon").toString(), to: endOfWeek(anchor, CALENDARIO_LOCALE, "mon").toString() };
  }
  if (vista === "lista") return { from: startOfMonth(anchor).toString(), to: endOfMonth(anchor).toString() };
  return {
    from: startOfWeek(startOfMonth(anchor), CALENDARIO_LOCALE, "mon").toString(),
    to: endOfWeek(endOfMonth(anchor), CALENDARIO_LOCALE, "mon").toString(),
  };
}

/** Mueve la fecha ancla un periodo de la vista hacia atrás (-1) o adelante (1): una semana en «semana», un mes en las demás. */
export function moverAnclaCalendario(vista: CalendarioVista, anchorIsoDate: string, paso: -1 | 1): string {
  const anchor = parseDate(anchorIsoDate);
  return (vista === "semana" ? anchor.add({ weeks: paso }) : startOfMonth(anchor).add({ months: paso })).toString();
}

/** Título del periodo visible en es-MX: «Diciembre de 2026» o, en semana, «30 nov – 6 dic 2026». */
export function tituloPeriodoCalendario(vista: CalendarioVista, anchorIsoDate: string): string {
  const fecha = (iso: string, opciones: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(CALENDARIO_LOCALE, { ...opciones, timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));
  if (vista === "semana") {
    const { from, to } = calendarioRango("semana", anchorIsoDate);
    return `${fecha(from, { day: "numeric", month: "short" })} – ${fecha(to, { day: "numeric", month: "short", year: "numeric" })}`.replaceAll(".", "");
  }
  const mes = fecha(anchorIsoDate, { month: "long", year: "numeric" });
  return mes.charAt(0).toUpperCase() + mes.slice(1);
}

/** Ancho desde el que la cuadrícula mensual cabe cómoda (el mismo corte de escritorio que el espacio). */
const CALENDARIO_ANCHO_ESCRITORIO = 1024;

/** Vista por defecto: el mes en escritorio y la lista en pantallas angostas (siete columnas no caben a 390 px). */
export function vistaCalendarioPorDefecto(): CalendarioVista {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return "mes";
  return window.matchMedia(`(min-width: ${CALENDARIO_ANCHO_ESCRITORIO}px)`).matches ? "mes" : "lista";
}

const ORDEN_ESTADOS: readonly CalendarioEstadoPieza[] = [
  "idea",
  "borrador",
  "revision",
  "aprobacion_cliente",
  "programada",
  "aprobada",
  "publicada",
  "medida",
];

/** Una pieza está atrasada cuando su fecha planeada ya pasó y aún no llega a publicada ni medida. */
export function esPiezaAtrasada(pieza: Pick<CalendarioPiezaItem, "fecha" | "estado">, todayDate: string): boolean {
  return Boolean(todayDate) && pieza.fecha < todayDate && pieza.estado !== "publicada" && pieza.estado !== "medida";
}

export interface CalendarioResumenPeriodo {
  total: number;
  atrasadas: number;
  porEstado: { estado: CalendarioEstadoPieza; cantidad: number }[];
}

/** Resume las piezas visibles del periodo por estado y cuántas están atrasadas, respondiendo «¿qué sigue?» de un vistazo. */
export function resumenPeriodoCalendario(piezas: readonly CalendarioPiezaItem[], todayDate: string): CalendarioResumenPeriodo {
  const cuentas = new Map<CalendarioEstadoPieza, number>();
  let atrasadas = 0;
  for (const pieza of piezas) {
    cuentas.set(pieza.estado, (cuentas.get(pieza.estado) ?? 0) + 1);
    if (esPiezaAtrasada(pieza, todayDate)) atrasadas += 1;
  }
  return {
    total: piezas.length,
    atrasadas,
    porEstado: ORDEN_ESTADOS.flatMap((estado) => {
      const cantidad = cuentas.get(estado) ?? 0;
      return cantidad > 0 ? [{ estado, cantidad }] : [];
    }),
  };
}

const normalizarBusqueda = (texto: string) =>
  texto.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

/** Filtra piezas en memoria sin latencia por título, marca, campaña, responsable, canal, estado o brief (sin distinción de tildes). */
export function filtrarPiezasTexto(
  piezas: readonly CalendarioPiezaItem[],
  consulta: string,
  briefs?: ReadonlyMap<string, string>,
): CalendarioPiezaItem[] {
  const aguja = normalizarBusqueda(consulta);
  if (!aguja) return [...piezas];
  return piezas.filter((pieza) => {
    const pajar = normalizarBusqueda(
      [
        pieza.titulo,
        pieza.marcaNombre,
        pieza.campana,
        pieza.responsableNombre,
        CANAL_INFO[pieza.canal].label,
        ESTADO_PIEZA_LABEL[pieza.estado],
        briefs?.get(pieza.id),
      ]
        .filter(Boolean)
        .join(" "),
    );
    return pajar.includes(aguja);
  });
}

/** Suma `days` días de calendario a una fecha ISO `YYYY-MM-DD` (útil para accesos rápidos «Mañana» y «+1 semana»). */
export function sumarDiasIso(isoDate: string, days: number): string {
  return parseDate(isoDate).add({ days }).toString();
}
