"use client";
import { contentPiecePermissions, getNextContentStatuses, type Brand, type ContentPiece, type ContentPieceEvent, type ContentWorkspaceSnapshot } from "@hubly/application";
import { contentChannelSchema, contentV1StatusSchema } from "@hubly/contracts";
import {
  CANAL_INFO, CalendarioAviso, ROLE_LABEL, CalendarioBarra, CalendarioLista, CalendarioMes, CalendarioSemana, ESTADO_PIEZA_LABEL, PiezaDetalleDialog, PiezaFormDialog, calendarioRango, formatCalendarioDateLong, moverAnclaCalendario,
  tituloPeriodoCalendario, vistaCalendarioPorDefecto,
  type CalendarioAvisoProps, type CalendarioEstadoPieza, type CalendarioFiltroClave, type CalendarioFiltroOpcion, type CalendarioPiezaItem, type CalendarioVista, type PiezaFormValores,
} from "@hubly/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createContentPieceAction, deleteContentPieceAction, loadContentPieceDetailAction, loadContentSnapshotAction, rescheduleContentPieceAction,
  transitionContentPieceStatusAction, updateContentPieceAction, type ContentActionResult,
} from "../../actions/content";
import { createLatestWins } from "../latest-wins";
import { parseCalendarioUrl, serializeCalendarioUrl, toContentFilter, type CalendarioUrlState } from "./calendario-url";
import { cambiosDePieza, crearPiezaInput, describirEvento, valoresDesdePieza, valoresNuevaPieza } from "./pieza-edicion";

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

/** Ningún indicador de carga antes de ~300 ms (docs/diseno/movimiento.md, regla 4). */
const INDICADOR_DELAY_MS = 300;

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
 * Nombre de cada persona del espacio para el calendario: «Tú», su nombre visible o su correo. Sin ninguno de los dos
 * (el servicio no expone correos), se usa su rol y, si varias comparten rol, un número: nunca dos personas iguales ni su id.
 */
export function memberNames(members: ContentWorkspaceSnapshot["members"], currentUserId: string): Map<string, string> {
  const sinNombre = new Map<string, number>();
  const porRol = members.reduce((cuenta, m) => (m.userId !== currentUserId && !m.displayName?.trim() && !m.email ? cuenta.set(m.role, (cuenta.get(m.role) ?? 0) + 1) : cuenta), new Map<string, number>());
  return new Map(members.map((member) => {
    if (member.userId === currentUserId) return [member.userId, "Tú"];
    const nombre = member.displayName?.trim() || member.email?.split("@")[0];
    if (nombre) return [member.userId, nombre];
    const n = (sinNombre.get(member.role) ?? 0) + 1;
    sinNombre.set(member.role, n);
    return [member.userId, `Persona del equipo · ${ROLE_LABEL[member.role]}${(porRol.get(member.role) ?? 0) > 1 ? ` ${n}` : ""}`];
  }));
}

/**
 * Calendario editorial del piloto (ADR 0011, #196): mes, semana o lista con filtros en la URL.
 * Lee con `loadContentSnapshotAction`; si el espacio cambia, el componente se monta de nuevo (key) y nunca muestra datos del anterior.
 */
