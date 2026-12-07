import "server-only";
import { redirect } from "next/navigation";
import {
  archiveNote, changeTodoVisibility, completeUserOnboarding, createNote, createTodo, createTodoFromNote, exportWorkspaceData,
  getUserPreferences, listNotes, listTodosByView, listTodosForDashboard, pinNote, saveUserPreferences, toggleTodoDone, updateNote, updateTodo,
  type AppContext, type Clock, type IdGenerator, type NoteFilter, type TodoContentLinkOptions,
} from "@hubly/application";
import {
  changeItemVisibilityInputSchema, changeMemberRoleInputSchema, createAgencyInputSchema, createNoteSchema, createTodoSchema,
  removeMemberInputSchema, safeIdentifierSchema, updateNoteSchema, updateTodoSchema, type CreateNoteInput, type CreateTodoInput, type UpdateNoteInput, type UpdateTodoInput, type UpdateUserPreferencesInput,
} from "@hubly/contracts";
import {
  D1ContentRepository, D1NoteRepository, D1TodoRepository, D1UserPreferencesRepository, D1WorkspaceRepository, TenantDb,
  type ItemVisibility, type UserWorkspaceSummary, type WorkspaceInvitationRecord, type WorkspaceKind, type WorkspaceRole,
} from "@hubly/db";
import {
  BETTER_AUTH_BASE_PATH, DEFAULT_APP_TIMEZONE, GENERIC_AUTH_ERROR, GENERIC_MAGIC_LINK_MESSAGE, HUBLY_TIMEZONE_COOKIE, HUBLY_WORKSPACE_COOKIE,
  applySetCookieHeadersToNextCookies, cookieHeaderFromSetCookies, createHttpOnlyCookieMethods, enforceHttpOnlyCookieOptions,
  getBetterAuth, getVerifiedServerClaims, getVerifiedServerSession, isSessionExpiredError, isValidIanaTimeZone, mergeRuntimeEnv, persistActiveWorkspaceCookie,
  resolveActiveWorkspaceCookie, resolveBetterAuthSecret, resolveRequestTimeZone, resolveRuntimeEnv, resolveServerRequestHeaders, resolveSiteUrl,
  SessionExpiredError, setActiveWorkspaceCookieForTests, setBetterAuthForTests, setEmailPortForTests, setSessionResolverForTests,
  setTimeZoneResolverForTests, verifyMiddlewareSession,
  type CookieOptions, type SessionResolverForTests, type UserClaims, type VerifiedServerSession,
} from "./auth";
import { createBetterAuthInstance, createInMemoryEmailAdapterForTests, resolveEmailPort, type BetterAuthInstance, type CreateBetterAuthOptions } from "./better-auth";
import { isContentEnabledInRuntime } from "./content";
import { getD1Database, resolveCloudflareEnv, setCloudflareEnvForTests, setD1DatabaseForTests } from "./d1-runtime";
import { WALLPAPER_MEDIA_PATH, removeUserWallpaper, signUserWallpaper, uploadUserWallpaper, wallpaperObjectPath } from "./wallpaper-storage";
import { WALLPAPER_MAX_BYTES, WallpaperImageError, sanitizeWallpaperImage } from "./wallpaper-image";
import { AVATAR_MEDIA_BASE_PATH, DISPLAY_NAME_MAX, avatarObjectPath, loadUserPresence, loadUserProfile, normalizeDisplayName, removeUserAvatar, saveUserDisplayName, saveUserPresence, signUserAvatar, uploadUserAvatar, type UserProfile } from "./profile";
import { EMAIL_LINK_ERRORS, HUB_PATH, HUB_WELCOME_PATH, SIGNUP_FLOW, destinationAfterEmailLink, isSignupCallbackDestination, resolveSafeEmailCallbackDestination, workspaceNameFromMetadata } from "./email-link";
import { acceptWorkspaceInvitationByToken, acceptWorkspaceInvitationSafely, classifyInvitationError, currentSessionEmail, issueWorkspaceInvitation, revokePendingWorkspaceInvitation, type AcceptInvitationResult } from "./invitations";
import { createInMemoryStorageAdapterForTests, resolveStorageRuntime, setStoragePortForTests } from "./storage";
import {
  TURNSTILE_ERROR_MESSAGE,
  resolveTurnstileSiteKey,
  setTurnstileVerifierForTests,
  verifyTurnstileForAction,
  type TurnstileActionResult,
  type TurnstileVerifierOverride,
  type VerifyTurnstileActionOptions,
} from "./turnstile";

