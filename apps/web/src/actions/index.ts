"use server";
import type { Brand, HubContentSummary, NoteFilter } from "@hubly/application";
import {
  DEFAULT_NOTES_PAGE_LIMIT, acceptInvitationActionSchema, booleanFlagSchema, changeMemberRoleActionSchema, changeNoteVisibilityActionSchema,
  changeTodoVisibilityActionSchema, createAgencyInputSchema, createNoteSchema, inviteMemberActionSchema, noteFilterSchema,
  presenceStatusSchema, removeMemberActionSchema, revokeInvitationActionSchema, safeIdentifierSchema, todoViewSchema,
  type PresenceStatus, createTodoSchema, exportDataSchema, updateNoteSchema, updateTodoSchema, updateUserPreferencesSchema,
  type CreateNoteInput, type CreateTodoInput, type ExportData, type UpdateNoteInput, type UpdateTodoInput, type UpdateUserPreferencesInput, type UserPreferences,
} from "@hubly/contracts";
import {
  acceptWorkspaceInvitationSafely, archiveNoteUseCase, changeMemberRoleUseCase, changeNoteVisibilityUseCase,
  changeTodoVisibilityUseCase, completeUserOnboardingUseCase, createAgencyWorkspaceUseCase, createNoteUseCase, createTodoFromNoteUseCase,
  createTodoUseCase, ensureAuthenticatedWorkspace, exportDataUseCase, getUserPreferencesUseCase, issueWorkspaceInvitation, listDashboardTodosUseCase, listNotesUseCase,
  listPendingInvitationsUseCase, listTodosUseCase, listUserWorkspacesUseCase, listWorkspaceMembersUseCase,
  WallpaperImageError, persistActiveWorkspaceCookie, pinNoteUseCase, removeOrLeaveMemberUseCase, removeUserWallpaper, revokePendingWorkspaceInvitation, saveUserPreferencesUseCase,
  signUserWallpaper, uploadUserWallpaper, loadUserProfile, removeUserAvatar, saveUserDisplayName, saveUserPresence, uploadUserAvatar,
  toggleTodoUseCase, TURNSTILE_ERROR_MESSAGE, updateNoteUseCase, updateTodoUseCase, verifyTurnstileForAction, type AcceptInvitationResult, type UserWorkspaceSummary, type WorkspaceInvitationRecord,
} from "../server/composition";

import { composeChatService, isChatEnabledInRuntime } from "../server/composition/chat";
import { composeContentService, isContentEnabledInRuntime } from "../server/composition/content";

export type WorkspaceNote = Awaited<ReturnType<ReturnType<typeof listNotesUseCase>>>[number];
export type WorkspaceTodo = Awaited<ReturnType<ReturnType<typeof listTodosUseCase>>>[number];
export type WorkspaceTodoView = Parameters<ReturnType<typeof listTodosUseCase>>[0];
export type WorkspaceSummary = UserWorkspaceSummary;
export type WorkspaceMemberSummary = Awaited<ReturnType<ReturnType<typeof listWorkspaceMembersUseCase>>>[number];
export type WorkspaceInvitationSummary = WorkspaceInvitationRecord;
export interface WorkspaceDashboardData {
  notes: WorkspaceNote[]; hasMoreNotes: boolean; todos: WorkspaceTodo[]; todayDate: string; timezone: string; currentUserId: string;
  activeWorkspace: WorkspaceSummary; workspaces: WorkspaceSummary[]; members: WorkspaceMemberSummary[]; pendingInvitations: WorkspaceInvitationSummary[];
  preferences: UserPreferences;
  /** URL firmada (1 h) de «Tu imagen» si es el fondo elegido; null en otro caso (#84). */
  wallpaperImageUrl: string | null;
  /** Correo de la sesión, para la inicial del avatar. */
  currentUserEmail: string | null;
  /** Nombre visible y URL firmada (1 h) de la foto de perfil, si la hay (issue 135). */
  currentUserName: string | null;
  avatarUrl: string | null;
  /** Estado de presencia elegido (issue 143). */
  presence: PresenceStatus;
  chat?: { unread: number | null } | null;
  /** Piloto editorial activo (ADR 0011, ADR 0017): 0 consultas D1 cuando está desactivado. */
  content?: {
    enabled: boolean;
    weekCount?: number | null | undefined;
    hubSummary?: HubContentSummary | null | undefined;
    brands?: Brand[] | undefined;
  };
}

