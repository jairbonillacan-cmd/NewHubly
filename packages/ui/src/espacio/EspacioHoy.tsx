"use client";

import { Button, Dropdown } from "@heroui/react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { HubiFace } from "../components/brand/HublyLogo";
import { Hubi, type HubiPose } from "../components/brand/Hubi";
import { hydrateThemePreference, onThemePreferenceChosen, useHublyNavStyle, useHublyTheme, type HublyThemePreference } from "../landing/ThemeToggle";
import { CommandPalette, type PaletteAction, type PalettePieceItem } from "./CommandPalette";
import { useFondoMovimiento } from "./fondoMovimiento";
import { Bandeja, WIDGETS, WIDGET_INICIAL, WidgetPanel, WidgetsCajon, toggleWidget, useWidgets, type WidgetDatos } from "./widgets";
import { HubTablero } from "./HubTablero";
import { NotasVista } from "./NotasVista";
import { EquipoDialog, type EquipoDialogMode } from "./EquipoDialog";
import { BackgroundPicker, CaptureField, Dock, DockMore, DockStatus, type WallpaperImageControls } from "./Dock";
import { captureChips, createShortcutRegistry, createTodayDock, findNoteByQuery, type DockSuggestion } from "./dockConfig";
import { Carril, Proximamente, resumenSemana } from "./Carril";
import { HerramientaIcono, herramientaDeRuta, herramientaHref, herramientaPorId, herramientasDisponibles, hubVistaDeRuta, hubVistaHref, isHerramientaId, type HerramientaId, type HubVista } from "./herramientas";
import { Icon } from "./icons";
import { HoyPanel } from "./HoyPanel";
import { Lienzo, LienzoBarra, type LienzoBarraProps, type LienzoItem } from "./Lienzo";
import { NotaPanel } from "./NotaPanel";
import { NotasPanel } from "./NotasPanel";
import { OpcionesMenu } from "./OpcionesMenu";
import { FotoRecorte } from "./FotoRecorte";
import { PerfilDialog, avatarFileError } from "./PerfilDialog";
import { esFondoDeImagen } from "./fondos";
import { useEspacioPreferencias, type EspacioPreferencias } from "./preferencias";
import { TopBar } from "./TopBar";
import {
  ROLE_LABEL, relativeDateLabel, type CaptureAnalysis, type CaptureInput, type EspacioAprobacionAviso, type EspacioContenidoResumen, type EspacioInvitation, type EspacioInviteRole, type EspacioMarcaBadge, type EspacioMember,
  type EspacioNote, type EspacioPresence, type EspacioProfile, type EspacioRole, type EspacioTodo, type EspacioVisibility, type EspacioWorkspace, type HoyFilter, type NoteSaveState,
} from "./types";
import { Wallpaper } from "./Wallpaper";

const TOAST_MS = 5000;
const BACK_TO_HUB_LABEL = "Volver al Hub";
const CHAT_PALETTE_EXAMPLES = [BACK_TO_HUB_LABEL, "Equipo e invitaciones", "Editar perfil"] as const;
const CONTENT_PALETTE_EXAMPLES = ["Nueva nota", "Busca una marca, pieza o pendiente", "Abrir contenido", "Cambiar fondo", "Modo enfoque"] as const;

/** Calcula qué pendientes aparecieron después de cargar el espacio activo; al cambiar de espacio devuelve vacío. */
export function computeFreshTodoIds(
  todos: readonly Pick<EspacioTodo, "id">[],
  initialIds: ReadonlySet<string>,
  sameWorkspace: boolean,
): Set<string> {
  if (!sameWorkspace) return new Set();
  return new Set(todos.filter((todo) => !initialIds.has(todo.id)).map((todo) => todo.id));
}

/** Registra un único listener `keydown` estable delegando siempre al manejador más reciente. */
export function attachStableKeydownListener(
  target: Pick<Window, "addEventListener" | "removeEventListener">,
  getHandler: () => (event: KeyboardEvent) => void,
): () => void {
  const onKeyDown = (event: KeyboardEvent) => getHandler()(event);
  target.addEventListener("keydown", onKeyDown);
  return () => target.removeEventListener("keydown", onKeyDown);
}
/** Ancho a partir del cual se usa la distribución de escritorio (coincide con el punto «lg» de Tailwind). */
const DESKTOP_MIN_WIDTH = 1024;

export interface EspacioHoyProps {
  todayDate: string;
  /** Preferencias guardadas de la persona (#83). Sin ellas se usan las de por defecto. */
  initialPreferences?: EspacioPreferencias | undefined;
  /** Se llama con las preferencias completas cada vez que cambian (fondo, opacidad, distribución o paneles). */
  onPreferencesChange?: ((prefs: EspacioPreferencias) => void) | undefined;
  /** Tema guardado de la persona, incluido «system» (#105); si llega, manda sobre el del navegador al entrar. */
  initialThemePreference?: HublyThemePreference | undefined;
  /** Se llama cuando la persona cambia de tema desde el menú del perfil o la paleta. */
  onThemeChange?: ((theme: HublyThemePreference) => void) | undefined;
  /** «Tu imagen» (#84): URL firmada inicial y acciones de subir y quitar. Sin acciones, el mosaico sale como no disponible. */
  wallpaperImageUrl?: string | null | undefined;
  onUploadWallpaper?: WallpaperImageControls["onUpload"] | undefined;
  onRemoveWallpaper?: (() => Promise<void>) | undefined;
  timezone?: string | undefined;
  todos: EspacioTodo[];
  notes: EspacioNote[];
  hasMoreNotes?: boolean | undefined;
  loadingMoreNotes?: boolean | undefined;
  onLoadMoreNotes?: (() => void) | undefined;
  noteSaveStates: Record<string, NoteSaveState>;
  actionError?: { message: string; onRetry: () => void } | null;
  captureError?: string | null;
  overdueSuggestion?: DockSuggestion | null;
  analyzeCapture: (text: string) => CaptureAnalysis;
  onCapture: (input: CaptureInput) => Promise<boolean | void>;
  onToggleTodo: (id: string) => Promise<void> | void;
  onCreateNote: () => Promise<string | null | void>;
  onSaveNote: (id: string, title: string, content: string) => void;
  onTogglePin: (id: string) => void;
  onToggleArchive: (id: string) => void;
  onExport: (format: "json" | "md") => void;
  onSignOut: () => void;
  /** Espacio activo y los demás de la persona; sin agencias, solo el personal (#64, #78). */
  workspaces?: EspacioWorkspace[];
  activeWorkspace?: EspacioWorkspace;
  members?: EspacioMember[];
  invitations?: EspacioInvitation[];
  inviteLink?: string | null;
  /** Espacio al que se está cambiando: mientras llega, se oculta lo del anterior y se muestra un estado de carga (#215). */
  switchingTo?: string | null;
  onSelectWorkspace?: (id: string) => void;
  onCreateAgency?: (name: string) => Promise<boolean | void> | void;
  onInvite?: (email: string, role: EspacioInviteRole) => void;
  onCopyInvite?: (link: string) => void;
  onRevokeInvite?: (id: string) => void;
  onChangeRole?: (userId: string, role: EspacioRole) => void;
  onRemoveMember?: (userId: string) => void;
  onLeaveAgency?: () => void;
  onChangeNoteVisibility?: (id: string, visibility: EspacioVisibility) => void;
  onChangeTodoVisibility?: (id: string, visibility: EspacioVisibility) => void;
  /** Correo de la sesión, para la inicial del avatar. */
  userEmail?: string | null | undefined;
  /** Nombre, foto y cómo cambiarlos (issue 135). Sin él, editar el perfil sale como «Muy pronto». */
  profile?: EspacioProfile | undefined;
  /** Herramienta abierta al cargar (su ruta, p. ej. /calendario); por defecto, Hoy. */
  initialHerramienta?: HerramientaId | undefined;
  /** Vista del Hub al cargar: el tablero (/hub) o las notas (/hub/notas). */
  initialHubVista?: HubVista | undefined;
  /**
   * Contenido real de las herramientas en piloto habilitadas en el espacio activo (p. ej. `calendario`, ADR 0011).
   * Una herramienta con contenido aparece disponible en el carril; sin él, muestra su página «Próximamente».
   */
  herramientas?: Partial<Record<Exclude<HerramientaId, "hoy">, ReactNode>> | undefined;
  /** Resumen semanal del calendario editorial para el chip en Hoy (issue 196); sin él no se muestra. */
  calendarioResumen?: { piezasSemana: number | null } | undefined;
  /** Bloque editorial de Hoy (ADR 0017): piezas para hoy/atrasadas y en revisión; se oculta si está vacío o fuera del piloto. */
  contenidoResumen?: EspacioContenidoResumen | undefined;
  /** Respuestas de clientes en Hoy (ADR 0018): cambios pedidos y enlaces vencidos sin respuesta. */
  avisosAprobacion?: readonly EspacioAprobacionAviso[] | undefined;
  /** Marcas activas visibles en el espacio (ADR 0017) para vincular pendientes y mostrar distintivos en Hoy. */
  contenidoMarcas?: readonly EspacioMarcaBadge[] | undefined;
  /** Al elegir una pieza desde Hoy o la paleta se avisa al contenedor y se navega a `/contenido?pieza=...`. */
  onAbrirContenidoPieza?: ((pieceId: string) => void) | undefined;
  /** Al elegir una marca desde la paleta se avisa al contenedor y se navega a `/calendario?marca=...`. */
  onAbrirMarca?: ((brandId: string) => void) | undefined;
  /** Piezas visibles para búsqueda global en `Ctrl+K` (cargadas bajo demanda). */
  palettePieces?: readonly PalettePieceItem[] | undefined;
  /** Indicador retrasado mientras cargan las piezas de la paleta. */
  palettePiecesLoading?: boolean | undefined;
  /** Notifica al contenedor cuando `Ctrl+K` se abre o cierra (para cargar piezas bajo demanda sin tocar `/hub`). */
  onPaletteOpenChange?: ((open: boolean) => void) | undefined;
  chatUnreadMentions?: number | undefined;
  chat?: {
    href: string;
    todayHref: string;
    unreadHref: string;
    exportHref?: ((format: "json" | "md") => string) | undefined;
    unread: number | null;
    unreadMentions?: number | undefined;
    active: boolean;
    content?: ReactNode;
  };
}

