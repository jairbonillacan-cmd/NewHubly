// Herramientas del carril (#105, ADR 0009). Hoy es el centro; las demás llegan una a una y, mientras tanto, solo
// muestran su página «Próximamente»: nada de datos inventados.

export type HerramientaId = "hoy" | "calendario" | "contenido" | "clientes" | "anuncios" | "reportes";

export interface Herramienta {
  id: HerramientaId;
  nombre: string;
  /** Qué hará cuando llegue; se muestra en su página «Próximamente». */
  descripcion: string;
  disponible: boolean;
}

export const HERRAMIENTAS: readonly Herramienta[] = [
  { id: "hoy", nombre: "Hub", descripcion: "Tu centro: pendientes, notas y todo tu trabajo en un solo lugar.", disponible: true },
  { id: "calendario", nombre: "Calendario", descripcion: "Las piezas de cada cliente por día, semana o mes, para mover lo que cambie sin rehacer la hoja de cálculo.", disponible: false },
  { id: "contenido", nombre: "Contenido", descripcion: "Cada pieza con su copy, sus medios, su estado y quién la tiene, de la idea a la aprobación.", disponible: false },
  { id: "clientes", nombre: "Clientes", descripcion: "Cada marca con su estrategia, su voz y sus audiencias, en un solo lugar.", disponible: false },
  { id: "anuncios", nombre: "Anuncios", descripcion: "Las campañas pagadas de cada cliente junto a su contenido.", disponible: false },
  { id: "reportes", nombre: "Reportes", descripcion: "El reporte del mes de cada cliente, con datos reales de cada red y listo para compartir.", disponible: false },
];

/**
 * Las herramientas con su disponibilidad real en el espacio activo: una herramienta en piloto (p. ej. el calendario
 * editorial, ADR 0011) solo está disponible donde el servidor la habilitó; fuera de ahí sigue en «Próximamente».
 */
export const herramientasDisponibles = (habilitadas: ReadonlySet<HerramientaId> = new Set()): readonly Herramienta[] =>
  HERRAMIENTAS.map((herramienta) => (herramienta.disponible || habilitadas.has(herramienta.id) ? { ...herramienta, disponible: true } : herramienta));

export const isHerramientaId = (value: string | null | undefined): value is HerramientaId =>
  HERRAMIENTAS.some((herramienta) => herramienta.id === value);

export const herramientaPorId = (id: HerramientaId): Herramienta => HERRAMIENTAS.find((herramienta) => herramienta.id === id) ?? HERRAMIENTAS[0]!;

/** Cada herramienta tiene una URL limpia propia (#212): /hub, /calendario, /contenido… El Hub guarda el id «hoy». */
export const herramientaHref = (id: HerramientaId): string => (id === "hoy" ? "/hub" : `/${id}`);

/** La herramienta de una ruta («/calendario» → calendario); cualquier otra ruta es el Hub. */
export const herramientaDeRuta = (pathname: string): HerramientaId => {
  const id = pathname.split("/").filter(Boolean)[0];
  return isHerramientaId(id) ? id : "hoy";
};

/** Vistas que viven dentro del Hub: el tablero (/hub) y las notas (/hub/notas). */
export type HubVista = "tablero" | "notas";

export const hubVistaHref = (vista: HubVista): string => (vista === "notas" ? "/hub/notas" : "/hub");

/** «/hub/notas» (o «/hub/notas/…») abre las notas; cualquier otra ruta del Hub es el tablero. */
export const hubVistaDeRuta = (pathname: string): HubVista => {
  const [primero, segundo] = pathname.split("/").filter(Boolean);
  return primero === "hub" && segundo === "notas" ? "notas" : "tablero";
};

const HERRAMIENTA_PATHS: Record<HerramientaId, string> = {
  hoy: "M12 4v2M5.64 6.64l1.41 1.41M18.36 6.64l-1.41 1.41M7 15a5 5 0 0 1 10 0M3 15h18M7 19h10",
  calendario: "M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM4 10h16M8 2v4M16 2v4",
  contenido: "M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM8 8h8M8 12h8M8 16h5",
  clientes: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  anuncios: "M3 11v2a1 1 0 0 0 1 1h2l3.5 5h2l-1.8-5H13l6 3V5l-6 3H4a1 1 0 0 0-1 1z",
  reportes: "M4 20h16M7 16v-4M12 16V8M17 16v-7",
};

/** Icono minimalista de trazo limpio (`currentColor`) para cada herramienta del riel y el dock móvil. */
export function HerramientaIcono({ id, activo = false, className = "size-6" }: { id: HerramientaId; activo?: boolean; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={activo ? 2.1 : 1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d={HERRAMIENTA_PATHS[id]} />
    </svg>
  );
}
