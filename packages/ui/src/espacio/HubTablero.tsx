"use client";

import { Button } from "@heroui/react";
import type { ReactNode } from "react";
import { Icon, type IconName } from "./icons";
import { longDateLabel, type EspacioNote, type HoyFilter } from "./types";
import { WidgetCuerpo, type WidgetDatos } from "./widgets";

// Tablero del Hub: la primera pantalla del espacio. Reúne en una sola vista lo que pide atención hoy (pendientes,
// piezas, notas y avance de la semana); cada tarjeta abre su herramienta o su vista completa.

/** Notas que se asoman en la tarjeta del tablero: primero las fijadas y luego las más recientes. */
export const NOTAS_EN_TABLERO = 4;

export interface HubConteos {
  hoy: number;
  vencidos: number;
  /** Piezas planeadas esta semana; `null` si el calendario no está activo o no hay dato. */
  piezasSemana: number | null;
  notas: number;
  /** Hay más notas en el servidor que las cargadas: el número se muestra como «N+». */
  hayMasNotas?: boolean | undefined;
}

export interface HubTableroProps {
  nombre: string | null;
  todayDate: string;
  conteos: HubConteos;
  filtro: HoyFilter;
  onFiltro: (filtro: HoyFilter) => void;
  onAbrirCalendario?: (() => void) | undefined;
  onAbrirNotas: () => void;
  onAbrirNota: (id: string) => void;
  onNuevaNota: () => void;
  notas: readonly EspacioNote[];
  widgetDatos: WidgetDatos;
  /** El panel de pendientes (HoyPanel) ya armado por el espacio. */
  pendientes: ReactNode;
  workspaceBadge?: string | undefined;
}

/** Notas visibles en la tarjeta: fijadas primero, sin archivadas, hasta `NOTAS_EN_TABLERO`. */
export function notasDelTablero(notas: readonly EspacioNote[]): EspacioNote[] {
  const vivas = notas.filter((nota) => !nota.isArchived);
  return [...vivas.filter((nota) => nota.isPinned), ...vivas.filter((nota) => !nota.isPinned)].slice(0, NOTAS_EN_TABLERO);
}

const plural = (n: number, uno: string, varios: string) => (n === 1 ? uno : varios);