/** Acomodo inicial de los paneles en el lienzo de escritorio (issue 136), en píxeles del lienzo. */
const LIENZO_INICIAL = {
  hoy: { x: 0, y: 0, w: 620, h: 640 },
  nota: { x: 644, y: 0, w: 480, h: 400 },
  notas: { x: 644, y: 424, w: 480, h: 216 },
} as const;

/** true desde el ancho de escritorio; en el servidor y en pruebas, false (se ve la versión apilada). */
/** Qué selector de fondo abrir. En el HUD minimalista se abre el del riel (escritorio) o el móvil; en Lienzo libre, el del dock o la barra superior. */
export function selectorDeFondo(
  origen: "dock" | "arriba",
  { escritorio, hayDock, minimalista = false }: { escritorio: boolean; hayDock: boolean; minimalista?: boolean },
): "desktop" | "arriba" | "carril" | "mobile" {
  if (minimalista) return escritorio ? "carril" : "mobile";
  if (!hayDock) return "arriba";
  if (origen === "arriba") return escritorio ? "arriba" : "mobile";
  return escritorio ? "desktop" : "mobile";
}

/** Columnas exactas de la barra inferior móvil según elementos visibles, evitando huecos vacíos fuera del Hub. */
export function mobileNavGridClass(hasChat: boolean, hasDock: boolean): "grid-cols-2" | "grid-cols-3" | "grid-cols-4" | "grid-cols-5" {
  if (hasDock) return hasChat ? "grid-cols-5" : "grid-cols-4";
  return hasChat ? "grid-cols-3" : "grid-cols-2";
}

