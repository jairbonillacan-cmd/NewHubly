"use client";

import { Button, ListBox, Select } from "@heroui/react";
import type { CalendarioVista } from "./types";

export type CalendarioFiltroClave = "marca" | "canal" | "estado" | "responsable" | "campana";
export type CalendarioFiltros = Partial<Record<CalendarioFiltroClave, string>>;
export interface CalendarioFiltroOpcion { id: string; nombre: string }

export interface CalendarioBarraProps {
  titulo: string;
  vista: CalendarioVista;
  filtros: CalendarioFiltros;
  opciones: Record<CalendarioFiltroClave, readonly CalendarioFiltroOpcion[]>;
  /** Hay datos en camino: el indicador aparece tras la espera mínima (movimiento.md, regla 4). */
  cargando?: boolean | undefined;
  onVista: (vista: CalendarioVista) => void;
  onAnterior: () => void;
  onSiguiente: () => void;
  onHoy: () => void;
  onFiltro: (clave: CalendarioFiltroClave, valor: string | null) => void;
  onLimpiarFiltros: () => void;
  /** Sin él (lectores o fuera del piloto) no se ofrece crear. */
  onNuevaPieza?: (() => void) | undefined;
}

const VISTAS: readonly { id: CalendarioVista; nombre: string }[] = [
  { id: "mes", nombre: "Mes" },
  { id: "semana", nombre: "Semana" },
  { id: "lista", nombre: "Lista" },
];

const FILTROS: readonly { clave: CalendarioFiltroClave; etiqueta: string; todas: string }[] = [
  { clave: "marca", etiqueta: "Marca", todas: "Todas las marcas" },
  { clave: "canal", etiqueta: "Canal", todas: "Todos los canales" },
  { clave: "estado", etiqueta: "Estado", todas: "Todos los estados" },
  { clave: "responsable", etiqueta: "Responsable", todas: "Cualquier responsable" },
  { clave: "campana", etiqueta: "Campaña", todas: "Todas las campañas" },
];

const TODAS = "__todas";

/** Flecha de navegación de trazo simple (currentColor): se lee igual en claro, oscuro y a cualquier ancho. */
function Flecha({ atras = false }: { atras?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="size-5">
      <path d={atras ? "M15 6l-6 6 6 6" : "M9 6l6 6-6 6"} />
    </svg>
  );
}

/** Barra del calendario editorial: periodo visible, navegación, vista y filtros (que la pantalla guarda en la URL). */
export function CalendarioBarra({ titulo, vista, filtros, opciones, cargando = false, onVista, onAnterior, onSiguiente, onHoy, onFiltro, onLimpiarFiltros, onNuevaPieza }: CalendarioBarraProps) {
  const hayFiltros = FILTROS.some(({ clave }) => Boolean(filtros[clave]));
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="m-0 mr-auto text-xl font-bold" aria-live="polite">{titulo}</h2>
        {cargando && <span role="status" className="text-xs text-(--text-muted)">Actualizando…</span>}
        <div className="flex items-center gap-1">
          <Button variant="ghost" isIconOnly aria-label="Periodo anterior" className="min-h-11 min-w-11" onPress={onAnterior}>
            <Flecha atras />
          </Button>
          <Button variant="outline" className="min-h-11" onPress={onHoy}>Hoy</Button>
          <Button variant="ghost" isIconOnly aria-label="Periodo siguiente" className="min-h-11 min-w-11" onPress={onSiguiente}>
            <Flecha />
          </Button>
        </div>
        <div role="group" aria-label="Vista del calendario" className="flex rounded-xl bg-(--glass-hover) p-1">
          {VISTAS.map(({ id, nombre }) => (
            <Button key={id} variant={vista === id ? "primary" : "ghost"} size="sm" aria-pressed={vista === id} className="min-h-9" onPress={() => onVista(id)}>
              {nombre}
            </Button>
          ))}
        </div>
        {onNuevaPieza && <Button variant="primary" className="min-h-11" onPress={onNuevaPieza}>Nueva pieza</Button>}
      </div>
      <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-end" role="group" aria-label="Filtros del calendario">
        {FILTROS.filter(({ clave }) => opciones[clave].length > 0 || filtros[clave]).map(({ clave, etiqueta, todas }) => (
          <Select key={clave} aria-label={etiqueta} selectedKey={filtros[clave] ?? TODAS} className="w-full min-w-0 sm:w-44"
            onSelectionChange={(key) => onFiltro(clave, key === null || key === TODAS ? null : String(key))}>
            <Select.Trigger className="min-h-11 w-full"><Select.Value className="truncate" /><Select.Indicator /></Select.Trigger>
            <Select.Popover className="hubly-pop-surface hubly-popover-scroll rounded-xl p-1 text-(--text-primary)">
              <ListBox>
                {[{ id: TODAS, nombre: todas }, ...opciones[clave]].map((opcion) => (
                  <ListBox.Item key={opcion.id} id={opcion.id} textValue={opcion.nombre}>{opcion.nombre}<ListBox.ItemIndicator /></ListBox.Item>
                ))}
              </ListBox>
            </Select.Popover>
          </Select>
        ))}
        {hayFiltros && <Button variant="ghost" size="sm" className="col-span-2 min-h-11 sm:col-span-1" onPress={onLimpiarFiltros}>Quitar filtros</Button>}
      </div>
    </div>
  );
}