export {
  BETTER_AUTH_BASE_PATH,
  EMAIL_LINK_ERRORS, HUB_PATH, HUB_WELCOME_PATH, SIGNUP_FLOW, destinationAfterEmailLink, isSignupCallbackDestination, resolveSafeEmailCallbackDestination, workspaceNameFromMetadata,
  WALLPAPER_MEDIA_PATH, WALLPAPER_MAX_BYTES, WallpaperImageError, removeUserWallpaper, sanitizeWallpaperImage, signUserWallpaper, uploadUserWallpaper, wallpaperObjectPath,
  AVATAR_MEDIA_BASE_PATH, DISPLAY_NAME_MAX, avatarObjectPath, loadUserPresence, loadUserProfile, normalizeDisplayName, removeUserAvatar, saveUserDisplayName, saveUserPresence, signUserAvatar, uploadUserAvatar, type UserProfile,
  DEFAULT_APP_TIMEZONE, GENERIC_AUTH_ERROR, GENERIC_MAGIC_LINK_MESSAGE, HUBLY_TIMEZONE_COOKIE, HUBLY_WORKSPACE_COOKIE,
  acceptWorkspaceInvitationByToken, acceptWorkspaceInvitationSafely, applySetCookieHeadersToNextCookies, classifyInvitationError, cookieHeaderFromSetCookies,
  createBetterAuthInstance, createHttpOnlyCookieMethods, createInMemoryEmailAdapterForTests, createInMemoryStorageAdapterForTests, currentSessionEmail, enforceHttpOnlyCookieOptions,
  getBetterAuth, getVerifiedServerClaims, getVerifiedServerSession, isSessionExpiredError, isValidIanaTimeZone,
  issueWorkspaceInvitation, mergeRuntimeEnv, persistActiveWorkspaceCookie, resolveActiveWorkspaceCookie, resolveBetterAuthSecret, resolveCloudflareEnv, resolveEmailPort,
  resolveRequestTimeZone, resolveRuntimeEnv, resolveServerRequestHeaders, resolveSiteUrl, resolveStorageRuntime, revokePendingWorkspaceInvitation,
  SessionExpiredError, setActiveWorkspaceCookieForTests, setBetterAuthForTests, setCloudflareEnvForTests, setD1DatabaseForTests, setEmailPortForTests, setSessionResolverForTests,
  setStoragePortForTests, setTimeZoneResolverForTests, setTurnstileVerifierForTests, TURNSTILE_ERROR_MESSAGE, resolveTurnstileSiteKey, verifyMiddlewareSession, verifyTurnstileForAction,
  type AcceptInvitationResult, type BetterAuthInstance, type CookieOptions, type CreateBetterAuthOptions, type SessionResolverForTests, type TurnstileActionResult, type TurnstileVerifierOverride,
  type UserClaims, type UserWorkspaceSummary, type VerifiedServerSession, type VerifyTurnstileActionOptions, type WorkspaceInvitationRecord,
};

let testClockNowOverride: (() => Date) | null = null;
export function setClockNowForTests(fn: (() => Date) | null): void {
  if (process.env.NODE_ENV !== "test") throw new Error("Solo permitido en entorno de pruebas");
  testClockNowOverride = fn;
}

export interface CompositionContext extends AppContext {
  claims: UserClaims;
  userEmail: string | null;
  userDisplayName: string | null;
  role: WorkspaceRole;
  workspaceKind: WorkspaceKind;
  workspaceName: string;
  workspaceSlug: string | null;
  timezone: string;
  todayDate: string;
  tenant: TenantDb;
}

const DATE_FORMATTER_CACHE = new Map<string, Intl.DateTimeFormat>();
const MAX_CACHED_DATE_FORMATTERS = 64;

function getIsoDateFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = DATE_FORMATTER_CACHE.get(timeZone);
  if (!formatter) {
    if (DATE_FORMATTER_CACHE.size >= MAX_CACHED_DATE_FORMATTERS) DATE_FORMATTER_CACHE.clear();
    formatter = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
    DATE_FORMATTER_CACHE.set(timeZone, formatter);
  }
  return formatter;
}