/** Rango lunes–domingo (YYYY-MM-DD) de la semana que contiene `todayDate` (es-MX). */
function weekBoundsIso(todayDate: string): { from: string; to: string } {
  const hoy = new Date(`${todayDate}T00:00:00Z`);
  const lunes = new Date(hoy);
  lunes.setUTCDate(hoy.getUTCDate() - ((hoy.getUTCDay() + 6) % 7));
  const domingo = new Date(lunes);
  domingo.setUTCDate(lunes.getUTCDate() + 6);
  return { from: lunes.toISOString().slice(0, 10), to: domingo.toISOString().slice(0, 10) };
}

const autosaveNoteSchema = updateNoteSchema.required({ expectedVersion: true });

export async function loadWorkspaceDashboardAction(workspaceId?: string): Promise<WorkspaceDashboardData> {
  const ctx = await ensureAuthenticatedWorkspace(workspaceId);
  const activeWorkspace: WorkspaceSummary = { id: ctx.workspaceId, name: ctx.workspaceName, slug: ctx.workspaceSlug ?? ctx.workspaceId, kind: ctx.workspaceKind, role: ctx.role };
  const chatEnabled = activeWorkspace.kind === "agency" && await isChatEnabledInRuntime(activeWorkspace.id);
  const [fetchedNotes, todos, userWorkspaces, members, pendingInvitations, preferences, profile, chat, contentSummary] = await Promise.all([
    listNotesUseCase(ctx)({ limit: DEFAULT_NOTES_PAGE_LIMIT + 1, offset: 0 }),
    listDashboardTodosUseCase(ctx)(),
    listUserWorkspacesUseCase(ctx)(),
    listWorkspaceMembersUseCase(ctx)(),
    listPendingInvitationsUseCase(ctx)(),
    getUserPreferencesUseCase(ctx)(),
    loadUserProfile(ctx.userId, ctx.userDisplayName),
    chatEnabled
      ? composeChatService(activeWorkspace, ctx.tenant, true).list(activeWorkspace.id)
        .then((conversations) => ({ unread: conversations.filter((item) => item.unread).length }), () => ({ unread: null }))
      : Promise.resolve(null),
    isContentEnabledInRuntime(activeWorkspace.id).then(async (enabled) => {
      if (!enabled) return { enabled: false as const, weekCount: null as number | null };
      const { from, to } = weekBoundsIso(ctx.todayDate);
      const contentService = composeContentService(activeWorkspace, ctx.tenant, true);
      const [weekCount, hubSummary, brandsOverview] = await Promise.all([
        contentService.countPiecesForWeek(from, to).catch(() => null),
        contentService.getHubContentSummary(ctx.todayDate).catch(() => null),
        contentService.getBrandsOverview().catch(() => null),
      ]);
      return {
        enabled: true as const,
        weekCount,
        hubSummary,
        brands: brandsOverview?.brands.filter((b) => b.archivedAt === null),
      };
    }),
  ]);
  const hasMoreNotes = fetchedNotes.length > DEFAULT_NOTES_PAGE_LIMIT;
  const notes = hasMoreNotes ? fetchedNotes.slice(0, DEFAULT_NOTES_PAGE_LIMIT) : fetchedNotes;
  const wallpaperImageUrl = preferences.wallpaper === "imagen" ? await signUserWallpaper(ctx.userId) : null;
  return { notes, hasMoreNotes, todos, todayDate: ctx.todayDate, timezone: ctx.timezone, currentUserId: ctx.userId, activeWorkspace, workspaces: userWorkspaces.length > 0 ? userWorkspaces : [activeWorkspace], members, pendingInvitations, preferences, wallpaperImageUrl, currentUserEmail: ctx.userEmail, currentUserName: profile.name, avatarUrl: profile.avatarUrl, presence: profile.presence, chat, content: contentSummary };
}

