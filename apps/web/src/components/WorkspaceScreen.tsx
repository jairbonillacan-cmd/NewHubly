"use client";
import { canEditItem, parseQuickCapture, suggestOverdueTodos, type ApprovalHubSummary, type Brand, type ContentPiece, type HubContentSummary } from "@hubly/application";
import { createTodoSchema, type PresenceStatus, type UserPreferences } from "@hubly/contracts";
import { BienvenidaDialog, EspacioEstado, EspacioHoy, calendarioRango, esPiezaAtrasada, type BienvenidaVariante, type CalendarioCanal, type CalendarioColorMarca, type HerramientaId, type HubVista, type CaptureInput, type EspacioContenidoResumen, type EspacioMarcaBadge, type EspacioNote, type EspacioTodo, type EspacioVisibility, type EspacioWorkspace, type NoteSaveState, type PalettePieceItem } from "@hubly/ui";
import dynamic from "next/dynamic";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  archiveNoteAction, changeNoteVisibilityAction, changeTodoVisibilityAction, changeWorkspaceMemberRoleAction, completeUserOnboardingAction, createAgencyWorkspaceAction,
  createNoteAction, createTodoAction, createTodoFromNoteAction, exportWorkspaceAction, inviteWorkspaceMemberAction, loadMoreNotesAction, loadWorkspaceDashboardAction,
  pinNoteAction, removeOrLeaveWorkspaceMemberAction, removeWallpaperAction, revokeWorkspaceInvitationAction, saveNoteAction, saveUserPreferencesAction, selectActiveWorkspaceAction, toggleTodoAction,
  updateTodoAction, uploadWallpaperAction, removeAvatarAction, saveDisplayNameAction, savePresenceAction, uploadAvatarAction,
  type WorkspaceInvitationSummary, type WorkspaceMemberSummary, type WorkspaceNote, type WorkspaceSummary, type WorkspaceTodo, type WorkspaceTodoView,
} from "../actions";
import { signOutAction } from "../actions/auth";
import { countWeekContentPiecesAction, createBrandAction, createContentPieceAction, loadContentSnapshotAction, loadHubContentSummaryAction } from "../actions/content";
import { loadHubApprovalSummaryAction } from "../actions/approval";
import { avisosDeAprobacion } from "./hub-aprobacion";
import { createIndicadorCarga } from "./indicador-carga";
import { createLatestWins } from "./latest-wins";
import { createNoteSaveQueue } from "./note-save-queue";
import { syncDocumentTitleMentions } from "./chat/title-mentions";
import { ChatRequestError, agencyExportHref, chatTransport } from "./chat/transport";
import { fromEspacioPreferencias, toEspacioPreferencias } from "./preferences";

// El chat solo se descarga cuando la persona entra a /chat; así /hub y las demás herramientas no cargan su bundle.
const ChatScreen = dynamic(() => import("./chat/ChatScreen").then((mod) => mod.ChatScreen));
// El calendario editorial (ADR 0011) solo se descarga al abrirlo, y solo existe en los espacios del piloto.
// Sin SSR: la vista y los filtros salen de la URL y del ancho de pantalla, que solo conoce el navegador.
const CalendarioScreen = dynamic(() => import("./calendario/CalendarioScreen").then((mod) => mod.CalendarioScreen), {
  ssr: false,
  loading: () => <section aria-label="Cargando calendario" className="hubly-surface-matte flex min-h-96 grow rounded-(--radius-pane) border border-(--border-pane)" />,
});
// Clientes (marcas del piloto, ADR 0011): también se descarga solo al abrirla.
const ClientesScreen = dynamic(() => import("./clientes/ClientesScreen").then((mod) => mod.ClientesScreen), {
  ssr: false,
  loading: () => <section aria-label="Cargando clientes" className="hubly-surface-matte flex min-h-96 grow rounded-(--radius-pane) border border-(--border-pane)" />,
});
// Contenido (compositor y biblioteca de medios, ADR 0017): solo se descarga al abrirla en espacios del piloto.
const ContenidoScreen = dynamic(() => import("./contenido/ContenidoScreen").then((mod) => mod.ContenidoScreen), {
  ssr: false,
  loading: () => <section aria-label="Cargando contenido" className="hubly-surface-matte flex min-h-96 grow rounded-(--radius-pane) border border-(--border-pane)" />,
});

export type ScreenStatus = "loading" | "unauthenticated" | "error" | "ready";
export type AutosaveState = NoteSaveState;
export interface ActionErrorState { message: string; retry: () => Promise<void>; }
export interface WorkspaceScreenProps {
  initialStatus?: ScreenStatus; errorMessage?: string; todayDate?: string; initialTimezone?: string; initialView?: WorkspaceTodoView;
  initialTodos?: WorkspaceTodo[]; initialNotes?: WorkspaceNote[]; initialHasMoreNotes?: boolean; initialActionError?: ActionErrorState | null;
  currentUserId?: string; initialActiveWorkspace?: WorkspaceSummary; initialWorkspaces?: WorkspaceSummary[];
  initialMembers?: WorkspaceMemberSummary[]; initialPendingInvitations?: WorkspaceInvitationSummary[];
  /** Preferencias visuales guardadas (#83); sin ellas el espacio usa las de por defecto. */
  initialPreferences?: UserPreferences;
  /** URL firmada de «Tu imagen» si es el fondo elegido (#84). */
  initialWallpaperImageUrl?: string | null;
  /** Primera entrada después de confirmar la cuenta o aceptar una invitación (?bienvenida=1 / ?bienvenida=invitacion). */
  showWelcome?: boolean;
  welcomeVariant?: BienvenidaVariante | undefined;
  /** Correo de la sesión, para la inicial del avatar. */
  currentUserEmail?: string | null;
  /** Nombre visible y foto de perfil firmada (issue 135). */
  currentUserName?: string | null;
  initialAvatarUrl?: string | null;
  initialPresence?: PresenceStatus;
  /** Herramienta abierta al cargar (?herramienta=). */
  initialHerramienta?: HerramientaId;
  /** Vista del Hub al cargar: tablero (/hub) o notas (/hub/notas). */
  initialHubVista?: HubVista;
  initialChat?: { unread: number | null; unreadMentions?: number | null | undefined } | null;
  /** Piloto del calendario editorial activo en el espacio inicial (ADR 0011). */
  initialContentEnabled?: boolean;
  /** Piezas planeadas esta semana para el chip de Hoy (issue 196). */
  initialContentWeekCount?: number | null;
  /** Resumen editorial de Hoy (ADR 0017): piezas para hoy/atrasadas y en revisión. */
  initialContentHubSummary?: HubContentSummary | null;
  /** Marcas activas visibles en el espacio (ADR 0017) para vincular pendientes y distintivos en Hoy. */
  initialContentBrands?: Brand[];
  chatMode?: boolean;
  initiallyUnread?: boolean;
  onSavePreferences?: (patch: Partial<UserPreferences>) => Promise<unknown>;
  onRetry?: () => void; onLoginRedirect?: () => void; onTimezoneRefresh?: () => void; onSignOut?: () => Promise<void>;
  onSaveNote?: (note: WorkspaceNote, nextTitle: string, nextContent: string) => Promise<WorkspaceNote>;
  onCreateTodo?: (input: { title: string; priority: "low" | "medium" | "high"; dueDate: string | null; noteId: string | null }) => Promise<WorkspaceTodo>;
  onToggleTodo?: (todoId: string) => Promise<WorkspaceTodo | void>;
  onExport?: (format: "json" | "md") => Promise<{ filename: string; content: string } | void>;
}