export function createSystemClock(timezone = DEFAULT_APP_TIMEZONE): Clock & { todayIsoDate: () => string } {
  const safeTz = isValidIanaTimeZone(timezone) ? timezone.trim() : DEFAULT_APP_TIMEZONE;
  const formatter = getIsoDateFormatter(safeTz);
  const now = () => (process.env.NODE_ENV === "test" && testClockNowOverride ? testClockNowOverride() : new Date());
  const todayString = () => formatter.format(now());
  return { now, todayString, todayIsoDate: todayString };
}

export const systemIdGenerator: IdGenerator = { generate: () => crypto.randomUUID() };

export async function ensureAuthenticatedWorkspace(workspaceId?: string, defaultName?: string, requestHeaders?: Headers): Promise<CompositionContext> {
  const [{ claims, email, emailVerified, displayName, workspaceName: sessionWorkspaceName }, timezone, cookieWsId] = await Promise.all([
    // En producción Next oculta el mensaje de los errores de una Server Action; una redirección sí llega al cliente (#92).
    getVerifiedServerSession(requestHeaders).catch((err: unknown) => { if (isSessionExpiredError(err)) redirect("/login"); throw err; }),
    resolveRequestTimeZone(), resolveActiveWorkspaceCookie(),
  ]);
  const effectiveDefaultName = defaultName ?? sessionWorkspaceName ?? undefined;
  const tenant = new TenantDb(await getD1Database(), {
    userId: claims.sub,
    email,
    emailVerified: Boolean(emailVerified),
  });
  const wsRepo = new D1WorkspaceRepository(tenant);
  let resolvedWorkspaceId: string | undefined, member = null;
  if (workspaceId !== undefined) {
    const parsedWorkspaceId = safeIdentifierSchema.safeParse(workspaceId);
    if (!parsedWorkspaceId.success) throw new Error("Identificador inválido");
    const validWorkspaceId = parsedWorkspaceId.data;
    member = await wsRepo.findMember(validWorkspaceId, claims.sub);
    if (!member) throw new Error("No autorizado en el espacio de trabajo");
    resolvedWorkspaceId = validWorkspaceId;
  } else if (cookieWsId) {
    const parsedCookieWs = safeIdentifierSchema.safeParse(cookieWsId);
    if (parsedCookieWs.success) {
      member = await wsRepo.findMember(parsedCookieWs.data, claims.sub);
      if (member) resolvedWorkspaceId = parsedCookieWs.data;
    }
    if (!resolvedWorkspaceId) await persistActiveWorkspaceCookie(null);
  }
  if (!resolvedWorkspaceId) {
    resolvedWorkspaceId = await wsRepo.ensurePersonalWorkspace(effectiveDefaultName);
    member = await wsRepo.findMember(resolvedWorkspaceId, claims.sub);
  }
  const ws = await wsRepo.findById(resolvedWorkspaceId);
  if (!member) throw new Error("No autorizado en el espacio de trabajo");
  const role: WorkspaceRole = member.role as WorkspaceRole, workspaceKind: WorkspaceKind = (ws?.kind as WorkspaceKind | undefined) ?? "personal";
  const todayDate = createSystemClock(timezone).todayIsoDate();
  return {
    claims,
    userEmail: email,
    userDisplayName: displayName,
    workspaceId: resolvedWorkspaceId,
    userId: claims.sub,
    role,
    workspaceKind,
    workspaceName: ws?.name ?? effectiveDefaultName ?? "Mi Espacio",
    workspaceSlug: ws?.slug ?? null,
    timezone,
    todayDate,
    tenant,
  };
}

export const getWorkspaceContext = ensureAuthenticatedWorkspace;

const repos = (ctx: CompositionContext) => ({
  noteRepo: new D1NoteRepository(ctx.tenant, ctx.workspaceId),
  todoRepo: new D1TodoRepository(ctx.tenant, ctx.workspaceId),
  wsRepo: new D1WorkspaceRepository(ctx.tenant),
  clock: createSystemClock(ctx.timezone),
});

export const createNoteUseCase = (ctx: CompositionContext) => (input: CreateNoteInput) =>
  createNote(repos(ctx).noteRepo, repos(ctx).clock, systemIdGenerator, createNoteSchema.parse(input), ctx);
