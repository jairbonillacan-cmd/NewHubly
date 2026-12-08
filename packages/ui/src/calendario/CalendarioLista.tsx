"use client";

import { Hubi } from "../components/brand/Hubi";
import { Button } from "../heroui-primitives";
import { PiezaChip } from "./PiezaChip";
import { esPiezaAtrasada, etiquetaCrearPieza, formatCalendarioDateLong, sortPiezasByHora, type CalendarioPiezaItem } from "./types";

export interface CalendarioListaProps {
  piezas: readonly CalendarioPiezaItem[];
  todayDate?: string | undefined;
  canEdit?: boolean | undefined;
  selectedPiezaId?: string | null | undefined;
  onSelectPieza?: ((piezaId: string) => void) | undefined;
  onCreatePieza?: ((isoDate?: string) => void) | undefined;
  /** Cuando el vacío se debe a filtros activos, ofrece quitarlos directamente desde el estado vacío. */
  onClearFilters?: (() => void) | undefined;
  emptyTitle?: string | undefined;
  emptyMessage?: string | undefined;
  className?: string | undefined;
}

/** Vista de agenda/lista agrupada por fecha (vista por defecto en móvil) con estado vacío accionable. */
export function CalendarioLista({
  piezas,
  todayDate,
  canEdit = true,
  selectedPiezaId,
  onSelectPieza,
  onCreatePieza,
  onClearFilters,
  emptyTitle = "Sin piezas en este periodo",
  emptyMessage = "Aún no hay entregas programadas para estas fechas.",
  className,
}: CalendarioListaProps) {
  if (piezas.length === 0) {
    return (
      <section
        aria-label="Agenda editorial"
        role="status"
        className={`flex flex-col items-center justify-center gap-3 rounded-2xl border border-(--border-subtle) bg-(--surface-raised) p-8 text-center ${className ?? ""}`}
      >
        <Hubi pose={onClearFilters ? "buscar" : "contenido"} tamano={96} decorativo />
        <h3 className="m-0 text-base font-bold text-(--text-primary)">{emptyTitle}</h3>
        <p className="m-0 max-w-md text-sm text-(--text-secondary)">{emptyMessage}</p>
        <div className="flex flex-wrap items-center justify-center gap-2">
          {onClearFilters && (
            <Button variant="outline" size="sm" className="min-h-11" onPress={onClearFilters}>
              Quitar filtros
            </Button>
          )}
          {canEdit && onCreatePieza && (
            <Button variant="primary" size="sm" className="min-h-11" onPress={() => onCreatePieza(todayDate)}>
              Nueva pieza
            </Button>
          )}
        </div>
      </section>
    );
  }

  const dates = Array.from(new Set(piezas.map((p) => p.fecha))).sort();
  return (
    <section aria-label="Agenda editorial" className={`flex flex-col gap-3 ${className ?? ""}`}>
      {dates.map((fecha) => {
        const dayItems = sortPiezasByHora(piezas.filter((p) => p.fecha === fecha));
        return (
          <article
            key={fecha}
            data-date-group={fecha}
            className="flex flex-col gap-2 rounded-xl border border-(--border-subtle) bg-(--surface-raised) p-3"
          >
            <header className="flex items-center justify-between gap-2 border-b border-(--border-subtle) pb-2">
              <div className="flex min-w-0 items-center gap-2">
                <h3 className="m-0 truncate text-sm font-bold text-(--text-primary)">{formatCalendarioDateLong(fecha)}</h3>
                {fecha === todayDate && (
                  <span className="shrink-0 rounded-md bg-(--accent-primary-subtle) px-2 py-0.5 text-xs font-semibold text-(--accent-primary)">
                    Hoy
                  </span>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <span className="text-xs font-medium text-(--text-secondary)">
                  {dayItems.length === 1 ? "1 pieza" : `${dayItems.length} piezas`}
                </span>
                {canEdit && onCreatePieza && (
                  <button
                    type="button"
                    aria-label={etiquetaCrearPieza(fecha)}
                    onClick={() => onCreatePieza(fecha)}
                    className="inline-flex min-h-8 min-w-8 pointer-coarse:min-h-11 pointer-coarse:min-w-11 cursor-pointer items-center justify-center rounded-md text-xs font-bold text-(--text-secondary) hover:bg-(--surface-interactive) hover:text-(--text-primary) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--focus-ring-color)"
                  >
                    +
                  </button>
                )}
              </div>
            </header>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {dayItems.map((pieza) => (
                <PiezaChip
                  key={pieza.id}
                  pieza={pieza}
                  atrasada={todayDate ? esPiezaAtrasada(pieza, todayDate) : false}
                  selected={selectedPiezaId === pieza.id}
                  onSelect={onSelectPieza}
                />
              ))}
            </div>
          </article>
        );
      })}
    </section>
  );
}