export const TZ_REFRESH_STORAGE_KEY = "hubly_tz_refresh_attempted";
export const PREFERENCES_SAVE_DELAY_MS = 600;

export function shouldTriggerQuickCaptureShortcut(key: string, targetTag?: string, isContentEditable?: boolean): boolean {
  if (key !== "c" && key !== "/") return false;
  const tag = (targetTag ?? "").toUpperCase();
  return tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT" && !isContentEditable;
}

export function classifyTodoItemForView(t: WorkspaceTodo, refDate: string): WorkspaceTodoView {
  if (t.isDone) return "done";
  if (t.dueDate && t.dueDate <= refDate) return "today";
  return t.dueDate && t.dueDate > refDate ? "upcoming" : "no_date";
}

export function syncTimeZoneAndMaybeRefresh(
  browserTz: string | undefined,
  initialTimezone: string | undefined,
  storage: Pick<Storage, "getItem" | "setItem"> | undefined,
  onRefresh: () => void,
  setCookie?: (cookie: string) => void,
): boolean {
  if (!browserTz) return false;
  setCookie?.(`hubly_tz=${encodeURIComponent(browserTz)}; path=/; max-age=31536000; SameSite=Lax`);
  if (!initialTimezone || initialTimezone === browserTz) return false;
  if (storage?.getItem(TZ_REFRESH_STORAGE_KEY) === browserTz) return false;
  storage?.setItem(TZ_REFRESH_STORAGE_KEY, browserTz);
  onRefresh();
  return true;
}

export async function executeProtectedAction(
  fallbackMsg: string, fn: () => Promise<void>, onSessionExpired: () => void, onActionError: (state: ActionErrorState | null) => void,
): Promise<void> {
  onActionError(null);
  try { await fn(); } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    if (msg.includes("Sesión caducada") || msg.includes("No hay una sesión activa")) { onSessionExpired(); return; }
    // Una Server Action que llama a redirect() rechaza su promesa con un digest «NEXT_REDIRECT;…» mientras Next navega.
    // Es la sesión caducada (#92): se avisa y no se muestra como fallo.
    const digest = (err as { digest?: unknown } | null)?.digest;
    if (typeof digest === "string" && digest.startsWith("NEXT_REDIRECT")) { onSessionExpired(); return; }
    // En producción Next sustituye el mensaje de los errores del servidor por uno genérico en inglés y añade «digest».
    // Ese texto no ayuda a la persona: se muestra el mensaje propio de la acción (#92).
    const sanitizedByServer = typeof (err as { digest?: unknown } | null)?.digest === "string";
    onActionError({ message: sanitizedByServer || !msg ? fallbackMsg : msg, retry: () => executeProtectedAction(fallbackMsg, fn, onSessionExpired, onActionError) });
  }
}

export type WorkspaceChatSummary = { unread: number | null; unreadMentions?: number | null | undefined };

/** Evita crear un objeto nuevo si el conteo de menciones no cambió, previniendo bucles de render en /chat (#290). */
export function mergeChatUnreadMentions(prev: WorkspaceChatSummary | null, count: number): WorkspaceChatSummary | null {
  if (!prev || prev.unreadMentions === count) return prev;
  return { ...prev, unreadMentions: count };
}

/** Sincroniza conversaciones y menciones sin leer del sondeo fuera de /chat sin re-renderizar si no hay cambios (#290). */
export function mergeChatPollResult(
  prev: WorkspaceChatSummary | null,
  result: { conversations: ReadonlyArray<{ unread: boolean }>; unreadMentions?: ReadonlyArray<unknown> | undefined },
): WorkspaceChatSummary {
  const nextUnread = result.conversations.filter((item) => item.unread).length;
  const nextMentions = result.unreadMentions !== undefined ? result.unreadMentions.length : prev?.unreadMentions;
  if (prev && prev.unread === nextUnread && prev.unreadMentions === nextMentions) return prev;
  return { unread: nextUnread, ...(nextMentions !== undefined ? { unreadMentions: nextMentions } : {}) };
}

/** Permisos de interfaz por elemento en una agencia. Solo orientan: RLS y los casos de uso deciden en el servidor (ADR 0007). */
export function itemPermissions(ws: WorkspaceSummary | undefined, currentUserId: string, createdBy: string) {
  if (!ws || ws.kind !== "agency") return {};
  const isAuthor = Boolean(currentUserId) && createdBy === currentUserId;
  return { canChangeVisibility: isAuthor && ws.role !== "viewer", readOnly: !isAuthor && ws.role === "viewer" };
}

const toEspacioTodo = (t: WorkspaceTodo, ws: WorkspaceSummary | undefined, userId: string): EspacioTodo => {
  const { canChangeVisibility } = itemPermissions(ws, userId, t.createdBy);
  return {
    id: t.id, title: t.title, detail: t.detail, priority: t.priority, dueDate: t.dueDate ?? null, isDone: t.isDone, noteId: t.noteId ?? null,
    ...(t.brandId !== undefined ? { brandId: t.brandId } : {}),
    ...(t.pieceId !== undefined ? { pieceId: t.pieceId } : {}),
    ...(ws?.kind === "agency" ? { visibility: t.visibility ?? "private", canChangeVisibility: Boolean(canChangeVisibility) } : {}),
  };
};
const toEspacioNote = (n: WorkspaceNote, ws: WorkspaceSummary | undefined, userId: string): EspacioNote => {
  const { canChangeVisibility, readOnly } = itemPermissions(ws, userId, n.createdBy);
  return { id: n.id, title: n.title, content: n.content, isPinned: n.isPinned, isArchived: n.isArchived, ...(ws?.kind === "agency" ? { visibility: n.visibility ?? "private", canChangeVisibility: Boolean(canChangeVisibility), readOnly: Boolean(readOnly) } : {}) };
};
const toEspacioWorkspace = (w: WorkspaceSummary): EspacioWorkspace => ({ id: w.id, name: w.name, kind: w.kind, role: w.role });