export const updateNoteUseCase = (ctx: CompositionContext) => (input: UpdateNoteInput) =>
  updateNote(repos(ctx).noteRepo, repos(ctx).clock, updateNoteSchema.parse(input), ctx);
export const pinNoteUseCase = (ctx: CompositionContext) => (noteId: string, isPinned: boolean) =>
  pinNote(repos(ctx).noteRepo, repos(ctx).clock, noteId, isPinned, ctx);
export const archiveNoteUseCase = (ctx: CompositionContext) => (noteId: string, isArchived: boolean) =>
  archiveNote(repos(ctx).noteRepo, repos(ctx).clock, noteId, isArchived, ctx);
export const listNotesUseCase = (ctx: CompositionContext) => (filter?: NoteFilter) =>
  listNotes(repos(ctx).noteRepo, ctx, filter);
async function resolveTodoContentLinks(ctx: CompositionContext): Promise<TodoContentLinkOptions> {
  const enabled = await isContentEnabledInRuntime(ctx.workspaceId);
  if (!enabled) return { enabled: false };
  const contentRepo = new D1ContentRepository(ctx.tenant);
  return {
    enabled: true,
    findBrand: (brandId) => contentRepo.findBrandById(ctx.workspaceId, brandId),
    findPiece: (pieceId) => contentRepo.findPieceById(ctx.workspaceId, pieceId),
  };
}

export const createTodoUseCase = (ctx: CompositionContext) => async (input: CreateTodoInput) => {
  const parsed = createTodoSchema.parse(input);
  const { todoRepo, noteRepo, clock } = repos(ctx);
  const contentLinks = parsed.brandId || parsed.pieceId ? await resolveTodoContentLinks(ctx) : undefined;
  return createTodo(todoRepo, clock, systemIdGenerator, parsed, ctx, noteRepo, contentLinks);
};
export const updateTodoUseCase = (ctx: CompositionContext) => async (input: UpdateTodoInput) => {
  const parsed = updateTodoSchema.parse(input);
  const { todoRepo, noteRepo, clock } = repos(ctx);
  const needsContentLinks = parsed.brandId !== undefined || parsed.pieceId !== undefined || parsed.visibility !== undefined;
  const contentLinks = needsContentLinks ? await resolveTodoContentLinks(ctx) : undefined;
  return updateTodo(todoRepo, clock, parsed, ctx, noteRepo, contentLinks);
};
export const toggleTodoUseCase = (ctx: CompositionContext) => (todoId: string) =>
  toggleTodoDone(repos(ctx).todoRepo, repos(ctx).clock, todoId, ctx);
export const listTodosUseCase = (ctx: CompositionContext) => (view: Parameters<typeof listTodosByView>[2]) =>
  listTodosByView(repos(ctx).todoRepo, repos(ctx).clock, view, ctx);
export const listDashboardTodosUseCase = (ctx: CompositionContext) => () =>
  listTodosForDashboard(repos(ctx).todoRepo, repos(ctx).clock, ctx);
