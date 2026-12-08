"use client";

import { Button, Chip, Input, Label, Switch, TextField } from "@heroui/react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Dialog, Heading, Modal, ModalOverlay, Radio, RadioGroup, Tab, TabList, TabPanel, Tabs } from "react-aria-components";
import { Hubi } from "../components/brand/Hubi";
import {
  CANAL_INFO,
  ESTADO_BADGE_CLASS,
  ESTADO_PIEZA_LABEL,
  MARCA_COLOR_BG,
  type CalendarioCanal,
  type CalendarioColorMarca,
  type CalendarioEstadoPieza,
} from "../calendario/types";
import { formatBytes } from "../contenido/types";
import { Icon } from "../espacio/icons";
import { SegmentedPillTabs } from "../espacio/SegmentedPillTabs";

// Pantalla de Clientes (Fase 2 + Diseño v2): tarjetas cuadradas 1:1 y lobby de marca con datos reales.

export interface MarcaItem {
  id: string;
  nombre: string;
  color: CalendarioColorMarca;
  /** `private`: solo la ve quien la creó. */
  visibilidad: "private" | "workspace";
  archivada: boolean;
  /** La creó la persona actual: solo ella puede cambiar su visibilidad. */
  esMia: boolean;
}

export interface MarcaResumenPieza {
  id: string;
  titulo: string;
  marcaId: string | null;
  canal: CalendarioCanal;
  estado: CalendarioEstadoPieza;
  fecha: string;
  hora: string | null;
  campana: string;
}

export interface MarcaResumenMedio {
  id: string;
  brandId: string | null;
  fileName: string;
  mimeType: string;
  byteSize: number;
  usageCount: number;
  url: string;
  archived: boolean;
}

export interface MarcaFormValores {
  nombre: string;
  color: CalendarioColorMarca;
  visibilidad: "private" | "workspace";
}

/** Resultado de guardar: `null` si salió bien o el mensaje que se muestra en el formulario. */
export type MarcaGuardado = Promise<string | null>;

export interface ClientesPanelProps {
  /** `null` mientras llega la primera carga. */
  marcas: MarcaItem[] | null;
  /** owner/admin: crean, editan y archivan. */
  puedeGestionar: boolean;
  /** Espacio de agencia: las marcas se comparten con el equipo o son privadas. En un espacio personal no aplica. */
  puedeCompartir: boolean;
  error?: string | null | undefined;
  /** Indicador retrasado de recarga (movimiento.md, regla 4). */
  cargando?: boolean | undefined;
  onReintentar?: (() => void) | undefined;
  onCrear: (valores: MarcaFormValores) => MarcaGuardado;
  onEditar: (id: string, valores: MarcaFormValores) => MarcaGuardado;
  onArchivar: (id: string, archivar: boolean) => void;
  /** Enlace al calendario filtrado por la marca. */
  calendarioHref: (id: string) => string;
  /** Piezas reales del espacio para alimentar contadores y el lobby de cada marca. */
  piezas?: readonly MarcaResumenPieza[] | undefined;
  /** Medios reales del espacio para mostrar la galería de la marca en su lobby. */
  medios?: readonly MarcaResumenMedio[] | undefined;
  /** Enlace para abrir una pieza concreta en `/contenido?pieza=...`. */
  contenidoPiezaHref?: ((pieceId: string) => string) | undefined;
  /** Enlace directo al estudio de `/contenido`. */
  contenidoHref?: string | undefined;
}

export const COLORES_MARCA: readonly { id: CalendarioColorMarca; nombre: string }[] = [
  { id: "azul", nombre: "Azul" },
  { id: "arena", nombre: "Arena" },
  { id: "verde", nombre: "Verde" },
  { id: "lila", nombre: "Lila" },
];

const NOMBRE_MAX = 120;
const ESTADOS_ACTIVOS = new Set<CalendarioEstadoPieza>(["idea", "borrador", "revision"]);
type Pestana = "activas" | "archivadas";
type LobbyPestana = "activas" | "aprobaciones" | "medios" | "resumen";
type Formulario = { modo: "crear" } | { modo: "editar"; marca: MarcaItem };

interface MarcaConteos {
  activas: number;
  aprobacion: number;
  publicadas: number;
  medios: number;
}

