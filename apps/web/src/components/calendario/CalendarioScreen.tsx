"use client";
import { contentPiecePermissions, getNextContentStatuses, type Brand, type ContentPiece, type ContentPieceEvent, type ContentWorkspaceSnapshot } from "@hubly/application";
import { contentChannelSchema, contentV1StatusSchema } from "@hubly/contracts";
import {
  CANAL_INFO, CalendarioBarra, CalendarioLista, CalendarioMes, CalendarioSemana, ESTADO_PIEZA_LABEL, PiezaDetalleDialog, PiezaFormDialog, calendarioRango, moverAnclaCalendario,
  tituloPeriodoCalendario, vistaCalendarioPorDefecto,
  type CalendarioEstadoPieza, type CalendarioFiltroClave, type CalendarioFiltroOpcion, type CalendarioPiezaItem, type CalendarioVista, type PiezaFormValores,
} from "@hubly/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createContentPieceAction, deleteContentPieceAction, loadContentPieceDetailAction, loadContentSnapshotAction, rescheduleContentPieceAction,
  transitionContentPieceStatusAction, updateContentPieceAction, type ContentActionResult,
} from "../../actions/content";
import { createIndicadorCarga } from "../indicador-carga";
import { createLatestWins } from "../latest-wins";
import { parseCalendarioUrl, serializeCalendarioUrl, toContentFilter, type CalendarioUrlState } from "./calendario-url";
import { crearPiezaInput, describirEvento, guardarEdicionPieza, valoresDesdePieza, valoresNuevaPieza } from "./pieza-edicion";

export interface CalendarioScreenProps {
  workspaceId: string;
  /** Hoy en la zona horaria de la persona (lo calcula el servidor). */
  todayDate: string;
  currentUserId: string;
  /** Solo en una agencia se puede compartir una pieza con el equipo. */
  workspaceKind: "personal" | "agency";
}

type Formulario = { modo: "crear"; valores: PiezaFormValores } | { modo: "editar"; valores: PiezaFormValores; piece: ContentPiece };

const FALLO_GENERICO = "No se pudo guardar. Revisa tu conexión e inténtalo de nuevo.";
/** Una Server Action que no llega (red caída) se trata como un fallo con mensaje, igual que uno del servidor. */
const intentar = <T,>(accion: Promise<ContentActionResult<T>>): Promise<ContentActionResult<T>> =>
  accion.catch(() => ({ ok: false, code: "INTERNAL", message: FALLO_GENERICO }));

const VALORES_VACIOS = valoresNuevaPieza("", "");

/** Una pieza del servicio editorial, lista para los componentes del calendario. */
export function toPiezaItem(piece: ContentPiece, brands: ReadonlyMap<string, Brand>, nombres: ReadonlyMap<string, string>): CalendarioPiezaItem {
  const brand = piece.brandId ? brands.get(piece.brandId) : undefined;
  return {
    id: piece.id, titulo: piece.title, marcaId: piece.brandId, marcaNombre: brand?.name ?? null, marcaColor: brand?.color ?? null,
    canal: piece.channel, estado: piece.status, fecha: piece.plannedDate, hora: piece.plannedTime, campana: piece.campaign || null,
    responsableNombre: piece.assigneeId ? nombres.get(piece.assigneeId) ?? null : null, visibilidad: piece.visibility,
  };
}

/**
 * Qué datos se pueden mostrar: los de la consulta actual o, mientras llega la nueva, los anteriores (movimiento.md, regla 5).
 * Si la consulta nueva falla, los de otro periodo o filtro no se quedan bajo el título nuevo.
 */
export function datosVisibles<T>(snapshot: T | null, claveSnapshot: string | null, claveActual: string, cargando: boolean): T | null {
  if (snapshot === null) return null;
  return claveSnapshot === claveActual || cargando ? snapshot : null;
}

export function memberName(member: ContentWorkspaceSnapshot["members"][number], currentUserId: string): string {
  if (member.userId === currentUserId) return "Tú";
  return member.displayName?.trim() || member.email?.split("@")[0] || "Persona del equipo";
}

/**
 * Calendario editorial del piloto (ADR 0011, #196): mes, semana o lista con filtros en la URL.
 * Lee con `loadContentSnapshotAction`; si el espacio cambia, el componente se monta de nuevo (key) y nunca muestra datos del anterior.
 */