export const createTodoFromNoteUseCase = (ctx: CompositionContext) => async (noteId: string, input: Omit<CreateTodoInput, "noteId">) => {
  const parsed = createTodoSchema.omit({ noteId: true }).parse(input);
  const { todoRepo, noteRepo, clock } = repos(ctx);
  const contentLinks = parsed.brandId || parsed.pieceId ? await resolveTodoContentLinks(ctx) : undefined;
  return createTodoFromNote(todoRepo, noteRepo, clock, systemIdGenerator, noteId, parsed, ctx, contentLinks);
};
export const exportDataUseCase = (ctx: CompositionContext) => () => {
  const { noteRepo, todoRepo, clock } = repos(ctx);
  return exportWorkspaceData(noteRepo, todoRepo, clock, ctx);
};
export const changeNoteVisibilityUseCase = (ctx: CompositionContext) => async (noteId: string, visibility: ItemVisibility) => {
  const parsed = changeItemVisibilityInputSchema.parse({ workspaceId: ctx.workspaceId, itemId: noteId, itemType: "note", visibility });
  const { noteRepo } = repos(ctx), note = await noteRepo.findById(parsed.itemId);
  if (!note || note.workspaceId !== ctx.workspaceId) throw new Error("Nota no encontrada");
  if (ctx.role === "viewer" || note.createdBy !== ctx.userId) throw new Error("Solo el autor con permisos de edición puede cambiar la visibilidad");
  const updated = await noteRepo.updateVisibility(parsed.itemId, parsed.visibility);
  if (!updated) throw new Error("No se pudo actualizar la visibilidad de la nota");
  return updated;
};
export const changeTodoVisibilityUseCase = (ctx: CompositionContext) => async (todoId: string, visibility: ItemVisibility) => {
  const parsed = changeItemVisibilityInputSchema.parse({ workspaceId: ctx.workspaceId, itemId: todoId, itemType: "todo", visibility }), { todoRepo, noteRepo, clock } = repos(ctx);
  const contentLinks = await resolveTodoContentLinks(ctx);
  return changeTodoVisibility(todoRepo, noteRepo, clock, parsed.itemId, parsed.visibility, ctx, contentLinks);
};
export const createAgencyWorkspaceUseCase = (ctx: CompositionContext) => async (input: { name: string; slug?: string | null }): Promise<UserWorkspaceSummary> => {
  const parsed = createAgencyInputSchema.parse(input), { wsRepo } = repos(ctx), id = await wsRepo.createAgencyWorkspace(parsed.name, parsed.slug ?? null);
  await persistActiveWorkspaceCookie(id);
  const ws = await wsRepo.findById(id);
  return { id, name: ws?.name ?? parsed.name, slug: ws?.slug ?? parsed.slug ?? id, kind: "agency", role: "owner" };
};
export const listUserWorkspacesUseCase = (ctx: CompositionContext) => () => repos(ctx).wsRepo.listUserWorkspaces();
export const listWorkspaceMembersUseCase = (ctx: CompositionContext) => async () =>
  (await repos(ctx).wsRepo.listMembers(ctx.workspaceId)).map((m) => ({ workspaceId: m.workspaceId, userId: m.userId, role: m.role, createdAt: m.createdAt instanceof Date ? m.createdAt.toISOString() : new Date(m.createdAt).toISOString() }));
export const listPendingInvitationsUseCase = (ctx: CompositionContext) => () =>
  ctx.workspaceKind === "agency" && (ctx.role === "owner" || ctx.role === "admin") ? repos(ctx).wsRepo.listPendingInvitations(ctx.workspaceId) : Promise.resolve([]);
export const changeMemberRoleUseCase = (ctx: CompositionContext) => async (targetUserId: string, nextRole: WorkspaceRole): Promise<void> => {
  const parsed = changeMemberRoleInputSchema.parse({ workspaceId: ctx.workspaceId, targetUserId, nextRole });
  if (ctx.workspaceKind === "personal") throw new Error("No se pueden cambiar roles en un espacio personal");
  await repos(ctx).wsRepo.updateMemberRole(ctx.workspaceId, parsed.targetUserId, parsed.nextRole);
};
export const removeOrLeaveMemberUseCase = (ctx: CompositionContext) => async (targetUserId: string): Promise<{ leftCurrentWorkspace: boolean }> => {
  const parsed = removeMemberInputSchema.parse({ workspaceId: ctx.workspaceId, targetUserId });
  if (ctx.workspaceKind === "personal") throw new Error("No se puede abandonar ni eliminar miembros de un espacio personal");
  await repos(ctx).wsRepo.removeMember(ctx.workspaceId, parsed.targetUserId);
  if (parsed.targetUserId === ctx.userId) await persistActiveWorkspaceCookie(null);
  return { leftCurrentWorkspace: parsed.targetUserId === ctx.userId };
};
// Preferencias visuales por persona (#83) y estado monotónico de onboarding (#387): no dependen del espacio activo, solo del usuario de la sesión.
export const getUserPreferencesUseCase = (ctx: CompositionContext) => () =>
  getUserPreferences(new D1UserPreferencesRepository(ctx.tenant), ctx);
export const saveUserPreferencesUseCase = (ctx: CompositionContext) => (patch: UpdateUserPreferencesInput) =>
  saveUserPreferences(new D1UserPreferencesRepository(ctx.tenant), patch, ctx);
export const completeUserOnboardingUseCase = (ctx: CompositionContext) => () =>
  completeUserOnboarding(new D1UserPreferencesRepository(ctx.tenant), repos(ctx).clock, ctx);