export function ClientesPanel(props: ClientesPanelProps) {
  const { marcas, puedeGestionar, piezas, medios, contenidoPiezaHref, contenidoHref } = props;
  const [pestana, setPestana] = useState<Pestana>("activas");
  const [formulario, setFormulario] = useState<Formulario | null>(null);
  const [marcaAbiertaId, setMarcaAbiertaId] = useState<string | null>(null);

  const activas = useMemo(() => (marcas ?? []).filter((m) => !m.archivada), [marcas]);
  const archivadas = useMemo(() => (marcas ?? []).filter((m) => m.archivada), [marcas]);
  const pestanaVisible: Pestana = archivadas.length === 0 ? "activas" : pestana;
  useEffect(() => {
    if (archivadas.length === 0 && pestana === "archivadas") setPestana("activas");
  }, [archivadas.length, pestana]);
  const visibles = pestanaVisible === "activas" ? activas : archivadas;

  const marcaAbierta = useMemo(
    () => (marcaAbiertaId ? (marcas ?? []).find((m) => m.id === marcaAbiertaId) ?? null : null),
    [marcaAbiertaId, marcas],
  );

  const conteosPorMarca = useMemo(() => {
    const mapa = new Map<string, MarcaConteos>();
    const asegurar = (id: string) => {
      let entry = mapa.get(id);
      if (!entry) {
        entry = { activas: 0, aprobacion: 0, publicadas: 0, medios: 0 };
        mapa.set(id, entry);
      }
      return entry;
    };
    for (const p of piezas ?? []) {
      if (!p.marcaId) continue;
      const entry = asegurar(p.marcaId);
      if (ESTADOS_ACTIVOS.has(p.estado)) entry.activas += 1;
      else if (p.estado === "publicada") entry.publicadas += 1;
      else entry.aprobacion += 1;
    }
    for (const m of medios ?? []) {
      if (!m.brandId || m.archived) continue;
      asegurar(m.brandId).medios += 1;
    }
    return mapa;
  }, [piezas, medios]);

  const piezasDeMarca = useMemo(
    () => (marcaAbierta ? (piezas ?? []).filter((p) => p.marcaId === marcaAbierta.id) : []),
    [marcaAbierta, piezas],
  );
  const mediosDeMarca = useMemo(
    () => (marcaAbierta ? (medios ?? []).filter((m) => m.brandId === marcaAbierta.id && !m.archived) : []),
    [marcaAbierta, medios],
  );

  return (
    <section aria-labelledby="clientes-titulo" className="hubly-surface-matte hubly-ui-enter flex min-h-96 grow flex-col gap-4 rounded-(--radius-pane) border border-(--border-pane) p-4 shadow-(--shadow-soft) lg:p-5">
      {marcaAbierta ? (
        <MarcaLobby
          marca={marcaAbierta}
          piezas={piezasDeMarca}
          medios={mediosDeMarca}
          puedeGestionar={puedeGestionar}
          puedeCompartir={props.puedeCompartir}
          calendarioHref={props.calendarioHref(marcaAbierta.id)}
          contenidoPiezaHref={contenidoPiezaHref}
          contenidoHref={contenidoHref}
          onVolver={() => setMarcaAbiertaId(null)}
          onEditar={() => setFormulario({ modo: "editar", marca: marcaAbierta })}
          onArchivar={() => props.onArchivar(marcaAbierta.id, !marcaAbierta.archivada)}
        />
      ) : (
        <>
          <header className="flex flex-wrap items-center gap-3">
            <div className="flex min-w-0 grow flex-col">
              <h2 id="clientes-titulo" className="m-0 text-xl font-semibold tracking-(--tracking-tight)">Clientes</h2>
              <p className="m-0 text-sm text-(--text-secondary)">
                {props.puedeCompartir ? "Las marcas con las que trabaja tu equipo." : "Las marcas con las que trabajas."} Cada pieza del calendario puede llevar una.
              </p>
            </div>
            {props.cargando && <span role="status" className="text-xs text-(--text-muted)">Actualizando…</span>}
            {puedeGestionar && marcas !== null && (
              <Button variant="primary" className="hubly-pressable min-h-11 rounded-(--radius-pill)" onPress={() => setFormulario({ modo: "crear" })}>
                Nueva marca
              </Button>
            )}
          </header>

          {props.error && (
            <div role="alert" className="flex flex-wrap items-center gap-3 rounded-(--radius-input) bg-(--status-danger-bg) px-4 py-3 text-sm text-(--status-danger-text)">
              <span className="grow">{props.error}</span>
              {props.onReintentar && (
                <Button variant="ghost" className="min-h-11 font-semibold" onPress={props.onReintentar}>Reintentar</Button>
              )}
            </div>
          )}

          {marcas === null ? (
            !props.error && (
              <ul aria-hidden="true" className="m-0 grid list-none grid-cols-1 gap-4 p-0 sm:grid-cols-2 lg:grid-cols-3">
                {Array.from({ length: 3 }, (_, i) => <li key={i} className="min-h-48 rounded-(--radius-card) bg-(--surface-raised) sm:aspect-square" />)}
              </ul>
            )
          ) : marcas.length === 0 ? (
            <SinMarcas puedeGestionar={puedeGestionar} onCrear={() => setFormulario({ modo: "crear" })} />
          ) : (
            <>
              {archivadas.length > 0 ? (
                <Tabs selectedKey={pestanaVisible} onSelectionChange={(key) => setPestana(key as Pestana)} className="flex grow flex-col gap-4">
                  <TabList aria-label="Mostrar marcas" className="flex flex-nowrap gap-1 self-start overflow-x-auto rounded-(--radius-pill) bg-(--surface-raised) p-1 shadow-(--shadow-soft)">
                    {([["activas", `Activas · ${activas.length}`], ["archivadas", `Archivadas · ${archivadas.length}`]] as const).map(([id, texto]) => (
                      <Tab
                        key={id}
                        id={id}
                        className={({ isSelected, isFocusVisible }) => `hubly-pressable flex min-h-10 shrink-0 cursor-pointer items-center rounded-(--radius-pill) border border-transparent px-4 text-sm outline-none ${isFocusVisible ? "ring-2 ring-(--accent-primary)" : ""} ${isSelected ? "bg-(--action-primary) font-semibold text-(--on-action-primary) shadow-(--shadow-soft)" : "text-(--text-secondary) hover:text-(--text-primary)"}`}
                      >
                        {texto}
                      </Tab>
                    ))}
                  </TabList>
                  <TabPanel id={pestanaVisible} className="flex grow flex-col outline-none">
                    {visibles.length === 0 ? (
                      <div role="status" className="hubly-ui-enter flex grow flex-col items-center justify-center gap-3 py-8 text-center">
                        <Hubi pose="comunidad" tamano={96} decorativo />
                        <p className="m-0 max-w-sm text-sm text-(--text-secondary)">
                          {pestanaVisible === "activas" ? "Todas las marcas están archivadas. Restaura una para volver a usarla." : "No hay marcas archivadas."}
                        </p>
                      </div>
                    ) : (
                      <ul aria-label={pestanaVisible === "activas" ? "Marcas activas" : "Marcas archivadas"} className="m-0 grid list-none grid-cols-1 gap-4 p-0 sm:grid-cols-2 lg:grid-cols-3">
                        {visibles.map((marca) => (
                          <MarcaTarjeta
                            key={marca.id}
                            marca={marca}
                            conteos={conteosPorMarca.get(marca.id)}
                            mostrarConteos={piezas !== undefined || medios !== undefined}
                            puedeGestionar={puedeGestionar}
                            puedeCompartir={props.puedeCompartir}
                            calendarioHref={props.calendarioHref(marca.id)}
                            onAbrir={() => setMarcaAbiertaId(marca.id)}
                            onEditar={() => setFormulario({ modo: "editar", marca })}
                            onArchivar={() => props.onArchivar(marca.id, !marca.archivada)}
                          />
                        ))}
                      </ul>
                    )}
                  </TabPanel>
                </Tabs>
              ) : (
                <ul aria-label="Marcas activas" className="m-0 grid list-none grid-cols-1 gap-4 p-0 sm:grid-cols-2 lg:grid-cols-3">
                  {activas.map((marca) => (
                    <MarcaTarjeta
                      key={marca.id}
                      marca={marca}
                      conteos={conteosPorMarca.get(marca.id)}
                      mostrarConteos={piezas !== undefined || medios !== undefined}
                      puedeGestionar={puedeGestionar}
                      puedeCompartir={props.puedeCompartir}
                      calendarioHref={props.calendarioHref(marca.id)}
                      onAbrir={() => setMarcaAbiertaId(marca.id)}
                      onEditar={() => setFormulario({ modo: "editar", marca })}
                      onArchivar={() => props.onArchivar(marca.id, !marca.archivada)}
                    />
                  ))}
                </ul>
              )}
            </>
          )}
        </>
      )}

      {formulario && (
        <MarcaDialog
          key={formulario.modo === "editar" ? formulario.marca.id : "nueva"}
          formulario={formulario}
          puedeCompartir={props.puedeCompartir}
          onClose={() => setFormulario(null)}
          onGuardar={async (valores) => {
            if (formulario.modo === "crear") {
              const err = await props.onCrear(valores);
              if (!err) setPestana("activas");
              return err;
            }
            return props.onEditar(formulario.marca.id, valores);
          }}
        />
      )}
    </section>
  );
}

