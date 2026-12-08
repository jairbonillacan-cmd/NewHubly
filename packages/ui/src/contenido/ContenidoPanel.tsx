"use client";

import { Button, Chip, Dropdown, Input, Label, ListBox, Select, Switch, TextField } from "@heroui/react";
import { useEffect, useId, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Dialog, Heading, Modal, ModalOverlay, Tab, TabList, TabPanel, Tabs } from "react-aria-components";
import { Hubi } from "../components/brand/Hubi";
import { accionEstado, formatMomentoHistorial, type PiezaHistorialEntrada } from "../calendario/PiezaDetalleDialog";
import { fechaPiezaValida } from "../calendario/PiezaFormDialog";
import {
  CANAL_INFO,
  ESTADO_BADGE_CLASS,
  ESTADO_PIEZA_LABEL,
  MARCA_COLOR_BG,
  esPiezaAtrasada,
  formatCalendarioDateLong,
  type CalendarioCanal,
  type CalendarioEstadoPieza,
} from "../calendario/types";
import { Icon } from "../espacio/icons";
import { SegmentedPillTabs } from "../espacio/SegmentedPillTabs";
import { BibliotecaMedios } from "./BibliotecaMedios";
import { VistaPreviaPieza } from "./VistaPreviaPieza";
import {
  CONTENIDO_BODY_MAX,
  CONTENIDO_COMMENT_MAX,
  CONTENIDO_COPY_LIMITS,
  CONTENIDO_MAX_MEDIA,
  formatBytes,
  piezaListaParaAprobar,
  splitFileName,
  type ContenidoComentarioItem,
  type ContenidoEdicionPayload,
  type ContenidoExportUrls,
  type ContenidoMarcaOption,
  type ContenidoMedioItem,
  type ContenidoPersonaOption,
  type ContenidoPiezaItem,
  type ContenidoSubidaMedioInput,
  type ContenidoUsoFiltro,
  type ContenidoUsoMedios,
} from "./types";

const TODAS = "__todas";
const SIN = "__sin";
const CANALES = Object.keys(CANAL_INFO) as CalendarioCanal[];
const ESTADOS_V1: readonly CalendarioEstadoPieza[] = ["idea", "borrador", "revision", "aprobacion_cliente", "aprobada", "publicada"];

export type ContenidoPestana = "piezas" | "medios";
export type ContenidoVista = "lista" | "tablero";

const VISTA_STORAGE_KEY = "hubly-contenido-vista";
const VISTA_OPCIONES: readonly { id: ContenidoVista; label: string }[] = [
  { id: "lista", label: "Lista" },
  { id: "tablero", label: "Tablero" },
];

export interface ContenidoPanelProps {
  todayDate: string;
  piezas: readonly ContenidoPiezaItem[] | null;
  marcas: readonly ContenidoMarcaOption[];
  personas: readonly ContenidoPersonaOption[];
  usuarioId: string;
  puedeCrear: boolean;
  puedeSubirMedios: boolean;
  puedeCompartir: boolean;
  cargando?: boolean | undefined;
  error?: string | null | undefined;
  exportar?: ContenidoExportUrls | undefined;
  onReintentar?: (() => void) | undefined;
  onNuevaPieza?: (() => void) | undefined;
  /** Pieza seleccionada actualmente y su detalle cargado. */
  piezaSeleccionadaId: string | null;
  onSeleccionarPieza: (pieceId: string) => void;
  detalleMedios: readonly ContenidoMedioItem[] | null;
  detalleComentarios: readonly ContenidoComentarioItem[] | null;
  detalleHistorial: readonly PiezaHistorialEntrada[] | null;
  siguientesEstados: readonly CalendarioEstadoPieza[];
  conflictoVersion?: boolean | undefined;
  onRecargarPieza: () => void;
  onGuardarPieza: (pieceId: string, payload: ContenidoEdicionPayload) => Promise<string | null>;
  onCambiarEstado: (pieceId: string, estado: CalendarioEstadoPieza) => Promise<string | null>;
  onEliminarPieza: (pieceId: string) => Promise<string | null>;
  onAdjuntarMedio: (pieceId: string, assetId: string) => Promise<string | null>;
  onDesadjuntarMedio: (pieceId: string, assetId: string) => Promise<string | null>;
  onCrearComentario: (pieceId: string, body: string) => Promise<string | null>;
  onEliminarComentario: (pieceId: string, commentId: string) => Promise<string | null>;
  /** Biblioteca de medios. */
  medios: readonly ContenidoMedioItem[] | null;
  usoMedios: ContenidoUsoMedios | null;
  mediosError?: string | null | undefined;
  mediosFiltroMarcaId: string | null;
  mediosFiltroUso: ContenidoUsoFiltro;
  mediosMostrarArchivados: boolean;
  onMediosFiltroMarca: (brandId: string | null) => void;
  onMediosFiltroUso: (uso: ContenidoUsoFiltro) => void;
  onMediosToggleArchivados: (mostrar: boolean) => void;
  onMediosReintentar?: (() => void) | undefined;
  onSubirMedio: (input: ContenidoSubidaMedioInput) => Promise<string | null>;
  onArchivarMedio: (assetId: string, archived: boolean) => Promise<string | null>;
  onVisibilidadMedio?: ((assetId: string, visibility: "private" | "workspace") => Promise<string | null>) | undefined;
  onEliminarMedio: (assetId: string) => Promise<string | null>;
  /** Sección extra del detalle de la pieza activa, tras el cambio de estado (aprobación del cliente). */
  seccionDetalle?: ReactNode | undefined;
  /** Vista inicial de la pestaña Piezas (Lista partida o Tablero Kanban por estado). */
  vistaInicial?: ContenidoVista | undefined;
}

const normalizar = (texto: string) => texto.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