function Tarjeta({ id, titulo, icon, accion, children, className, retraso }: {
  id: string; titulo: string; icon: IconName; accion?: ReactNode; children: ReactNode; className?: string; retraso: 0 | 1 | 2 | 3 | 4;
}) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-titulo`}
      data-delay={retraso || undefined}
      className={`hubly-card-squircle hubly-ui-enter flex min-w-0 flex-col border border-(--border-pane) ${className ?? ""}`}
    >
      <header className="flex min-h-12 items-center gap-2 py-2 pr-2 pl-4">
        <Icon name={icon} className="size-4 shrink-0 text-(--text-muted)" />
        <h2 id={`${id}-titulo`} className="m-0 grow truncate text-sm font-medium text-(--text-primary)">{titulo}</h2>
        {accion}
      </header>
      <div className="min-h-0 grow">{children}</div>
    </section>
  );
}

function Indicador({ etiqueta, valor, detalle, icon, tono = "neutro", activo = false, onPress, stagger }: {
  etiqueta: string; valor: string; detalle: string; icon: IconName; tono?: "neutro" | "alerta"; activo?: boolean; onPress?: (() => void) | undefined; stagger: number;
}) {
  const contenido = (
    <>
      <span className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-(--text-muted)">{etiqueta}</span>
        <Icon name={icon} className={`size-4 ${tono === "alerta" ? "text-(--status-danger-text)" : "text-(--text-muted)"}`} />
      </span>
      <span className={`text-2xl font-semibold tracking-(--tracking-tight) tabular-nums ${tono === "alerta" ? "text-(--status-danger-text)" : "text-(--text-primary)"}`}>{valor}</span>
      <span className="truncate text-xs text-(--text-secondary)">{detalle}</span>
    </>
  );
  const clase = `hubly-card-raised flex min-h-24 w-full min-w-0 flex-col gap-1 px-4 py-3 text-left ${activo ? "border-(--action-primary)" : ""}`;
  return (
    <li data-stagger={stagger > 0 ? String(Math.min(stagger, 5)) : undefined} className="hubly-card-enter min-w-0">
      {onPress ? (
        <button
          type="button"
          aria-pressed={activo}
          onClick={onPress}
          className={`${clase} hubly-pressable cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--focus-ring-color)`}
        >
          {contenido}
        </button>
      ) : (
        <div className={clase}>{contenido}</div>
      )}
    </li>
  );
}

/** Tablero del Hub (/hub): saludo, indicadores del día, pendientes y tarjetas de notas, semana y enfoque. */
export function HubTablero({
  nombre, todayDate, conteos, filtro, onFiltro, onAbrirCalendario, onAbrirNotas, onAbrirNota, onNuevaNota, notas, widgetDatos, pendientes, workspaceBadge,
}: HubTableroProps) {
  const visibles = notasDelTablero(notas);
  const primerNombre = nombre?.trim().split(/\s+/)[0];
  const alternar = (siguiente: Exclude<HoyFilter, null>) => onFiltro(filtro === siguiente ? null : siguiente);

  return (
    <div data-hub-vista="tablero" className="flex min-h-0 grow flex-col gap-5 p-4 lg:h-full lg:overflow-y-auto lg:p-6 lg:pl-2">
      <header className="hubly-ui-enter flex flex-wrap items-end gap-3">
        <div className="flex min-w-0 grow flex-col gap-1">
          <p className="m-0 text-xs font-medium text-(--text-muted) first-letter:uppercase">
            {longDateLabel(todayDate)}
            {workspaceBadge ? ` · ${workspaceBadge}` : ""}
          </p>
          <h1 className="m-0 truncate text-2xl font-semibold tracking-(--tracking-tight) text-(--text-primary)">
            {primerNombre ? `Hola, ${primerNombre}` : "Tu Hub"}
          </h1>
        </div>
        <Button size="sm" variant="tertiary" className="hubly-pressable h-9 rounded-(--radius-pill) px-3.5" onPress={onNuevaNota}>
          <Icon name="nota" className="size-4" />
          Nueva nota
        </Button>
      </header>

      <ul aria-label="Resumen del día" className="m-0 grid list-none grid-cols-2 gap-3 p-0 lg:grid-cols-4">
        <Indicador
          etiqueta="Para hoy" icon="hoy" stagger={0}
          valor={String(conteos.hoy)}
          detalle={conteos.hoy === 0 ? "Nada pendiente hoy" : plural(conteos.hoy, "pendiente por hacer", "pendientes por hacer")}
          activo={filtro === "hoy"} onPress={() => alternar("hoy")}
        />
        <Indicador
          etiqueta="Vencidos" icon="reloj" stagger={1} tono={conteos.vencidos > 0 ? "alerta" : "neutro"}
          valor={String(conteos.vencidos)}
          detalle={conteos.vencidos === 0 ? "Vas al día" : plural(conteos.vencidos, "se pasó de fecha", "se pasaron de fecha")}
          activo={filtro === "vencidos"} onPress={() => alternar("vencidos")}
        />
        <Indicador
          etiqueta="Piezas" icon="paneles" stagger={2}
          valor={conteos.piezasSemana === null ? "—" : String(conteos.piezasSemana)}
          detalle={conteos.piezasSemana === null ? "Calendario sin activar" : conteos.piezasSemana === 0 ? "Sin piezas esta semana" : plural(conteos.piezasSemana, "pieza esta semana", "piezas esta semana")}
          onPress={onAbrirCalendario}
        />
        <Indicador
          etiqueta="Notas" icon="nota" stagger={3}
          valor={`${conteos.notas}${conteos.hayMasNotas ? "+" : ""}`}
          detalle={conteos.notas === 0 ? "Escribe la primera" : plural(conteos.notas, "nota guardada", "notas guardadas")}
          onPress={onAbrirNotas}
        />
      </ul>

      <div className="grid min-h-0 gap-5 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] lg:items-start">
        <div data-delay="1" className="hubly-card-squircle hubly-ui-enter flex min-w-0 flex-col border border-(--border-pane) px-4 pt-2 pb-4 lg:min-h-112">
          {pendientes}
        </div>

        <div className="flex min-w-0 flex-col gap-5">
          <Tarjeta
            id="tarjeta-notas" titulo="Notas" icon="nota" retraso={2}
            accion={<Button size="sm" variant="ghost" className="h-8 rounded-(--radius-pill) px-3 text-xs text-(--text-secondary)" onPress={onAbrirNotas}>Ver todas</Button>}
          >
            {visibles.length === 0 ? (
              <div className="flex flex-col items-start gap-3 px-4 pb-4">
                <p className="m-0 text-sm text-(--text-secondary)">Guarda ideas, acuerdos y briefs. Fija las importantes para verlas aquí.</p>
                <Button size="sm" variant="primary" className="h-9 rounded-(--radius-pill) px-3.5" onPress={onNuevaNota}>Escribir una nota</Button>
              </div>
            ) : (
              <ul className="m-0 flex list-none flex-col gap-0.5 px-2 pb-2">
                {visibles.map((nota) => (
                  <li key={nota.id}>
                    <button
                      type="button"
                      onClick={() => onAbrirNota(nota.id)}
                      className="hubly-pressable flex min-h-11 w-full min-w-0 cursor-pointer items-start gap-2.5 rounded-(--radius-control) px-2.5 py-2 text-left hover:bg-(--surface-subtle) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--focus-ring-color)"
                    >
                      <Icon name={nota.isPinned ? "pin" : "nota"} className={`mt-0.5 size-4 shrink-0 ${nota.isPinned ? "text-(--action-primary)" : "text-(--text-muted)"}`} />
                      <span className="flex min-w-0 grow flex-col">
                        <span className="truncate text-sm font-medium text-(--text-primary)">
                          {nota.title || "Nota sin título"}
                          {nota.isPinned && <span className="sr-only"> (fijada)</span>}
                        </span>
                        {nota.content && <span className="line-clamp-1 text-xs text-(--text-muted)">{nota.content}</span>}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Tarjeta>

          <Tarjeta id="tarjeta-semana" titulo="Tu semana" icon="hoy" retraso={3}>
            <WidgetCuerpo id="semana" {...widgetDatos} />
          </Tarjeta>

          <Tarjeta id="tarjeta-enfoque" titulo="Enfoque" icon="enfoque" retraso={4}>
            <WidgetCuerpo id="enfoque" {...widgetDatos} />
          </Tarjeta>
        </div>
      </div>
    </div>
  );
}
