"use client";
import { contentPiecePermissions, getNextContentStatuses, type Brand, type ContentPiece, type ContentPieceEvent, type ContentWorkspaceSnapshot } from "@hubly/application";
import { contentChannelSchema, contentV1StatusSchema } from "@hubly/contracts";
import {
  CANAL_INFO, CalendarioAviso, ROLE_LABEL, CalendarioBarra, CalendarioLista, CalendarioMes, CalendarioSemana, ESTADO_PIEZA_LABEL, PiezaDetalleDialog, PiezaFormDialog, calendarioRango, esPiezaAtrasada, filtrarPiezasTexto, formatCalendarioDateLong, moverAnclaCalendario,
  resumenPeriodoCalendario, tituloPeriodoCalendario, vistaCalendarioPorDefecto,
  type CalendarioAvisoProps, type CalendarioEstadoPieza, type CalendarioExportUrls, type CalendarioFiltroClave, type CalendarioFiltroOpcion, type CalendarioPiezaItem, type CalendarioVista, type PiezaFormValores,
} from "@hubly/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createContentPieceAction, deleteContentPieceAction, loadContentPieceDetailAction, loadContentSnapshotAction, rescheduleContentPieceAction,
  transitionContentPieceStatusAction, updateContentPieceAction, type ContentActionResult,
} from "../../actions/content";
import { buildContentExportUrl } from "../../lib/content-export";
import { createIndicadorCarga } from "../indicador-carga";
import { createLatestWins } from "../latest-wins";
import { CALENDARIO_BUSQUEDA_MAX, parseCalendarioUrl, serializeCalendarioUrl, toContentFilter, type CalendarioUrlState } from "./calendario-url";
import { createCambiosPieza } from "./cambios-pieza";
import { crearPiezaInput, describirEvento, guardarEdicionPieza, valoresDesdePieza, valoresDuplicarPieza, valoresNuevaPieza, valoresNuevaPiezaDesdeFiltros } from "./pieza-edicion";

export interface CalendarioScreenProps {
  workspaceId: string;
  /** Hoy en la zona horaria de la persona (lo calcula el servidor). */
  todayDate: string;
  currentUserId: string;
  /** Solo en una agencia se puede compartir una pieza con el equipo. */
  workspaceKind: "personal" | "agency";
  /** Marca solicitada desde la búsqueda global `Ctrl+K` (permite filtrar incluso con el calendario ya montado). */
  selectedBrandRequest?: { brandId: string; seq: number } | null | undefined;
  /** Avisa al contenedor del espacio para mantener al día el chip «N piezas esta semana» de Hoy. */
  onSemanaCambio?: (() => void) | undefined;
}

/** Construye los enlaces autenticados a `/api/contenido` para exportar la vista actual o todo el calendario (ADR 0011). */
export function buildCalendarioExportUrls(
  workspaceId: string,
  filtro: ReturnType<typeof toContentFilter>,
  filtrado: boolean,
): CalendarioExportUrls {
  return {
    vista: {
      json: buildContentExportUrl({ workspaceId, format: "json", ...filtro }),
      md: buildContentExportUrl({ workspaceId, format: "md", ...filtro }),
      ics: buildContentExportUrl({ workspaceId, format: "ics", ...filtro }),
    },
    todo: {
      json: buildContentExportUrl({ workspaceId, format: "json" }),
      md: buildContentExportUrl({ workspaceId, format: "md" }),
      ics: buildContentExportUrl({ workspaceId, format: "ics" }),
    },
    filtrado,
  };
}

/** Combina las marcas del periodo con las ya conocidas del mismo espacio para no perder nombre/color archivado si una pieza abierta sale del periodo visible. */
export function mergeKnownBrands(
  prev: ReadonlyMap<string, Brand>,
  incoming: readonly Brand[],
): Map<string, Brand> {
  const next = new Map(prev);
  for (const brand of incoming) next.set(brand.id, brand);
  return next;
}
/** Atajos de teclado del calendario (sin animar acciones repetitivas): N, H, M/S/L y [/]. Ignora campos editables y menús/modales. */
export type CalendarioAtajo = "nueva" | "hoy" | "mes" | "semana" | "lista" | "anterior" | "siguiente";