function SinMarcas({ puedeGestionar, onCrear }: { puedeGestionar: boolean; onCrear: () => void }) {
  return (
    <div className="flex grow flex-col items-center justify-center gap-3 py-10 text-center">
      <Hubi pose="comunidad" tamano={120} decorativo />
      <h3 className="m-0 text-lg font-semibold">Aún no hay marcas</h3>
      <p className="m-0 max-w-sm text-sm text-(--text-secondary)">
        {puedeGestionar
          ? "Crea la primera marca para organizar el calendario por cliente."
          : "Cuando alguien con permisos de administración cree una marca, aparecerá aquí."}
      </p>
      {puedeGestionar && <Button variant="primary" className="hubly-pressable min-h-11 rounded-(--radius-pill)" onPress={onCrear}>Crear la primera marca</Button>}
    </div>
  );
}

function MarcaTarjeta({ marca, conteos, mostrarConteos, puedeGestionar, puedeCompartir, calendarioHref, onAbrir, onEditar, onArchivar }: {
  marca: MarcaItem;
  conteos: MarcaConteos | undefined;
  mostrarConteos: boolean;
  puedeGestionar: boolean;
  puedeCompartir: boolean;
  calendarioHref: string;
  onAbrir: () => void;
  onEditar: () => void;
  onArchivar: () => void;
}) {
  const tituloId = `marca-${marca.id}`;
  const inicial = marca.nombre.trim().charAt(0).toUpperCase() || "M";
  const activasCount = conteos?.activas ?? 0;
  const aprobacionCount = conteos?.aprobacion ?? 0;
  const mediosCount = conteos?.medios ?? 0;

  return (
    <li
      aria-labelledby={tituloId}
      data-brand-color={marca.color}
      data-marca-card="square"
      className="hubly-card-squircle hubly-card-hover flex min-h-52 flex-col gap-3 border border-(--border-pane) p-5 sm:aspect-square"
    >
      <div className="flex items-start justify-between gap-2">
        <span
          aria-hidden="true"
          className={`flex size-12 shrink-0 items-center justify-center rounded-(--radius-input) border border-(--border-subtle) text-base font-semibold text-(--text-primary) ${MARCA_COLOR_BG[marca.color]}`}
        >
          {inicial}
        </span>
        <div className="flex flex-wrap justify-end gap-1">
          {puedeCompartir && marca.visibilidad === "private" && <Chip size="sm" variant="soft"><Icon name="candado" className="size-3" />Solo tú</Chip>}
          {marca.archivada && <Chip size="sm" variant="soft">Archivada</Chip>}
        </div>
      </div>

      <div className="flex min-w-0 grow flex-col gap-2">
        <h3 id={tituloId} className="m-0 text-base font-semibold">
          <button
            type="button"
            onClick={onAbrir}
            className="w-full cursor-pointer truncate rounded-(--radius-control) border-0 bg-transparent p-0 text-left text-base font-semibold text-(--text-primary) hover:text-(--accent-primary) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--focus-ring-color)"
          >
            {marca.nombre}
          </button>
        </h3>
        {mostrarConteos ? (
          <div className="flex flex-wrap gap-1.5 text-xs text-(--text-secondary)">
            <span className="rounded-(--radius-pill) bg-(--surface-subtle) px-2.5 py-0.5 tabular-nums">
              {activasCount} {activasCount === 1 ? "activa" : "activas"}
            </span>
            {aprobacionCount > 0 && (
              <span className="rounded-(--radius-pill) bg-(--status-warning-bg) px-2.5 py-0.5 font-medium text-(--status-warning-text) tabular-nums">
                {aprobacionCount} en aprobación
              </span>
            )}
            <span className="rounded-(--radius-pill) bg-(--surface-subtle) px-2.5 py-0.5 tabular-nums">
              {mediosCount} {mediosCount === 1 ? "medio" : "medios"}
            </span>
          </div>
        ) : (
          <button
            type="button"
            onClick={onAbrir}
            className="self-start rounded-(--radius-pill) border-0 bg-(--surface-subtle) px-2.5 py-1 text-xs font-medium text-(--text-secondary) hover:bg-(--surface-interactive) hover:text-(--text-primary) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--focus-ring-color)"
          >
            Abrir lobby
          </button>
        )}
      </div>

      <div className="mt-auto flex flex-wrap items-center gap-1 border-t border-(--border-subtle) pt-2.5">
        {!marca.archivada && (
          <a href={calendarioHref} className="hubly-pressable flex min-h-11 items-center rounded-(--radius-pill) px-2.5 text-xs font-semibold text-(--accent-primary) hover:bg-(--hover-acento)">
            Ver en el calendario
          </a>
        )}
        {puedeGestionar && (
          <span className="ml-auto flex gap-1">
            {!marca.archivada && (
              <Button variant="ghost" isIconOnly className="size-11 rounded-(--radius-pill)" aria-label={`Editar ${marca.nombre}`} onPress={onEditar}>
                <Icon name="lapiz" className="size-4" />
              </Button>
            )}
            <Button variant="ghost" className="min-h-11 rounded-(--radius-pill) text-xs" aria-label={`${marca.archivada ? "Restaurar" : "Archivar"} ${marca.nombre}`} onPress={onArchivar}>
              <Icon name={marca.archivada ? "deshacer" : "archivar"} className="size-4" />{marca.archivada ? "Restaurar" : "Archivar"}
            </Button>
          </span>
        )}
      </div>
    </li>
  );
}