/** Actualiza en paralelo un lote de pendientes vencidos y conserva en `remaining` solo los que fallaron (issue 292). */
export async function settleOverdueBatch(
  remaining: Set<string>,
  updateOne: (id: string) => Promise<{ dueDate?: string | null | undefined }>,
): Promise<{ updates: Map<string, string | null>; firstError: unknown }> {
  const batch = [...remaining];
  const settled = await Promise.allSettled(
    batch.map(async (id) => ({ id, updated: await updateOne(id) })),
  );
  const updates = new Map<string, string | null>();
  let firstError: unknown = null;
  for (const outcome of settled) {
    if (outcome.status === "fulfilled") {
      updates.set(outcome.value.id, outcome.value.updated.dueDate ?? null);
      remaining.delete(outcome.value.id);
    } else if (firstError === null) {
      firstError = outcome.reason;
    }
  }
  return { updates, firstError };
}

/** Al recargar el mismo espacio, conserva el borrador local de notas que siguen guardándose o en cola (issue 290). */
export function mergeReloadedNotes<TNote extends { id: string; title: string; content: string }>(
  prevNotes: readonly TNote[],
  freshNotes: readonly TNote[],
  isActive: (noteId: string) => boolean,
): TNote[] {
  const prevById = new Map(prevNotes.map((note) => [note.id, note]));
  return freshNotes.map((note) => {
    if (!isActive(note.id)) return note;
    const local = prevById.get(note.id);
    return local ? { ...note, title: local.title, content: local.content } : note;
  });
}

export function toPalettePieces(pieces: readonly ContentPiece[], brands: readonly Brand[]): PalettePieceItem[] {
  const brandById = new Map(brands.map((brand) => [brand.id, brand]));
  return pieces
    .filter((piece) => piece.archivedAt === null)
    .map((piece) => ({
      id: piece.id,
      titulo: piece.title,
      canal: piece.channel,
      estado: piece.status,
      fecha: piece.plannedDate,
      marcaNombre: piece.brandId ? brandById.get(piece.brandId)?.name ?? null : null,
      campana: piece.campaign || null,
    }));
}