export async function createTodoAction(input: CreateTodoInput, workspaceId?: string): Promise<WorkspaceTodo> {
  return createTodoUseCase(await ensureAuthenticatedWorkspace(workspaceId))(createTodoSchema.parse(input));
}
export async function updateTodoAction(input: UpdateTodoInput, workspaceId?: string): Promise<WorkspaceTodo> {
  return updateTodoUseCase(await ensureAuthenticatedWorkspace(workspaceId))(updateTodoSchema.parse(input));
}
export async function toggleTodoAction(todoId: string, workspaceId?: string): Promise<WorkspaceTodo> {
  const validTodoId = safeIdentifierSchema.parse(todoId);
  return toggleTodoUseCase(await ensureAuthenticatedWorkspace(workspaceId))(validTodoId);
}
export async function listTodosByViewAction(view: WorkspaceTodoView, workspaceId?: string): Promise<WorkspaceTodo[]> {
  const validView = todoViewSchema.parse(view);
  return listTodosUseCase(await ensureAuthenticatedWorkspace(workspaceId))(validView);
}
export async function createTodoFromNoteAction(noteId: string, input: Omit<CreateTodoInput, "noteId">, workspaceId?: string): Promise<WorkspaceTodo> {
  const validNoteId = safeIdentifierSchema.parse(noteId);
  return createTodoFromNoteUseCase(await ensureAuthenticatedWorkspace(workspaceId))(validNoteId, createTodoSchema.omit({ noteId: true }).parse(input));
}
export async function createNoteAction(input: CreateNoteInput, workspaceId?: string): Promise<WorkspaceNote> {
  return createNoteUseCase(await ensureAuthenticatedWorkspace(workspaceId))(createNoteSchema.parse(input));
}
export async function saveNoteAction(input: UpdateNoteInput, workspaceId?: string): Promise<WorkspaceNote> {
  return updateNoteUseCase(await ensureAuthenticatedWorkspace(workspaceId))(autosaveNoteSchema.parse(input));
}
export async function pinNoteAction(noteId: string, isPinned: boolean, workspaceId?: string): Promise<WorkspaceNote> {
  const validNoteId = safeIdentifierSchema.parse(noteId);
  const validPinned = booleanFlagSchema.parse(isPinned);
  return pinNoteUseCase(await ensureAuthenticatedWorkspace(workspaceId))(validNoteId, validPinned);
}
export async function archiveNoteAction(noteId: string, isArchived: boolean, workspaceId?: string): Promise<WorkspaceNote> {
  const validNoteId = safeIdentifierSchema.parse(noteId);
  const validArchived = booleanFlagSchema.parse(isArchived);
  return archiveNoteUseCase(await ensureAuthenticatedWorkspace(workspaceId))(validNoteId, validArchived);
}
export async function listNotesAction(filter?: NoteFilter, workspaceId?: string): Promise<WorkspaceNote[]> {
  const parsed = noteFilterSchema.parse(filter);
  const cleanFilter: NoteFilter | undefined = parsed
    ? {
        ...(parsed.isPinned !== undefined ? { isPinned: parsed.isPinned } : {}),
        ...(parsed.isArchived !== undefined ? { isArchived: parsed.isArchived } : {}),
        ...(parsed.visibility !== undefined ? { visibility: parsed.visibility } : {}),
        ...(parsed.query !== undefined ? { query: parsed.query } : {}),
        ...(parsed.limit !== undefined ? { limit: parsed.limit } : {}),
        ...(parsed.offset !== undefined ? { offset: parsed.offset } : {}),
      }
    : undefined;
  return listNotesUseCase(await ensureAuthenticatedWorkspace(workspaceId))(cleanFilter);
}
export async function loadMoreNotesAction(offset: number, workspaceId?: string): Promise<{ notes: WorkspaceNote[]; hasMore: boolean }> {
  const parsed = noteFilterSchema.parse({ offset });
  const safeOffset = parsed?.offset ?? 0;
  const fetched = await listNotesUseCase(await ensureAuthenticatedWorkspace(workspaceId))({
    limit: DEFAULT_NOTES_PAGE_LIMIT + 1,
    offset: safeOffset,
  });
  const hasMore = fetched.length > DEFAULT_NOTES_PAGE_LIMIT;
  return { notes: hasMore ? fetched.slice(0, DEFAULT_NOTES_PAGE_LIMIT) : fetched, hasMore };
}
export async function exportWorkspaceAction(workspaceId?: string): Promise<{ jsonFilename: string; mdFilename: string; jsonContent: string; markdownContent: string; data: ExportData }> {
  const ctx = await ensureAuthenticatedWorkspace(workspaceId);
  const res = await exportDataUseCase(ctx)();
  const validated = exportDataSchema.parse(res.json), date = ctx.todayDate;
  return { jsonFilename: `hubly-export-${date}.json`, mdFilename: `hubly-export-${date}.md`, jsonContent: JSON.stringify(validated, null, 2), markdownContent: res.markdown, data: validated };
}
export async function createAgencyWorkspaceAction(input: { name: string; slug?: string | null }): Promise<WorkspaceSummary> {
  const parsed = createAgencyInputSchema.parse(input);
  return createAgencyWorkspaceUseCase(await ensureAuthenticatedWorkspace())({ name: parsed.name, ...(parsed.slug !== undefined ? { slug: parsed.slug } : {}) });
}
export async function selectActiveWorkspaceAction(workspaceId: string): Promise<WorkspaceSummary> {
  const ctx = await ensureAuthenticatedWorkspace(safeIdentifierSchema.parse(workspaceId));
  await persistActiveWorkspaceCookie(ctx.workspaceId);
  return { id: ctx.workspaceId, name: ctx.workspaceName, slug: ctx.workspaceSlug ?? ctx.workspaceId, kind: ctx.workspaceKind, role: ctx.role };
}
export async function inviteWorkspaceMemberAction(input: { workspaceId?: string; email: string; role: "admin" | "editor" | "viewer" }): Promise<{ invitation: WorkspaceInvitationSummary; invitationPath: string }> {
  const parsed = inviteMemberActionSchema.parse(input);
  return issueWorkspaceInvitation(await ensureAuthenticatedWorkspace(parsed.workspaceId), { email: parsed.email, role: parsed.role });
}
export async function revokeWorkspaceInvitationAction(input: { workspaceId?: string; invitationId: string }): Promise<void> {
  const parsed = revokeInvitationActionSchema.parse(input);
  return revokePendingWorkspaceInvitation(await ensureAuthenticatedWorkspace(parsed.workspaceId), parsed.invitationId);
}
/** Devuelve un resultado con código en vez de lanzar: así el aviso en español llega también en producción. */
export async function acceptWorkspaceInvitationAction(input: { token: string; turnstileToken?: string }): Promise<AcceptInvitationResult> {
  const parsed = acceptInvitationActionSchema.safeParse(input);
  if (!parsed.success) {
    const onlyTurnstileFailed = parsed.error.issues.every((issue) => issue.path[0] === "turnstileToken");
    if (onlyTurnstileFailed) {
      return { ok: false, code: "ERROR", message: TURNSTILE_ERROR_MESSAGE };
    }
    return { ok: false, code: "INVALIDA", message: "La invitación no es válida, ya se usó, se revocó o venció. Pide un enlace nuevo a quien administra la agencia." };
  }
  const turnstile = await verifyTurnstileForAction(parsed.data.turnstileToken, "invitation");
  if (!turnstile.ok) {
    return { ok: false, code: "ERROR", message: turnstile.message };
  }
  return acceptWorkspaceInvitationSafely(parsed.data.token);
}
export async function changeWorkspaceMemberRoleAction(input: { workspaceId?: string; targetUserId: string; role: "owner" | "admin" | "editor" | "viewer" }): Promise<void> {
  const parsed = changeMemberRoleActionSchema.parse(input);
  return changeMemberRoleUseCase(await ensureAuthenticatedWorkspace(parsed.workspaceId))(parsed.targetUserId, parsed.role);
}
export async function removeOrLeaveWorkspaceMemberAction(input: { workspaceId?: string; targetUserId: string }): Promise<{ leftCurrentWorkspace: boolean }> {
  const parsed = removeMemberActionSchema.parse(input);
  return removeOrLeaveMemberUseCase(await ensureAuthenticatedWorkspace(parsed.workspaceId))(parsed.targetUserId);
}
export async function changeNoteVisibilityAction(input: { noteId: string; visibility: "private" | "workspace" }, workspaceId?: string): Promise<WorkspaceNote> {
  const parsed = changeNoteVisibilityActionSchema.parse(input);
  return changeNoteVisibilityUseCase(await ensureAuthenticatedWorkspace(workspaceId))(parsed.noteId, parsed.visibility);
}
export async function changeTodoVisibilityAction(input: { todoId: string; visibility: "private" | "workspace" }, workspaceId?: string): Promise<WorkspaceTodo> {
  const parsed = changeTodoVisibilityActionSchema.parse(input);
  return changeTodoVisibilityUseCase(await ensureAuthenticatedWorkspace(workspaceId))(parsed.todoId, parsed.visibility);
}