function MarcaLobby({
  marca, piezas, medios, puedeGestionar, puedeCompartir, calendarioHref, contenidoPiezaHref, contenidoHref,
  onVolver, onEditar, onArchivar,
}: {
  marca: MarcaItem;
  piezas: readonly MarcaResumenPieza[];
  medios: readonly MarcaResumenMedio[];
  puedeGestionar: boolean;
  puedeCompartir: boolean;
  calendarioHref: string;
  contenidoPiezaHref?: ((pieceId: string) => string) | undefined;
  contenidoHref?: string | undefined;
  onVolver: () => void;
  onEditar: () => void;
  onArchivar: () => void;
}) {
  const [seccion, setSeccion] = useState<LobbyPestana>("activas");
  const piezasActivas = useMemo(() => piezas.filter((p) => ESTADOS_ACTIVOS.has(p.estado)), [piezas]);
  const piezasAprobacion = useMemo(() => piezas.filter((p) => !ESTADOS_ACTIVOS.has(p.estado)), [piezas]);
  const colorNombre = COLORES_MARCA.find((c) => c.id === marca.color)?.nombre ?? marca.color;
  const inicial = marca.nombre.trim().charAt(0).toUpperCase() || "M";

  const renderListaPiezas = (lista: readonly MarcaResumenPieza[], vacio: string) => (
    lista.length === 0 ? (
      <div className="hubly-card-squircle border border-(--border-pane) px-5 py-8 text-center text-sm text-(--text-secondary)">
        {vacio}
      </div>
    ) : (
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {lista.map((pieza) => {
          const contenido = (
            <div className="flex w-full min-w-0 flex-wrap items-center gap-2">
              <span className="min-w-0 grow truncate text-sm font-semibold text-(--text-primary)">{pieza.titulo}</span>
              {pieza.campana && <span className="rounded-(--radius-pill) bg-(--surface-subtle) px-2 py-0.5 text-xs text-(--text-secondary)">{pieza.campana}</span>}
              <span className="rounded-(--radius-pill) bg-(--surface-subtle) px-2 py-0.5 text-xs font-medium text-(--text-secondary)">{CANAL_INFO[pieza.canal].abbr}</span>
              <span className={`rounded-(--radius-pill) px-2.5 py-0.5 text-xs font-semibold ${ESTADO_BADGE_CLASS[pieza.estado]}`}>
                {ESTADO_PIEZA_LABEL[pieza.estado]}
              </span>
              <span className="shrink-0 text-xs text-(--text-muted) tabular-nums">{pieza.fecha}</span>
            </div>
          );
          return (
            <li key={pieza.id}>
              {contenidoPiezaHref ? (
                <a
                  href={contenidoPiezaHref(pieza.id)}
                  className="hubly-card-squircle hubly-pressable flex min-h-14 items-center border border-(--border-pane) px-4 py-3 text-left no-underline hover:border-(--border-default) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--focus-ring-color)"
                >
                  {contenido}
                </a>
              ) : (
                <div className="hubly-card-squircle flex min-h-14 items-center border border-(--border-pane) px-4 py-3">
                  {contenido}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    )
  );

  return (
    <div data-marca-lobby={marca.id} className="hubly-flow-in flex grow flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3 border-b border-(--border-subtle) pb-4">
        <Button
          type="button"
          variant="ghost"
          className="hubly-pressable min-h-11 gap-1.5 rounded-(--radius-pill) px-3 text-sm"
          onPress={onVolver}
        >
          <Icon name="chevron" className="size-4 rotate-180" />
          Todas las marcas
        </Button>
        <div className="flex min-w-0 grow items-center gap-3">
          <span
            aria-hidden="true"
            className={`flex size-11 shrink-0 items-center justify-center rounded-(--radius-input) border border-(--border-subtle) text-base font-semibold text-(--text-primary) ${MARCA_COLOR_BG[marca.color]}`}
          >
            {inicial}
          </span>
          <div className="flex min-w-0 grow flex-col">
            <h2 id="clientes-titulo" className="m-0 truncate text-xl font-semibold tracking-(--tracking-tight)">{marca.nombre}</h2>
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-(--text-secondary)">
              <span>{colorNombre}</span>
              {puedeCompartir && <span>· {marca.visibilidad === "private" ? "Solo tú" : "Compartida con la agencia"}</span>}
              {marca.archivada && <span>· Archivada</span>}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {!marca.archivada && (
            <a href={calendarioHref} className="hubly-pressable inline-flex min-h-11 items-center rounded-(--radius-pill) bg-(--surface-raised) px-3.5 text-xs font-semibold text-(--accent-primary) shadow-(--shadow-soft) hover:bg-(--hover-acento)">
              Ver en el calendario
            </a>
          )}
          {contenidoHref && (
            <a href={contenidoHref} className="hubly-pressable inline-flex min-h-11 items-center rounded-(--radius-pill) bg-(--surface-raised) px-3.5 text-xs font-semibold text-(--text-primary) shadow-(--shadow-soft) hover:bg-(--surface-interactive)">
              Ir a Contenido
            </a>
          )}
          {puedeGestionar && (
            <>
              {!marca.archivada && (
                <Button variant="outline" className="hubly-pressable min-h-11 rounded-(--radius-pill) text-xs" onPress={onEditar}>
                  <Icon name="lapiz" className="size-3.5" /> Editar
                </Button>
              )}
              <Button variant="ghost" className="hubly-pressable min-h-11 rounded-(--radius-pill) text-xs" onPress={onArchivar}>
                <Icon name={marca.archivada ? "deshacer" : "archivar"} className="size-3.5" /> {marca.archivada ? "Restaurar" : "Archivar"}
              </Button>
            </>
          )}
        </div>
      </div>

      <SegmentedPillTabs<LobbyPestana>
        label={`Secciones de ${marca.nombre}`}
        mode="tablist"
        idPrefix="marca-lobby"
        value={seccion}
        onChange={setSeccion}
        className="border border-(--border-pane) bg-(--surface-canvas)"
        options={[
          { id: "activas", label: "Piezas activas", count: piezasActivas.length },
          { id: "aprobaciones", label: "Aprobaciones y publicadas", count: piezasAprobacion.length },
          { id: "medios", label: "Medios", count: medios.length },
          { id: "resumen", label: "Resumen" },
        ]}
      />

      {seccion === "activas" && (
        <div role="tabpanel" id="marca-lobby-panel-activas" aria-labelledby="marca-lobby-tab-activas">
          {renderListaPiezas(piezasActivas, "Esta marca no tiene piezas en idea, borrador o revisión.")}
        </div>
      )}

      {seccion === "aprobaciones" && (
        <div role="tabpanel" id="marca-lobby-panel-aprobaciones" aria-labelledby="marca-lobby-tab-aprobaciones">
          {renderListaPiezas(piezasAprobacion, "Todavía no hay piezas en aprobación o publicadas para esta marca.")}
        </div>
      )}

      {seccion === "medios" && (
        <div role="tabpanel" id="marca-lobby-panel-medios" aria-labelledby="marca-lobby-tab-medios">
          {medios.length === 0 ? (
            <div className="hubly-card-squircle border border-(--border-pane) px-5 py-8 text-center text-sm text-(--text-secondary)">
              Esta marca todavía no tiene medios asociados en la biblioteca.
            </div>
          ) : (
            <ul aria-label={`Medios de ${marca.nombre}`} className="m-0 grid list-none grid-cols-1 gap-3 p-0 sm:grid-cols-2 lg:grid-cols-3">
              {medios.map((medio) => (
                <li key={medio.id} className="hubly-card-squircle flex flex-col overflow-hidden border border-(--border-pane)">
                  <div className="aspect-video w-full overflow-hidden bg-(--surface-subtle)">
                    {medio.mimeType.startsWith("video/") ? (
                      <video src={medio.url} controls preload="metadata" playsInline aria-label={medio.fileName} className="size-full object-contain" />
                    ) : (
                      <img src={medio.url} alt={medio.fileName} loading="lazy" className="size-full object-cover" />
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 text-xs">
                    <span className="min-w-0 truncate font-medium text-(--text-primary)">{medio.fileName}</span>
                    <span className="shrink-0 text-(--text-muted) tabular-nums">{formatBytes(medio.byteSize)}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {seccion === "resumen" && (
        <div role="tabpanel" id="marca-lobby-panel-resumen" aria-labelledby="marca-lobby-tab-resumen" className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="hubly-card-squircle flex flex-col gap-1 border border-(--border-pane) p-4">
            <span className="text-xs font-medium text-(--text-muted)">Piezas activas</span>
            <span className="text-2xl font-semibold text-(--text-primary) tabular-nums">{piezasActivas.length}</span>
          </div>
          <div className="hubly-card-squircle flex flex-col gap-1 border border-(--border-pane) p-4">
            <span className="text-xs font-medium text-(--text-muted)">Aprobaciones y publicadas</span>
            <span className="text-2xl font-semibold text-(--text-primary) tabular-nums">{piezasAprobacion.length}</span>
          </div>
          <div className="hubly-card-squircle flex flex-col gap-1 border border-(--border-pane) p-4">
            <span className="text-xs font-medium text-(--text-muted)">Medios en biblioteca</span>
            <span className="text-2xl font-semibold text-(--text-primary) tabular-nums">{medios.length}</span>
          </div>
        </div>
      )}
    </div>
  );
}

function MarcaDialog({ formulario, puedeCompartir, onClose, onGuardar }: {
  formulario: Formulario; puedeCompartir: boolean; onClose: () => void; onGuardar: (valores: MarcaFormValores) => MarcaGuardado;
}) {
  const inicial = formulario.modo === "editar" ? formulario.marca : null;
  const [nombre, setNombre] = useState(inicial?.nombre ?? "");
  const [color, setColor] = useState<CalendarioColorMarca>(inicial?.color ?? "azul");
  const [privada, setPrivada] = useState(inicial?.visibilidad === "private");
  const [error, setError] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);
  // Solo quien creó la marca puede cambiar su visibilidad (lo valida también el servidor).
  const puedeCambiarVisibilidad = !inicial || inicial.esMia;
  // Privatizar una marca compartida desvincula las piezas del equipo que la usan (trigger de D1): se avisa antes de guardar.
  const privatizaCompartida = puedeCompartir && inicial?.visibilidad === "workspace" && privada;

  async function enviar(event: FormEvent) {
    event.preventDefault();
    if (guardando) return;
    const limpio = nombre.trim();
    if (!limpio) { setError("Escribe el nombre de la marca."); return; }
    setGuardando(true);
    setError(null);
    const resultado = await onGuardar({ nombre: limpio, color, visibilidad: privada ? "private" : "workspace" }).catch(() => "No se pudo guardar la marca. Inténtalo de nuevo.");
    setGuardando(false);
    if (resultado) setError(resultado); else onClose();
  }

  return (
    <ModalOverlay isOpen onOpenChange={(open) => { if (!open && !guardando) onClose(); }} isDismissable={!guardando} className="hubly-modal-overlay fixed inset-0 z-50 bg-(--glass-hover) backdrop-blur-xs">
      <Modal className="hubly-pop hubly-modal max-w-md">
        <Dialog className="hubly-pop-surface flex flex-col overflow-hidden rounded-(--radius-modal) border border-(--border-pane) text-(--text-primary) shadow-(--shadow-modal) outline-none">
          <form onSubmit={(event) => void enviar(event)} className="flex min-h-0 flex-col">
            <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 pt-5 pb-3">
              <Heading slot="title" className="m-0 text-lg font-semibold">{inicial ? "Editar marca" : "Nueva marca"}</Heading>
              <TextField value={nombre} onChange={setNombre} maxLength={NOMBRE_MAX} isRequired autoFocus>
                <Label>Nombre</Label>
                <Input placeholder="Por ejemplo, Café Aurora" />
              </TextField>
              <div className="flex flex-col gap-2">
                <span id="marca-color-label" className="text-sm font-medium">Color</span>
                <RadioGroup aria-labelledby="marca-color-label" orientation="horizontal" value={color} onChange={(v) => setColor(v as CalendarioColorMarca)} className="flex gap-2">
                  {COLORES_MARCA.map((opcion) => (
                    <Radio key={opcion.id} value={opcion.id} aria-label={opcion.nombre}
                      className={({ isSelected, isFocusVisible }) => `hubly-pressable flex size-11 cursor-pointer items-center justify-center rounded-(--radius-input) border-2 outline-none ${isFocusVisible ? "ring-2 ring-(--accent-primary)" : ""} ${isSelected ? "border-(--accent-primary)" : "border-transparent hover:border-(--glass-line-strong)"}`}>
                      <span aria-hidden="true" className={`size-8 rounded-(--radius-control) border border-(--glass-line-strong) ${MARCA_COLOR_BG[opcion.id]}`} />
                    </Radio>
                  ))}
                </RadioGroup>
              </div>
              {!puedeCompartir ? null : puedeCambiarVisibilidad ? (
                <Switch size="sm" isSelected={privada} onChange={setPrivada}>
                  <Switch.Content className="flex min-h-11 flex-row items-center gap-2 text-sm">
                    <Switch.Control><Switch.Thumb /></Switch.Control>
                    <span className="flex flex-col">
                      <span>Solo yo la veo</span>
                      <span className="text-xs text-(--text-muted)">Las piezas compartidas con el equipo no pueden usar una marca privada.</span>
                    </span>
                  </Switch.Content>
                </Switch>
              ) : (
                <p className="m-0 text-xs text-(--text-muted)">Solo quien creó la marca puede cambiar quién la ve.</p>
              )}
              {privatizaCompartida && (
                <p role="status" className="m-0 rounded-(--radius-input) bg-(--surface-subtle) px-3 py-2 text-sm">
                  Al hacerla privada, las piezas del equipo que la usan quedarán sin marca. Tus piezas privadas la conservan.
                </p>
              )}
              {error && <p role="alert" className="hubly-pop m-0 text-sm text-(--status-danger-text)">{error}</p>}
            </div>
            <div className="flex shrink-0 justify-end gap-2 border-t border-(--border-subtle) px-5 py-3">
              <Button variant="ghost" className="min-h-11 rounded-(--radius-pill)" isDisabled={guardando} onPress={onClose}>Cancelar</Button>
              <Button type="submit" variant="primary" className="hubly-pressable min-h-11 rounded-(--radius-pill)" isPending={guardando}>{guardando ? "Guardando…" : inicial ? "Guardar" : "Crear marca"}</Button>
            </div>
          </form>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