function useIsDesktop() {
  const [desktop, setDesktop] = useState(false);
  useEffect(() => {
    const query = window.matchMedia(`(min-width: ${DESKTOP_MIN_WIDTH}px)`);
    const update = () => setDesktop(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return desktop;
}

/** Carril compacto o completo; se recuerda en este navegador hasta que exista su preferencia en la cuenta. */
const CARRIL_STORAGE_KEY = "hubly-carril";

export const PERSONAL_WORKSPACE: EspacioWorkspace = { id: "personal", name: "Espacio personal", kind: "personal", role: "owner" };
const noop = () => {};

interface ToastState { id: number; message: string; undo?: (() => void) | undefined }

/** Espacio de Hoy con paneles de cristal sobre fondo personal (propuesta B, #75). Sin datos propios: todo llega por props. */
export function EspacioHoy(props: EspacioHoyProps) {
  const { todayDate, timezone, todos, notes, noteSaveStates, actionError, captureError, analyzeCapture, onCapture, onToggleTodo, onCreateNote, onSaveNote, onTogglePin, onToggleArchive, onExport, onSignOut } = props;
  const chat = props.chat;
  const activeWorkspace = props.activeWorkspace ?? PERSONAL_WORKSPACE;
  const workspaces = props.workspaces ?? [activeWorkspace];
  const switching = props.switchingTo != null;
  const target = workspaces.find((ws) => ws.id === props.switchingTo);
  const targetName = target ? (target.kind === "agency" ? target.name : "Espacio personal") : "tu espacio";
  const targetKind = target?.kind ?? "agency";
  // La entrada animada solo se usa después de un cambio: al abrir la página ya entran los paneles.
  const [switched, setSwitched] = useState(false);
  if (switching && !switched) setSwitched(true);
  const hide = switching ? { "data-cambiando": "", inert: true } : {};
  const [teamMode, setTeamMode] = useState<EquipoDialogMode | null>(null);
  const [prefs, setPrefs] = useEspacioPreferencias(props.initialPreferences, props.onPreferencesChange);
  const [theme, setTheme] = useHublyTheme();
  const [navStyle] = useHublyNavStyle();
  const [optionsOpen, setOptionsOpen] = useState<"desktop" | "mobile" | null>(null);
  const [captureOpen, setCaptureOpen] = useState(false);
  const [wallpaperUrl, setWallpaperUrl] = useState<string | null>(props.wallpaperImageUrl ?? null);
  const imagenControls: WallpaperImageControls | undefined = props.onUploadWallpaper && props.onRemoveWallpaper
    ? {
        url: wallpaperUrl,
        onUpload: async (file) => {
          const result = await props.onUploadWallpaper!(file);
          if (result.ok) setWallpaperUrl(result.url);
          return result;
        },
        onRemove: async () => {
          await props.onRemoveWallpaper!();
          setWallpaperUrl(null);
          setPrefs({ fondo: "contornos" });
        },
      }
    : undefined;
  const [fondoMovimiento] = useFondoMovimiento();
  const widgets = useWidgets();
  const onThemeChangeRef = useRef(props.onThemeChange);
  onThemeChangeRef.current = props.onThemeChange;
  const initialPreference = props.initialThemePreference ?? null;

  // El tema guardado en el servidor manda al entrar, sin volver a guardarse; en la cuenta solo se guarda lo que elige la persona.
  useEffect(() => {
    if (initialPreference) hydrateThemePreference(initialPreference);
    // Solo al montar: initialPreference es el valor con el que se cargó la página.
  }, []);
  useEffect(() => onThemePreferenceChosen((next) => onThemeChangeRef.current?.(next)), []);
  const [filter, setFilter] = useState<HoyFilter>(null);
  const [openNoteId, setOpenNoteId] = useState<string | null>(() => notes.find((n) => n.isPinned && !n.isArchived)?.id ?? notes.find((n) => !n.isArchived)?.id ?? null);
  const [linkedNoteId, setLinkedNoteId] = useState<string | null>(null);
  const [linkedBrandId, setLinkedBrandId] = useState<string | null>(null);
  const [recentlyDone, setRecentlyDone] = useState<ReadonlySet<string>>(new Set());
  const [pickerOpen, setPickerOpen] = useState<"desktop" | "arriba" | "carril" | "mobile" | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const setPaletteOpenWithNotify = (open: boolean) => {
    setPaletteOpen(open);
    props.onPaletteOpenChange?.(open);
  };
  const [toast, setToast] = useState<ToastState | null>(null);
  const [toastPaused, setToastPaused] = useState(false);
  const [herramienta, setHerramienta] = useState<HerramientaId>(props.initialHerramienta ?? "hoy");
  const [hubVista, setHubVista] = useState<HubVista>(props.initialHubVista ?? "tablero");
  const contenidoHerramientas = props.herramientas;
  const habilitadas = useMemo(
    () => new Set(Object.keys(contenidoHerramientas ?? {}).filter(isHerramientaId)) as ReadonlySet<HerramientaId>,
    [contenidoHerramientas],
  );
  const herramientasMenu = herramientasDisponibles(habilitadas).filter((tool) => tool.id !== "hoy");
  const [carrilExpandido, setCarrilExpandido] = useState(false);
  const [profileName, setProfileName] = useState<string | null>(props.profile?.name ?? null);
  const [avatarUrl, setAvatarUrl] = useState<string | null>(props.profile?.avatarUrl ?? null);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [recorte, setRecorte] = useState<{ file: File; error: string | null } | null>(null);
  const [presence, setPresence] = useState<EspacioPresence>(props.profile?.presence ?? "online");

  useEffect(() => {
    try { setCarrilExpandido(localStorage.getItem(CARRIL_STORAGE_KEY) === "completo"); } catch { /* sin almacenamiento: compacto */ }
    const onPopState = () => {
      setHerramienta(herramientaDeRuta(window.location.pathname));
      setHubVista(hubVistaDeRuta(window.location.pathname));
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const toggleCarril = () => {
    const next = !carrilExpandido;
    setCarrilExpandido(next);
    try { localStorage.setItem(CARRIL_STORAGE_KEY, next ? "completo" : "compacto"); } catch { /* se queda solo en esta visita */ }
  };

  // Cambiar de herramienta no recarga la página: el marco se queda y la URL guarda cuál está abierta.
  const selectHerramienta = (id: HerramientaId) => {
    if (chat?.active) {
      window.location.assign(herramientaHref(id));
      return;
    }
    // Pulsar «Hub» desde las notas vuelve al tablero: las notas viven dentro del Hub.
    if (id === herramienta && (id !== "hoy" || hubVista === "tablero")) return;
    setHerramienta(id);
    if (id === "hoy") setHubVista("tablero");
    window.history.pushState(window.history.state, "", herramientaHref(id));
    document.getElementById("contenido")?.focus();
  };
  /** Abre una vista del Hub (tablero o notas) sin recargar; desde el chat navega a su URL. */
  const abrirHubVista = (vista: HubVista) => {
    if (chat?.active) {
      window.location.assign(hubVistaHref(vista));
      return;
    }
    if (herramienta === "hoy" && hubVista === vista) return;
    setHerramienta("hoy");
    setHubVista(vista);
    window.history.pushState(window.history.state, "", hubVistaHref(vista));
    document.getElementById("contenido")?.focus();
  };
  const desktop = useIsDesktop();
  const [barraSlot, setBarraSlot] = useState<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const desktopCapture = useRef<HTMLInputElement>(null);
  const mobileCapture = useRef<HTMLInputElement>(null);
  const inlineCapture = useRef<HTMLInputElement>(null);
  const [initialIdsState, setInitialIdsState] = useState<{ wsId: string; ids: ReadonlySet<string> }>(() => ({
    wsId: activeWorkspace.id,
    ids: new Set(todos.map((todo) => todo.id)),
  }));
  useEffect(() => {
    if (initialIdsState.wsId !== activeWorkspace.id) {
      setInitialIdsState({ wsId: activeWorkspace.id, ids: new Set(todos.map((todo) => todo.id)) });
    }
  }, [activeWorkspace.id, initialIdsState.wsId, todos]);
  const freshIds = useMemo(
    () => computeFreshTodoIds(todos, initialIdsState.ids, initialIdsState.wsId === activeWorkspace.id),
    [todos, initialIdsState, activeWorkspace.id],
  );

  // La opacidad elegida se aplica como variable CSS del contenedor; es un valor calculado en tiempo de ejecución.
  useEffect(() => {
    rootRef.current?.style.setProperty("--panel-alpha", String(prefs.opacidad / 100));
  }, [prefs.opacidad]);

  useEffect(() => {
    if (!toast || toastPaused) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      if (timer) clearTimeout(timer);
      if (typeof document !== "undefined" && document.hidden) return;
      timer = setTimeout(() => setToast((current) => (current?.id === toast.id ? null : current)), TOAST_MS);
    };
    const onVisibility = () => {
      if (document.hidden) {
        if (timer) { clearTimeout(timer); timer = null; }
      } else {
        schedule();
      }
    };
    schedule();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [toast, toastPaused]);

  const isDesktop = () => typeof window !== "undefined" && window.innerWidth >= DESKTOP_MIN_WIDTH;
  const focusCapture = useCallback(() => {
    setCaptureOpen(true);
    setTimeout(() => {
      const target = inlineCapture.current ?? (isDesktop() ? desktopCapture.current : mobileCapture.current);
      target?.focus();
    }, 0);
  }, []);

  const showToast = (message: string, undo?: () => void) => setToast({ id: Date.now(), message, undo });

  const toggleTodo = async (id: string) => {
    const todo = todos.find((item) => item.id === id);
    if (!todo) return;
    setRecentlyDone((current) => new Set(current).add(id));
    await onToggleTodo(id);
    if (!todo.isDone) showToast(`Hecho: ${todo.title}`, () => void onToggleTodo(id));
  };

  useEffect(() => {
    if (captureError) setToast({ id: Date.now(), message: captureError });
  }, [captureError]);

  const marcasPorId = useMemo(
    () => new Map((props.contenidoMarcas ?? []).map((marca) => [marca.id, marca])),
    [props.contenidoMarcas],
  );
  useEffect(() => {
    if (linkedBrandId && !marcasPorId.has(linkedBrandId)) setLinkedBrandId(null);
  }, [linkedBrandId, marcasPorId]);

  const abrirContenidoPieza = (pieceId: string) => {
    props.onAbrirContenidoPieza?.(pieceId);
    const destino = `${herramientaHref("contenido")}?pieza=${encodeURIComponent(pieceId)}`;
    if (chat?.active) {
      window.location.assign(destino);
      return;
    }
    setHerramienta("contenido");
    window.history.pushState(window.history.state, "", destino);
    document.getElementById("contenido")?.focus();
  };

  const abrirMarca = (brandId: string) => {
    props.onAbrirMarca?.(brandId);
    const destino = `${herramientaHref("calendario")}?marca=${encodeURIComponent(brandId)}`;
    if (chat?.active) {
      window.location.assign(destino);
      return;
    }
    setHerramienta("calendario");
    window.history.pushState(window.history.state, "", destino);
    document.getElementById("contenido")?.focus();
  };

  const submitCapture = async (text: string) => {
    const analysis = analyzeCapture(text);
    if (!analysis.title) {
      showToast("Escribe qué hay que hacer, además de la fecha o la prioridad.");
      return;
    }
    const noteId = linkedNoteId ?? findNoteByQuery(notes, analysis.noteQuery)?.id ?? null;
    const dueDate = analysis.dueDate ?? todayDate;
    const ok = await onCapture({
      title: analysis.title,
      priority: analysis.priority ?? "medium",
      dueDate,
      noteId,
      ...(linkedBrandId ? { brandId: linkedBrandId } : {}),
    });
    if (ok === false) return;
    setLinkedNoteId(null);
    setLinkedBrandId(null);
    setFilter(null);
    showToast(dueDate === todayDate ? "Agregado a Hoy" : `Agregado a Próximos (${relativeDateLabel(dueDate, todayDate).toLowerCase()})`);
  };

  const createNote = async () => {
    abrirHubVista("notas");
    const id = await onCreateNote();
    if (id) {
      setOpenNoteId(id);
      setPrefs({ paneles: { nota: true } });
    }
  };

  const openNote = (id: string) => {
    abrirHubVista("notas");
    setOpenNoteId(id);
    setPrefs({ paneles: { nota: true } });
    if (!isDesktop()) document.getElementById("panel-nota")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const linkCaptureToNote = (id: string) => {
    setLinkedNoteId(id);
    focusCapture();
  };

  // Desde el HUD minimalista se abre en el riel (escritorio) o en el botón móvil; en Lienzo libre, en el dock o la barra superior (issue 241).
  const openBackground = () => setPickerOpen(selectorDeFondo("dock", { escritorio: isDesktop(), hayDock: Boolean(dock), minimalista: prefs.distribucion !== "libre" }));
  const openBackgroundArriba = () => setPickerOpen(selectorDeFondo("arriba", { escritorio: isDesktop(), hayDock: Boolean(dock), minimalista: prefs.distribucion !== "libre" }));

  // Elegir una foto abre el recorte (issue 150); se sube lo que la persona encuadra.
  const pickAvatar = (file: File) => {
    if (!props.profile) return;
    const invalid = avatarFileError(file);
    if (invalid) return showToast(invalid);
    setRecorte({ file, error: null });
  };
  const uploadRecorte = async (file: File) => {
    if (!props.profile || !recorte) return;
    setAvatarBusy(true);
    const result = await props.profile.onUploadAvatar(file);
    setAvatarBusy(false);
    if (!result.ok) return setRecorte({ ...recorte, error: result.message });
    setAvatarUrl(result.value);
    setRecorte(null);
    showToast("Foto actualizada");
  };

  // El punto cambia al instante; si el servidor no lo guarda, vuelve al anterior y avisa.
  const changePresence = async (status: EspacioPresence) => {
    const onChange = props.profile?.onChangePresence;
    if (!onChange || status === presence) return;
    const previous = presence;
    setPresence(status);
    const result = await onChange(status);
    if (!result.ok) { setPresence(previous); showToast(result.message); }
  };

  const paletteActions: PaletteAction[] = [
    ...(chat?.active || herramienta !== "hoy" ? [{ id: "hoy", label: BACK_TO_HUB_LABEL, hint: "Retoma tus pendientes", icon: "hoy" as const, run: () => selectHerramienta("hoy") }] : []),
    ...(chat && !chat.active ? [{ id: "chat", label: "Abrir chat", hint: "Canales y mensajes de tu agencia", icon: "chat" as const,
      run: () => window.location.assign(chat.href) }] : []),
    ...(!chat?.active && habilitadas.has("calendario") && herramienta !== "calendario" ? [{ id: "calendario", label: "Abrir calendario", hint: "Piezas por mes, semana o lista", icon: "hoy" as const, run: () => selectHerramienta("calendario") }] : []),
    ...(!chat?.active && habilitadas.has("contenido") && herramienta !== "contenido" ? [{ id: "contenido", label: "Abrir contenido", hint: "Copy, medios de marca y aprobaciones", icon: "nota" as const, run: () => selectHerramienta("contenido") }] : []),
    ...(!chat?.active && habilitadas.has("clientes") && herramienta !== "clientes" ? [{ id: "clientes", label: "Abrir clientes", hint: "Marcas del espacio", icon: "equipo" as const, run: () => selectHerramienta("clientes") }] : []),
    { id: "pendiente", label: "Nuevo pendiente", hint: "Escríbelo en la captura de Hoy", icon: "mas", run: () => { selectHerramienta("hoy"); setTimeout(focusCapture, 0); } },
    { id: "nota", label: "Nueva nota", hint: "Se abre lista para escribir", icon: "nota", run: () => void createNote() },
    ...(hubVista !== "notas" || herramienta !== "hoy" ? [{ id: "notas", label: "Ver notas", hint: "Todas tus notas, con búsqueda", icon: "nota" as const, run: () => abrirHubVista("notas") }] : []),
    { id: "fondo", label: "Cambiar fondo", hint: "Elige el fondo de tu espacio", icon: "imagen", run: () => setTimeout(openBackground, 0) },
    prefs.distribucion === "enfoque"
      ? { id: "lado", label: "Salir del modo enfoque", hint: "Vuelve tu espacio estructurado", icon: "lado", run: () => setPrefs({ distribucion: "lado" }) }
      : { id: "enfoque", label: "Modo enfoque", hint: "Solo el panel de Hoy", icon: "enfoque", run: () => setPrefs({ distribucion: "enfoque" }) },
    prefs.distribucion === "libre"
      ? { id: "estructurada", label: "Cambiar a vista estructurada", hint: "Notas a la izquierda y operación a la derecha", icon: "lado", run: () => setPrefs({ distribucion: "lado" }) }
      : { id: "libre", label: "Abrir lienzo libre", hint: "Organiza los paneles a tu gusto", icon: "libre", run: () => setPrefs({ distribucion: "libre" }) },
    { id: "tema", label: theme === "dark" ? "Cambiar a tema claro" : "Cambiar a tema oscuro", hint: "Cambia los colores de tu espacio", icon: theme === "dark" ? "sol" : "luna", run: () => setTheme(theme === "dark" ? "light" : "dark") },
    ...(props.profile ? [{ id: "perfil", label: "Editar perfil", hint: "Tu nombre y tu foto", icon: "usuario" as const, run: () => setTimeout(() => setProfileOpen(true), 0) }] : []),
    { id: "agencia", label: "Crear agencia", hint: "Para trabajar con tu equipo", icon: "mas", run: () => setTimeout(() => setTeamMode("crear"), 0) },
    ...(activeWorkspace.kind === "agency" ? [{ id: "equipo", label: "Equipo e invitaciones", hint: "Quién está y a quién invitaste", icon: "equipo" as const, run: () => setTimeout(() => setTeamMode("equipo"), 0) }] : []),
    { id: "json", label: "Exportar en JSON", hint: "Descarga todo lo que escribiste", icon: "descargar", run: () => onExport("json") },
    { id: "md", label: "Exportar en Markdown", hint: "Descarga tus notas como texto", icon: "descargar", run: () => onExport("md") },
  ];

  const openedNote = notes.find((note) => note.id === openNoteId) ?? null;
  const overdueCount = todos.filter((todo) => !todo.isDone && todo.dueDate !== null && todo.dueDate < todayDate).length;
  const todayCount = todos.filter((todo) => !todo.isDone && todo.dueDate === todayDate).length;
  const saveValues = Object.values(noteSaveStates);
  const saveState: NoteSaveState = saveValues.includes("error") ? "error" : saveValues.includes("saving") ? "saving" : "saved";
  const layout = prefs.distribucion;
  const panels = layout === "enfoque" ? { hoy: true, nota: false, notas: false } : { ...prefs.paneles, hoy: prefs.paneles.hoy || (!prefs.paneles.nota && !prefs.paneles.notas) };
  const sideCount = Number(panels.nota) + Number(panels.notas);

  const hoyClass = layout === "enfoque" ? "lg:w-full lg:max-w-3xl" : layout === "libre" && sideCount > 0 ? "lg:row-span-2" : "";
  const sideClass = layout === "libre" && sideCount === 1 ? "lg:row-span-2" : "";
  const gridClass =
    layout === "enfoque"
      ? "lg:flex lg:justify-center"
      : layout === "libre" && panels.hoy && sideCount > 0
        ? "lg:grid lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] lg:grid-rows-[minmax(0,1.15fr)_minmax(0,1fr)]"
        : "lg:grid lg:auto-cols-fr lg:grid-flow-col";

  const linkedNote = notes.find((note) => note.id === linkedNoteId);
  const suggestion = toast
    ? { message: toast.message, ...(toast.undo ? { action: { label: "Deshacer", run: () => { toast.undo?.(); setToast(null); } } } : {}) }
    : props.overdueSuggestion ?? null;
  const dock = !chat?.active && herramienta === "hoy" ? createTodayDock({
    todos, date: todayDate, layout, onLayout: (distribucion) => setPrefs({ distribucion }),
    filter, onFilter: (next) => { setFilter(next); setPrefs({ paneles: { hoy: true } }); },
    createNote: () => void createNote(), saveState, suggestion,
    entry: {
      label: "Capturar pendiente", hint: "Captura… prueba «llamar a Lumen mañana !alta»", shortcut: "C",
      submitIcon: <HubiFace className="size-5" />,
      linked: linkedNote ? { label: linkedNote.title || "sin título", remove: () => setLinkedNoteId(null) } : undefined,
      brandPicker: (props.contenidoMarcas?.length ?? 0) > 0
        ? { brands: props.contenidoMarcas!, selectedBrandId: linkedBrandId, onSelect: setLinkedBrandId }
        : undefined,
      chips: (text) => captureChips(analyzeCapture(text), notes),
      onSubmit: (text) => void submitCapture(text), error: captureError,
    },
  }) : null;
  const shortcuts = [
    { key: "Ctrl K", label: "Buscar o ejecutar", run: () => setPaletteOpenWithNotify(true) },
    { key: "/", label: "Abrir la búsqueda", run: () => setPaletteOpenWithNotify(true) },
    ...(dock ? [{ key: dock.entry.shortcut, label: "Escribir un pendiente", run: focusCapture }, ...dock.actions] : []),
  ];
  const calendarHelpShortcuts = !chat?.active && herramienta === "calendario" && habilitadas.has("calendario")
    ? [
        { key: "N", label: "Nueva pieza", run: noop },
        { key: "H", label: "Ir a hoy", run: noop },
        { key: "M", label: "Vista mes", run: noop },
        { key: "S", label: "Vista semana", run: noop },
        { key: "L", label: "Vista lista", run: noop },
        { key: "[ / ]", label: "Periodo anterior / siguiente", run: noop },
      ]
    : [];
  const topBarShortcuts = [...shortcuts, ...calendarHelpShortcuts];

  const shortcutHandler = createShortcutRegistry(shortcuts);
  const shortcutHandlerRef = useRef(shortcutHandler);
  useEffect(() => {
    shortcutHandlerRef.current = shortcutHandler;
  });

  useEffect(() => attachStableKeydownListener(window, () => shortcutHandlerRef.current), []);

  const calendarioChip = habilitadas.has("calendario") && props.calendarioResumen ? (() => {
    const n = props.calendarioResumen.piezasSemana;
    const etiqueta = n === null ? "Calendario editorial" : n === 0 ? "Sin piezas esta semana" : n === 1 ? "1 pieza esta semana" : `${n} piezas esta semana`;
    return { etiqueta, cantidad: n, onAbrir: () => selectHerramienta("calendario") };
  })() : undefined;

  const fondoVisible = prefs.fondo === "imagen" && !wallpaperUrl ? "contornos" : prefs.fondo;
  const modoLienzo = layout === "libre";
  const enLienzo = !chat?.active && desktop && modoLienzo && herramienta === "hoy";
  const panelVariante = modoLienzo ? (esFondoDeImagen(fondoVisible) || enLienzo ? "glass" : "matte") : "planealo";

  const captureSlot = !modoLienzo && dock && (captureOpen || Boolean(linkedNoteId) || Boolean(captureError)) ? (
    <div
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          setCaptureOpen(false);
          setLinkedNoteId(null);
        }
      }}
      className="hubly-flow-in rounded-(--radius-card) border border-(--border-pane) bg-(--surface-raised) p-2 shadow-(--shadow-soft)"
    >
      <CaptureField ref={inlineCapture} {...dock.entry} />
    </div>
  ) : null;

  const displayWorkspaceName = switching
    ? targetName
    : (activeWorkspace.kind === "agency" ? activeWorkspace.name : "Espacio personal");
  const brandOrbTrigger = (
    <Dropdown>
      <Dropdown.Trigger
        aria-label={`Cambiar de espacio (actual: ${displayWorkspaceName})`}
        className={navStyle === "clasica"
          ? "hubly-pressable inline-flex h-9 max-w-36 cursor-pointer items-center gap-2 rounded-(--radius-pill) border-0 bg-transparent px-2 text-sm font-medium text-(--text-primary) hover:bg-(--surface-subtle)"
          : "hubly-orb-btn cursor-pointer border-0 motion-reduce:transition-none"}
      >
        <HubiFace className={navStyle === "compacta" ? "size-5" : "size-6"} />
        {navStyle === "clasica" && (
          <span className="truncate">
            {switching ? targetName : (activeWorkspace.kind === "agency" ? activeWorkspace.name : "Hubly")}
          </span>
        )}
      </Dropdown.Trigger>
      <Dropdown.Popover placement="right top" className="hubly-pop-surface hubly-popover-scroll w-64 rounded-(--radius-card) p-1.5 text-(--text-primary) shadow-(--shadow-floating)">
        <Dropdown.Menu
          aria-label="Tus espacios"
          className="hubly-sin-anillo"
          onAction={(key) => {
            if (key === "__crear__") setTimeout(() => setTeamMode("crear"), 0);
            else if (key === "__equipo__") setTimeout(() => setTeamMode("equipo"), 0);
            else if (typeof key === "string") (props.onSelectWorkspace ?? noop)(key);
          }}
        >
          <Dropdown.Section aria-label="Espacios">
            {workspaces.map((ws) => {
              const nombre = ws.kind === "personal" ? "Espacio personal" : ws.name;
              const activo = ws.id === activeWorkspace.id;
              const itemLabel = `${nombre}${activo ? " (activo)" : ""}${ws.kind === "agency" ? `, ${ROLE_LABEL[ws.role]}` : ""}`;
              return (
                <Dropdown.Item
                  key={ws.id}
                  id={ws.id}
                  textValue={nombre}
                  aria-label={itemLabel}
                  className="flex min-h-10 items-center gap-2 rounded-(--radius-control) px-2.5 text-sm"
                >
                  <Icon name={ws.kind === "agency" ? "equipo" : "usuario"} className="size-4 shrink-0" />
                  <span className="min-w-0 grow truncate">{nombre}</span>
                  {ws.kind === "agency" && <span className="shrink-0 text-xs text-(--text-muted)">{ROLE_LABEL[ws.role]}</span>}
                  {activo && <Icon name="check" className="size-4 shrink-0 text-(--action-primary)" />}
                </Dropdown.Item>
              );
            })}
          </Dropdown.Section>
          <Dropdown.Section aria-label="Acciones" className="border-t border-(--border-subtle) pt-1">
            {activeWorkspace.kind === "agency" && !switching ? (
              <Dropdown.Item id="__equipo__" textValue="Equipo e invitaciones" className="flex min-h-10 items-center gap-2 rounded-(--radius-control) px-2.5 text-sm">
                <Icon name="equipo" className="size-4 shrink-0" />
                <span>Equipo e invitaciones</span>
              </Dropdown.Item>
            ) : null}
            <Dropdown.Item id="__crear__" textValue="Crear agencia" className="flex min-h-10 items-center gap-2 rounded-(--radius-control) px-2.5 text-sm">
              <Icon name="mas" className="size-4 shrink-0" />
              <span>Crear agencia</span>
            </Dropdown.Item>
          </Dropdown.Section>
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );

  const renderOpcionesMenu = (lado: "desktop" | "mobile") => (
    <OpcionesMenu
      isOpen={optionsOpen === lado}
      onOpenChange={(open) => setOptionsOpen(open ? lado : null)}
      placement={lado === "desktop" ? "top start" : "top end"}
      workspaces={workspaces}
      activeWorkspace={activeWorkspace}
      userEmail={props.userEmail}
      userName={profileName}
      timezone={timezone}
      presence={presence}
      {...(props.profile?.onChangePresence ? { onChangePresence: (status: EspacioPresence) => void changePresence(status) } : {})}
      layout={layout}
      shortcuts={topBarShortcuts}
      onSelectWorkspace={props.onSelectWorkspace ?? noop}
      onCreateAgency={() => setTimeout(() => setTeamMode("crear"), 0)}
      onOpenTeam={() => setTimeout(() => setTeamMode("equipo"), 0)}
      onOpenPalette={() => setTimeout(() => setPaletteOpenWithNotify(true), 0)}
      onOpenApariencia={() => setTimeout(() => setPickerOpen(lado === "desktop" ? "carril" : "mobile"), 0)}
      onToggleLienzo={() => setPrefs({ distribucion: layout === "libre" ? "lado" : "libre" })}
      onEditProfile={props.profile ? () => setTimeout(() => setProfileOpen(true), 0) : undefined}
      onExport={onExport}
      onSignOut={onSignOut}
      trigger={lado === "desktop" ? (
        <Button
          variant="ghost"
          aria-label="Opciones"
          data-active={optionsOpen === "desktop" || pickerOpen === "carril" ? "true" : undefined}
          className={navStyle === "clasica"
            ? "hubly-pressable min-h-10 justify-start gap-2 rounded-(--radius-control) px-0 text-sm font-medium text-(--text-muted) hover:text-(--text-primary)"
            : "hubly-orb-btn motion-reduce:transition-none"}
        >
          <Icon name="grip" className="size-5" />
          {navStyle === "clasica" && <span>Opciones</span>}
        </Button>
      ) : (
        <Button
          variant="ghost"
          aria-label="Opciones"
          data-active={optionsOpen === "mobile" || pickerOpen === "mobile" ? "true" : undefined}
          className="hubly-mobile-options-orb pointer-events-auto motion-reduce:transition-none"
        >
          <Icon name="grip" className="size-5" />
        </Button>
      )}
    />
  );

  const hoyPanel = (className: string, { enTablero = false }: { enTablero?: boolean } = {}) => (
    <HoyPanel
      enTablero={enTablero}
      todos={todos}
      notes={notes}
      todayDate={todayDate}
      filter={filter}
      recentlyDone={recentlyDone}
      freshIds={freshIds}
      calendarioChip={enTablero ? undefined : calendarioChip}
      contenidoResumen={habilitadas.has("contenido") ? props.contenidoResumen : undefined}
      avisosAprobacion={habilitadas.has("contenido") ? props.avisosAprobacion : undefined}
      onAbrirPieza={habilitadas.has("contenido") ? abrirContenidoPieza : undefined}
      marcasPorId={marcasPorId.size > 0 ? marcasPorId : undefined}
      onToggle={(id) => void toggleTodo(id)}
      onChangeVisibility={props.onChangeTodoVisibility}
      onClearFilter={() => setFilter(null)}
      workspaceBadge={!enTablero && !modoLienzo && activeWorkspace.kind === "agency" ? activeWorkspace.name : undefined}
      focusMode={layout === "enfoque"}
      onToggleFocus={!modoLienzo ? () => setPrefs({ distribucion: layout === "enfoque" ? "lado" : "enfoque" }) : undefined}
      onQuickAdd={!modoLienzo ? () => { setCaptureOpen((open) => !open); setTimeout(() => inlineCapture.current?.focus(), 0); } : undefined}
      captureSlot={captureSlot}
      variante={panelVariante}
      className={className}
    />
  );
  const notaPanel = (className: string, { selector = !modoLienzo, dentroDeNotas = false }: { selector?: boolean; dentroDeNotas?: boolean } = {}) => (
    <NotaPanel
      dentroDeNotas={dentroDeNotas}
      note={openedNote}
      allNotes={selector ? notes : undefined}
      onSelectNote={selector ? openNote : undefined}
      hasMoreNotes={props.hasMoreNotes}
      loadingMoreNotes={props.loadingMoreNotes}
      onLoadMoreNotes={props.onLoadMoreNotes}
      linkedTodos={openedNote ? todos.filter((todo) => todo.noteId === openedNote.id) : []}
      saveState={openedNote ? (noteSaveStates[openedNote.id] ?? "saved") : "saved"}
      onSave={onSaveNote}
      onTogglePin={onTogglePin}
      onToggleArchive={onToggleArchive}
      onChangeVisibility={props.onChangeNoteVisibility}
      onCreateTodoFromNote={linkCaptureToNote}
      onCreateNote={() => void createNote()}
      onClose={() => setPrefs({ paneles: { nota: false } })}
      variante={panelVariante}
      className={className}
    />
  );
  const notasPanel = (className: string) => (
    <NotasPanel
      notes={notes}
      openNoteId={openNoteId}
      onOpen={openNote}
      onCreateNote={() => void createNote()}
      hasMoreNotes={props.hasMoreNotes}
      loadingMoreNotes={props.loadingMoreNotes}
      onLoadMoreNotes={props.onLoadMoreNotes}
      onClose={() => setPrefs({ paneles: { notas: false } })}
      variante={esFondoDeImagen(fondoVisible) || enLienzo ? "glass" : "matte"}
      className={className}
    />
  );
  // El fondo se elige desde la tuerca; el selector se ancla, invisible, a la barra del lienzo.
  const barraProps: Omit<LienzoBarraProps, "lienzo"> = {
    layout, onLayout: (distribucion) => setPrefs({ distribucion }), onOpenFondo: openBackground,
    fondo: <BackgroundPicker imagen={imagenControls} prefs={prefs} onChange={setPrefs} isOpen={pickerOpen === "desktop"}
      onOpenChange={(open) => setPickerOpen(open ? "desktop" : null)} triggerClassName="pointer-events-none invisible absolute right-2 bottom-full size-0 min-w-0 p-0" />,
    widgets: <WidgetsCajon activos={widgets.puestos} onToggle={toggleWidget} triggerClassName="size-(--dock-control) min-w-(--dock-control) text-(--text-secondary) data-[hovered]:text-(--text-primary)" />,
  };
  const widgetDatos: WidgetDatos = {
    timezone: timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone, todos, todayDate,
    semana: resumenSemana(todos, todayDate), onToggleTodo: (todoId) => void onToggleTodo(todoId),
  };
  const lienzoItems: LienzoItem[] = [
    ...(panels.hoy ? [{ id: "hoy", rect: LIENZO_INICIAL.hoy, node: hoyPanel("h-full") }] : []),
    ...(panels.nota ? [{ id: "nota", rect: LIENZO_INICIAL.nota, node: notaPanel("h-full") }] : []),
    ...(panels.notas ? [{ id: "notas", rect: LIENZO_INICIAL.notas, node: notasPanel("h-full") }] : []),
    ...widgets.lienzo.map((id) => ({ id: `widget-${id}`, rect: WIDGET_INICIAL[id], node: <WidgetPanel id={id} {...widgetDatos} /> })),
  ];

  const mobileTools = herramientasDisponibles(habilitadas).filter((t) => t.id !== "hoy" && t.disponible);

  return (
    <div
      ref={rootRef}
      data-shell-modo={modoLienzo ? "lienzo" : "minimalista"}
      className={modoLienzo
        ? `relative isolate min-h-dvh text-(--text-primary) lg:grid lg:h-dvh lg:grid-cols-[auto_minmax(0,1fr)] lg:grid-rows-[var(--frame-topbar-h)_minmax(0,1fr)_auto] lg:gap-3 lg:overflow-hidden lg:p-3 ${esFondoDeImagen(fondoVisible) ? "hubly-fondo-imagen" : ""} ${chat?.active ? "flex h-dvh flex-col overflow-hidden" : ""}`
        : `relative isolate flex min-h-dvh flex-col bg-(--surface-canvas) text-(--text-primary) lg:h-dvh lg:flex-row lg:overflow-hidden ${chat?.active ? "h-dvh overflow-hidden" : ""}`}
    >
      {modoLienzo && <Wallpaper fondo={fondoVisible} imagenUrl={wallpaperUrl} animado={fondoMovimiento === "animado"} />}
      <a href="#contenido" className="sr-only z-50 rounded-(--radius-control) bg-(--surface-raised) px-3 py-2 text-sm font-medium text-(--text-primary) shadow-(--shadow-floating) focus:not-sr-only focus:fixed focus:top-3 focus:left-3">Saltar al contenido</a>

      {modoLienzo && (
        <div className="hubly-marco-arriba relative sticky top-0 z-30 shrink-0 p-3 lg:static lg:col-span-2 lg:p-0">
          <TopBar
            todayDate={todayDate}
            timezone={timezone}
            shortcuts={topBarShortcuts}
            onOpenPalette={() => setPaletteOpenWithNotify(true)}
            onOpenBackground={openBackgroundArriba}
            seccion={{ esHub: !chat?.active && herramienta === "hoy", nombre: chat?.active ? "Chat" : herramientaPorId(herramienta).nombre }}
            onExport={onExport}
            onSignOut={onSignOut}
            workspaces={workspaces}
            activeWorkspace={activeWorkspace}
            {...(switching ? { switchingTo: { name: targetName, kind: targetKind } } : {})}
            onSelectWorkspace={props.onSelectWorkspace ?? noop}
            onCreateAgency={() => setTeamMode("crear")}
            onOpenTeam={() => setTeamMode("equipo")}
            toolName={chat?.active ? "Chat" : herramientaPorId(herramienta).nombre}
            panels={prefs.paneles}
            onTogglePanel={(id) => setPrefs({ distribucion: layout, paneles: { [id]: !prefs.paneles[id] } })}
            focusMode={false}
            onToggleFocus={() => setPrefs({ distribucion: "enfoque" })}
            userEmail={props.userEmail}
            userName={profileName}
            avatarUrl={avatarUrl}
            avatarBusy={avatarBusy}
            presence={presence}
            {...(props.profile?.onChangePresence ? { onChangePresence: (status: EspacioPresence) => void changePresence(status) } : {})}
            {...(props.profile ? { onEditProfile: () => setProfileOpen(true), onPickAvatar: pickAvatar } : {})}
          />
          <BackgroundPicker imagen={imagenControls} prefs={prefs} onChange={setPrefs} isOpen={pickerOpen === "arriba"} placement="bottom end"
            onOpenChange={(open) => setPickerOpen(open ? "arriba" : null)} triggerClassName="pointer-events-none invisible absolute right-24 top-full size-0 min-w-0 p-0" />
        </div>
      )}

      <div className={modoLienzo
        ? "relative z-20 hidden min-h-0 lg:col-start-1 lg:row-span-2 lg:row-start-2 lg:flex lg:items-center"
        : "relative z-20 hidden lg:flex lg:h-dvh lg:shrink-0"}
      >
        <Carril
          expandido={carrilExpandido}
          onToggleExpandido={toggleCarril}
          activa={chat?.active ? undefined : herramienta}
          chat={chat ? { ...chat, unreadMentions: props.chatUnreadMentions ?? chat.unreadMentions } : undefined}
          onSelect={selectHerramienta}
          cargando={switching}
          habilitadas={habilitadas}
          hoyPendientes={overdueCount + todayCount}
          brandSlot={brandOrbTrigger}
          onOpenSearch={() => setPaletteOpenWithNotify(true)}
          optionsSlot={renderOpcionesMenu("desktop")}
          onOpenApariencia={() => setPickerOpen("carril")}
        />
        <BackgroundPicker
          imagen={imagenControls}
          prefs={prefs}
          onChange={setPrefs}
          isOpen={pickerOpen === "carril"}
          placement="right bottom"
          onOpenChange={(open) => setPickerOpen(open ? "carril" : null)}
          triggerClassName="pointer-events-none invisible absolute bottom-4 left-full size-0 min-w-0 p-0"
        />
      </div>

      <main
        id="contenido"
        tabIndex={-1}
        className={modoLienzo
          ? `relative flex flex-col gap-3 px-3 outline-none lg:col-start-2 lg:row-start-2 lg:min-h-0 lg:p-0 ${chat?.active ? "min-h-0 grow overflow-hidden pb-20" : "pb-44 lg:overflow-y-auto"}`
          : `relative flex min-w-0 grow flex-col outline-none lg:h-dvh ${chat?.active ? "min-h-0 overflow-hidden p-3 pb-24 lg:p-4 lg:pl-2" : herramienta === "hoy" ? "pb-24 lg:overflow-hidden lg:pb-0" : "p-4 pb-28 lg:overflow-y-auto lg:p-6 lg:pl-3"}`}
        aria-busy={switching}
      >
      <div key={activeWorkspace.id} className={`hubly-espacio-escena flex min-h-0 grow flex-col gap-3 ${switched ? "hubly-espacio-entra" : ""}`} {...hide}>
      {actionError && (
        <div role="alert" className="hubly-aviso hubly-toast-in fixed inset-x-3 z-40 mx-auto flex w-fit max-w-lg items-center gap-2 rounded-(--radius-pill) border border-(--border-pane) bg-(--surface-raised) py-1.5 pr-2 pl-3.5 text-xs text-(--status-danger-text) shadow-(--shadow-floating)">
          <span className="size-1.5 shrink-0 rounded-full bg-(--status-danger-text)" aria-hidden="true" />
          <span className="min-w-0 py-1 break-words">{actionError.message}</span>
          <Button size="sm" variant="danger-soft" className="hubly-zona-tactil relative h-7 shrink-0 rounded-(--radius-pill) px-2.5 text-xs" onPress={actionError.onRetry}>Reintentar</Button>
        </div>
      )}
      {chat && !chat.active && herramienta === "hoy" && (() => {
        const mentions = props.chatUnreadMentions ?? chat.unreadMentions ?? 0;
        const mentionText = mentions === 1 ? "1 mención sin leer" : `${mentions} menciones sin leer`;
        return <a href={chat.unread || mentions > 0 ? chat.unreadHref : chat.href}
          className={`${modoLienzo ? "hubly-glass" : "mx-4 mt-3 rounded-(--radius-card) border border-(--border-pane) bg-(--surface-raised) lg:mx-5 lg:ml-2"} relative z-10 flex min-h-11 shrink-0 items-center gap-3 rounded-(--radius-card) px-4 text-sm font-medium hover:bg-(--surface-subtle)`}>
          <Icon name="chat" className="size-4.5" />
          <span className="grow">{chat.unread === null ? "Abrir chat" : chat.unread === 0 ? "Chat al día" : chat.unread === 1 ? "1 conversación sin leer" : `${chat.unread} conversaciones sin leer`}</span>
          {mentions > 0 && (
            <span data-hoy-mentions={mentions} aria-label={mentionText}
              className="rounded-(--radius-pill) bg-(--action-primary) px-2.5 py-0.5 text-xs font-medium text-(--on-action-primary)">
              {mentionText}
            </span>
          )}
        </a>;
      })()}
      <div key={chat?.active ? "chat" : herramienta} className={`flex min-h-0 grow flex-col gap-3 ${!chat?.active && herramienta === "hoy" && enLienzo ? "hubly-seccion-fundido" : "hubly-seccion-entra"}`}>
      {chat?.active ? chat.content : herramienta !== "hoy" ? (contenidoHerramientas?.[herramienta] ?? <Proximamente herramienta={herramientaPorId(herramienta)} />) : enLienzo ? (
        <Lienzo items={lienzoItems} barra={{ slot: barraSlot, ...barraProps }} menu={{
          onNuevoPendiente: focusCapture, onNuevaNota: () => void createNote(), onPersonalizar: openBackground,
          widgets: WIDGETS.map((widget) => ({ id: widget.id, nombre: widget.nombre, puesto: widgets.puestos.includes(widget.id) })),
          onWidget: (id) => { const widget = WIDGETS.find((entry) => entry.id === id); if (widget) toggleWidget(widget.id); },
        }} />
      ) : !modoLienzo && layout !== "enfoque" ? (
        hubVista === "notas" ? (
          <NotasVista
            notes={notes}
            openNoteId={openNoteId}
            onOpen={openNote}
            onCreateNote={() => void createNote()}
            onVolver={() => abrirHubVista("tablero")}
            hasMoreNotes={props.hasMoreNotes}
            loadingMoreNotes={props.loadingMoreNotes}
            onLoadMoreNotes={props.onLoadMoreNotes}
            editor={notaPanel("min-h-0 grow", { selector: !desktop, dentroDeNotas: true })}
          />
        ) : (
          <HubTablero
            nombre={profileName}
            todayDate={todayDate}
            conteos={{
              hoy: todayCount,
              vencidos: overdueCount,
              piezasSemana: calendarioChip?.cantidad ?? null,
              notas: notes.filter((note) => !note.isArchived).length,
              hayMasNotas: props.hasMoreNotes,
            }}
            filtro={filter}
            onFiltro={setFilter}
            onAbrirCalendario={calendarioChip?.onAbrir}
            onAbrirNotas={() => abrirHubVista("notas")}
            onAbrirNota={openNote}
            onNuevaNota={() => void createNote()}
            notas={notes}
            widgetDatos={widgetDatos}
            workspaceBadge={activeWorkspace.kind === "agency" ? activeWorkspace.name : undefined}
            pendientes={hoyPanel("", { enTablero: true })}
          />
        )
      ) : !modoLienzo ? (
        // Modo enfoque: solo los pendientes, centrados.
        <div data-hub-vista="enfoque" className="flex min-h-0 grow flex-col p-4 lg:h-full lg:overflow-hidden lg:p-5 lg:pl-2">
          <div className="mx-auto flex min-h-0 w-full max-w-2xl flex-col lg:h-full">
            {hoyPanel("grow lg:h-full")}
          </div>
        </div>
      ) : (
        <div className={`flex flex-col gap-3 lg:min-h-144 lg:grow ${gridClass}`}>
          {panels.hoy && hoyPanel(`max-h-160 lg:max-h-none ${hoyClass}`)}
          {panels.nota && notaPanel(`min-h-72 ${sideClass}`)}
          {panels.notas && notasPanel(sideClass)}
        </div>
      )}
      </div>
      </div>
      {switching && <div role="status" className="hubly-espacio-carga hubly-card-squircle pointer-events-none absolute inset-x-4 top-4 flex items-center gap-3 border border-(--border-pane) p-4 text-sm font-medium">Abriendo {targetName}…</div>}
      </main>

      {/* Dock clásico y bandeja: solo presentes en modo Lienzo libre opcional. */}
      {modoLienzo && dock && <div className="hubly-espacio-escena fixed bottom-3 left-3 z-20 hidden lg:block" {...hide}><Bandeja datos={widgetDatos} anclados={widgets.bandeja} /></div>}
      {modoLienzo && dock && <div className="hubly-espacio-escena z-20 hidden min-w-0 gap-3 lg:col-start-2 lg:row-start-3 lg:flex lg:items-end 2xl:grid 2xl:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]" {...hide}>
        <span aria-hidden="true" className="hidden 2xl:block" />
        <div className="flex min-w-0 grow justify-center"><Dock ref={desktopCapture} config={dock} sinVista /></div>
        <div ref={setBarraSlot} className="flex shrink-0 justify-end">
          {!enLienzo && <LienzoBarra {...barraProps} />}
        </div>
      </div>}

      {/* Dock inferior móvil estilo Planealo: píldora flotante centrada + orbe sólido de Opciones (< 1024px). */}
      {!modoLienzo ? (
        <div className="pointer-events-none fixed inset-x-0 bottom-3 z-30 flex items-center justify-center gap-2 px-3 lg:hidden">
          <nav aria-label="Navegación del espacio" className="hubly-mobile-pill-dock pointer-events-auto" {...hide}>
            <button
              type="button"
              aria-label="Hub"
              aria-current={!chat?.active && herramienta === "hoy" ? "page" : undefined}
              onClick={() => selectHerramienta("hoy")}
              className="hubly-mobile-dock-link hubly-pressable"
            >
              <HerramientaIcono id="hoy" activo={!chat?.active && herramienta === "hoy"} className="size-5" />
            </button>
            {mobileTools.map((tool) => (
              <button
                key={tool.id}
                type="button"
                aria-label={tool.nombre}
                aria-current={!chat?.active && herramienta === tool.id ? "page" : undefined}
                onClick={() => selectHerramienta(tool.id)}
                className="hubly-mobile-dock-link hubly-pressable"
              >
                <HerramientaIcono id={tool.id} activo={!chat?.active && herramienta === tool.id} className="size-5" />
              </button>
            ))}
            {chat && (
              <a
                href={chat.href}
                aria-label="Chat"
                aria-current={chat.active ? "page" : undefined}
                className="hubly-mobile-dock-link hubly-pressable"
              >
                <Icon name="chat" active={chat.active} className="size-5" />
              </a>
            )}
          </nav>

          <div className="relative pointer-events-auto">
            {renderOpcionesMenu("mobile")}
            <BackgroundPicker
              imagen={imagenControls}
              prefs={prefs}
              onChange={setPrefs}
              isOpen={pickerOpen === "mobile"}
              placement="top"
              onOpenChange={(open) => setPickerOpen(open ? "mobile" : null)}
              triggerClassName="pointer-events-none invisible absolute right-0 bottom-full size-0 min-w-0 p-0"
            />
          </div>
        </div>
      ) : (
        <div {...(dock ? { role: "toolbar", "aria-label": dock.label } : {})} className="hubly-glass hubly-barra-movil fixed z-30 flex flex-col gap-2 rounded-(--radius-pane) p-2 shadow-(--shadow-pill) lg:hidden">
          {dock && <div className="hubly-espacio-escena flex flex-col gap-2" {...hide}><DockStatus suggestion={dock.suggestion ?? null} /><CaptureField ref={mobileCapture} {...dock.entry} /></div>}
          <nav aria-label="Navegación del espacio" className={`grid gap-1 ${mobileNavGridClass(Boolean(chat), Boolean(dock))}`}>
            <Button
              variant="ghost"
              className="hubly-press flex min-h-11 w-full flex-col items-center justify-center gap-0.5 rounded-xl border border-transparent px-1 text-xs font-medium text-(--text-secondary) aria-[current=page]:border-(--accent-primary) aria-[current=page]:bg-(--accent-primary-subtle) aria-[current=page]:font-semibold aria-[current=page]:text-(--accent-primary)"
              {...(!chat?.active && herramienta === "hoy" ? { "aria-current": "page" } : {})}
              onPress={() => {
                selectHerramienta("hoy");
                document.getElementById("panel-hoy")?.scrollIntoView({ behavior: "smooth", block: "start" });
              }}
            >
              <HerramientaIcono id="hoy" className="size-4" />
              <span>{herramientaPorId("hoy").nombre}</span>
            </Button>
            {chat && (
              <a
                href={chat.href}
                aria-current={chat.active ? "page" : undefined}
                className="hubly-press flex min-h-11 w-full flex-col items-center justify-center gap-0.5 rounded-xl border border-transparent px-1 text-xs font-medium text-(--text-secondary) hover:bg-(--hover-acento) aria-[current=page]:border-(--accent-primary) aria-[current=page]:bg-(--accent-primary-subtle) aria-[current=page]:font-semibold aria-[current=page]:text-(--accent-primary)"
              >
                <Icon name="chat" className="size-4" />
                <span>Chat</span>
              </a>
            )}
            <Dropdown>
              <Dropdown.Trigger
                data-activo={!chat?.active && herramienta !== "hoy" ? "true" : undefined}
                className="hubly-press flex min-h-11 w-full flex-col items-center justify-center gap-0.5 rounded-xl border border-transparent px-1 text-xs font-medium text-(--text-secondary) data-[activo=true]:border-(--accent-primary) data-[activo=true]:bg-(--accent-primary-subtle) data-[activo=true]:font-semibold data-[activo=true]:text-(--accent-primary)"
              >
                <Icon name="paneles" className="size-4" />
                <span>{!chat?.active && herramienta !== "hoy" ? herramientaPorId(herramienta).nombre : "Herramientas"}</span>
              </Dropdown.Trigger>
              <Dropdown.Popover placement="top" className="hubly-pop-surface hubly-popover-scroll rounded-xl p-1">
                <Dropdown.Menu aria-label="Herramientas" onAction={(id) => { if (typeof id === "string" && isHerramientaId(id)) selectHerramienta(id); }}>
                  {herramientasMenu.map((tool) => <Dropdown.Item key={tool.id} id={tool.id} className="min-h-11">{tool.disponible ? tool.nombre : `${tool.nombre} · Pronto`}</Dropdown.Item>)}
                </Dropdown.Menu>
              </Dropdown.Popover>
            </Dropdown>
            {dock && <>
              <BackgroundPicker
                imagen={imagenControls}
                prefs={prefs}
                onChange={setPrefs}
                isOpen={pickerOpen === "mobile"}
                onOpenChange={(open) => setPickerOpen(open ? "mobile" : null)}
                triggerLabel="Apariencia"
                triggerClassName="hubly-press flex min-h-11 w-full flex-col items-center justify-center gap-0.5 rounded-xl border border-transparent px-1 text-xs font-medium text-(--text-secondary)"
              />
              <DockMore config={dock} extra={<Button variant="ghost" className="min-h-11" onPress={() => document.getElementById("panel-notas")?.scrollIntoView({ behavior: "smooth", block: "start" })}>Notas</Button>} />
            </>}
          </nav>
        </div>
      )}

      {((!modoLienzo && toast) || (modoLienzo && herramienta !== "hoy" && toast)) && (
        <div
          role="status"
          key={toast.id}
          onMouseEnter={() => setToastPaused(true)}
          onMouseLeave={() => setToastPaused(false)}
          onFocus={() => setToastPaused(true)}
          onBlur={() => setToastPaused(false)}
          className="hubly-aviso hubly-toast-in hubly-glass-inverted fixed inset-x-3 z-40 mx-auto flex w-fit max-w-lg items-center gap-2 rounded-(--radius-pill) py-1.5 pr-2 pl-4 text-xs"
        >
          <span className="min-w-0 py-0.5 break-words">{toast.message}</span>
          {toast.undo && (
            <Button size="sm" variant="ghost" onPress={() => { toast.undo?.(); setToast(null); }} className="hubly-zona-tactil relative h-7 shrink-0 rounded-full px-2.5 text-xs text-(--glass-inverted-text)">Deshacer</Button>
          )}
          <Button isIconOnly size="sm" variant="ghost" aria-label="Cerrar aviso" onPress={() => setToast(null)} className="hubly-zona-tactil relative size-7 min-w-7 shrink-0 rounded-full text-(--glass-inverted-text)">
            <Icon name="cerrar" className="size-3.5" />
          </Button>
        </div>
      )}

      <EquipoDialog
        mode={teamMode}
        onClose={() => setTeamMode(null)}
        workspace={activeWorkspace}
        members={props.members ?? []}
        invitations={props.invitations ?? []}
        inviteLink={props.inviteLink ?? null}
        onCreateAgency={(name) => { void Promise.resolve(props.onCreateAgency?.(name)).then((ok) => { if (ok !== false) setTeamMode(null); }); }}
        onInvite={props.onInvite ?? noop}
        onCopyInvite={(link) => { props.onCopyInvite?.(link); showToast("Enlace copiado"); }}
        onRevokeInvite={props.onRevokeInvite ?? noop}
        onChangeRole={props.onChangeRole ?? noop}
        onRemoveMember={props.onRemoveMember ?? noop}
        onLeave={() => { setTeamMode(null); props.onLeaveAgency?.(); }}
        onExportOwn={() => onExport("json")}
        chatExportHref={chat?.exportHref}
      />

      {props.profile && (
        <PerfilDialog
          isOpen={profileOpen}
          onClose={() => setProfileOpen(false)}
          profile={{ ...props.profile, name: profileName, avatarUrl, email: props.userEmail ?? null, initial: (profileName || props.userEmail)?.trim().charAt(0).toUpperCase() || null }}
          onNameSaved={(name) => { setProfileName(name); showToast("Perfil guardado"); }}
          onAvatarChanged={setAvatarUrl}
          onPickAvatar={pickAvatar}
          avatarBusy={avatarBusy}
        />
      )}
      <FotoRecorte file={recorte?.file ?? null} busy={avatarBusy} error={recorte?.error ?? null} onCancel={() => setRecorte(null)} onConfirm={(file) => void uploadRecorte(file)} />

      <CommandPalette
        isOpen={paletteOpen}
        onOpenChange={setPaletteOpenWithNotify}
        actions={chat?.active ? paletteActions.filter(({ id }) => ["hoy", "tema", "perfil", "equipo", "json", "md"].includes(id)) : paletteActions}
        notes={chat?.active ? [] : notes}
        todos={chat?.active ? [] : todos}
        brands={chat?.active || !habilitadas.has("calendario") ? undefined : props.contenidoMarcas}
        pieces={chat?.active || !habilitadas.has("contenido") ? undefined : props.palettePieces}
        loadingContent={chat?.active || !habilitadas.has("contenido") ? false : props.palettePiecesLoading}
        {...(chat?.active
          ? { examples: CHAT_PALETTE_EXAMPLES }
          : habilitadas.has("contenido")
            ? { examples: CONTENT_PALETTE_EXAMPLES }
            : {})}
        onOpenNote={openNote}
        onFocusTodo={(id) => {
          selectHerramienta("hoy");
          setFilter(null);
          setPrefs({ paneles: { hoy: true } });
          setTimeout(() => document.getElementById(`pendiente-${id}`)?.scrollIntoView({ behavior: "smooth", block: "center" }), 0);
        }}
        onOpenBrand={!chat?.active && habilitadas.has("calendario") ? abrirMarca : undefined}
        onOpenPiece={!chat?.active && habilitadas.has("contenido") ? abrirContenidoPieza : undefined}
        {...(!chat?.active ? { onCreateTodo: (title: string) => { selectHerramienta("hoy"); void submitCapture(title); } } : {})}
      />
    </div>
  );
}

export interface EspacioEstadoProps {
  title?: string;
  message: string;
  busy?: boolean;
  pose?: HubiPose;
  action?: { label: string; onPress: () => void };
  children?: ReactNode;
}

/** Estados de carga, sin sesión y error del espacio sobre lienzo limpio y tarjeta squircle (#75). */
export function EspacioEstado({ title, message, busy, pose = "sentado", action }: EspacioEstadoProps) {
  return (
    <main aria-busy={busy} role={busy ? "status" : "alert"} className="relative isolate flex min-h-dvh items-center justify-center bg-(--surface-canvas) p-4 text-(--text-primary)">
      <div className="hubly-ui-enter flex w-full max-w-md flex-col items-center gap-4 rounded-(--radius-modal) border border-(--border-pane) bg-(--surface-raised) px-6 py-8 text-center shadow-(--shadow-floating)">
        <Hubi acabado="volumen" pose={pose} tamano={96} decorativo {...(busy ? { className: "hubly-float" } : {})} />
        {title && <h1 className="m-0 text-xl font-medium tracking-(--tracking-tight)">{title}</h1>}
        <p className="m-0 text-sm leading-relaxed text-(--text-secondary)">{message}</p>
        {action && (
          <Button variant="primary" className="hubly-pressable min-h-11 rounded-(--radius-pill) px-5" onPress={action.onPress}>
            {action.label}
          </Button>
        )}
      </div>
    </main>
  );
}