export function CalendarioScreen({ workspaceId, todayDate, currentUserId, workspaceKind }: CalendarioScreenProps) {
  const [url, setUrl] = useState<CalendarioUrlState>(() => (typeof window === "undefined" ? { vista: "mes", fecha: null, filtros: {} } : parseCalendarioUrl(window.location.search, vistaCalendarioPorDefecto())));
  const [snapshot, setSnapshot] = useState<ContentWorkspaceSnapshot | null>(null);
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
  const [aviso, setAviso] = useState<Omit<CalendarioAvisoProps, "onCerrar"> | null>(null);
  // Deshacer y Reintentar se pulsan renders después: leen la foto vigente, no la del momento en que se creó el aviso.
  const snapshotRef = useRef<ContentWorkspaceSnapshot | null>(null);
  useEffect(() => { snapshotRef.current = snapshot; }, [snapshot]);

  const ancla = url.fecha ?? todayDate;
  const rango = useMemo(() => calendarioRango(url.vista, ancla), [url.vista, ancla]);
  const filtro = useMemo(() => toContentFilter(url.filtros, rango), [url.filtros, rango]);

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
      if (result?.ok) { setSnapshot(result.data); setError(null); } else { setError(result && !result.ok ? result.message : "No se pudo cargar el calendario."); }
    }, () => setCargando(false));
  }, [workspaceId, filtro, reintento]);

  useEffect(() => {
    if (!cargando) { setIndicador(false); return; }
    const timer = setTimeout(() => setIndicador(true), INDICADOR_DELAY_MS);
    return () => clearTimeout(timer);
  }, [cargando]);

  const navegar = useCallback((next: CalendarioUrlState) => {
    setUrl(next);
    window.history.pushState(window.history.state, "", `${window.location.pathname}${serializeCalendarioUrl(next, window.location.search, vistaCalendarioPorDefecto())}`);
  }, []);

  const brands = useMemo(() => new Map((snapshot?.brands ?? []).map((brand) => [brand.id, brand])), [snapshot]);
  const nombres = useMemo(() => memberNames(snapshot?.members ?? [], currentUserId), [snapshot, currentUserId]);
  const piezas = useMemo(() => {
    const role = snapshot?.members.find((member) => member.userId === currentUserId)?.role ?? null;
    return (snapshot?.pieces ?? []).map((piece) => ({
      ...toPiezaItem(piece, brands, nombres),
      movible: contentPiecePermissions(piece, { userId: currentUserId, role }).canEdit,
    }));
  }, [snapshot, brands, nombres, currentUserId]);

  const opciones = useMemo<Record<CalendarioFiltroClave, CalendarioFiltroOpcion[]>>(() => ({
    marca: (snapshot?.brands ?? []).filter((brand) => !brand.archivedAt).map((brand) => ({ id: brand.id, nombre: brand.name })),
    canal: contentChannelSchema.options.map((canal) => ({ id: canal, nombre: CANAL_INFO[canal].label })),
    estado: contentV1StatusSchema.options.map((estado) => ({ id: estado, nombre: ESTADO_PIEZA_LABEL[estado] })),
    responsable: (snapshot?.members ?? []).length > 1 ? (snapshot?.members ?? []).map((member) => ({ id: member.userId, nombre: nombres.get(member.userId) ?? "" })) : [],
    campana: (snapshot?.campaigns ?? []).map((campana) => ({ id: campana, nombre: campana })),
  }), [snapshot, nombres]);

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
    const { update, reschedule } = cambiosDePieza(formulario.piece, valores);
    let fresca = formulario.piece;
    if (update) {
      const result = await intentar(updateContentPieceAction(workspaceId, update));
      if (!result.ok) return result.message;
      fresca = result.data;
    }
    if (reschedule) {
      const result = await intentar(rescheduleContentPieceAction(workspaceId, reschedule));
      if (!result.ok) { recargar(); return result.message; }
      fresca = result.data;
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

  /**
   * Reprograma al instante (movimiento.md, regla 1): la ficha cambia de día antes de que responda el servidor; si falla,
   * vuelve a su fecha y el aviso ofrece reintentar. Mantiene la hora. `desdeDetalle` deja el error al diálogo.
   */
  const moverPieza = async (pieceId: string, fecha: string, opciones: { deshaciendo?: boolean; desdeDetalle?: boolean } = {}): Promise<ContentActionResult<ContentPiece> | null> => {
    const actual = snapshotRef.current;
    const original = actual?.pieces.find((piece) => piece.id === pieceId);
    const role = actual?.members.find((member) => member.userId === currentUserId)?.role ?? null;
    if (!original || original.plannedDate === fecha || !contentPiecePermissions(original, { userId: currentUserId, role }).canEdit) return null;
    const reemplazar = (pieza: ContentPiece) => setSnapshot((prev) => prev && { ...prev, pieces: prev.pieces.map((p) => (p.id === pieza.id ? pieza : p)) });
    reemplazar({ ...original, plannedDate: fecha });
    setAviso(null);
    const result = await intentar(rescheduleContentPieceAction(workspaceId, { pieceId, plannedDate: fecha }));
    if (!result.ok) {
      reemplazar(original);
      if (!opciones.desdeDetalle) {
        setAviso({ tono: "error", mensaje: `No se pudo mover «${original.title}»; volvió a su fecha.`, accion: { etiqueta: "Reintentar", onPress: () => void moverPieza(pieceId, fecha) } });
      }
      return result;
    }
    reemplazar(result.data);
    setAviso({
      tono: "info",
      mensaje: `«${original.title}» ${opciones.deshaciendo ? "volvió al" : "pasó al"} ${formatCalendarioDateLong(fecha).toLowerCase()}.`,
      ...(opciones.deshaciendo ? {} : { accion: { etiqueta: "Deshacer", onPress: () => void moverPieza(pieceId, original.plannedDate, { deshaciendo: true }) } }),
    });
    recargar();
    return result;
  };

  const moverDesdeDetalle = (fecha: string) => void ejecutar(async () => {
    if (!piezaDetalle) return null;
    const result = await moverPieza(piezaDetalle.id, fecha, { desdeDetalle: true });
    if (!result) return null;
    if (!result.ok) return result.message;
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
  const personasFormulario = useMemo(() => (snapshot?.members ?? []).map((member) => ({ id: member.userId, nombre: nombres.get(member.userId) ?? "" })), [snapshot, nombres]);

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
      {snapshot === null && !error ? (
        url.vista === "lista" ? (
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
        <CalendarioSemana anchorDate={ancla} todayDate={todayDate} piezas={piezas} canEdit={puedeCrear} onSelectPieza={abrirDetalle} onCreateOnDate={abrirCrear} onDropPieceOnDate={(id, fecha) => void moverPieza(id, fecha)} />
      ) : (
        <CalendarioMes anchorDate={ancla} todayDate={todayDate} piezas={piezas} canEdit={puedeCrear} onSelectPieza={abrirDetalle} onCreateOnDate={abrirCrear} onDropPieceOnDate={(id, fecha) => void moverPieza(id, fecha)} />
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
        onMover={moverDesdeDetalle}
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
      {aviso && <CalendarioAviso {...aviso} onCerrar={() => setAviso(null)} />}
    </section>
  );
}