export function resolverAtajoCalendario(
  event: Pick<KeyboardEvent, "key" | "defaultPrevented" | "repeat" | "isComposing" | "ctrlKey" | "metaKey" | "altKey" | "target">,
  estado: { puedeCrear: boolean; modalAbierto: boolean },
): CalendarioAtajo | null {
  if (estado.modalAbierto || event.defaultPrevented || event.repeat || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) {
    return null;
  }
  const target = event.target as { tagName?: string; isContentEditable?: boolean; closest?: (s: string) => unknown } | null;
  if (
    target?.isContentEditable
    || ["INPUT", "TEXTAREA", "SELECT"].includes((target?.tagName ?? "").toUpperCase())
    || Boolean(target?.closest?.('[role="dialog"], [role="menu"], [role="listbox"]'))
  ) {
    return null;
  }
  const key = event.key.toLowerCase();
  if (key === "n") return estado.puedeCrear ? "nueva" : null;
  if (key === "h") return "hoy";
  if (key === "m") return "mes";
  if (key === "s") return "semana";
  if (key === "l") return "lista";
  if (key === "[") return "anterior";
  if (key === "]") return "siguiente";
  return null;
}

/** Actualiza una pieza en el rango visible: la reemplaza o reincorpora si cae dentro, o la retira si salió del periodo. */
export function upsertPieceInRange(
  pieces: readonly ContentPiece[],
  pieza: ContentPiece,
  rango: { from: string; to: string },
): ContentPiece[] {
  const enRango = pieza.plannedDate >= rango.from && pieza.plannedDate <= rango.to;
  const existe = pieces.some((p) => p.id === pieza.id);
  if (!enRango) return existe ? pieces.filter((p) => p.id !== pieza.id) : [...pieces];
  return existe ? pieces.map((p) => (p.id === pieza.id ? pieza : p)) : [...pieces, pieza];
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
export function CalendarioScreen({ workspaceId, todayDate, currentUserId, workspaceKind, selectedBrandRequest, onSemanaCambio }: CalendarioScreenProps) {
  const [url, setUrl] = useState<CalendarioUrlState>(() => (typeof window === "undefined"
    ? { vista: "mes", fecha: null, filtros: {}, busqueda: "", soloAtrasadas: false }
    : parseCalendarioUrl(window.location.search, vistaCalendarioPorDefecto())));
  useEffect(() => {
    if (!selectedBrandRequest) return;
    setUrl((prev) => ({
      ...prev,
      filtros: { ...prev.filtros, marca: selectedBrandRequest.brandId },
    }));
  }, [selectedBrandRequest]);
  const { busqueda, soloAtrasadas } = url;
  const [guardado, setGuardado] = useState<ContentWorkspaceSnapshot | null>(null);
  const [marcasConocidas, setMarcasConocidas] = useState<ReadonlyMap<string, Brand>>(() => new Map());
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
  const [aviso, setAviso] = useState<Omit<CalendarioAvisoProps, "onCerrar"> | null>(null);
  /** Pieza a la que se refiere el aviso: si cambia por otra vía, su «Deshacer» ya no vale. */
  const avisoPieza = useRef<string | null>(null);
  const cambiosPieza = useRef(createCambiosPieza());

  const ancla = url.fecha ?? todayDate;
  const rango = useMemo(() => calendarioRango(url.vista, ancla), [url.vista, ancla]);
  const filtro = useMemo(() => toContentFilter(url.filtros, rango), [url.filtros, rango]);
  const clave = useMemo(() => JSON.stringify(filtro), [filtro]);
  const snapshot = datosVisibles(guardado, claveGuardado, clave, cargando);
  // Deshacer y Reintentar se pulsan renders después: leen la foto vigente, no la del momento en que se creó el aviso.
  const snapshotRef = useRef<ContentWorkspaceSnapshot | null>(null);
  useEffect(() => { snapshotRef.current = snapshot; }, [snapshot]);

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
      if (result?.ok) {
        setGuardado(result.data);
        setMarcasConocidas((prev) => mergeKnownBrands(prev, result.data.brands));
        setClaveGuardado(clave);
        setError(null);
      } else { setError(result && !result.ok ? result.message : "No se pudo cargar el calendario."); }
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

  /** `reemplazar`: cambios por tecla (la búsqueda) no llenan el historial; «Atrás» vuelve a la vista o filtro anterior. */
  const navegar = useCallback((next: CalendarioUrlState, { reemplazar = false }: { reemplazar?: boolean } = {}) => {
    setUrl(next);
    const destino = `${window.location.pathname}${serializeCalendarioUrl(next, window.location.search, vistaCalendarioPorDefecto())}`;
    if (reemplazar) window.history.replaceState(window.history.state, "", destino);
    else window.history.pushState(window.history.state, "", destino);
  }, []);

  const brands = useMemo(() => mergeKnownBrands(marcasConocidas, snapshot?.brands ?? []), [marcasConocidas, snapshot]);
  const nombres = useMemo(() => memberNames(snapshot?.members ?? [], currentUserId), [snapshot, currentUserId]);
  const piezas = useMemo(() => {
    const role = snapshot?.members.find((member) => member.userId === currentUserId)?.role ?? null;
    return (snapshot?.pieces ?? []).map((piece) => ({
      ...toPiezaItem(piece, brands, nombres),
      movible: contentPiecePermissions(piece, { userId: currentUserId, role }).canEdit,
    }));
  }, [snapshot, brands, nombres, currentUserId]);

  const opciones = useMemo<Record<CalendarioFiltroClave, CalendarioFiltroOpcion[]>>(() => {
    const marcaActiva = url.filtros.marca;
    const marcasFiltro = (snapshot?.brands ?? [])
      .filter((brand) => !brand.archivedAt || brand.id === marcaActiva)
      .map((brand) => ({ id: brand.id, nombre: brand.archivedAt ? `${brand.name} (archivada)` : brand.name }));
    return {
      marca: marcasFiltro,
      canal: contentChannelSchema.options.map((canal) => ({ id: canal, nombre: CANAL_INFO[canal].label })),
      estado: contentV1StatusSchema.options.map((estado) => ({ id: estado, nombre: ESTADO_PIEZA_LABEL[estado] })),
      responsable: (snapshot?.members ?? []).length > 1 ? (snapshot?.members ?? []).map((member) => ({ id: member.userId, nombre: nombres.get(member.userId) ?? "" })) : [],
      campana: (snapshot?.campaigns ?? []).map((campana) => ({ id: campana, nombre: campana })),
    };
  }, [snapshot, nombres, url.filtros.marca]);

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

  const briefs = useMemo(() => new Map((snapshot?.pieces ?? []).map((piece) => [piece.id, piece.brief])), [snapshot]);
  const piezasBuscadas = useMemo(() => filtrarPiezasTexto(piezas, busqueda, briefs), [piezas, busqueda, briefs]);
  const resumen = useMemo(() => resumenPeriodoCalendario(piezasBuscadas, todayDate), [piezasBuscadas, todayDate]);
  const piezasVisibles = useMemo(
    () => (soloAtrasadas ? piezasBuscadas.filter((pieza) => esPiezaAtrasada(pieza, todayDate)) : piezasBuscadas),
    [piezasBuscadas, soloAtrasadas, todayDate],
  );

  const abrirCrear = useCallback((fecha: string = todayDate) => {
    setAccionError(null);
    setFormulario({ modo: "crear", valores: valoresNuevaPiezaDesdeFiltros(fecha, currentUserId, url.filtros, brands) });
  }, [todayDate, currentUserId, url.filtros, brands]);
  const abrirEditar = (piece: ContentPiece) => { setAccionError(null); setDetalleId(null); setFormulario({ modo: "editar", valores: valoresDesdePieza(piece), piece }); };
  const abrirDuplicar = (piece: ContentPiece) => {
    setAccionError(null);
    setDetalleId(null);
    setFormulario({ modo: "crear", valores: valoresDuplicarPieza(piece, todayDate, currentUserId, brands) });
  };
  const limpiarTodosFiltros = useCallback(() => {
    navegar({ ...url, filtros: {}, busqueda: "", soloAtrasadas: false });
  }, [navegar, url]);

  const atajoHandlerRef = useRef<(event: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    atajoHandlerRef.current = (event: KeyboardEvent) => {
      const atajo = resolverAtajoCalendario(event, { puedeCrear, modalAbierto: detalleId !== null || formulario !== null });
      if (!atajo) return;
      event.preventDefault();
      if (atajo === "nueva") abrirCrear(url.fecha ?? todayDate);
      else if (atajo === "hoy") navegar({ ...url, fecha: null });
      else if (atajo === "mes" || atajo === "semana" || atajo === "lista") navegar({ ...url, vista: atajo });
      else if (atajo === "anterior") navegar({ ...url, fecha: moverAnclaCalendario(url.vista, ancla, -1) });
      else if (atajo === "siguiente") navegar({ ...url, fecha: moverAnclaCalendario(url.vista, ancla, 1) });
    };
  }, [puedeCrear, detalleId, formulario, abrirCrear, navegar, url, todayDate, ancla]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => atajoHandlerRef.current(event);
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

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

  /** Un cambio por otra vía (editar, estado, eliminar) deja sin efecto el aviso de esa pieza y los movimientos en curso. */
  const tocarPieza = (pieceId: string) => {
    cambiosPieza.current.iniciar(pieceId);
    if (avisoPieza.current === pieceId) { avisoPieza.current = null; setAviso(null); }
  };

  const guardar = (valores: PiezaFormValores) => void ejecutar(async () => {
    if (!formulario) return null;
    if (formulario.modo === "crear") {
      const result = await intentar(createContentPieceAction(workspaceId, crearPiezaInput(valores)));
      if (!result.ok) return result.message;
      setFormulario(null);
      onSemanaCambio?.();
      // Si la pieza cae fuera del periodo visible, el calendario va a su fecha para que se vea dónde quedó.
      if (valores.fecha < rango.from || valores.fecha > rango.to) navegar({ ...url, fecha: valores.fecha });
      else recargar();
      return null;
    }
    tocarPieza(formulario.piece.id);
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
    onSemanaCambio?.();
    recargar();
    abrirDetalle(fresca.id, fresca);
    return null;
  });

  const cambiarEstado = (estado: CalendarioEstadoPieza) => void ejecutar(async () => {
    if (!piezaDetalle) return null;
    const status = getNextContentStatuses(piezaDetalle.status).find((siguiente) => siguiente === estado);
    if (!status) return null;
    tocarPieza(piezaDetalle.id);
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
  const moverPieza = async (
    pieceId: string,
    fecha: string,
    opciones: { deshaciendo?: boolean; desdeDetalle?: boolean; piezaConocida?: ContentPiece } = {},
  ): Promise<ContentActionResult<ContentPiece> | null> => {
    const actual = snapshotRef.current;
    const original = actual?.pieces.find((piece) => piece.id === pieceId) ?? opciones.piezaConocida;
    const role = actual?.members.find((member) => member.userId === currentUserId)?.role ?? null;
    if (!original || original.plannedDate === fecha || !contentPiecePermissions(original, { userId: currentUserId, role }).canEdit) return null;
    const rangoActual = rango;
    const aplicarEnLista = (pieza: ContentPiece) =>
      setGuardado((prev) => prev && { ...prev, pieces: upsertPieceInRange(prev.pieces, pieza, rangoActual) });
    const esUltimo = cambiosPieza.current.iniciar(pieceId);
    aplicarEnLista({ ...original, plannedDate: fecha });
    avisoPieza.current = null;
    setAviso(null);
    const result = await intentar(rescheduleContentPieceAction(workspaceId, { pieceId, plannedDate: fecha }));
    // Otro cambio más nuevo de la misma pieza ya manda en la pantalla: este no revierte ni avisa.
    if (!esUltimo()) return result;
    if (!result.ok) {
      aplicarEnLista(original);
      if (!opciones.desdeDetalle) {
        avisoPieza.current = pieceId;
        setAviso({
          tono: "error",
          mensaje: `No se pudo mover «${original.title}»; volvió a su fecha.`,
          accion: { etiqueta: "Reintentar", onPress: () => void moverPieza(pieceId, fecha, { piezaConocida: original }) },
        });
      }
      return result;
    }
    aplicarEnLista(result.data);
    avisoPieza.current = pieceId;
    setAviso({
      tono: "info",
      mensaje: `«${original.title}» ${opciones.deshaciendo ? "volvió al" : "pasó al"} ${formatCalendarioDateLong(fecha).toLowerCase()}.`,
      ...(opciones.deshaciendo ? {} : {
        accion: {
          etiqueta: "Deshacer",
          // Si la pieza cambió después por otra vía, deshacer ya no devolvería lo que la persona espera.
          // Pasamos `piezaConocida: result.data` para que Deshacer funcione incluso si la nueva fecha salió del periodo visible.
          onPress: () => {
            if (esUltimo()) void moverPieza(pieceId, original.plannedDate, { deshaciendo: true, piezaConocida: result.data });
            else { avisoPieza.current = null; setAviso(null); }
          },
        },
      }),
    });
    onSemanaCambio?.();
    recargar();
    return result;
  };

  const moverDesdeDetalle = (fecha: string) => void ejecutar(async () => {
    if (!piezaDetalle) return null;
    const result = await moverPieza(piezaDetalle.id, fecha, { desdeDetalle: true, piezaConocida: piezaDetalle });
    if (!result) return null;
    if (!result.ok) return result.message;
    abrirDetalle(result.data.id, result.data);
    return null;
  });

  const eliminar = () => void ejecutar(async () => {
    if (!piezaDetalle) return null;
    tocarPieza(piezaDetalle.id);
    const result = await intentar(deleteContentPieceAction(workspaceId, { pieceId: piezaDetalle.id }));
    if (!result.ok) return result.message;
    cerrarDetalle();
    onSemanaCambio?.();
    recargar();
    return null;
  });

  const marcasFormulario = useMemo(() => [...brands.values()].map((brand) => ({
    id: brand.id, nombre: brand.name, compartida: brand.visibility === "workspace", archivada: Boolean(brand.archivedAt),
  })), [brands]);
  const personasFormulario = useMemo(() => (snapshot?.members ?? []).map((member) => ({ id: member.userId, nombre: nombres.get(member.userId) ?? "" })), [snapshot, nombres]);

  const vacio = snapshot !== null && piezasVisibles.length === 0;
  const hayFiltrosUrl = Object.values(url.filtros).some(Boolean);
  const hayFiltros = hayFiltrosUrl || Boolean(busqueda.trim()) || soloAtrasadas;
  const exportar = useMemo(
    () => buildCalendarioExportUrls(workspaceId, filtro, hayFiltrosUrl),
    [workspaceId, filtro, hayFiltrosUrl],
  );

  return (
    <section aria-labelledby="calendario-titulo" className="hubly-glass hubly-ui-enter flex min-h-96 grow flex-col gap-4 rounded-2xl p-4 lg:p-5">
      <h1 id="calendario-titulo" className="sr-only">Calendario editorial</h1>
      <CalendarioBarra
        titulo={tituloPeriodoCalendario(url.vista, ancla)}
        vista={url.vista}
        filtros={url.filtros}
        opciones={opciones}
        cargando={indicador}
        exportar={exportar}
        marcasHref="/clientes"
        busqueda={busqueda}
        onBusqueda={(valor) => navegar({ ...url, busqueda: valor.slice(0, CALENDARIO_BUSQUEDA_MAX) }, { reemplazar: true })}
        resumen={snapshot !== null ? resumen : undefined}
        soloAtrasadas={soloAtrasadas}
        onToggleAtrasadas={() => navegar({ ...url, soloAtrasadas: !soloAtrasadas })}
        onVista={(vista: CalendarioVista) => navegar({ ...url, vista })}
        onAnterior={() => navegar({ ...url, fecha: moverAnclaCalendario(url.vista, ancla, -1) })}
        onSiguiente={() => navegar({ ...url, fecha: moverAnclaCalendario(url.vista, ancla, 1) })}
        onHoy={() => navegar({ ...url, fecha: null })}
        onFiltro={(clave, valor) => navegar({ ...url, filtros: { ...url.filtros, [clave]: valor ?? undefined } })}
        onLimpiarFiltros={limpiarTodosFiltros}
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
          piezas={piezasVisibles}
          todayDate={todayDate}
          canEdit={puedeCrear}
          selectedPiezaId={detalleId}
          onSelectPieza={abrirDetalle}
          onCreatePieza={(fecha) => abrirCrear(fecha)}
          onClearFilters={hayFiltros ? limpiarTodosFiltros : undefined}
          emptyTitle={hayFiltros ? "Ninguna pieza coincide con los filtros" : "Sin piezas en estas fechas"}
          emptyMessage={hayFiltros ? "Prueba con otra búsqueda o quita los filtros para ver todo el periodo." : "Las piezas que planees para este periodo aparecerán aquí."}
        />
      ) : url.vista === "semana" ? (
        <CalendarioSemana anchorDate={ancla} todayDate={todayDate} piezas={piezasVisibles} canEdit={puedeCrear} selectedPiezaId={detalleId} onSelectPieza={abrirDetalle} onCreateOnDate={abrirCrear} onDropPieceOnDate={(id, fecha) => void moverPieza(id, fecha)} />
      ) : (
        <CalendarioMes anchorDate={ancla} todayDate={todayDate} piezas={piezasVisibles} canEdit={puedeCrear} selectedPiezaId={detalleId} onSelectPieza={abrirDetalle} onCreateOnDate={abrirCrear} onDropPieceOnDate={(id, fecha) => void moverPieza(id, fecha)} />
      )}
      {vacio && url.vista !== "lista" && (
        <div role="status" className="flex flex-wrap items-center justify-center gap-3 text-center text-sm text-(--text-secondary)">
          <p className="m-0">
            {hayFiltros ? "Ninguna pieza coincide con los filtros en este periodo." : "Sin piezas en este periodo."}
          </p>
          {hayFiltros && (
            <button type="button" onClick={limpiarTodosFiltros} className="min-h-11 cursor-pointer rounded-xl px-3 font-semibold text-(--accent-primary) hover:bg-(--hover-acento)">
              Quitar filtros
            </button>
          )}
        </div>
      )}
      <PiezaDetalleDialog
        pieza={piezaDetalle ? { ...toPiezaItem(piezaDetalle, brands, nombres), brief: piezaDetalle.brief } : null}
        historial={detalle?.piece.id === detalleId && detalle.events ? detalle.events.map((event) => describirEvento(event, nombres)) : null}
        siguientesEstados={permisos?.canEdit && piezaDetalle ? getNextContentStatuses(piezaDetalle.status) : []}
        puedeEditar={permisos?.canEdit ?? false}
        puedeEliminar={permisos?.canDelete ?? false}
        ocupado={ocupado}
        error={formulario ? null : accionError}
        todayDate={todayDate}
        atrasada={piezaDetalle ? esPiezaAtrasada({ fecha: piezaDetalle.plannedDate, estado: piezaDetalle.status }, todayDate) : false}
        onCambiarEstado={cambiarEstado}
        onEditar={() => piezaDetalle && abrirEditar(piezaDetalle)}
        onDuplicar={puedeCrear && piezaDetalle ? () => abrirDuplicar(piezaDetalle) : undefined}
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
      {aviso && <CalendarioAviso {...aviso} pausado={detalleId !== null || formulario !== null} onCerrar={() => { avisoPieza.current = null; setAviso(null); }} />}
    </section>
  );
}
