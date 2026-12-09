"use client";

import { Button, Dropdown, ListBox, Select } from "@heroui/react";
import type { Key } from "react-aria-components";
import { Icon } from "../espacio/icons";
import { IconSquircle, PageHeader, PillButton } from "../primitives";
import { ESTADO_PIEZA_LABEL, type CalendarioEstadoPieza, type CalendarioResumenPeriodo, type CalendarioVista } from "./types";

export type CalendarioFiltroClave = "marca" | "canal" | "estado" | "responsable" | "campana";
export type CalendarioFiltros = Partial<Record<CalendarioFiltroClave, string>>;
export interface CalendarioFiltroOpcion { id: string; nombre: string }

export interface CalendarioExportFormatos {
  json: string;
  md: string;
  ics: string;
}

export interface CalendarioExportUrls {
  /** Exporta las piezas del periodo visible (y filtros activos, si los hay). */
  vista: CalendarioExportFormatos;
  /** Exporta todo el calendario del espacio, sin recorte por periodo ni filtros. */
  todo: CalendarioExportFormatos;
  /** Indica si la vista actual tiene algún filtro aplicado para etiquetar la sección con claridad. */
  filtrado: boolean;
}

export interface CalendarioBarraProps {
  titulo: string;
  vista: CalendarioVista;
  filtros: CalendarioFiltros;
  opciones: Record<CalendarioFiltroClave, readonly CalendarioFiltroOpcion[]>;
  /** Hay datos en camino: el indicador aparece tras la espera mínima (movimiento.md, regla 4). */
  cargando?: boolean | undefined;
  /** Enlaces autenticados a `/api/contenido` (JSON, Markdown e .ics); sin ellos no se ofrece exportar. */
  exportar?: CalendarioExportUrls | undefined;
  /** Enlace a la pantalla de Clientes/Marcas del espacio (`/clientes`). */
  marcasHref?: string | undefined;
  /** Búsqueda instantánea sobre el periodo cargado (título, marca, campaña, brief o responsable). */
  busqueda?: string | undefined;
  onBusqueda?: ((valor: string) => void) | undefined;
  /** Resumen accionable del periodo: total, piezas atrasadas y conteos por estado. */
  resumen?: CalendarioResumenPeriodo | undefined;
  soloAtrasadas?: boolean | undefined;
  onToggleAtrasadas?: (() => void) | undefined;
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
const EXPORT_MENU = "hubly-pop-surface hubly-popover-scroll min-w-56 rounded-xl p-1.5 text-(--text-primary)";
const EXPORT_ITEM = "flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm outline-none data-[focused]:bg-(--hover-acento)";

/** Traduce la acción del menú de exportación a su URL autenticada en `/api/contenido`. */
export function exportUrlForAction(exportar: CalendarioExportUrls, key: Key): string | null {
  if (typeof key !== "string") return null;
  const [alcance, formato] = key.split(":");
  if ((alcance !== "vista" && alcance !== "todo") || (formato !== "json" && formato !== "md" && formato !== "ics")) return null;
  return exportar[alcance][formato];
}

/** Asegura que un filtro activo en la URL siempre tenga opción visible en el selector aunque el periodo actual no tenga coincidencias. */
export function opcionesFiltroConActivo(
  clave: CalendarioFiltroClave,
  lista: readonly CalendarioFiltroOpcion[],
  activo: string | undefined,
): CalendarioFiltroOpcion[] {
  if (!activo || lista.some((opcion) => opcion.id === activo)) return [...lista];
  return [...lista, { id: activo, nombre: clave === "campana" ? activo : "Filtro activo" }];
}

function descargarUrl(url: string) {
  if (typeof document === "undefined") return;
  const a = document.createElement("a");
  a.href = url;
  a.download = "";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** Flecha de navegación de trazo simple (currentColor): se lee igual en claro, oscuro y a cualquier ancho. */
function Flecha({ atras = false }: { atras?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="size-5">
      <path d={atras ? "M15 6l-6 6 6 6" : "M9 6l6 6-6 6"} />
    </svg>
  );
}

/** Barra del calendario editorial: periodo visible, navegación, vista, exportación y filtros (que la pantalla guarda en la URL). */
export function CalendarioBarra({
  titulo, vista, filtros, opciones, cargando = false, exportar, marcasHref, busqueda = "", onBusqueda, resumen, soloAtrasadas = false, onToggleAtrasadas,
  onVista, onAnterior, onSiguiente, onHoy, onFiltro, onLimpiarFiltros, onNuevaPieza,
}: CalendarioBarraProps) {
  const hayFiltros = FILTROS.some(({ clave }) => Boolean(filtros[clave])) || Boolean(busqueda.trim()) || soloAtrasadas;
  return (
    <div className="flex flex-col gap-3.5">
      <PageHeader
        title={titulo}
        titleLive="polite"
        status={cargando ? <span role="status" className="text-xs text-(--text-muted)">Actualizando…</span> : undefined}
        actions={(
          <>
            <div className="flex items-center gap-1 rounded-(--radius-pill) bg-(--surface-subtle) p-1">
              <IconSquircle tone="ghost" size="sm" label="Periodo anterior" onClick={onAnterior} className="rounded-(--radius-pill)">
                <Flecha atras />
              </IconSquircle>
              <PillButton tone="ghost" size="sm" onClick={onHoy} className="px-3 text-(--text-primary)">Hoy</PillButton>
              <IconSquircle tone="ghost" size="sm" label="Periodo siguiente" onClick={onSiguiente} className="rounded-(--radius-pill)">
                <Flecha />
              </IconSquircle>
            </div>

            <div role="group" aria-label="Vista del calendario" className="flex items-center gap-0.5 rounded-(--radius-pill) bg-(--surface-subtle) p-1">
              {VISTAS.map(({ id, nombre }) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={vista === id}
                  onClick={() => onVista(id)}
                  className={`hubly-pressable min-h-9 cursor-pointer rounded-(--radius-pill) border-0 px-3.5 text-xs font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--focus-ring-color) ${
                    vista === id
                      ? "bg-(--surface-raised) font-semibold text-(--text-primary) shadow-(--shadow-soft)"
                      : "bg-transparent text-(--text-secondary) hover:text-(--text-primary)"
                  }`}
                >
                  {nombre}
                </button>
              ))}
            </div>

            {exportar && (
              <Dropdown>
                <Dropdown.Trigger
                  aria-label="Exportar calendario"
                  data-tone="subtle"
                  className="hubly-pill-control min-h-11 px-4 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--focus-ring-color)"
                >
                  <Icon name="descargar" className="size-4" />
                  <span>Exportar</span>
                </Dropdown.Trigger>
                <Dropdown.Popover placement="bottom end" className={EXPORT_MENU}>
                  <Dropdown.Menu aria-label="Exportar calendario" className="hubly-sin-anillo" onAction={(key) => { const url = exportUrlForAction(exportar, key); if (url) descargarUrl(url); }}>
                    <Dropdown.Section aria-label={exportar.filtrado ? "Periodo y filtros actuales" : "Periodo visible"} className="border-b border-(--glass-line) pb-1.5">
                      <Dropdown.Item id="vista:ics" textValue="Exportar periodo en calendario .ics" className={EXPORT_ITEM}>
                        <span className="grow">Calendario (.ics)</span>
                        <span className="text-xs text-(--text-muted)">{exportar.filtrado ? "Filtrado" : "Periodo"}</span>
                      </Dropdown.Item>
                      <Dropdown.Item id="vista:md" textValue="Exportar periodo en Markdown" className={EXPORT_ITEM}>
                        <span className="grow">Markdown (.md)</span>
                        <span className="text-xs text-(--text-muted)">{exportar.filtrado ? "Filtrado" : "Periodo"}</span>
                      </Dropdown.Item>
                      <Dropdown.Item id="vista:json" textValue="Exportar periodo en JSON" className={EXPORT_ITEM}>
                        <span className="grow">JSON (.json)</span>
                        <span className="text-xs text-(--text-muted)">{exportar.filtrado ? "Filtrado" : "Periodo"}</span>
                      </Dropdown.Item>
                    </Dropdown.Section>
                    <Dropdown.Section aria-label="Todo el calendario" className="pt-1.5">
                      <Dropdown.Item id="todo:ics" textValue="Exportar todo el calendario en .ics" className={EXPORT_ITEM}>
                        <span className="grow">Todo el calendario (.ics)</span>
                      </Dropdown.Item>
                      <Dropdown.Item id="todo:md" textValue="Exportar todo el calendario en Markdown" className={EXPORT_ITEM}>
                        <span className="grow">Todo el calendario (.md)</span>
                      </Dropdown.Item>
                      <Dropdown.Item id="todo:json" textValue="Exportar todo el calendario en JSON" className={EXPORT_ITEM}>
                        <span className="grow">Todo el calendario (.json)</span>
                      </Dropdown.Item>
                    </Dropdown.Section>
                  </Dropdown.Menu>
                </Dropdown.Popover>
              </Dropdown>
            )}

            {onNuevaPieza && (
              <PillButton tone="primary" onClick={onNuevaPieza}>
                <Icon name="mas" className="size-4" />
                <span>Nueva pieza</span>
              </PillButton>
            )}
          </>
        )}
      />
      <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-end" role="group" aria-label="Filtros del calendario">
        {onBusqueda && (
          <div className="relative col-span-2 flex min-h-11 items-center rounded-(--radius-pill) bg-(--surface-subtle) px-3.5 sm:col-span-1 sm:w-64">
            <Icon name="buscar" className="size-4 shrink-0 text-(--text-muted)" />
            <input
              type="search"
              value={busqueda}
              onChange={(event) => onBusqueda(event.target.value)}
              aria-label="Buscar piezas en este periodo"
              placeholder="Buscar pieza o campaña…"
              className="hubly-editor min-h-10 min-w-0 grow border-0 bg-transparent px-2 text-sm text-(--text-primary) placeholder:text-(--text-muted)"
            />
            {busqueda && (
              <button
                type="button"
                aria-label="Limpiar búsqueda"
                onClick={() => onBusqueda("")}
                className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-(--text-secondary) hover:bg-(--surface-interactive) hover:text-(--text-primary) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--focus-ring-color)"
              >
                <Icon name="cerrar" className="size-3.5" />
              </button>
            )}
          </div>
        )}
        {FILTROS.filter(({ clave }) => opciones[clave].length > 0 || filtros[clave]).map(({ clave, etiqueta, todas }) => {
          const items = opcionesFiltroConActivo(clave, opciones[clave], filtros[clave]);
          return (
            <Select key={clave} aria-label={etiqueta} selectedKey={filtros[clave] ?? TODAS} className="w-full min-w-0 sm:w-44"
              onSelectionChange={(key) => onFiltro(clave, key === null || key === TODAS ? null : String(key))}>
              <Select.Trigger className="min-h-11 w-full rounded-(--radius-pill)"><Select.Value className="truncate" /><Select.Indicator /></Select.Trigger>
              <Select.Popover className="hubly-pop-surface hubly-popover-scroll rounded-(--radius-card) p-1 text-(--text-primary)">
                <ListBox>
                  {[{ id: TODAS, nombre: todas }, ...items].map((opcion) => (
                    <ListBox.Item key={opcion.id} id={opcion.id} textValue={opcion.nombre}>{opcion.nombre}<ListBox.ItemIndicator /></ListBox.Item>
                  ))}
                </ListBox>
              </Select.Popover>
            </Select>
          );
        })}
        {hayFiltros && <Button variant="ghost" size="sm" className="col-span-2 min-h-11 rounded-(--radius-pill) sm:col-span-1" onPress={onLimpiarFiltros}>Quitar filtros</Button>}
        {marcasHref && (
          <a href={marcasHref} className="hubly-pill-control col-span-2 min-h-11 px-3.5 text-xs no-underline sm:col-span-1 sm:ml-auto" data-tone="subtle">
            {opciones.marca.length === 0 ? "Crear marca" : "Gestionar marcas"}
          </a>
        )}
      </div>
      {resumen && (resumen.total > 0 || soloAtrasadas) && (
        <div role="group" aria-label="Resumen del periodo" className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="font-medium text-(--text-muted) tabular-nums">
            {resumen.total === 1 ? "1 pieza" : `${resumen.total} piezas`}
          </span>
          {(resumen.atrasadas > 0 || soloAtrasadas) && onToggleAtrasadas && (
            <button
              type="button"
              aria-pressed={soloAtrasadas}
              onClick={onToggleAtrasadas}
              className={`hubly-pressable hubly-zona-tactil relative inline-flex cursor-pointer items-center rounded-(--radius-pill) border-0 px-2.5 py-1 text-xs font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--focus-ring-color) ${
                soloAtrasadas
                  ? "bg-(--status-danger-text) text-(--surface-raised)"
                  : "bg-(--status-danger-bg) text-(--status-danger-text)"
              }`}
            >
              {resumen.atrasadas === 1 ? "1 atrasada" : `${resumen.atrasadas} atrasadas`}
            </button>
          )}
          {resumen.porEstado.map(({ estado, cantidad }) => {
            const activo = filtros.estado === estado;
            return (
              <button
                key={estado}
                type="button"
                aria-pressed={activo}
                onClick={() => onFiltro("estado", activo ? null : estado as CalendarioEstadoPieza)}
                className={`hubly-pressable hubly-zona-tactil relative inline-flex cursor-pointer items-center rounded-(--radius-pill) border-0 px-2.5 py-1 text-xs font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--focus-ring-color) ${
                  activo
                    ? "bg-(--action-primary) text-(--on-action-primary)"
                    : "bg-(--surface-subtle) text-(--text-secondary) hover:bg-(--surface-interactive) hover:text-(--text-primary)"
                }`}
              >
                {cantidad} {ESTADO_PIEZA_LABEL[estado].toLowerCase()}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
