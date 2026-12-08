"use client";

import { useState } from "react";
import { PiezaChip } from "./PiezaChip";
import { buildWeekDays, esPiezaAtrasada, etiquetaCrearPieza, sortPiezasByHora, type CalendarioPiezaItem } from "./types";

export interface CalendarioSemanaProps {
  anchorDate: string;
  todayDate?: string | undefined;
  piezas: readonly CalendarioPiezaItem[];
  canEdit?: boolean | undefined;
  selectedPiezaId?: string | null | undefined;
  onSelectPieza?: ((piezaId: string) => void) | undefined;
  onCreateOnDate?: ((isoDate: string) => void) | undefined;
  onDropPieceOnDate?: ((piezaId: string, targetIsoDate: string) => void) | undefined;
  className?: string | undefined;
}

/** Vista semanal de 7 columnas (Lun a Dom) con todas las piezas ordenadas por hora y soporte de arrastrar y soltar. */
export function CalendarioSemana({
  anchorDate,
  todayDate = anchorDate,
  piezas,
  canEdit = true,
  selectedPiezaId,
  onSelectPieza,
  onCreateOnDate,
  onDropPieceOnDate,
  className,
}: CalendarioSemanaProps) {
  const days = buildWeekDays(anchorDate, todayDate);
  const [dragOverDate, setDragOverDate] = useState<string | null>(null);
  const [draggingFromDate, setDraggingFromDate] = useState<string | null>(null);
  const byDate = new Map<string, CalendarioPiezaItem[]>();
  for (const pieza of piezas) {
    byDate.set(pieza.fecha, [...(byDate.get(pieza.fecha) ?? []), pieza]);
  }
  const limpiarArrastre = () => {
    setDragOverDate(null);
    setDraggingFromDate(null);
  };

  return (
    <section aria-label="Calendario semanal" className={`grid grid-cols-1 gap-2 md:grid-cols-7 ${className ?? ""}`} onDragEnd={limpiarArrastre}>
      {days.map((day) => {
        const items = sortPiezasByHora(byDate.get(day.date) ?? []);
        return (
          <div
            key={day.date}
            data-date={day.date}
            {...(day.isToday ? { "data-today": "true" } : {})}
            onDragOver={(e) => {
              if (canEdit && onDropPieceOnDate) {
                e.preventDefault();
                setDragOverDate(draggingFromDate === day.date ? null : day.date);
              }
            }}
            onDragLeave={(e) => {
              // Pasar sobre una ficha del mismo día no es salir del día: sin esto el resaltado parpadea.
              if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
              setDragOverDate((cur) => (cur === day.date ? null : cur));
            }}
            onDrop={(e) => {
              if (!canEdit || !onDropPieceOnDate) return;
              e.preventDefault();
              limpiarArrastre();
              const id = e.dataTransfer?.getData("text/plain");
              if (id) onDropPieceOnDate(id, day.date);
            }}
            className={`flex min-h-48 flex-col gap-2 rounded-(--radius-card) border p-3 transition-colors ${
              dragOverDate === day.date
                ? "border-(--action-primary) bg-(--surface-interactive)"
                : "border-(--border-pane) bg-(--surface-raised)"
            }`}
          >
            <header className="flex items-center justify-between gap-1 border-b border-(--border-subtle) pb-2">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-medium text-(--text-muted)">{day.weekdayLabel}</span>
                <span
                  className={`inline-flex size-6 items-center justify-center rounded-full text-xs font-semibold tabular-nums ${
                    day.isToday ? "bg-(--action-primary) text-(--on-action-primary)" : "text-(--text-primary)"
                  }`}
                >
                  {day.dayNumber}
                </span>
              </div>
              {canEdit && onCreateOnDate && (
                <button
                  type="button"
                  aria-label={etiquetaCrearPieza(day.date)}
                  onClick={() => onCreateOnDate(day.date)}
                  className="inline-flex min-h-6 min-w-6 pointer-coarse:min-h-11 pointer-coarse:min-w-11 cursor-pointer items-center justify-center rounded-md text-xs font-bold text-(--text-secondary) hover:bg-(--surface-interactive) hover:text-(--text-primary) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--focus-ring-color)"
                >
                  +
                </button>
              )}
            </header>
            <div className="flex flex-col gap-1.5">
              {items.length === 0 ? (
                <p className="m-0 py-4 text-center text-xs text-(--text-muted)">Sin entregas</p>
              ) : (
                items.map((pieza) => (
                  <PiezaChip
                    key={pieza.id}
                    pieza={pieza}
                    atrasada={esPiezaAtrasada(pieza, todayDate)}
                    draggable={canEdit && Boolean(onDropPieceOnDate) && pieza.movible !== false}
                    onDragPieceStart={(item) => setDraggingFromDate(item.fecha)}
                    onDragPieceEnd={limpiarArrastre}
                    selected={selectedPiezaId === pieza.id}
                    onSelect={onSelectPieza}
                  />
                ))
              )}
            </div>
          </div>
        );
      })}
    </section>
  );
}