/** Guarda las preferencias visuales de la persona de la sesión (#83). Solo puede tocar las suyas: lo impone TenantDb. */
export async function saveUserPreferencesAction(patch: UpdateUserPreferencesInput): Promise<UserPreferences> {
  return saveUserPreferencesUseCase(await ensureAuthenticatedWorkspace())(updateUserPreferencesSchema.parse(patch));
}

/** Registra de forma monotónica (reloj del servidor) que la persona completó u omitió el onboarding de 60 s (#387). */
export async function completeUserOnboardingAction(): Promise<UserPreferences> {
  return completeUserOnboardingUseCase(await ensureAuthenticatedWorkspace())();
}

export type UploadWallpaperResult = { ok: true; url: string } | { ok: false; message: string };

/** Sube «Tu imagen» (#84): valida tipo real y tamaño, quita metadatos y la elige como fondo. Devuelve el error como dato,
 *  porque en producción Next.js oculta el mensaje de los errores lanzados (#92). */
export async function uploadWallpaperAction(formData: FormData): Promise<UploadWallpaperResult> {
  const file = formData.get("imagen");
  if (!(file instanceof File)) return { ok: false, message: "Elige una imagen JPEG, PNG o WebP." };
  const ctx = await ensureAuthenticatedWorkspace();
  try {
    const url = await uploadUserWallpaper(ctx.userId, new Uint8Array(await file.arrayBuffer()));
    await saveUserPreferencesUseCase(ctx)({ wallpaper: "imagen" });
    return { ok: true, url };
  } catch (err) {
    return { ok: false, message: err instanceof WallpaperImageError || err instanceof Error ? err.message : "No se pudo subir tu imagen." };
  }
}

