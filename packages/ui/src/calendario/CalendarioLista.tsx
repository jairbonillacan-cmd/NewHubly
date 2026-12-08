"use client";

import { Hubi } from "../components/brand/Hubi";
import { EmptyWell, MatteCard, MetaChip, PillButton } from "../primitives";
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
      <section aria-label="Agenda editorial" className={className}>
        <EmptyWell
          role="status"
          visual={<Hubi pose={onClearFilters ? "buscar" : "contenido"} tamano={96} decorativo />}
          title={emptyTitle}
          description={emptyMessage}
          action={(onClearFilters || (canEdit && onCreatePieza)) ? (
            <>
              {onClearFilters && (
                <PillButton tone="subtle" size="sm" onClick={onClearFilters}>
                  Quitar filtros
                </PillButton>
              )}
              {canEdit && onCreatePieza && (
                <PillButton tone="primary" size="sm" onClick={() => onCreatePieza(todayDate)}>
                  Nueva pieza
                </PillButton>
              )}
            </>
          ) : undefined}
        />
      </section>
    );
  }

  const dates = Array.from(new Set(piezas.map((p) => p.fecha))).sort();
  return (
    <section aria-label="Agenda editorial" className={`flex flex-col gap-3 ${className ?? ""}`}>
      {dates.map((fecha, idx) => {
        const dayItems = sortPiezasByHora(piezas.filter((p) => p.fecha === fecha));
        return (
          <MatteCard
            key={fecha}
            as="article"
            variant="raised"
            staggerIndex={idx}
            data-date-group={fecha}
            className="flex flex-col gap-2.5 p-4"
          >
            <header className="flex items-center justify-between gap-2 pb-1">
              <div className="flex min-w-0 items-center gap-2">
                <h3 className="m-0 truncate text-sm font-medium text-(--text-primary)">{formatCalendarioDateLong(fecha)}</h3>
                {fecha === todayDate && <MetaChip tone="solid">Hoy</MetaChip>}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <span className="text-xs font-medium text-(--text-muted) tabular-nums">
                  {dayItems.length === 1 ? "1 pieza" : `${dayItems.length} piezas`}
                </span>
                {canEdit && onCreatePieza && (
                  <button
                    type="button"
                    aria-label={etiquetaCrearPieza(fecha)}
                    onClick={() => onCreatePieza(fecha)}
                    className="hubly-squircle-btn inline-flex min-h-8 min-w-8 pointer-coarse:min-h-11 pointer-coarse:min-w-11 text-xs font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--focus-ring-color)"
                    data-tone="subtle"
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
          </MatteCard>
        );
      })}
    </section>
  );
}