function descargarEnlace(url: string) {
  if (typeof document === "undefined") return;
  const a = document.createElement("a");
  a.href = url;
  a.download = "";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export function ContenidoPanel(props: ContenidoPanelProps) {
  const {
    todayDate, piezas, marcas, personas, usuarioId, puedeCrear, puedeSubirMedios, puedeCompartir,
    cargando = false, error, exportar, onReintentar, onNuevaPieza,
    piezaSeleccionadaId, onSeleccionarPieza, detalleMedios, detalleComentarios, detalleHistorial, siguientesEstados,
    conflictoVersion = false, onRecargarPieza, onGuardarPieza, onCambiarEstado, onEliminarPieza,
    onAdjuntarMedio, onDesadjuntarMedio, onCrearComentario, onEliminarComentario,
    medios, usoMedios, mediosError, mediosFiltroMarcaId, mediosFiltroUso, mediosMostrarArchivados,
    onMediosFiltroMarca, onMediosFiltroUso, onMediosToggleArchivados, onMediosReintentar,
    onSubirMedio, onArchivarMedio, onVisibilidadMedio, onEliminarMedio, seccionDetalle, vistaInicial,
  } = props;

  const [pestana, setPestana] = useState<ContenidoPestana>("piezas");
  const [vista, setVista] = useState<ContenidoVista>(vistaInicial ?? "lista");
  const [modalPiezaAbierto, setModalPiezaAbierto] = useState(false);
  const [busqueda, setBusqueda] = useState("");
  const [filtroMarca, setFiltroMarca] = useState<string | null>(null);
  const [filtroEstado, setFiltroEstado] = useState<CalendarioEstadoPieza | null>(null);
  const [filtroCanal, setFiltroCanal] = useState<CalendarioCanal | null>(null);

  useEffect(() => {
    if (vistaInicial !== undefined) return;
    try {
      const saved = localStorage.getItem(VISTA_STORAGE_KEY);
      if (saved === "tablero" || saved === "lista") setVista(saved);
    } catch { /* sin almacenamiento local */ }
  }, [vistaInicial]);

  const cambiarVista = (next: ContenidoVista) => {
    setVista(next);
    if (next === "lista") setModalPiezaAbierto(false);
    try { localStorage.setItem(VISTA_STORAGE_KEY, next); } catch { /* solo en memoria */ }
  };

  const abrirDesdeTablero = (pieceId: string) => {
    onSeleccionarPieza(pieceId);
    setModalPiezaAbierto(true);
  };

  const piezasFiltradas = useMemo(() => {
    const lista = piezas ?? [];
    const aguja = normalizar(busqueda);
    return lista.filter((p) => {
      if (filtroMarca && p.marcaId !== filtroMarca) return false;
      if (filtroEstado && p.estado !== filtroEstado) return false;
      if (filtroCanal && p.canal !== filtroCanal) return false;
      if (!aguja) return true;
      const texto = normalizar([p.titulo, p.body, p.brief, p.campana, p.marcaNombre, CANAL_INFO[p.canal].label].filter(Boolean).join(" "));
      return texto.includes(aguja);
    });
  }, [piezas, busqueda, filtroMarca, filtroEstado, filtroCanal]);

  const piezaActiva = useMemo(
    () => (piezas ?? []).find((p) => p.id === piezaSeleccionadaId) ?? null,
    [piezas, piezaSeleccionadaId],
  );
  const mediosAdjuntosIds = useMemo(
    () => new Set((detalleMedios ?? []).map((m) => m.id)),
    [detalleMedios],
  );
  const hayFiltros = Boolean(busqueda.trim() || filtroMarca || filtroEstado || filtroCanal);

  return (
    <section aria-labelledby="contenido-titulo" className="hubly-surface-matte hubly-ui-enter flex min-h-96 grow flex-col gap-4 rounded-(--radius-pane) border border-(--border-pane) p-4 shadow-(--shadow-soft) lg:p-5">
      <header className="flex flex-wrap items-center gap-3">
        <div className="flex min-w-0 grow flex-col">
          <h2 id="contenido-titulo" className="m-0 text-xl font-semibold tracking-(--tracking-tight)">Contenido</h2>
          <p className="m-0 text-sm text-(--text-secondary)">
            Redacta copy, adjunta medios de tus marcas y revisa cada pieza antes de publicar.
          </p>
        </div>
        {cargando && <span role="status" className="text-xs text-(--text-muted)">Actualizando…</span>}
        {exportar && (
          <Dropdown>
            <Button variant="outline" className="hubly-pressable min-h-11 gap-1.5 rounded-(--radius-pill) text-sm">
              <Icon name="descargar" className="size-4" />Exportar
            </Button>
            <Dropdown.Popover placement="bottom end" className="hubly-pop-surface hubly-popover-scroll min-w-48 rounded-(--radius-card) p-1.5 text-(--text-primary)">
              <Dropdown.Menu
                aria-label="Exportar contenido"
                onAction={(key) => {
                  if (key === "json" || key === "md" || key === "ics") descargarEnlace(exportar[key]);
                }}
              >
                <Dropdown.Item id="json" className="min-h-11">Descargar JSON</Dropdown.Item>
                <Dropdown.Item id="md" className="min-h-11">Descargar Markdown</Dropdown.Item>
                <Dropdown.Item id="ics" className="min-h-11">Descargar calendario (.ics)</Dropdown.Item>
              </Dropdown.Menu>
            </Dropdown.Popover>
          </Dropdown>
        )}
        {puedeCrear && onNuevaPieza && (
          <Button variant="primary" className="hubly-pressable min-h-11 rounded-(--radius-pill)" onPress={onNuevaPieza}>Nueva pieza</Button>
        )}
      </header>

      <Tabs selectedKey={pestana} onSelectionChange={(key) => setPestana(key as ContenidoPestana)} className="flex grow flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <TabList aria-label="Secciones de contenido" className="flex flex-nowrap gap-1 self-start overflow-x-auto rounded-(--radius-pill) bg-(--surface-raised) p-1 shadow-(--shadow-soft)">
            {([
              ["piezas", `Piezas${piezas !== null ? ` · ${piezas.length}` : ""}`],
              ["medios", `Biblioteca de medios${medios !== null ? ` · ${medios.length}` : ""}`],
            ] as const).map(([id, texto]) => (
              <Tab
                key={id}
                id={id}
                className={({ isSelected, isFocusVisible }) => `hubly-pressable flex min-h-10 shrink-0 cursor-pointer items-center rounded-(--radius-pill) border border-transparent px-4 text-sm outline-none ${isFocusVisible ? "ring-2 ring-(--accent-primary)" : ""} ${isSelected ? "bg-(--action-primary) font-semibold text-(--on-action-primary) shadow-(--shadow-soft)" : "text-(--text-secondary) hover:text-(--text-primary)"}`}
              >
                {texto}
              </Tab>
            ))}
          </TabList>

          {pestana === "piezas" && (
            <SegmentedPillTabs<ContenidoVista>
              label="Vista de piezas"
              size="sm"
              value={vista}
              onChange={cambiarVista}
              options={VISTA_OPCIONES}
              className="border border-(--border-pane) bg-(--surface-canvas)"
            />
          )}
        </div>

        <TabPanel id="piezas" className="flex grow flex-col gap-4 outline-none">
          <div role="search" aria-label="Filtrar piezas de contenido" className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-[minmax(0,1.4fr)_repeat(3,minmax(0,1fr))_auto]">
            <TextField value={busqueda} onChange={setBusqueda} className="min-w-0">
              <Label className="sr-only">Buscar piezas</Label>
              <Input type="search" placeholder="Buscar por título, copy, marca o campaña…" className="min-h-11" />
            </TextField>

            <Select
              aria-label="Filtrar por marca"
              selectedKey={filtroMarca ?? TODAS}
              onSelectionChange={(k) => setFiltroMarca(k === null || k === TODAS ? null : String(k))}
              className="min-w-0"
            >
              <Select.Trigger className="min-h-11 w-full"><Select.Value className="truncate" /><Select.Indicator /></Select.Trigger>
              <Select.Popover className="hubly-pop-surface hubly-popover-scroll rounded-xl p-1 text-(--text-primary)">
                <ListBox>
                  <ListBox.Item id={TODAS} textValue="Todas las marcas">Todas las marcas<ListBox.ItemIndicator /></ListBox.Item>
                  {marcas.map((m) => (
                    <ListBox.Item key={m.id} id={m.id} textValue={m.nombre}>{m.nombre}<ListBox.ItemIndicator /></ListBox.Item>
                  ))}
                </ListBox>
              </Select.Popover>
            </Select>

            <Select
              aria-label="Filtrar por estado"
              selectedKey={filtroEstado ?? TODAS}
              onSelectionChange={(k) => setFiltroEstado(k === null || k === TODAS ? null : (String(k) as CalendarioEstadoPieza))}
              className="min-w-0"
            >
              <Select.Trigger className="min-h-11 w-full"><Select.Value className="truncate" /><Select.Indicator /></Select.Trigger>
              <Select.Popover className="hubly-pop-surface hubly-popover-scroll rounded-xl p-1 text-(--text-primary)">
                <ListBox>
                  <ListBox.Item id={TODAS} textValue="Todos los estados">Todos los estados<ListBox.ItemIndicator /></ListBox.Item>
                  {ESTADOS_V1.map((e) => (
                    <ListBox.Item key={e} id={e} textValue={ESTADO_PIEZA_LABEL[e]}>{ESTADO_PIEZA_LABEL[e]}<ListBox.ItemIndicator /></ListBox.Item>
                  ))}
                </ListBox>
              </Select.Popover>
            </Select>

            <Select
              aria-label="Filtrar por canal"
              selectedKey={filtroCanal ?? TODAS}
              onSelectionChange={(k) => setFiltroCanal(k === null || k === TODAS ? null : (String(k) as CalendarioCanal))}
              className="min-w-0"
            >
              <Select.Trigger className="min-h-11 w-full"><Select.Value className="truncate" /><Select.Indicator /></Select.Trigger>
              <Select.Popover className="hubly-pop-surface hubly-popover-scroll rounded-xl p-1 text-(--text-primary)">
                <ListBox>
                  <ListBox.Item id={TODAS} textValue="Todos los canales">Todos los canales<ListBox.ItemIndicator /></ListBox.Item>
                  {CANALES.map((c) => (
                    <ListBox.Item key={c} id={c} textValue={CANAL_INFO[c].label}>{CANAL_INFO[c].label}<ListBox.ItemIndicator /></ListBox.Item>
                  ))}
                </ListBox>
              </Select.Popover>
            </Select>

            {hayFiltros && (
              <Button
                variant="ghost"
                className="min-h-11 text-sm"
                onPress={() => { setBusqueda(""); setFiltroMarca(null); setFiltroEstado(null); setFiltroCanal(null); }}
              >
                Limpiar
              </Button>
            )}
          </div>

          {error && (
            <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl bg-(--status-danger-bg) px-4 py-3 text-sm text-(--status-danger-text)">
              <span className="grow">{error}</span>
              {onReintentar && <Button variant="ghost" className="min-h-11 font-semibold" onPress={onReintentar}>Reintentar</Button>}
            </div>
          )}

          {piezas === null ? (
            !error && (
              <div aria-hidden="true" className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                <div className="flex flex-col gap-2 lg:col-span-4">
                  {Array.from({ length: 4 }, (_, i) => <div key={i} className="min-h-20 rounded-xl bg-(--glass-hover)" />)}
                </div>
                <div className="min-h-80 rounded-xl bg-(--glass-hover) lg:col-span-8" />
              </div>
            )
          ) : piezas.length === 0 ? (
            <div className="flex grow flex-col items-center justify-center gap-3 py-10 text-center">
              <Hubi pose="ideas" tamano={110} decorativo />
              <h3 className="m-0 text-lg font-bold">Aún no hay piezas editoriales</h3>
              <p className="m-0 max-w-sm text-sm text-(--text-secondary)">
                {puedeCrear
                  ? "Crea tu primera pieza para escribir su copy, adjuntar medios y llevarla a aprobación."
                  : "Cuando el equipo cree piezas editoriales, aparecerán aquí."}
              </p>
              {puedeCrear && onNuevaPieza && (
                <Button variant="primary" className="min-h-11" onPress={onNuevaPieza}>Crear la primera pieza</Button>
              )}
            </div>
          ) : vista === "tablero" ? (
            <div data-contenido-vista="tablero" className="flex grow flex-col gap-3">
              {piezasFiltradas.length === 0 ? (
                <div className="hubly-card-squircle border border-(--border-pane) p-5 text-sm text-(--text-secondary)">
                  Ninguna pieza coincide con los filtros actuales.
                </div>
              ) : (
                <div
                  role="region"
                  aria-label="Tablero de piezas por estado"
                  className="grid auto-cols-[minmax(var(--kanban-col-min),1fr)] grid-flow-col gap-3 overflow-x-auto pb-2"
                >
                  {ESTADOS_V1.map((estado) => {
                    const columna = piezasFiltradas.filter((p) => p.estado === estado);
                    return (
                      <section
                        key={estado}
                        data-kanban-col={estado}
                        aria-label={`Columna ${ESTADO_PIEZA_LABEL[estado]} (${columna.length})`}
                        className="flex min-h-72 flex-col gap-2.5 rounded-(--radius-surface) border border-(--border-pane) bg-(--surface-canvas) p-3"
                      >
                        <header className="flex items-center justify-between gap-2 px-1">
                          <span className={`inline-flex items-center rounded-(--radius-pill) px-2.5 py-0.5 text-xs font-semibold ${ESTADO_BADGE_CLASS[estado]}`}>
                            {ESTADO_PIEZA_LABEL[estado]}
                          </span>
                          <span className="rounded-(--radius-pill) bg-(--surface-subtle) px-2 py-0.5 text-xs font-medium text-(--text-muted) tabular-nums">
                            {columna.length}
                          </span>
                        </header>
                        {columna.length === 0 ? (
                          <p className="m-0 rounded-(--radius-input) border border-dashed border-(--border-subtle) px-3 py-4 text-center text-xs text-(--text-muted)">
                            Sin piezas
                          </p>
                        ) : (
                          <ul className="m-0 flex list-none flex-col gap-2 p-0">
                            {columna.map((pieza) => {
                              const atrasada = esPiezaAtrasada({ fecha: pieza.fecha, estado: pieza.estado }, todayDate);
                              const extracto = pieza.body.trim();
                              return (
                                <li key={pieza.id}>
                                  <button
                                    type="button"
                                    onClick={() => abrirDesdeTablero(pieza.id)}
                                    className="hubly-card-squircle hubly-card-hover hubly-pressable flex w-full min-w-0 cursor-pointer flex-col gap-2 border border-(--border-pane) p-3.5 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--focus-ring-color)"
                                  >
                                    <div className="flex w-full min-w-0 items-start justify-between gap-2">
                                      <span className="min-w-0 text-sm font-semibold text-(--text-primary)">{pieza.titulo}</span>
                                      <span className="shrink-0 rounded-(--radius-pill) bg-(--surface-subtle) px-2 py-0.5 text-xs font-medium text-(--text-secondary)">
                                        {CANAL_INFO[pieza.canal].abbr}
                                      </span>
                                    </div>
                                    {extracto && (
                                      <p className="m-0 line-clamp-2 text-xs leading-relaxed text-(--text-secondary)">
                                        {extracto}
                                      </p>
                                    )}
                                    <div className="flex flex-wrap items-center gap-1.5 pt-1 text-xs">
                                      {atrasada && (
                                        <span className="rounded-(--radius-pill) bg-(--status-danger-bg) px-2 py-0.5 font-semibold text-(--status-danger-text)">Atrasada</span>
                                      )}
                                      {pieza.marcaNombre && (
                                        <span className="inline-flex min-w-0 items-center gap-1 text-(--text-secondary)">
                                          {pieza.marcaColor && (
                                            <span aria-hidden="true" className={`size-2 shrink-0 rounded-full border border-(--glass-line-strong) ${MARCA_COLOR_BG[pieza.marcaColor]}`} />
                                          )}
                                          <span className="truncate">{pieza.marcaNombre}</span>
                                        </span>
                                      )}
                                      <span className="ml-auto shrink-0 text-(--text-muted) tabular-nums">{pieza.fecha}</span>
                                    </div>
                                  </button>
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </section>
                    );
                  })}
                </div>
              )}

              {modalPiezaAbierto && piezaActiva && (
                <ModalOverlay
                  isOpen
                  onOpenChange={(open) => { if (!open) setModalPiezaAbierto(false); }}
                  isDismissable
                  className="hubly-modal-overlay fixed inset-0 z-50 bg-(--glass-hover) backdrop-blur-xs"
                >
                  <Modal className="hubly-pop hubly-modal w-full max-w-3xl">
                    <Dialog
                      aria-label={`Detalle de ${piezaActiva.titulo}`}
                      className="hubly-pop-surface flex flex-col overflow-hidden rounded-(--radius-modal) border border-(--border-pane) text-(--text-primary) shadow-(--shadow-modal) outline-none"
                    >
                      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-(--border-subtle) px-5 py-3.5">
                        <Heading slot="title" className="m-0 truncate text-base font-semibold">
                          {piezaActiva.titulo}
                        </Heading>
                        <Button
                          type="button"
                          isIconOnly
                          size="sm"
                          variant="ghost"
                          aria-label="Cerrar detalle de la pieza"
                          onPress={() => setModalPiezaAbierto(false)}
                          className="hubly-pressable size-10 min-w-10 rounded-(--radius-pill)"
                        >
                          <Icon name="cerrar" className="size-4" />
                        </Button>
                      </div>
                      <div className="min-h-0 grow overflow-y-auto p-4 sm:p-5">
                        <CompositorPieza
                          key={piezaActiva.id}
                          pieza={piezaActiva}
                          todayDate={todayDate}
                          marcas={marcas}
                          personas={personas}
                          usuarioId={usuarioId}
                          puedeCompartir={puedeCompartir}
                          puedeSubirMedios={puedeSubirMedios}
                          siguientesEstados={siguientesEstados}
                          mediosAdjuntos={detalleMedios}
                          mediosBiblioteca={medios ?? []}
                          comentarios={detalleComentarios}
                          historial={detalleHistorial}
                          conflictoVersion={conflictoVersion}
                          onRecargarPieza={onRecargarPieza}
                          onGuardar={(payload) => onGuardarPieza(piezaActiva.id, payload)}
                          onCambiarEstado={(estado) => onCambiarEstado(piezaActiva.id, estado)}
                          onEliminar={async () => {
                            const err = await onEliminarPieza(piezaActiva.id);
                            if (!err) setModalPiezaAbierto(false);
                            return err;
                          }}
                          onAdjuntarMedio={(assetId) => onAdjuntarMedio(piezaActiva.id, assetId)}
                          onDesadjuntarMedio={(assetId) => onDesadjuntarMedio(piezaActiva.id, assetId)}
                          onCrearComentario={(body) => onCrearComentario(piezaActiva.id, body)}
                          onEliminarComentario={(commentId) => onEliminarComentario(piezaActiva.id, commentId)}
                          onIrABiblioteca={() => { setModalPiezaAbierto(false); setPestana("medios"); }}
                          seccionExtra={seccionDetalle}
                          enModal
                        />
                      </div>
                    </Dialog>
                  </Modal>
                </ModalOverlay>
              )}
            </div>
          ) : (
            <div data-contenido-vista="lista" className="grid grow grid-cols-1 gap-4 lg:grid-cols-12">
              <ul aria-label="Lista de piezas" className="m-0 flex list-none flex-col gap-2 p-0 lg:col-span-4">
                {piezasFiltradas.length === 0 ? (
                  <li className="hubly-card-squircle border border-(--border-pane) p-4 text-sm text-(--text-secondary)">
                    Ninguna pieza coincide con los filtros actuales.
                  </li>
                ) : piezasFiltradas.map((pieza) => {
                  const activa = pieza.id === piezaSeleccionadaId;
                  const atrasada = esPiezaAtrasada({ fecha: pieza.fecha, estado: pieza.estado }, todayDate);
                  return (
                    <li key={pieza.id}>
                      <button
                        type="button"
                        aria-pressed={activa}
                        onClick={() => onSeleccionarPieza(pieza.id)}
                        className={`hubly-pressable flex w-full min-w-0 cursor-pointer flex-col gap-1.5 rounded-(--radius-card) border p-3.5 text-left transition-colors duration-(--motion-fast) ease-(--motion-ease) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--focus-ring-color) ${activa ? "border-(--action-primary) bg-(--surface-raised) shadow-(--shadow-soft)" : "border-(--border-pane) bg-(--surface-raised) hover:border-(--border-default)"}`}
                      >
                        <div className="flex w-full min-w-0 items-center justify-between gap-2">
                          <span className="min-w-0 truncate text-sm font-semibold text-(--text-primary)">{pieza.titulo}</span>
                          <span className="shrink-0 rounded-(--radius-pill) bg-(--surface-subtle) px-2 py-0.5 text-xs font-medium text-(--text-secondary)">{CANAL_INFO[pieza.canal].abbr}</span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-xs">
                          <span className={`inline-flex items-center rounded-(--radius-pill) px-2 py-0.5 font-semibold ${ESTADO_BADGE_CLASS[pieza.estado]}`}>
                            {ESTADO_PIEZA_LABEL[pieza.estado]}
                          </span>
                          {atrasada && (
                            <span className="rounded-(--radius-pill) bg-(--status-danger-bg) px-2 py-0.5 font-semibold text-(--status-danger-text)">Atrasada</span>
                          )}
                          {pieza.marcaNombre && (
                            <span className="inline-flex min-w-0 items-center gap-1 text-(--text-secondary)">
                              {pieza.marcaColor && (
                                <span aria-hidden="true" className={`size-2 shrink-0 rounded-full border border-(--glass-line-strong) ${MARCA_COLOR_BG[pieza.marcaColor]}`} />
                              )}
                              <span className="truncate">{pieza.marcaNombre}</span>
                            </span>
                          )}
                          <span className="ml-auto shrink-0 text-(--text-muted) tabular-nums">{pieza.fecha}</span>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>

              <div className="min-w-0 lg:col-span-8">
                {piezaActiva ? (
                  <CompositorPieza
                    key={piezaActiva.id}
                    pieza={piezaActiva}
                    todayDate={todayDate}
                    marcas={marcas}
                    personas={personas}
                    usuarioId={usuarioId}
                    puedeCompartir={puedeCompartir}
                    puedeSubirMedios={puedeSubirMedios}
                    siguientesEstados={siguientesEstados}
                    mediosAdjuntos={detalleMedios}
                    mediosBiblioteca={medios ?? []}
                    comentarios={detalleComentarios}
                    historial={detalleHistorial}
                    conflictoVersion={conflictoVersion}
                    onRecargarPieza={onRecargarPieza}
                    onGuardar={(payload) => onGuardarPieza(piezaActiva.id, payload)}
                    onCambiarEstado={(estado) => onCambiarEstado(piezaActiva.id, estado)}
                    onEliminar={() => onEliminarPieza(piezaActiva.id)}
                    onAdjuntarMedio={(assetId) => onAdjuntarMedio(piezaActiva.id, assetId)}
                    onDesadjuntarMedio={(assetId) => onDesadjuntarMedio(piezaActiva.id, assetId)}
                    onCrearComentario={(body) => onCrearComentario(piezaActiva.id, body)}
                    onEliminarComentario={(commentId) => onEliminarComentario(piezaActiva.id, commentId)}
                    onIrABiblioteca={() => setPestana("medios")}
                    seccionExtra={seccionDetalle}
                  />
                ) : (
                  <div className="hubly-card-squircle flex min-h-72 flex-col items-center justify-center gap-2 border border-(--border-pane) p-6 text-center">
                    <p className="m-0 text-sm font-semibold text-(--text-primary)">Selecciona una pieza de la lista</p>
                    <p className="m-0 text-xs text-(--text-secondary)">Aquí podrás redactar el copy, adjuntar medios y dejar comentarios internos.</p>
                  </div>
                )}
              </div>
            </div>
          )}
        </TabPanel>

        <TabPanel id="medios" className="flex grow flex-col outline-none">
          <BibliotecaMedios
            medios={medios}
            uso={usoMedios}
            marcas={marcas}
            puedeSubir={puedeSubirMedios}
            puedeCompartir={puedeCompartir}
            filtroMarcaId={mediosFiltroMarcaId}
            filtroUso={mediosFiltroUso}
            mostrarArchivados={mediosMostrarArchivados}
            cargando={cargando}
            error={mediosError}
            onCambiarFiltroMarca={onMediosFiltroMarca}
            onCambiarFiltroUso={onMediosFiltroUso}
            onToggleArchivados={onMediosToggleArchivados}
            onReintentar={onMediosReintentar}
            onSubir={onSubirMedio}
            onArchivar={onArchivarMedio}
            onCambiarVisibilidad={onVisibilidadMedio}
            onEliminar={onEliminarMedio}
            piezaActivaTitulo={piezaActiva?.puedeEditar ? piezaActiva.titulo : null}
            mediosAdjuntosIds={mediosAdjuntosIds}
            onAdjuntarAPieza={piezaActiva?.puedeEditar ? (assetId) => onAdjuntarMedio(piezaActiva.id, assetId) : undefined}
          />
        </TabPanel>
      </Tabs>
    </section>
  );
}

interface CompositorPiezaProps {
  pieza: ContenidoPiezaItem;
  todayDate: string;
  marcas: readonly ContenidoMarcaOption[];
  personas: readonly ContenidoPersonaOption[];
  usuarioId: string;
  puedeCompartir: boolean;
  puedeSubirMedios: boolean;
  siguientesEstados: readonly CalendarioEstadoPieza[];
  mediosAdjuntos: readonly ContenidoMedioItem[] | null;
  mediosBiblioteca: readonly ContenidoMedioItem[];
  comentarios: readonly ContenidoComentarioItem[] | null;
  historial: readonly PiezaHistorialEntrada[] | null;
  conflictoVersion: boolean;
  onRecargarPieza: () => void;
  onGuardar: (payload: ContenidoEdicionPayload) => Promise<string | null>;
  onCambiarEstado: (estado: CalendarioEstadoPieza) => Promise<string | null>;
  onEliminar: () => Promise<string | null>;
  onAdjuntarMedio: (assetId: string) => Promise<string | null>;
  onDesadjuntarMedio: (assetId: string) => Promise<string | null>;
  onCrearComentario: (body: string) => Promise<string | null>;
  onEliminarComentario: (commentId: string) => Promise<string | null>;
  onIrABiblioteca: () => void;
  seccionExtra?: ReactNode | undefined;
  enModal?: boolean | undefined;
}

type CompositorVista = "componer" | "preview" | "actividad";

function CompositorPieza({
  pieza, todayDate, marcas, personas, usuarioId, puedeCompartir, puedeSubirMedios,
  siguientesEstados, mediosAdjuntos, mediosBiblioteca, comentarios, historial, conflictoVersion,
  onRecargarPieza, onGuardar, onCambiarEstado, onEliminar,
  onAdjuntarMedio, onDesadjuntarMedio, onCrearComentario, onEliminarComentario, onIrABiblioteca, seccionExtra, enModal = false,
}: CompositorPiezaProps) {
  const copyId = useId();
  const briefId = useId();
  const commentId = useId();
  const [vistaCompositor, setVistaCompositor] = useState<CompositorVista>("componer");

  const [titulo, setTitulo] = useState(pieza.titulo);
  const [body, setBody] = useState(pieza.body);
  const [brief, setBrief] = useState(pieza.brief);
  const [campana, setCampana] = useState(pieza.campana);
  const [canal, setCanal] = useState<CalendarioCanal>(pieza.canal);
  const [marcaId, setMarcaId] = useState<string | null>(pieza.marcaId);
  const [responsableId, setResponsableId] = useState<string | null>(pieza.responsableId);
  const [compartida, setCompartida] = useState(pieza.visibilidad === "workspace");
  const [fecha, setFecha] = useState(pieza.fecha);
  const [hora, setHora] = useState(pieza.hora?.slice(0, 5) ?? "");

  const [guardando, setGuardando] = useState(false);
  const [estadoGuardado, setEstadoGuardado] = useState<string | null>(null);
  const [errorForm, setErrorForm] = useState<string | null>(null);
  const [confirmandoBorrar, setConfirmandoBorrar] = useState(false);
  const [selectorAbierto, setSelectorAbierto] = useState(false);
  const [nuevoComentario, setNuevoComentario] = useState("");
  const [enviandoComentario, setEnviandoComentario] = useState(false);
  const [errorComentario, setErrorComentario] = useState<string | null>(null);

  useEffect(() => {
    setTitulo(pieza.titulo);
    setBody(pieza.body);
    setBrief(pieza.brief);
    setCampana(pieza.campana);
    setCanal(pieza.canal);
    setMarcaId(pieza.marcaId);
    setResponsableId(pieza.responsableId);
    setCompartida(pieza.visibilidad === "workspace");
    setFecha(pieza.fecha);
    setHora(pieza.hora?.slice(0, 5) ?? "");
  }, [
    pieza.id, pieza.version, pieza.titulo, pieza.body, pieza.brief, pieza.campana,
    pieza.canal, pieza.marcaId, pieza.responsableId, pieza.visibilidad, pieza.fecha, pieza.hora,
  ]);

  const limiteCanal = CONTENIDO_COPY_LIMITS[canal];
  const excesoCanal = body.length > limiteCanal && limiteCanal < CONTENIDO_BODY_MAX;
  const mediaCount = mediosAdjuntos?.length ?? 0;
  const listaAprobar = piezaListaParaAprobar(body, mediaCount);
  const atrasada = esPiezaAtrasada({ fecha: pieza.fecha, estado: pieza.estado }, todayDate);

  const marcasDisponibles = useMemo(
    () => marcas.filter((m) => m.id === pieza.marcaId || (!m.archivada && (!compartida || m.compartida))),
    [marcas, pieza.marcaId, compartida],
  );
  const personasDisponibles = useMemo(
    () => (compartida ? [...personas] : personas.filter((p) => p.id === usuarioId)),
    [personas, compartida, usuarioId],
  );

  const adjuntosIds = useMemo(() => new Set((mediosAdjuntos ?? []).map((m) => m.id)), [mediosAdjuntos]);
  const mediosDisponibles = useMemo(
    () => mediosBiblioteca.filter((m) => !m.archived && !adjuntosIds.has(m.id) && (!compartida || m.visibility === "workspace")),
    [mediosBiblioteca, adjuntosIds, compartida],
  );

  const hayCambios = titulo !== pieza.titulo
    || body !== pieza.body
    || brief !== pieza.brief
    || campana !== pieza.campana
    || canal !== pieza.canal
    || marcaId !== pieza.marcaId
    || responsableId !== pieza.responsableId
    || (compartida ? "workspace" : "private") !== pieza.visibilidad
    || fecha !== pieza.fecha
    || (hora || null) !== (pieza.hora?.slice(0, 5) ?? null);

  const guardar = async (event: FormEvent) => {
    event.preventDefault();
    if (guardando || !pieza.puedeEditar) return;
    const limpio = titulo.trim();
    if (!limpio) { setErrorForm("Escribe un título para la pieza."); return; }
    if (!fechaPiezaValida(fecha)) { setErrorForm("Elige una fecha válida."); return; }
    setGuardando(true);
    setErrorForm(null);
    setEstadoGuardado(null);
    const fallo = await onGuardar({
      title: limpio,
      body,
      brief,
      campaign: campana.trim(),
      channel: canal,
      brandId: marcaId,
      assigneeId: responsableId,
      visibility: compartida ? "workspace" : "private",
      plannedDate: fecha,
      plannedTime: hora || null,
    });
    setGuardando(false);
    if (fallo) setErrorForm(fallo);
    else setEstadoGuardado("Cambios guardados.");
  };

  const cambiarEstado = async (estado: CalendarioEstadoPieza) => {
    if (guardando) return;
    setGuardando(true);
    setErrorForm(null);
    const fallo = await onCambiarEstado(estado);
    setGuardando(false);
    if (fallo) setErrorForm(fallo);
  };

  const enviarComentario = async (event: FormEvent) => {
    event.preventDefault();
    if (enviandoComentario) return;
    const texto = nuevoComentario.trim();
    if (!texto) { setErrorComentario("Escribe un comentario antes de enviar."); return; }
    setEnviandoComentario(true);
    setErrorComentario(null);
    const fallo = await onCrearComentario(texto);
    setEnviandoComentario(false);
    if (fallo) setErrorComentario(fallo);
    else setNuevoComentario("");
  };

  const marcaSeleccionada = useMemo(
    () => (marcaId ? marcas.find((m) => m.id === marcaId) ?? null : null),
    [marcaId, marcas],
  );
  const mediosPreview = useMemo(
    () => (mediosAdjuntos ?? []).map((m) => ({
      id: m.id,
      url: m.url,
      tipo: m.mimeType.startsWith("video/") ? ("video" as const) : ("imagen" as const),
      nombre: m.fileName,
    })),
    [mediosAdjuntos],
  );
  const totalActividad = (comentarios?.length ?? 0) + (historial?.length ?? 0);

  return (
    <div className={enModal ? "flex flex-col gap-4" : "hubly-card-squircle flex flex-col gap-4 border border-(--border-pane) p-4 sm:p-5"}>
      {conflictoVersion && (
        <div role="alert" className="hubly-pop flex flex-wrap items-center gap-3 rounded-(--radius-input) bg-(--status-warning-bg) px-4 py-3 text-sm text-(--status-warning-text)">
          <span className="grow font-medium">
            Alguien guardó una versión más reciente de esta pieza. Recárgala para ver los últimos cambios antes de volver a guardar.
          </span>
          <Button size="sm" variant="primary" className="min-h-11 rounded-(--radius-pill)" onPress={onRecargarPieza}>Recargar pieza</Button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-(--border-subtle) pb-3">
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className={`inline-flex items-center rounded-(--radius-pill) px-2.5 py-0.5 font-semibold ${ESTADO_BADGE_CLASS[pieza.estado]}`}>
            {ESTADO_PIEZA_LABEL[pieza.estado]}
          </span>
          {atrasada && (
            <span className="rounded-(--radius-pill) bg-(--status-danger-bg) px-2.5 py-0.5 font-semibold text-(--status-danger-text)">Atrasada</span>
          )}
          {puedeCompartir && pieza.visibilidad === "private" && (
            <Chip size="sm" variant="soft"><Icon name="candado" className="size-3" />Solo tú</Chip>
          )}
          <span className="text-(--text-muted) tabular-nums">{formatCalendarioDateLong(pieza.fecha)}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedPillTabs<CompositorVista>
            label="Modo del compositor"
            mode="tablist"
            idPrefix="compositor-vista"
            size="sm"
            value={vistaCompositor}
            onChange={setVistaCompositor}
            options={[
              { id: "componer", label: "Componer" },
              { id: "preview", label: "Vista previa" },
              { id: "actividad", label: "Actividad", ...(totalActividad > 0 ? { count: totalActividad } : {}) },
            ]}
          />
          <a
            href={`/calendario?fecha=${encodeURIComponent(pieza.fecha)}`}
            className="inline-flex min-h-10 items-center rounded-(--radius-pill) px-2.5 text-xs font-semibold text-(--accent-primary) hover:bg-(--hover-acento)"
          >
            Ver en calendario
          </a>
        </div>
      </div>

      {vistaCompositor === "preview" ? (
        <div
          role="tabpanel"
          id="compositor-vista-panel-preview"
          aria-labelledby="compositor-vista-tab-preview"
          className="flex flex-col gap-3"
        >
          <VistaPreviaPieza
            titulo={titulo}
            body={body}
            canal={canal}
            marcaNombre={marcaSeleccionada?.nombre ?? pieza.marcaNombre}
            marcaColor={marcaSeleccionada?.color ?? pieza.marcaColor}
            fecha={fecha}
            hora={hora || null}
            medios={mediosPreview}
          />
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-(--text-muted)">
            <span>La vista previa refleja tus cambios actuales al instante.</span>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="hubly-pressable min-h-10 rounded-(--radius-pill)"
              onPress={() => setVistaCompositor("componer")}
            >
              Volver a editar
            </Button>
          </div>
        </div>
      ) : vistaCompositor === "actividad" ? (
        <div
          role="tabpanel"
          id="compositor-vista-panel-actividad"
          aria-labelledby="compositor-vista-tab-actividad"
          className="flex flex-col gap-4"
        >
          <section aria-labelledby="pieza-actividad-comentarios" className="flex flex-col gap-3">
            <h3 id="pieza-actividad-comentarios" className="m-0 text-sm font-semibold">
              Comentarios internos{comentarios ? ` · ${comentarios.length}` : ""}
            </h3>
            {comentarios === null ? (
              <p className="m-0 text-xs text-(--text-muted)">Cargando comentarios…</p>
            ) : comentarios.length === 0 ? (
              <p className="m-0 text-xs text-(--text-secondary)">Sin comentarios aún. Usa este hilo para feedback y aprobaciones.</p>
            ) : (
              <ul aria-label="Hilo de comentarios" className="m-0 flex list-none flex-col gap-2 p-0">
                {comentarios.map((comentario) => (
                  <li key={comentario.id} className="flex flex-col gap-1 rounded-(--radius-subcard) bg-(--surface-subtle) px-3.5 py-2.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-(--text-primary)">{comentario.authorNombre}</span>
                      <span className="text-(--text-muted) tabular-nums">{formatMomentoHistorial(comentario.createdAt)}</span>
                    </div>
                    <p className="m-0 text-sm whitespace-pre-wrap text-(--text-primary)">{comentario.body}</p>
                    {comentario.puedeEliminar && (
                      <div className="flex justify-end">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="min-h-10 text-xs text-(--status-danger-text)"
                          onPress={() => void (async () => {
                            const fallo = await onEliminarComentario(comentario.id);
                            if (fallo) setErrorComentario(fallo);
                          })()}
                        >
                          Eliminar
                        </Button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {pieza.puedeEditar && (
              <form onSubmit={(event) => void enviarComentario(event)} className="flex flex-col gap-2">
                <label htmlFor={`${commentId}-actividad`} className="text-xs font-medium text-(--text-secondary)">Agregar comentario</label>
                <textarea
                  id={`${commentId}-actividad`}
                  name="commentBody"
                  rows={2}
                  maxLength={CONTENIDO_COMMENT_MAX}
                  value={nuevoComentario}
                  onChange={(event) => { setNuevoComentario(event.target.value); if (errorComentario) setErrorComentario(null); }}
                  placeholder="Escribe feedback, cambios o notas para revisión…"
                  className="w-full resize-y rounded-(--radius-input) border border-(--border-control) bg-(--glass-field) p-2.5 text-sm text-(--text-primary) outline-none focus-visible:border-(--accent-primary)"
                />
                {errorComentario && <p role="alert" className="m-0 text-xs text-(--status-danger-text)">{errorComentario}</p>}
                <div className="flex justify-end">
                  <Button type="submit" size="sm" variant="secondary" className="hubly-pressable min-h-10 rounded-(--radius-pill)" isPending={enviandoComentario}>
                    {enviandoComentario ? "Enviando…" : "Comentar"}
                  </Button>
                </div>
              </form>
            )}
          </section>

          <section aria-labelledby="pieza-actividad-historial" className="flex flex-col gap-2 border-t border-(--border-subtle) pt-4">
            <h3 id="pieza-actividad-historial" className="m-0 text-sm font-semibold">
              Historial de actividad{historial ? ` · ${historial.length}` : ""}
            </h3>
            {!historial || historial.length === 0 ? (
              <p className="m-0 text-xs text-(--text-secondary)">Todavía no hay eventos registrados.</p>
            ) : (
              <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-xs text-(--text-secondary)">
                {historial.map((ev) => (
                  <li key={ev.id} className="flex flex-wrap justify-between gap-2 rounded-(--radius-control) bg-(--surface-subtle) px-3 py-2">
                    <span>{ev.texto}</span>
                    <span className="text-(--text-muted) tabular-nums">{formatMomentoHistorial(ev.momento)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      ) : (
      <div
        role="tabpanel"
        id="compositor-vista-panel-componer"
        aria-labelledby="compositor-vista-tab-componer"
        className="flex flex-col gap-4"
      >

      {siguientesEstados.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <div role="group" aria-label="Cambiar estado de la pieza" className="flex flex-wrap gap-2">
            {siguientesEstados.map((estado) => {
              const requiereContenido = (estado === "aprobada" || estado === "publicada") && !listaAprobar;
              return (
                <Button
                  key={estado}
                  size="sm"
                  variant={estado === "aprobada" || estado === "publicada" ? "secondary" : "outline"}
                  className="min-h-11"
                  isDisabled={guardando}
                  onPress={() => void cambiarEstado(estado)}
                >
                  {accionEstado(estado)}
                  {requiereContenido && <span className="sr-only"> (requiere copy o medio)</span>}
                </Button>
              );
            })}
          </div>
          {!listaAprobar && siguientesEstados.some((e) => e === "aprobada" || e === "publicada") && (
            <p className="m-0 text-xs text-(--text-muted)">
              Para aprobar o publicar, redacta copy o adjunta al menos un medio.
            </p>
          )}
        </div>
      )}

      {seccionExtra}

      <form onSubmit={(event) => void guardar(event)} aria-label="Editor de pieza editorial" className="flex flex-col gap-4" noValidate>
        <TextField value={titulo} onChange={setTitulo} maxLength={280} isReadOnly={!pieza.puedeEditar} isRequired>
          <Label>Título</Label>
          <Input className="min-h-11 font-semibold" />
        </TextField>

        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <label htmlFor={copyId} className="text-sm font-medium text-(--text-primary)">Copy de publicación</label>
            <span
              aria-live="off"
              className={`text-xs tabular-nums ${excesoCanal ? "font-semibold text-(--status-warning-text)" : "text-(--text-muted)"}`}
            >
              {body.length.toLocaleString("es-MX")}
              {limiteCanal < CONTENIDO_BODY_MAX
                ? ` / ${limiteCanal.toLocaleString("es-MX")} recomendados para ${CANAL_INFO[canal].label}`
                : ` / ${CONTENIDO_BODY_MAX.toLocaleString("es-MX")} caracteres`}
            </span>
          </div>
          <textarea
            id={copyId}
            name="body"
            rows={7}
            maxLength={CONTENIDO_BODY_MAX}
            readOnly={!pieza.puedeEditar}
            value={body}
            onChange={(event) => setBody(event.target.value)}
            placeholder="Escribe el texto final, hashtags o llamado a la acción…"
            className="min-h-36 w-full resize-y rounded-xl border border-(--border-control) bg-(--glass-field) p-3 text-sm leading-relaxed text-(--text-primary) outline-none focus-visible:border-(--accent-primary) focus-visible:ring-2 focus-visible:ring-(--focus-ring-color)"
          />
          {excesoCanal && (
            <p className="m-0 rounded-lg bg-(--status-warning-bg) px-3 py-1.5 text-xs text-(--status-warning-text)">
              El copy supera la guía de {CANAL_INFO[canal].label} ({limiteCanal.toLocaleString("es-MX")} caracteres). Aún puedes guardarlo si necesitas editarlo después.
            </p>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
          <Select
            isDisabled={!pieza.puedeEditar}
            selectedKey={canal}
            onSelectionChange={(k) => { if (k) setCanal(String(k) as CalendarioCanal); }}
            className="min-w-0"
          >
            <Label>Canal</Label>
            <Select.Trigger className="min-h-11 w-full"><Select.Value className="truncate" /><Select.Indicator /></Select.Trigger>
            <Select.Popover className="hubly-pop-surface hubly-popover-scroll rounded-xl p-1 text-(--text-primary)">
              <ListBox>
                {CANALES.map((c) => <ListBox.Item key={c} id={c} textValue={CANAL_INFO[c].label}>{CANAL_INFO[c].label}<ListBox.ItemIndicator /></ListBox.Item>)}
              </ListBox>
            </Select.Popover>
          </Select>

          <Select
            isDisabled={!pieza.puedeEditar}
            selectedKey={marcaId ?? SIN}
            onSelectionChange={(k) => setMarcaId(k === null || k === SIN ? null : String(k))}
            className="min-w-0"
          >
            <Label>Marca</Label>
            <Select.Trigger className="min-h-11 w-full"><Select.Value className="truncate" /><Select.Indicator /></Select.Trigger>
            <Select.Popover className="hubly-pop-surface hubly-popover-scroll rounded-xl p-1 text-(--text-primary)">
              <ListBox>
                <ListBox.Item id={SIN} textValue="Sin marca">Sin marca<ListBox.ItemIndicator /></ListBox.Item>
                {marcasDisponibles.map((m) => (
                  <ListBox.Item key={m.id} id={m.id} textValue={m.nombre}>
                    {m.archivada ? `${m.nombre} (archivada)` : m.nombre}
                    <ListBox.ItemIndicator />
                  </ListBox.Item>
                ))}
              </ListBox>
            </Select.Popover>
          </Select>

          <TextField value={fecha} onChange={setFecha} isReadOnly={!pieza.puedeEditar} isRequired className="min-w-0">
            <Label>Fecha planeada</Label>
            <Input type="date" className="min-h-11" />
          </TextField>

          <TextField value={hora} onChange={setHora} isReadOnly={!pieza.puedeEditar} className="min-w-0">
            <Label>Hora (opcional)</Label>
            <Input type="time" className="min-h-11" />
          </TextField>

          <TextField value={campana} onChange={setCampana} maxLength={120} isReadOnly={!pieza.puedeEditar} className="min-w-0">
            <Label>Campaña</Label>
            <Input placeholder="Lanzamiento otoño" className="min-h-11" />
          </TextField>

          {personasDisponibles.length > 0 && (
            <Select
              isDisabled={!pieza.puedeEditar}
              selectedKey={responsableId ?? SIN}
              onSelectionChange={(k) => setResponsableId(k === null || k === SIN ? null : String(k))}
              className="min-w-0"
            >
              <Label>Responsable</Label>
              <Select.Trigger className="min-h-11 w-full"><Select.Value className="truncate" /><Select.Indicator /></Select.Trigger>
              <Select.Popover className="hubly-pop-surface hubly-popover-scroll rounded-xl p-1 text-(--text-primary)">
                <ListBox>
                  <ListBox.Item id={SIN} textValue="Sin responsable">Sin responsable<ListBox.ItemIndicator /></ListBox.Item>
                  {personasDisponibles.map((p) => <ListBox.Item key={p.id} id={p.id} textValue={p.nombre}>{p.nombre}<ListBox.ItemIndicator /></ListBox.Item>)}
                </ListBox>
              </Select.Popover>
            </Select>
          )}
        </div>

        <details className="rounded-xl border border-(--glass-line) px-3 py-2">
          <summary className="cursor-pointer py-1 text-xs font-semibold text-(--text-secondary)">
            Brief y notas internas{brief.trim() ? " · con notas" : ""}
          </summary>
          <div className="flex flex-col gap-1 pt-2 pb-1">
            <label htmlFor={briefId} className="text-xs text-(--text-muted)">Indicaciones, objetivo o referencias para el equipo</label>
            <textarea
              id={briefId}
              name="brief"
              rows={3}
              maxLength={4000}
              readOnly={!pieza.puedeEditar}
              value={brief}
              onChange={(event) => setBrief(event.target.value)}
              className="w-full resize-y rounded-lg border border-(--border-control) bg-(--glass-field) p-2.5 text-sm text-(--text-primary) outline-none focus-visible:border-(--accent-primary)"
            />
          </div>
        </details>

        {puedeCompartir && pieza.puedeCambiarVisibilidad && (
          <Switch
            size="sm"
            isSelected={compartida}
            onChange={(nextCompartida) => {
              setCompartida(nextCompartida);
              if (!nextCompartida && responsableId !== usuarioId) setResponsableId(null);
              if (nextCompartida && marcaId && !marcas.find((m) => m.id === marcaId)?.compartida) setMarcaId(null);
            }}
          >
            <Switch.Content className="flex min-h-11 flex-row items-center gap-2 text-sm">
              <Switch.Control><Switch.Thumb /></Switch.Control>
              <span>Visible para toda la agencia</span>
            </Switch.Content>
          </Switch>
        )}

        {errorForm && <p role="alert" className="hubly-pop m-0 text-sm text-(--status-danger-text)">{errorForm}</p>}
        {estadoGuardado && <p role="status" className="hubly-pop m-0 text-sm text-(--status-success-text)">{estadoGuardado}</p>}

        {(pieza.puedeEditar || pieza.puedeEliminar) && (
          <div className="flex flex-wrap items-center gap-2">
            {pieza.puedeEditar && (
              <Button type="submit" variant="primary" className="min-h-11" isPending={guardando} isDisabled={!hayCambios && !guardando}>
                {guardando ? "Guardando…" : "Guardar cambios"}
              </Button>
            )}
            {pieza.puedeEliminar && (
              confirmandoBorrar ? (
                <span className="ml-auto flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="danger-soft"
                    className="min-h-11"
                    isDisabled={guardando}
                    onPress={() => void (async () => {
                      setGuardando(true);
                      const fallo = await onEliminar();
                      setGuardando(false);
                      if (fallo) setErrorForm(fallo);
                    })()}
                  >
                    Confirmar eliminación
                  </Button>
                  <Button type="button" size="sm" variant="ghost" className="min-h-11" onPress={() => setConfirmandoBorrar(false)}>
                    Cancelar
                  </Button>
                </span>
              ) : (
                <Button
                  type="button"
                  variant="ghost"
                  className="ml-auto min-h-11 text-sm text-(--status-danger-text)"
                  onPress={() => setConfirmandoBorrar(true)}
                >
                  Eliminar pieza
                </Button>
              )
            )}
          </div>
        )}
      </form>

      {/* Medios adjuntos */}
      <section aria-labelledby="pieza-medios-titulo" className="flex flex-col gap-3 border-t border-(--glass-line) pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id="pieza-medios-titulo" className="m-0 text-sm font-semibold">
            Medios adjuntos · {mediaCount} / {CONTENIDO_MAX_MEDIA}
          </h3>
          {pieza.puedeEditar && mediaCount < CONTENIDO_MAX_MEDIA && (
            <div className="flex flex-wrap gap-1.5">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="min-h-11 text-xs"
                aria-expanded={selectorAbierto}
                onPress={() => setSelectorAbierto((prev) => !prev)}
              >
                {selectorAbierto ? "Cerrar biblioteca" : "Adjuntar desde biblioteca"}
              </Button>
              {puedeSubirMedios && (
                <Button type="button" size="sm" variant="ghost" className="min-h-11 text-xs" onPress={onIrABiblioteca}>
                  Subir nuevo
                </Button>
              )}
            </div>
          )}
        </div>

        {selectorAbierto && pieza.puedeEditar && (
          <div className="rounded-xl border border-(--glass-line) bg-(--glass-hover) p-3">
            {mediosDisponibles.length === 0 ? (
              <p className="m-0 text-xs text-(--text-secondary)">
                No hay otros medios compatibles disponibles. Sube archivos nuevos en la pestaña «Biblioteca de medios».
              </p>
            ) : (
              <ul aria-label="Medios disponibles para adjuntar" className="m-0 grid list-none grid-cols-1 gap-2 p-0 sm:grid-cols-2">
                {mediosDisponibles.slice(0, 8).map((medio) => (
                  <li key={medio.id} className="flex items-center gap-2 rounded-lg bg-(--surface-raised) p-2">
                    <span className="min-w-0 grow truncate text-xs font-medium">{medio.fileName}</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      className="min-h-11 shrink-0 text-xs"
                      onPress={() => void (async () => {
                        const fallo = await onAdjuntarMedio(medio.id);
                        if (fallo) setErrorForm(fallo);
                      })()}
                    >
                      Adjuntar
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {mediosAdjuntos === null ? (
          <p className="m-0 text-xs text-(--text-muted)">Cargando medios…</p>
        ) : mediosAdjuntos.length === 0 ? (
          <p className="m-0 text-xs text-(--text-secondary)">Esta pieza todavía no tiene medios adjuntos.</p>
        ) : (
          <ul aria-label="Medios de la pieza" className="m-0 grid list-none grid-cols-1 gap-2.5 p-0 sm:grid-cols-2">
            {mediosAdjuntos.map((medio) => {
              const { base, ext } = splitFileName(medio.fileName);
              const esVideo = medio.mimeType.startsWith("video/");
              return (
                <li key={medio.id} className="flex flex-col overflow-hidden rounded-xl border border-(--glass-line) bg-(--surface-subtle)">
                  <div className="aspect-video w-full overflow-hidden">
                    {esVideo ? (
                      <video src={medio.url} controls preload="metadata" aria-label={medio.fileName} className="size-full object-contain" />
                    ) : (
                      <img src={medio.url} alt={medio.fileName} loading="lazy" className="size-full object-cover" />
                    )}
                  </div>
                  <div className="flex items-center gap-2 p-2.5">
                    <span className="flex min-w-0 grow text-xs font-medium">
                      <span className="truncate">{base}</span>
                      {ext && <span className="shrink-0">{ext}</span>}
                    </span>
                    <span className="shrink-0 text-xs text-(--text-muted)">{formatBytes(medio.byteSize)}</span>
                    {pieza.puedeEditar && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="min-h-11 shrink-0 text-xs"
                        onPress={() => void (async () => {
                          const fallo = await onDesadjuntarMedio(medio.id);
                          if (fallo) setErrorForm(fallo);
                        })()}
                      >
                        Quitar
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Comentarios internos */}
      <section aria-labelledby="pieza-comentarios-titulo" className="flex flex-col gap-3 border-t border-(--glass-line) pt-4">
        <h3 id="pieza-comentarios-titulo" className="m-0 text-sm font-semibold">
          Comentarios internos{comentarios ? ` · ${comentarios.length}` : ""}
        </h3>
        {comentarios === null ? (
          <p className="m-0 text-xs text-(--text-muted)">Cargando comentarios…</p>
        ) : comentarios.length === 0 ? (
          <p className="m-0 text-xs text-(--text-secondary)">Sin comentarios aún. Usa este hilo para feedback y aprobaciones.</p>
        ) : (
          <ul aria-label="Hilo de comentarios" className="m-0 flex list-none flex-col gap-2 p-0">
            {comentarios.map((comentario) => (
              <li key={comentario.id} className="flex flex-col gap-1 rounded-xl bg-(--glass-hover) px-3 py-2.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-(--text-primary)">{comentario.authorNombre}</span>
                  <span className="text-(--text-muted)">{formatMomentoHistorial(comentario.createdAt)}</span>
                </div>
                <p className="m-0 text-sm whitespace-pre-wrap text-(--text-primary)">{comentario.body}</p>
                {comentario.puedeEliminar && (
                  <div className="flex justify-end">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="min-h-11 text-xs text-(--status-danger-text)"
                      onPress={() => void (async () => {
                        const fallo = await onEliminarComentario(comentario.id);
                        if (fallo) setErrorComentario(fallo);
                      })()}
                    >
                      Eliminar
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}

        {pieza.puedeEditar && (
          <form onSubmit={(event) => void enviarComentario(event)} className="flex flex-col gap-2">
            <label htmlFor={commentId} className="text-xs font-medium text-(--text-secondary)">Agregar comentario</label>
            <textarea
              id={commentId}
              name="commentBody"
              rows={2}
              maxLength={CONTENIDO_COMMENT_MAX}
              value={nuevoComentario}
              onChange={(event) => { setNuevoComentario(event.target.value); if (errorComentario) setErrorComentario(null); }}
              placeholder="Escribe feedback, cambios o notas para revisión…"
              className="w-full resize-y rounded-xl border border-(--border-control) bg-(--glass-field) p-2.5 text-sm text-(--text-primary) outline-none focus-visible:border-(--accent-primary)"
            />
            {errorComentario && <p role="alert" className="m-0 text-xs text-(--status-danger-text)">{errorComentario}</p>}
            <div className="flex justify-end">
              <Button type="submit" size="sm" variant="secondary" className="min-h-11" isPending={enviandoComentario}>
                {enviandoComentario ? "Enviando…" : "Comentar"}
              </Button>
            </div>
          </form>
        )}
      </section>

      {historial && historial.length > 0 && (
        <details className="border-t border-(--border-subtle) pt-3">
          <summary className="cursor-pointer py-1 text-xs font-semibold text-(--text-secondary)">
            Historial de actividad · {historial.length}
          </summary>
          <ul className="m-0 mt-2 flex list-none flex-col gap-1.5 p-0 text-xs text-(--text-secondary)">
            {historial.map((ev) => (
              <li key={ev.id} className="flex flex-wrap justify-between gap-2">
                <span>{ev.texto}</span>
                <span className="text-(--text-muted) tabular-nums">{formatMomentoHistorial(ev.momento)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      </div>
      )}
    </div>
  );
}