/** Quita «Tu imagen» y vuelve al fondo «Contornos». */
export async function removeWallpaperAction(): Promise<UserPreferences> {
  const ctx = await ensureAuthenticatedWorkspace();
  await removeUserWallpaper(ctx.userId);
  return saveUserPreferencesUseCase(ctx)({ wallpaper: "contornos" });
}


export type ProfileResult<T> = { ok: true; value: T } | { ok: false; message: string };

/** Sube la foto de perfil (issue 135) con las mismas validaciones que «Tu imagen». Devuelve el error como dato (#92). */
export async function uploadAvatarAction(formData: FormData): Promise<ProfileResult<string>> {
  const file = formData.get("foto");
  if (!(file instanceof File)) return { ok: false, message: "Elige una imagen JPEG, PNG o WebP." };
  const ctx = await ensureAuthenticatedWorkspace();
  try {
    return { ok: true, value: await uploadUserAvatar(ctx.userId, new Uint8Array(await file.arrayBuffer())) };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "No se pudo subir tu foto." };
  }
}

export async function removeAvatarAction(): Promise<ProfileResult<null>> {
  const ctx = await ensureAuthenticatedWorkspace();
  try {
    await removeUserAvatar(ctx.userId);
    return { ok: true, value: null };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "No se pudo quitar tu foto." };
  }
}

export async function saveDisplayNameAction(name: string): Promise<ProfileResult<string>> {
  if (typeof name !== "string") return { ok: false, message: "Escribe tu nombre." };
  await ensureAuthenticatedWorkspace();
  try {
    return { ok: true, value: await saveUserDisplayName(name) };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "No se pudo guardar tu nombre." };
  }
}

/** Cambia el estado de presencia de la persona de la sesión (issue 143). Solo puede tocar el suyo: lo impone RLS. */
export async function savePresenceAction(status: PresenceStatus): Promise<ProfileResult<PresenceStatus>> {
  const parsed = presenceStatusSchema.safeParse(status);
  if (!parsed.success) return { ok: false, message: "Estado inválido." };
  const ctx = await ensureAuthenticatedWorkspace();
  try {
    return { ok: true, value: await saveUserPresence(ctx.userId, parsed.data) };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "No se pudo cambiar tu estado." };
  }
}