export function CalendarioScreen({ workspaceId, todayDate, currentUserId, workspaceKind }: CalendarioScreenProps) {
  const [url, setUrl] = useState<CalendarioUrlState>(() => (typeof window === "undefined" ? { vista: "mes", fecha: null, filtros: {} } : parseCalendarioUrl(window.location.search, vistaCalendarioPorDefecto())));
  const [guardado, setGuardado] = useState<ContentWorkspaceSnapshot | null>(null);
  const [claveGuardado, setClaveGuardado] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cargando, setCargando] = useState(false);
  const [indicador, setIndicador] = useState(false);
  const latestWins = useRef(createLatestWins());
  const [reintento, setReintento] = useState(0);
  const recargar = useCallback(() => setReintento((n) => n + 1), []);

  const [detalleId, setDetalleId] = useState<string | null>(null);
  const [detalle, setDetalle] = useState<{ piece: ContentPiece; events: ContentPieceEvent[] | null } | null>(null);
  const [formulario, setFormulario] = useState<Formulario | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [accionError, setAccionError] = useState<string | null>(null);
  const detalleLatest = useRef(createLatestWins());

  const ancla = url.fecha ?? todayDate;
  const rango = useMemo(() => calendarioRango(url.vista, ancla), [url.vista, ancla]);
  const filtro = useMemo(() => toContentFilter(url.filtros, rango), [url.filtros, rango]);
  const clave = useMemo(() => JSON.stringify(filtro), [filtro]);
  const snapshot = datosVisibles(guardado, claveGuardado, clave, cargando);

  useEffect(() => {
    const onPopState = () => setUrl(parseCalendarioUrl(window.location.search, vistaCalendarioPorDefecto()));
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    setCargando(true);
    void latestWins.current(async (isCurrent) => {
      const result = await loadContentSnapshotAction(workspaceId, filtro).catch(() => null);
      if (!isCurrent()) return;
      if (result?.ok) { setGuardado(result.data); setClaveGuardado(clave); setError(null); } else { setError(result && !result.ok ? result.message : "No se pudo cargar el calendario."); }
    }, () => setCargando(false));
  }, [workspaceId, filtro, clave, reintento]);

  const controlIndicador = useRef<ReturnType<typeof createIndicadorCarga> | null>(null);
  useEffect(() => {
    const control = createIndicadorCarga(setIndicador);
    controlIndicador.current = control;
    return () => control.destruir();
  }, []);
  useEffect(() => {
    if (cargando) controlIndicador.current?.iniciar(); else controlIndicador.current?.terminar();
  }, [cargando]);

  const navegar = useCallback((next: CalendarioUrlState) => {
    setUrl(next);
    window.history.pushState(window.history.state, "", `${window.location.pathname}${serializeCalendarioUrl(next, window.location.search, vistaCalendarioPorDefecto())}`);
  }, []);

  const brands = useMemo(() => new Map((snapshot?.brands ?? []).map((brand) => [brand.id, brand])), [snapshot]);
  const nombres = useMemo(() => new Map((snapshot?.members ?? []).map((member) => [member.userId, memberName(member, currentUserId)])), [snapshot, currentUserId]);
  const piezas = useMemo(() => (snapshot?.pieces ?? []).map((piece) => toPiezaItem(piece, brands, nombres)), [snapshot, brands, nombres]);

  const opciones = useMemo<Record<CalendarioFiltroClave, CalendarioFiltroOpcion[]>>(() => ({
    marca: (snapshot?.brands ?? []).filter((brand) => !brand.archivedAt).map((brand) => ({ id: brand.id, nombre: brand.name })),
    canal: contentChannelSchema.options.map((canal) => ({ id: canal, nombre: CANAL_INFO[canal].label })),
    estado: contentV1StatusSchema.options.map((estado) => ({ id: estado, nombre: ESTADO_PIEZA_LABEL[estado] })),
    responsable: (snapshot?.members ?? []).length > 1 ? (snapshot?.members ?? []).map((member) => ({ id: member.userId, nombre: memberName(member, currentUserId) })) : [],
    campana: (snapshot?.campaigns ?? []).map((campana) => ({ id: campana, nombre: campana })),
  }), [snapshot, currentUserId]);

  const rol = snapshot?.members.find((member) => member.userId === currentUserId)?.role ?? null;
  const actor = { userId: currentUserId, role: rol };
  // Crear equivale a poder editar una pieza privada propia: lectores no crean (misma regla que el servicio).
  const puedeCrear = contentPiecePermissions({ visibility: "private", createdBy: currentUserId }, actor).canEdit;

  /** `fresca`: la pieza que acaba de devolver el servidor, para no mostrar la versión anterior mientras llega el historial. */
  const abrirDetalle = useCallback((pieceId: string, fresca?: ContentPiece) => {
    setDetalleId(pieceId);
    setDetalle(fresca ? { piece: fresca, events: null } : null);
    setAccionError(null);
    void detalleLatest.current(async (isCurrent) => {
      const result = await loadContentPieceDetailAction(workspaceId, pieceId).catch(() => null);
      if (!isCurrent()) return;
      if (result?.ok) setDetalle(result.data);
      else setAccionError(result && !result.ok ? result.message : "No se pudo cargar el historial.");
    }, () => undefined);
  }, [workspaceId]);
  const cerrarDetalle = () => { setDetalleId(null); setDetalle(null); setAccionError(null); };

  const piezaDetalle = detalle?.piece.id === detalleId ? detalle?.piece : snapshot?.pieces.find((piece) => piece.id === detalleId);
  const permisos = piezaDetalle ? contentPiecePermissions(piezaDetalle, actor) : null;

  const abrirCrear = (fecha: string = todayDate) => { setAccionError(null); setFormulario({ modo: "crear", valores: valoresNuevaPieza(fecha, currentUserId) }); };
  const abrirEditar = (piece: ContentPiece) => { setAccionError(null); setDetalleId(null); setFormulario({ modo: "editar", valores: valoresDesdePieza(piece), piece }); };

  const ejecutar = async (tarea: () => Promise<string | null>) => {
    setOcupado(true);
    setAccionError(null);
    try {
      const fallo = await tarea();
      if (fallo) setAccionError(fallo);
    } finally {
      setOcupado(false);
    }
  };

  const guardar = (valores: PiezaFormValores) => void ejecutar(async () => {
    if (!formulario) return null;
    if (formulario.modo === "crear") {
      const result = await intentar(createContentPieceAction(workspaceId, crearPiezaInput(valores)));
      if (!result.ok) return result.message;
      setFormulario(null);
      // Si la pieza cae fuera del periodo visible, el calendario va a su fecha para que se vea dónde quedó.
      if (valores.fecha < rango.from || valores.fecha > rango.to) navegar({ ...url, fecha: valores.fecha });
      else recargar();
      return null;
    }
    const { piece: fresca, error: fallo } = await guardarEdicionPieza(formulario.piece, valores, {
      actualizar: (input) => intentar(updateContentPieceAction(workspaceId, input)),
      reprogramar: (input) => intentar(rescheduleContentPieceAction(workspaceId, input)),
    });
    if (fallo) {
      // Lo que sí se guardó pasa a ser la base: reintentar solo envía lo que falta, con lo que la persona escribió.
      if (fresca !== formulario.piece) { setFormulario({ modo: "editar", valores, piece: fresca }); recargar(); }
      return fallo;
    }
    setFormulario(null);
    recargar();
    abrirDetalle(fresca.id, fresca);
    return null;
  });

  const cambiarEstado = (estado: CalendarioEstadoPieza) => void ejecutar(async () => {
    if (!piezaDetalle) return null;
    const status = getNextContentStatuses(piezaDetalle.status).find((siguiente) => siguiente === estado);
    if (!status) return null;
    const result = await intentar(transitionContentPieceStatusAction(workspaceId, { pieceId: piezaDetalle.id, status }));
    if (!result.ok) return result.message;
    recargar();
    abrirDetalle(result.data.id, result.data);
    return null;
  });

  const eliminar = () => void ejecutar(async () => {
    if (!piezaDetalle) return null;
    const result = await intentar(deleteContentPieceAction(workspaceId, { pieceId: piezaDetalle.id }));
    if (!result.ok) return result.message;
    cerrarDetalle();
    recargar();
    return null;
  });

  const marcasFormulario = useMemo(() => (snapshot?.brands ?? []).map((brand) => ({
    id: brand.id, nombre: brand.name, compartida: brand.visibility === "workspace", archivada: Boolean(brand.archivedAt),
  })), [snapshot]);
  const personasFormulario = useMemo(() => (snapshot?.members ?? []).map((member) => ({ id: member.userId, nombre: memberName(member, currentUserId) })), [snapshot, currentUserId]);

  const vacio = snapshot !== null && piezas.length === 0;
  const hayFiltros = Object.values(url.filtros).some(Boolean);

  return (
    <section aria-labelledby="calendario-titulo" className="hubly-glass hubly-enter flex min-h-96 grow flex-col gap-4 rounded-2xl p-4 lg:p-5">
      <h1 id="calendario-titulo" className="sr-only">Calendario editorial</h1>
      <CalendarioBarra
        titulo={tituloPeriodoCalendario(url.vista, ancla)}
        vista={url.vista}
        filtros={url.filtros}
        opciones={opciones}
        cargando={indicador}
        onVista={(vista: CalendarioVista) => navegar({ ...url, vista })}
        onAnterior={() => navegar({ ...url, fecha: moverAnclaCalendario(url.vista, ancla, -1) })}
        onSiguiente={() => navegar({ ...url, fecha: moverAnclaCalendario(url.vista, ancla, 1) })}
        onHoy={() => navegar({ ...url, fecha: null })}
        onFiltro={(clave, valor) => navegar({ ...url, filtros: { ...url.filtros, [clave]: valor ?? undefined } })}
        onLimpiarFiltros={() => navegar({ ...url, filtros: {} })}
        onNuevaPieza={puedeCrear ? () => abrirCrear(url.fecha ?? todayDate) : undefined}
      />
      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl bg-(--glass-hover) px-4 py-3 text-sm">
          <span className="grow">{error}</span>
          <button type="button" className="min-h-11 rounded-xl px-3 font-semibold text-(--accent-primary) hover:bg-(--hover-acento)" onClick={recargar}>Reintentar</button>
        </div>
      )}
      {snapshot === null ? (
        error ? null : url.vista === "lista" ? (
          <div aria-hidden="true" className="flex min-h-80 grow flex-col gap-3">
            {Array.from({ length: 3 }, (_, i) => <div key={i} className="min-h-24 rounded-xl bg-(--glass-hover)" />)}
          </div>
        ) : (
          <div aria-hidden="true" className="grid min-h-80 grow grid-cols-7 gap-2">
            {Array.from({ length: url.vista === "semana" ? 7 : 35 }, (_, i) => <div key={i} className="min-h-16 rounded-xl bg-(--glass-hover)" />)}
          </div>
        )
      ) : url.vista === "lista" ? (
        <CalendarioLista
          piezas={piezas}
          todayDate={todayDate}
          canEdit={puedeCrear}
          onSelectPieza={abrirDetalle}
          onCreatePieza={(fecha) => abrirCrear(fecha)}
          emptyTitle={hayFiltros ? "Ninguna pieza coincide con los filtros" : "Sin piezas en estas fechas"}
          emptyMessage={hayFiltros ? "Prueba con otros filtros o quítalos para ver todo el periodo." : "Las piezas que planees para este periodo aparecerán aquí."}
        />
      ) : url.vista === "semana" ? (
        <CalendarioSemana anchorDate={ancla} todayDate={todayDate} piezas={piezas} canEdit={puedeCrear} onSelectPieza={abrirDetalle} onCreateOnDate={abrirCrear} />
      ) : (
        <CalendarioMes anchorDate={ancla} todayDate={todayDate} piezas={piezas} canEdit={puedeCrear} onSelectPieza={abrirDetalle} onCreateOnDate={abrirCrear} />
      )}
      {vacio && url.vista !== "lista" && (
        <p role="status" className="m-0 text-center text-sm text-(--text-secondary)">
          {hayFiltros ? "Ninguna pieza coincide con los filtros en este periodo." : "Sin piezas en este periodo."}
        </p>
      )}
      <PiezaDetalleDialog
        pieza={piezaDetalle ? { ...toPiezaItem(piezaDetalle, brands, nombres), brief: piezaDetalle.brief } : null}
        historial={detalle?.piece.id === detalleId && detalle.events ? detalle.events.map((event) => describirEvento(event, nombres)) : null}
        siguientesEstados={permisos?.canEdit && piezaDetalle ? getNextContentStatuses(piezaDetalle.status) : []}
        puedeEditar={permisos?.canEdit ?? false}
        puedeEliminar={permisos?.canDelete ?? false}
        ocupado={ocupado}
        error={formulario ? null : accionError}
        onCambiarEstado={cambiarEstado}
        onEditar={() => piezaDetalle && abrirEditar(piezaDetalle)}
        onEliminar={eliminar}
        onCerrar={cerrarDetalle}
      />
      <PiezaFormDialog
        isOpen={formulario !== null}
        modo={formulario?.modo ?? "crear"}
        valoresIniciales={formulario?.valores ?? VALORES_VACIOS}
        marcas={marcasFormulario}
        personas={personasFormulario}
        usuarioId={currentUserId}
        puedeCompartir={workspaceKind === "agency"}
        puedeCambiarVisibilidad={formulario?.modo === "editar" ? contentPiecePermissions(formulario.piece, actor).canChangeVisibility : true}
        guardando={ocupado}
        error={formulario ? accionError : null}
        onGuardar={guardar}
        onCerrar={() => { setFormulario(null); setAccionError(null); }}
      />
    </section>
  );
}