export function WorkspaceScreen({
  initialStatus = "ready", errorMessage = "No se pudo cargar tu espacio de trabajo.",
  todayDate = "2026-11-04", initialTimezone, initialTodos = [], initialNotes = [], initialHasMoreNotes = false, initialActionError = null,
  currentUserId = "", initialActiveWorkspace, initialWorkspaces, initialMembers = [], initialPendingInvitations = [], initialPreferences, initialWallpaperImageUrl = null, showWelcome = false, welcomeVariant, currentUserEmail = null, currentUserName = null, initialAvatarUrl = null, initialPresence = "online", initialHerramienta, initialHubVista, onSavePreferences,
  initialChat = null, initialContentEnabled = false, initialContentWeekCount = null, initialContentHubSummary = null, initialContentBrands = [], chatMode = false, initiallyUnread = false,
  onRetry, onLoginRedirect, onTimezoneRefresh, onSignOut, onSaveNote, onCreateTodo, onToggleTodo, onExport,
}: WorkspaceScreenProps) {
  const [todos, setTodos] = useState<WorkspaceTodo[]>(initialTodos);
  const [movingOverdue, setMovingOverdue] = useState(false);
  const movingOverdueRef = useRef(false);
  const [notes, setNotes] = useState<WorkspaceNote[]>(initialNotes);
  const [hasMoreNotes, setHasMoreNotes] = useState<boolean>(initialHasMoreNotes);
  const [notesPageOffset, setNotesPageOffset] = useState<number>(initialNotes.length);
  const [loadingMoreNotes, setLoadingMoreNotes] = useState<boolean>(false);
  const [chat, setChat] = useState(initialChat);
  const [contentEnabled, setContentEnabled] = useState(initialContentEnabled);
  const [contentWeekCount, setContentWeekCount] = useState<number | null>(initialContentWeekCount);
  const [contentHubSummary, setContentHubSummary] = useState<HubContentSummary | null>(initialContentHubSummary);
  const [contentBrands, setContentBrands] = useState<Brand[]>(initialContentBrands);
  // Respuestas de clientes (ADR 0018): se cargan en el cliente tras pintar Hoy para no alargar la carga inicial del hub.
  const [approvalHub, setApprovalHub] = useState<{ workspaceId: string; summary: ApprovalHubSummary } | null>(null);
  const [approvalHubTick, setApprovalHubTick] = useState(0);
  const [selectedContentPiece, setSelectedContentPiece] = useState<{ id: string; seq: number } | null>(null);
  const [selectedCalendarBrand, setSelectedCalendarBrand] = useState<{ brandId: string; seq: number } | null>(null);
  // Búsqueda global en Ctrl+K: las piezas se cargan bajo demanda al abrir la paleta para no añadir lecturas a /hub.
  const [paletteContent, setPaletteContent] = useState<{ workspaceId: string; version: number; pieces: PalettePieceItem[] } | null>(null);
  const [paletteLoading, setPaletteLoading] = useState(false);
  const [contentPaletteVersion, setContentPaletteVersion] = useState(0);
  const paletteLatestWins = useRef(createLatestWins());
  const paletteIndicatorRef = useRef<ReturnType<typeof createIndicadorCarga> | null>(null);
  useEffect(() => {
    const indicador = createIndicadorCarga(setPaletteLoading);
    paletteIndicatorRef.current = indicador;
    return () => {
      indicador.destruir();
      paletteIndicatorRef.current = null;
    };
  }, []);
  const [activeWs, setActiveWs] = useState<WorkspaceSummary | undefined>(initialActiveWorkspace);
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>(initialWorkspaces ?? (initialActiveWorkspace ? [initialActiveWorkspace] : []));
  const [members, setMembers] = useState<WorkspaceMemberSummary[]>(initialMembers);
  const [invitations, setInvitations] = useState<WorkspaceInvitationSummary[]>(initialPendingInvitations);
  const [inviteLink, setInviteLink] = useState<string | null>(null);
  const isInviteWelcome = welcomeVariant === "invitacion";
  const initialWelcomeOpen = isInviteWelcome
    ? showWelcome && initialActiveWorkspace?.kind === "agency"
    : showWelcome && !initialPreferences?.onboardingCompletedAt;
  const [welcomeOpen, setWelcomeOpen] = useState(initialWelcomeOpen);
  // Limpia ?bienvenida=... de la URL incluso cuando el onboarding ya estaba completado o no aplica en el espacio actual (P1-1, #387).
  useEffect(() => {
    if (welcomeOpen || typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (!params.has("bienvenida")) return;
    params.delete("bienvenida");
    const qs = params.toString();
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${qs ? `?${qs}` : ""}`);
  }, [welcomeOpen]);
  // Persiste onboardingCompletedAt de forma atómica en user_preferences (#387) y limpia la URL para que recargar nunca lo reabra.
  const closeWelcome = () => {
    setWelcomeOpen(false);
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      params.delete("bienvenida");
      const qs = params.toString();
      window.history.replaceState(window.history.state, "", `${window.location.pathname}${qs ? `?${qs}` : ""}`);
    }
    void completeUserOnboardingAction().catch(() => undefined);
  };
  const prefsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingPrefs = useRef<Partial<UserPreferences>>({});
  // Al salir de la pantalla o cerrar la pestaña, el cambio pendiente se envía en vez de perderse.
  const flushRef = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    const onPageHide = () => { void flushRef.current(); };
    window.addEventListener("pagehide", onPageHide);
    return () => { window.removeEventListener("pagehide", onPageHide); void flushRef.current(); };
  }, []);
  const wsId = activeWs?.id;
  const chatAvailable = chat !== null;
  const unreadMentions = Math.max(0, chat?.unreadMentions ?? 0);
  useEffect(() => {
    if (chatMode || typeof document === "undefined") return;
    return syncDocumentTitleMentions(document, unreadMentions);
  }, [chatMode, unreadMentions]);
  useEffect(() => {
    if (!wsId || !chatAvailable || chatMode) return;
    let controller: AbortController | undefined;
    const api = chatTransport(wsId);
    const update = () => {
      if (document.hidden) return;
      controller?.abort();
      const current = new AbortController();
      controller = current;
      void api.sync(null, 0, current.signal).then((result) => {
        if (!current.signal.aborted) {
          setChat((prev) => mergeChatPollResult(prev, result));
        }
      }, (error: unknown) => {
        if (!current.signal.aborted && error instanceof ChatRequestError && (error.status === 401 || error.status === 404)) setChat(null);
      });
    };
    const interval = setInterval(update, 15_000);
    window.addEventListener("focus", update);
    return () => { clearInterval(interval); window.removeEventListener("focus", update); controller?.abort(); };
  }, [wsId, chatAvailable, chatMode]);
  const handleUnreadMentionsChange = useCallback((count: number) => {
    setChat((prev) => mergeChatUnreadMentions(prev, count));
  }, []);
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<ActionErrorState | null>(initialActionError);
  // Espacio al que se está cambiando (#215): mientras llega, la pantalla no muestra datos del anterior. Gana siempre el último cambio pedido.
  const [switchingTo, setSwitchingTo] = useState<string | null>(null);
  const enqueueSwitch = useRef(createLatestWins()).current;
  const noteSaveQueue = useRef(createNoteSaveQueue<WorkspaceNote>()).current;
  const activeWorkspaceIdRef = useRef<string | undefined>(wsId);
  useEffect(() => {
    activeWorkspaceIdRef.current = wsId;
  }, [wsId]);
  const [noteStatus, setNoteStatus] = useState<Record<string, NoteSaveState>>({});
  const redirectLogin = () => { if (onLoginRedirect) onLoginRedirect(); else if (typeof window !== "undefined") window.location.assign("/login"); };
  const runSafe = (fallbackMsg: string, fn: () => Promise<void>) => executeProtectedAction(fallbackMsg, fn, redirectLogin, setActionError);

  useEffect(() => {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (typeof document !== "undefined" && typeof window !== "undefined") {
      syncTimeZoneAndMaybeRefresh(
        tz, initialTimezone, window.sessionStorage,
        () => { if (onTimezoneRefresh) onTimezoneRefresh(); else window.location.reload(); },
        (c) => { document.cookie = c; },
      );
    }
  }, [initialTimezone, onTimezoneRefresh]);

  const contenidoMarcas = useMemo<EspacioMarcaBadge[]>(
    () => (contentEnabled ? contentBrands.map((b) => ({ id: b.id, nombre: b.name, color: b.color })) : []),
    [contentEnabled, contentBrands],
  );
  const contenidoResumen = useMemo<EspacioContenidoResumen | undefined>(() => {
    if (!contentEnabled || !contentHubSummary) return undefined;
    const brandMap = new Map(contentBrands.map((b) => [b.id, b]));
    const mapItem = (p: HubContentSummary["dueTodayOrOverdue"][number]) => {
      const b = p.brandId ? brandMap.get(p.brandId) : undefined;
      return {
        id: p.id,
        titulo: p.title,
        marcaId: p.brandId,
        marcaNombre: b?.name ?? null,
        marcaColor: b?.color ?? null,
        canal: p.channel,
        estado: p.status,
        fecha: p.plannedDate,
        atrasada: esPiezaAtrasada({ fecha: p.plannedDate, estado: p.status }, todayDate),
      };
    };
    return {
      paraHoyOAtrasadas: contentHubSummary.dueTodayOrOverdue.map(mapItem),
      enRevision: contentHubSummary.pendingReview.map(mapItem),
    };
  }, [contentEnabled, contentHubSummary, contentBrands, todayDate]);

  const isAgency = activeWs?.kind === "agency";
  useEffect(() => {
    // Fuera de una agencia o del piloto no hay enlaces de aprobación. Al refrescar se conserva el aviso anterior (sin parpadeo).
    if (!wsId || !contentEnabled || !isAgency) return;
    let vigente = true;
    void loadHubApprovalSummaryAction(wsId)
      .then((res) => {
        if (!vigente || activeWorkspaceIdRef.current !== wsId) return;
        setApprovalHub(res.ok ? { workspaceId: wsId, summary: res.data } : null);
      })
      .catch(() => undefined);
    return () => { vigente = false; };
  }, [wsId, contentEnabled, isAgency, approvalHubTick]);
  // El resumen se ata a su espacio: tras cambiar de espacio nunca se ven avisos del anterior mientras llega el nuevo.
  const avisosAprobacion = useMemo(
    () => (contentEnabled && isAgency && approvalHub && approvalHub.workspaceId === wsId ? avisosDeAprobacion(approvalHub.summary, contentBrands) : []),
    [contentEnabled, isAgency, approvalHub, wsId, contentBrands],
  );

  if (initialStatus !== "ready") {
    if (initialStatus === "loading") return <EspacioEstado busy message="Cargando tu espacio de trabajo…" />;
    if (initialStatus === "unauthenticated") {
      return (
        <EspacioEstado
          title="Sesión caducada o sin permiso"
          message="Tu sesión ha caducado o no tienes permiso para acceder a este espacio. Inicia sesión nuevamente para continuar en Hoy."
          action={{ label: "Volver a iniciar sesión", onPress: redirectLogin }}
        />
      );
    }
    return <EspacioEstado pose="reparar" title="No se pudo cargar Hoy" message={errorMessage} action={{ label: "Reintentar", onPress: () => { if (onRetry) onRetry(); else window.location.reload(); } }} />;
  }

  const handleCapture = async (input: CaptureInput): Promise<boolean> => {
    const parsed = createTodoSchema.safeParse({
      title: input.title,
      priority: input.priority,
      dueDate: input.dueDate,
      noteId: input.noteId,
      ...(input.brandId ? { brandId: input.brandId } : {}),
      ...(input.pieceId ? { pieceId: input.pieceId } : {}),
    });
    if (!parsed.success) { setCaptureError(parsed.error.issues[0]?.message ?? "Datos inválidos"); return false; }
    setCaptureError(null);
    let created = false;
    await runSafe("No se pudo crear el pendiente.", async () => {
      const linkFields = {
        ...(parsed.data.brandId ? { brandId: parsed.data.brandId } : {}),
        ...(parsed.data.pieceId ? { pieceId: parsed.data.pieceId } : {}),
      };
      const todo = onCreateTodo
        ? await onCreateTodo({ title: parsed.data.title, priority: parsed.data.priority, dueDate: parsed.data.dueDate ?? null, noteId: parsed.data.noteId ?? null })
        : parsed.data.noteId
          ? await createTodoFromNoteAction(parsed.data.noteId, { title: parsed.data.title, priority: parsed.data.priority, dueDate: parsed.data.dueDate ?? todayDate, ...linkFields }, wsId)
          : await createTodoAction({ title: parsed.data.title, priority: parsed.data.priority, dueDate: parsed.data.dueDate ?? null, ...linkFields }, wsId);
      setTodos((prev) => [todo, ...prev.filter((t) => t.id !== todo.id)]);
      created = true;
    });
    return created;
  };

  const handleToggleTodo = (id: string) => runSafe("No se pudo actualizar el pendiente.", async () => {
    const updated = onToggleTodo ? await onToggleTodo(id) : await toggleTodoAction(id, wsId);
    setTodos((prev) => prev.map((t) => (t.id === id ? (updated ?? { ...t, isDone: !t.isDone, doneAt: !t.isDone ? `${todayDate}T12:00:00.000Z` : null }) : t)));
  });

  const overdue = suggestOverdueTodos(todos.filter((todo) => canEditItem(currentUserId, activeWs?.role ?? "owner", todo)), todayDate);
  const moveOverdueToToday = (ids: readonly string[]) => {
    const remaining = new Set(ids);
    return runSafe("No se pudieron pasar los pendientes a hoy.", async () => {
      if (movingOverdueRef.current) return;
      movingOverdueRef.current = true;
      setMovingOverdue(true);
      try {
        const { updates, firstError } = await settleOverdueBatch(
          remaining,
          (id) => updateTodoAction({ id, dueDate: todayDate }, wsId),
        );
        if (updates.size > 0) {
          setTodos((prev) => prev.map((todo) => (updates.has(todo.id) ? { ...todo, dueDate: updates.get(todo.id) ?? null } : todo)));
        }
        if (firstError !== null) throw firstError;
      } finally {
        movingOverdueRef.current = false;
        setMovingOverdue(false);
      }
    });
  };

  const handleCreateNote = async (): Promise<string | null> => {
    let createdId: string | null = null;
    await runSafe("No se pudo crear la nota.", async () => {
      const created = await createNoteAction({ title: "Nueva nota", content: "" }, wsId);
      setNotes((prev) => [created, ...prev]); setNoteStatus((prev) => ({ ...prev, [created.id]: "saved" }));
      setNotesPageOffset((prev) => prev + 1);
      createdId = created.id;
    });
    return createdId;
  };

  const handleSaveNote = (id: string, nextTitle: string, nextContent: string) => {
    const originWsId = wsId;
    if (originWsId !== activeWorkspaceIdRef.current) return;
    const note = notes.find((n) => n.id === id); if (!note) return;
    setNotes((prev) => prev.map((n) => (n.id === id ? { ...n, title: nextTitle, content: nextContent } : n)));
    void noteSaveQueue.enqueue(
      id,
      nextTitle,
      nextContent,
      note.version,
      (payload) => (onSaveNote
        ? onSaveNote({ ...note, version: payload.expectedVersion }, payload.title, payload.content)
        : saveNoteAction(payload, originWsId)),
      {
        onSaving: (noteId) => {
          setActionError(null);
          setNoteStatus((prev) => ({ ...prev, [noteId]: "saving" }));
        },
        onSaved: (saved, hasMorePending) => {
          // Si ya hay un texto local más nuevo en cola, actualiza solo la versión/metadatos para no pisarlo (issue 290).
          setNotes((prev) => prev.map((n) => (n.id === saved.id
            ? (hasMorePending ? { ...n, version: saved.version, updatedAt: saved.updatedAt } : saved)
            : n)));
          if (!hasMorePending) setNoteStatus((prev) => ({ ...prev, [saved.id]: "saved" }));
        },
        onError: (noteId, err, retry) => {
          const msg = err instanceof Error ? err.message : "";
          const digest = (err as { digest?: unknown } | null)?.digest;
          if (msg.includes("Sesión caducada") || msg.includes("No hay una sesión activa") || (typeof digest === "string" && digest.startsWith("NEXT_REDIRECT"))) {
            redirectLogin();
            return;
          }
          setNoteStatus((prev) => ({ ...prev, [noteId]: "error" }));
          const sanitizedByServer = typeof digest === "string";
          setActionError({ message: sanitizedByServer || !msg ? "No se pudo guardar la nota." : msg, retry });
        },
      },
    );
  };

  const handleTogglePin = (id: string) => runSafe("No se pudo fijar la nota.", async () => {
    const target = notes.find((n) => n.id === id); if (!target) return;
    const saved = await pinNoteAction(id, !target.isPinned, wsId);
    setNotes((prev) => prev.map((n) => (n.id === id ? saved : n)));
  });

  const handleToggleArchive = (id: string) => runSafe("No se pudo archivar la nota.", async () => {
    const target = notes.find((n) => n.id === id); if (!target) return;
    const saved = await archiveNoteAction(id, !target.isArchived, wsId);
    setNotes((prev) => prev.map((n) => (n.id === id ? saved : n)));
  });

  const handleLoadMoreNotes = () => {
    if (loadingMoreNotes || !hasMoreNotes) return;
    const originWsId = wsId;
    setLoadingMoreNotes(true);
    void runSafe("No se pudieron cargar más notas.", async () => {
      try {
        const page = await loadMoreNotesAction(notesPageOffset, originWsId);
        if (originWsId !== activeWorkspaceIdRef.current) return;
        setNotes((prev) => {
          const seen = new Set(prev.map((n) => n.id));
          return [...prev, ...page.notes.filter((n) => !seen.has(n.id))];
        });
        setNotesPageOffset((prev) => prev + page.notes.length);
        setHasMoreNotes(page.hasMore);
      } finally {
        setLoadingMoreNotes(false);
      }
    });
  };

  const handleDownloadExport = (format: "json" | "md") => runSafe("No se pudo exportar tu espacio.", async () => {
    const custom = onExport ? await onExport(format) : undefined;
    const remote = custom ? undefined : await exportWorkspaceAction(wsId);
    const filename = custom?.filename ?? (format === "json" ? remote!.jsonFilename : remote!.mdFilename);
    const content = custom?.content ?? (format === "json" ? remote!.jsonContent : remote!.markdownContent);
    if (typeof document !== "undefined" && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
      const url = URL.createObjectURL(new Blob([content], { type: format === "json" ? "application/json" : "text/markdown;charset=utf-8" }));
      const a = document.createElement("a"); a.href = url; a.download = filename; a.click(); URL.revokeObjectURL(url);
    }
  });

  const reload = async (nextWsId?: string, onApplied?: () => void) => {
    const fresh = await loadWorkspaceDashboardAction(nextWsId);
    const sameWorkspace = fresh.activeWorkspace.id === wsId;
    if (chatMode && (!sameWorkspace || !fresh.chat)) { window.location.assign("/hub"); return; }
    setChat(fresh.chat ?? null);
    setContentEnabled(fresh.content?.enabled ?? false);
    setContentWeekCount(fresh.content?.weekCount ?? null);
    setContentHubSummary(fresh.content?.hubSummary ?? null);
    setContentBrands(fresh.content?.brands ?? []);
    if (!sameWorkspace) {
      setSelectedContentPiece(null);
      setSelectedCalendarBrand(null);
      setPaletteContent(null);
      paletteIndicatorRef.current?.destruir();
      setPaletteLoading(false);
    }
    activeWorkspaceIdRef.current = fresh.activeWorkspace.id;
    setActiveWs(fresh.activeWorkspace); setWorkspaces(fresh.workspaces); setMembers(fresh.members); setInvitations(fresh.pendingInvitations);
    if (sameWorkspace) {
      setNotes((prev) => mergeReloadedNotes(prev, fresh.notes, noteSaveQueue.isActive));
      setNoteStatus((prev) => Object.fromEntries(Object.entries(prev).filter(([id]) => noteSaveQueue.isActive(id))));
    } else {
      noteSaveQueue.clear();
      setNotes(fresh.notes);
      setNoteStatus({});
    }
    setNotesPageOffset(fresh.notes.length);
    setHasMoreNotes(fresh.hasMoreNotes);
    setTodos(fresh.todos);
    onApplied?.();
  };
  /** Cambia de espacio en orden: lo anterior se oculta ya, y los datos nuevos y el fin del cambio llegan en una sola actualización. */
  const switchWorkspace = (targetId: string, fallbackMsg: string, change: (done: () => void) => Promise<void>) => {
    setSwitchingTo(targetId);
    return enqueueSwitch((isCurrent) => runSafe(fallbackMsg, () => change(() => { if (isCurrent()) setSwitchingTo(null); })), () => setSwitchingTo(null));
  };
  const handleSelectWorkspace = (id: string) => switchWorkspace(id, "No se pudo cambiar de espacio.", async (done) => { await selectActiveWorkspaceAction(id); setInviteLink(null); await reload(id, done); });
  const handleCreateAgency = async (name: string): Promise<boolean> => {
    let ok = false;
    await switchWorkspace("nuevo", "No se pudo crear la agencia.", async (done) => { const created = await createAgencyWorkspaceAction({ name }); setInviteLink(null); await reload(created.id, done); ok = true; });
    return ok;
  };
  const handleInvite = (email: string, role: "admin" | "editor" | "viewer") => runSafe("No se pudo generar la invitación.", async () => {
    const res = await inviteWorkspaceMemberAction({ ...(wsId ? { workspaceId: wsId } : {}), email, role });
    setInviteLink(res.invitationPath); setInvitations((prev) => [res.invitation, ...prev.filter((i) => i.id !== res.invitation.id)]);
  });
  const handleCopyInvite = (link: string) => { if (typeof window !== "undefined") void window.navigator.clipboard?.writeText(`${window.location.origin}${link}`); };
  const handleRevoke = (invitationId: string) => runSafe("No se pudo revocar la invitación.", async () => {
    await revokeWorkspaceInvitationAction({ ...(wsId ? { workspaceId: wsId } : {}), invitationId }); setInvitations((prev) => prev.filter((i) => i.id !== invitationId));
  });
  const handleChangeRole = (targetUserId: string, role: "owner" | "admin" | "editor" | "viewer") => runSafe("No se pudo cambiar el rol.", async () => {
    await changeWorkspaceMemberRoleAction({ ...(wsId ? { workspaceId: wsId } : {}), targetUserId, role }); await reload(wsId);
  });
  const handleRemove = (targetUserId: string) => runSafe("No se pudo quitar al miembro.", async () => {
    await removeOrLeaveWorkspaceMemberAction({ ...(wsId ? { workspaceId: wsId } : {}), targetUserId }); await reload(wsId);
  });
  const handleLeave = () => runSafe("No se pudo salir de la agencia.", async () => {
    const res = await removeOrLeaveWorkspaceMemberAction({ ...(wsId ? { workspaceId: wsId } : {}), targetUserId: currentUserId }); setInviteLink(null);
    await reload(res.leftCurrentWorkspace ? undefined : wsId);
  });
  const handleNoteVisibility = (noteId: string, visibility: EspacioVisibility) => runSafe("No se pudo cambiar la visibilidad de la nota.", async () => {
    const saved = await changeNoteVisibilityAction({ noteId, visibility }, wsId);
    setNotes((prev) => prev.map((n) => (n.id === noteId ? saved : n)));
    // Al privatizar, el servidor desliga los pendientes de otros o compartidos; se recarga para reflejarlo.
    if (visibility === "private") await reload(wsId);
  });
  const handleTodoVisibility = (todoId: string, visibility: EspacioVisibility) => runSafe("No se pudo cambiar la visibilidad del pendiente.", async () => {
    const saved = await changeTodoVisibilityAction({ todoId, visibility }, wsId);
    setTodos((prev) => prev.map((t) => (t.id === todoId ? saved : t)));
  });

  // El slider de opacidad cambia muchas veces seguidas: se guarda una sola vez cuando la persona se detiene.
  // Los cambios se acumulan en un solo envío, así un cambio de tema no descarta un cambio de fondo pendiente.
  const flushPreferences = async () => {
    if (prefsTimer.current) { clearTimeout(prefsTimer.current); prefsTimer.current = null; }
    const toSave = pendingPrefs.current;
    if (Object.keys(toSave).length === 0) return;
    pendingPrefs.current = {};
    await runSafe("No se pudieron guardar tus preferencias.", async () => { await (onSavePreferences ?? saveUserPreferencesAction)(toSave); });
  };
  const persistPreferences = (patch: Partial<UserPreferences>, delayMs = PREFERENCES_SAVE_DELAY_MS) => {
    pendingPrefs.current = { ...pendingPrefs.current, ...patch };
    if (prefsTimer.current) clearTimeout(prefsTimer.current);
    prefsTimer.current = setTimeout(() => { void flushPreferences(); }, delayMs);
  };
  flushRef.current = flushPreferences;

  const handleSignOut = () => runSafe("No se pudo cerrar la sesión.", async () => {
    await flushPreferences();
    if (onSignOut) await onSignOut();
    else await signOutAction();
    redirectLogin();
  });

  const refreshContentWeekCount = (targetWsId: string) => {
    const { from, to } = calendarioRango("semana", todayDate);
    void countWeekContentPiecesAction(targetWsId, from, to)
      .then((res) => {
        if (res.ok && activeWorkspaceIdRef.current === targetWsId) setContentWeekCount(res.data);
      })
      .catch(() => undefined);
    void loadHubContentSummaryAction(targetWsId, todayDate)
      .then((res) => {
        if (res.ok && activeWorkspaceIdRef.current === targetWsId) setContentHubSummary(res.data);
      })
      .catch(() => undefined);
    setApprovalHubTick((tick) => tick + 1);
    setContentPaletteVersion((v) => v + 1);
  };

  const handlePaletteOpenChange = (open: boolean) => {
    if (!open || !contentEnabled || !wsId || chatMode) return;
    if (paletteContent && paletteContent.workspaceId === wsId && paletteContent.version === contentPaletteVersion) return;
    const targetWsId = wsId;
    const targetVersion = contentPaletteVersion;
    const isFirstLoadForWs = paletteContent?.workspaceId !== targetWsId;
    if (isFirstLoadForWs) paletteIndicatorRef.current?.iniciar();
    void paletteLatestWins.current(async (isCurrent) => {
      const res = await loadContentSnapshotAction(targetWsId, { limit: 200 }).catch(() => null);
      if (!isCurrent() || activeWorkspaceIdRef.current !== targetWsId) return;
      if (res?.ok) {
        setPaletteContent({
          workspaceId: targetWsId,
          version: targetVersion,
          pieces: toPalettePieces(res.data.pieces, res.data.brands),
        });
        setContentBrands(res.data.brands.filter((brand) => brand.archivedAt === null));
      }
    }, () => {
      if (isFirstLoadForWs) paletteIndicatorRef.current?.terminar();
    });
  };

  const isSessionRedirect = (err: unknown): boolean => {
    const msg = err instanceof Error ? err.message : "";
    const digest = (err as { digest?: unknown } | null)?.digest;
    return msg.includes("Sesión caducada")
      || msg.includes("No hay una sesión activa")
      || (typeof digest === "string" && digest.startsWith("NEXT_REDIRECT"));
  };

  const handleOnboardingAgency = async (name: string): Promise<string | null> => {
    let created: WorkspaceSummary;
    try {
      created = await createAgencyWorkspaceAction({ name });
    } catch (err) {
      if (isSessionRedirect(err)) {
        redirectLogin();
        return "Tu sesión caducó. Redirigiendo…";
      }
      const msg = err instanceof Error ? err.message : "";
      const digest = (err as { digest?: unknown } | null)?.digest;
      return typeof digest === "string" || !msg ? "No se pudo crear la agencia. Inténtalo de nuevo." : msg;
    }
    setInviteLink(null);
    // La agencia ya se creó en D1: si falla el reload, se actualiza el estado activo para no crear una agencia duplicada (P2-2).
    try {
      await reload(created.id);
    } catch (err) {
      if (isSessionRedirect(err)) {
        redirectLogin();
        return "Tu sesión caducó. Redirigiendo…";
      }
      activeWorkspaceIdRef.current = created.id;
      setActiveWs(created);
      setWorkspaces((prev) => [created, ...prev.filter((w) => w.id !== created.id)]);
    }
    return null;
  };

  const handleOnboardingBrand = async (input: { nombre: string; color: CalendarioColorMarca; compartida: boolean }): Promise<{ id?: string; error?: string | null }> => {
    const targetWsId = activeWorkspaceIdRef.current;
    if (!targetWsId) return { error: "No se pudo identificar el espacio activo." };
    const visibility = activeWs?.kind === "agency" || input.compartida ? "workspace" : "private";
    try {
      const res = await createBrandAction(targetWsId, {
        name: input.nombre,
        color: input.color,
        visibility,
      });
      if (!res.ok) return { error: res.message };
      setContentBrands((prev) => [...prev.filter((b) => b.id !== res.data.id), res.data]);
      setContentPaletteVersion((v) => v + 1);
      return { id: res.data.id };
    } catch (err) {
      if (isSessionRedirect(err)) {
        redirectLogin();
        return { error: "Tu sesión caducó. Redirigiendo…" };
      }
      return { error: "No se pudo crear la marca. Inténtalo de nuevo." };
    }
  };

  const handleOnboardingPiece = async (input: { titulo: string; canal: CalendarioCanal; marcaId?: string | null }): Promise<string | null> => {
    const targetWsId = activeWorkspaceIdRef.current;
    if (!targetWsId) return "No se pudo identificar el espacio activo.";
    try {
      const res = await createContentPieceAction(targetWsId, {
        title: input.titulo,
        channel: input.canal,
        plannedDate: todayDate,
        brandId: input.marcaId ?? null,
        assigneeId: currentUserId || null,
        status: "borrador",
        visibility: activeWs?.kind === "agency" ? "workspace" : "private",
      });
      if (!res.ok) return res.message;
      refreshContentWeekCount(targetWsId);
      return null;
    } catch (err) {
      if (isSessionRedirect(err)) {
        redirectLogin();
        return "Tu sesión caducó. Redirigiendo…";
      }
      return "No se pudo crear la pieza. Inténtalo de nuevo.";
    }
  };

  const effectiveWelcomeVariant: BienvenidaVariante = welcomeVariant
    ?? (activeWs?.kind === "agency" && activeWs.role !== "owner" ? "invitacion" : "nuevo");

  return (
    <>
    <BienvenidaDialog
      isOpen={welcomeOpen}
      onClose={closeWelcome}
      variant={effectiveWelcomeVariant}
      contentEnabled={contentEnabled}
      {...(activeWs ? { workspaceName: activeWs.name, workspaceRole: activeWs.role } : {})}
      onCreateAgency={handleOnboardingAgency}
      onCreateBrand={contentEnabled ? handleOnboardingBrand : undefined}
      onCreateFirstPiece={contentEnabled ? handleOnboardingPiece : undefined}
      onCreateFirstTodo={(title) => handleCapture({ title, priority: "medium", dueDate: todayDate, noteId: null })}
    />
    <EspacioHoy
      {...(contentEnabled && activeWs ? {
        // key: al cambiar de espacio el calendario y contenido se montan de nuevo y nunca muestran piezas del anterior (movimiento.md).
        calendarioResumen: { piezasSemana: contentWeekCount },
        contenidoResumen,
        avisosAprobacion,
        contenidoMarcas,
        palettePieces: paletteContent?.workspaceId === activeWs.id ? paletteContent.pieces : [],
        palettePiecesLoading: paletteLoading && paletteContent?.workspaceId !== activeWs.id,
        onPaletteOpenChange: handlePaletteOpenChange,
        onAbrirContenidoPieza: (pieceId) => setSelectedContentPiece((prev) => ({ id: pieceId, seq: (prev?.seq ?? 0) + 1 })),
        onAbrirMarca: (brandId) => setSelectedCalendarBrand((prev) => ({ brandId, seq: (prev?.seq ?? 0) + 1 })),
        herramientas: {
          calendario: <CalendarioScreen key={activeWs.id} workspaceId={activeWs.id} todayDate={todayDate} currentUserId={currentUserId} workspaceKind={activeWs.kind} selectedBrandRequest={selectedCalendarBrand} onSemanaCambio={() => refreshContentWeekCount(activeWs.id)} />,
          contenido: <ContenidoScreen key={activeWs.id} workspaceId={activeWs.id} todayDate={todayDate} currentUserId={currentUserId} workspaceKind={activeWs.kind} initialPieceId={selectedContentPiece?.id ?? null} initialPieceSeq={selectedContentPiece?.seq} onContenidoCambio={() => refreshContentWeekCount(activeWs.id)} />,
          clientes: <ClientesScreen key={activeWs.id} workspaceId={activeWs.id} currentUserId={currentUserId} workspaceKind={activeWs.kind} onMarcasCambio={(brands) => { setContentBrands(brands.filter((b) => b.archivedAt === null)); setContentPaletteVersion((v) => v + 1); }} />,
        },
      } : {})}
      {...(chat && activeWs ? {
        chatUnreadMentions: chat.unreadMentions ?? undefined,
        chat: {
          // Rutas limpias (#212): el espacio activo viaja en la cookie «hubly_ws», no en la URL.
          todayHref: "/hub", href: "/chat", unreadHref: "/chat/sin-leer",
          exportHref: (format: "json" | "md") => agencyExportHref(activeWs.id, format),
          unread: chat.unread,
          unreadMentions: chat.unreadMentions ?? undefined,
          active: chatMode,
          ...(chatMode ? {
            content: (
              <ChatScreen
                key={activeWs.id}
                workspaceId={activeWs.id}
                workspaceName={activeWs.name}
                userId={currentUserId}
                role={activeWs.role}
                initiallyUnread={initiallyUnread}
                initialUnreadMentions={chat.unreadMentions ?? 0}
                onUnreadMentionsChange={handleUnreadMentionsChange}
              />
            ),
          } : {}),
        },
      } : {})}
      todayDate={todayDate}
      {...(initialPreferences ? { initialPreferences: toEspacioPreferencias(initialPreferences), initialThemePreference: initialPreferences.theme } : {})}
      onPreferencesChange={(prefs) => persistPreferences(fromEspacioPreferencias(prefs))}
      onThemeChange={(theme) => persistPreferences({ theme }, 0)}
      wallpaperImageUrl={initialWallpaperImageUrl}
      userEmail={currentUserEmail}
      profile={{
        name: currentUserName,
        avatarUrl: initialAvatarUrl,
        presence: initialPresence,
        onChangePresence: async (status) => { try { return await savePresenceAction(status); } catch { return { ok: false as const, message: "No se pudo cambiar tu estado." }; } },
        onUploadAvatar: async (file) => {
          const form = new FormData();
          form.set("foto", file);
          try { return await uploadAvatarAction(form); } catch { return { ok: false as const, message: "No se pudo subir tu foto. Inténtalo de nuevo." }; }
        },
        onRemoveAvatar: async () => { try { return await removeAvatarAction(); } catch { return { ok: false as const, message: "No se pudo quitar tu foto." }; } },
        onSaveName: async (name) => { try { return await saveDisplayNameAction(name); } catch { return { ok: false as const, message: "No se pudo guardar tu nombre." }; } },
      }}
      initialHerramienta={initialHerramienta}
      initialHubVista={initialHubVista}
      onUploadWallpaper={async (file) => {
        const form = new FormData();
        form.set("imagen", file);
        try {
          return await uploadWallpaperAction(form);
        } catch {
          return { ok: false as const, message: "No se pudo subir tu imagen. Inténtalo de nuevo." };
        }
      }}
      onRemoveWallpaper={() => runSafe("No se pudo quitar tu imagen.", async () => { await removeWallpaperAction(); })}
      timezone={initialTimezone}
      todos={todos.map((t) => toEspacioTodo(t, activeWs, currentUserId))}
      notes={notes.map((n) => toEspacioNote(n, activeWs, currentUserId))}
      hasMoreNotes={hasMoreNotes}
      loadingMoreNotes={loadingMoreNotes}
      onLoadMoreNotes={handleLoadMoreNotes}
      noteSaveStates={noteStatus}
      actionError={actionError ? { message: actionError.message, onRetry: () => { void actionError.retry(); } } : null}
      captureError={captureError}
      overdueSuggestion={overdue ? { message: overdue.message, action: { label: overdue.actionLabel, run: () => void moveOverdueToToday(overdue.todoIds), pending: movingOverdue } } : null}
      analyzeCapture={(text) => parseQuickCapture(text, todayDate)}
      onCapture={handleCapture}
      onToggleTodo={handleToggleTodo}
      onCreateNote={handleCreateNote}
      onSaveNote={handleSaveNote}
      onTogglePin={(id) => void handleTogglePin(id)}
      onToggleArchive={(id) => void handleToggleArchive(id)}
      onExport={(format) => void handleDownloadExport(format)}
      onSignOut={() => void handleSignOut()}
      {...(activeWs ? { activeWorkspace: toEspacioWorkspace(activeWs), workspaces: workspaces.map(toEspacioWorkspace) } : {})}
      members={members.map((m) => ({ userId: m.userId, role: m.role as EspacioWorkspace["role"], isCurrentUser: m.userId === currentUserId }))}
      invitations={invitations.map((i) => ({ id: i.id, email: i.email, role: i.role, expiresAt: i.expiresAt }))}
      inviteLink={inviteLink}
      switchingTo={switchingTo}
      onSelectWorkspace={(id) => void handleSelectWorkspace(id)}
      onCreateAgency={handleCreateAgency}
      onInvite={(email, role) => void handleInvite(email, role)}
      onCopyInvite={handleCopyInvite}
      onRevokeInvite={(id) => void handleRevoke(id)}
      onChangeRole={(userId, role) => void handleChangeRole(userId, role)}
      onRemoveMember={(userId) => void handleRemove(userId)}
      onLeaveAgency={() => void handleLeave()}
      onChangeNoteVisibility={(id, v) => void handleNoteVisibility(id, v)}
      onChangeTodoVisibility={(id, v) => void handleTodoVisibility(id, v)}
    />
    </>
  );
}
