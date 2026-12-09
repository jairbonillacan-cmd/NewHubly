// Casos de uso y puertos. Sin framework ni base de datos (ADR 0002, ADR 0007).
import type { ItemVisibility, Note, Todo, TodoView, WorkspaceEntity, WorkspaceInvitationEntity, WorkspaceMemberEntity, WorkspaceRole } from '@hubly/domain';
import {
  AgencyLimitExceededError, ConcurrencyError, DEFAULT_NOTES_PAGE_LIMIT, DEFAULT_TODOS_PAGE_LIMIT, EXPORT_PAGE_SIZE,
  ExportLimitExceededError, ForbiddenWorkspaceActionError, InvitationError, LastOwnerProtectionError, MAX_AGENCIES_PER_OWNER,
  MAX_EXPORT_ITEMS, MAX_NOTES_PAGE_LIMIT, MAX_TODOS_PAGE_LIMIT, NoteNotFoundError, TodoNotFoundError, UnauthorizedWorkspaceError,
  archiveNote as domainArchiveNote, canChangeMemberRole, canCreateWithVisibility, canEditItem, canLinkTodoToBrand, canLinkTodoToNote,
  canLinkTodoToPiece, canManageInvitation, canReadItem, canRemoveOrLeaveMember, changeItemVisibility, emailsMatchNormalized,
  getEffectiveVisibility, getInvitationStatus, isDoneView, isNoDate, isToday, isUpcoming, normalizeInvitationEmail,
  pinNote as domainPinNote, sortTodosForView, toggleTodo as domainToggleTodo, unlinkIncompatibleTodosOnNotePrivatized,
} from '@hubly/domain';
export { addDaysToDateString, canEditItem, parseQuickCapture, suggestOverdueTodos, type QuickCaptureAnalysis } from '@hubly/domain';
import {
  changeMemberRoleInputSchema, createAgencyInputSchema, inviteMemberInputSchema, removeMemberInputSchema, revokeInvitationInputSchema,
  type ChangeMemberRoleInput, type CreateAgencyInput, type CreateNoteInput, type CreateTodoInput, type ExportData,
  type InviteMemberInput, type RemoveMemberInput, type RevokeInvitationInput, type UpdateNoteInput, type UpdateTodoInput,
  DEFAULT_USER_PREFERENCES, updateUserPreferencesSchema, userPreferencesSchema, type UpdateUserPreferencesInput, type UserPreferences,
} from '@hubly/contracts';
export { DEFAULT_USER_PREFERENCES };

export interface Clock { now(): Date; todayString(): string; }
export interface IdGenerator { generate(): string; }
/** `role` es obligatorio: sale de la fila de membresía y nunca se supone (issue 310). */
export interface AppContext { workspaceId: string; userId: string; role: WorkspaceRole; }
export interface PageOptions { limit?: number; offset?: number; }
export interface NoteFilter extends PageOptions { isPinned?: boolean; isArchived?: boolean; visibility?: ItemVisibility; query?: string; onlyOwn?: boolean; }
export interface TodoFilter extends PageOptions {
  noteId?: string | null;
  brandId?: string | null;
  pieceId?: string | null;
  isDone?: boolean;
  visibility?: ItemVisibility;
  onlyOwn?: boolean;
  dueDateLte?: string;
  dueDateGt?: string;
  hasDueDate?: boolean;
}

/** Opciones de validación de vínculos opcionales `todos` ↔ marca/pieza (ADR 0017 §1–§2). */
export interface TodoContentLinkOptions {
  enabled: boolean;
  findBrand?: (brandId: string) => Promise<{ workspaceId: string; createdBy: string; visibility: ItemVisibility; archivedAt: string | null } | null>;
  findPiece?: (pieceId: string) => Promise<{ workspaceId: string; createdBy: string; visibility: ItemVisibility; archivedAt: string | null } | null>;
}
export interface ExportOptions {
  maxItems?: number;
  allowPartial?: boolean;
}

function clampPageLimit(limit: number | undefined, fallback: number, max: number): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) return fallback;
  return Math.min(max, Math.max(1, Math.trunc(limit)));
}
function clampPageOffset(offset: number | undefined): number {
  if (typeof offset !== 'number' || !Number.isFinite(offset)) return 0;
  return Math.max(0, Math.trunc(offset));
}

export interface NoteRepository {
  findById(id: string): Promise<Note | null>;
  findByWorkspace(workspaceId: string, userId: string, filter?: NoteFilter): Promise<Note[]>;
  save(note: Note): Promise<void>; delete(id: string): Promise<void>;
}
export interface TodoRepository {
  findById(id: string): Promise<Todo | null>;
  findByWorkspace(workspaceId: string, userId: string, filter?: TodoFilter): Promise<Todo[]>;
  findTodayAndOverdue(workspaceId: string, userId: string, refDate: string): Promise<Todo[]>;
  save(todo: Todo): Promise<void>; delete(id: string): Promise<void>;
}
export interface AgencyWorkspaceRepository {
  findWorkspaceById(id: string): Promise<WorkspaceEntity | null>;
  countAgenciesOwnedBy(userId: string): Promise<number>;
  saveWorkspace(ws: WorkspaceEntity): Promise<void>;
  findMember(workspaceId: string, userId: string): Promise<WorkspaceMemberEntity | null>;
  listMembers(workspaceId: string): Promise<WorkspaceMemberEntity[]>;
  saveMember(member: WorkspaceMemberEntity): Promise<void>;
  deleteMember(workspaceId: string, userId: string): Promise<void>;
  findInvitationById(id: string): Promise<WorkspaceInvitationEntity | null>;
  findInvitationByTokenHash(tokenHash: string): Promise<WorkspaceInvitationEntity | null>;
  listInvitations(workspaceId: string): Promise<WorkspaceInvitationEntity[]>;
  saveInvitation(inv: WorkspaceInvitationEntity): Promise<void>;
}

export class InMemoryNoteRepository implements NoteRepository {
  private items = new Map<string, Note>();
  async findById(id: string) { return this.items.get(id) ?? null; }
  async findByWorkspace(wId: string, uId: string, f?: NoteFilter) {
    const q = f?.query?.trim().toLowerCase();
    const limit = clampPageLimit(f?.limit, DEFAULT_NOTES_PAGE_LIMIT, MAX_NOTES_PAGE_LIMIT);
    const offset = clampPageOffset(f?.offset);
    return Array.from(this.items.values())
      .filter(n => n.workspaceId === wId && (f?.onlyOwn ? n.createdBy === uId : n.createdBy === uId || getEffectiveVisibility(n) === 'workspace') && (f?.isPinned === undefined || n.isPinned === f.isPinned) && (f?.isArchived === undefined || n.isArchived === f.isArchived) && (f?.visibility === undefined || getEffectiveVisibility(n) === f.visibility) && (!q || n.title.toLowerCase().includes(q) || n.content.toLowerCase().includes(q)))
      .sort((a, b) => Number(b.isPinned) - Number(a.isPinned) || b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
      .slice(offset, offset + limit);
  }
  async save(n: Note) { this.items.set(n.id, n); } async delete(id: string) { this.items.delete(id); }
}

export class InMemoryTodoRepository implements TodoRepository {
  private items = new Map<string, Todo>();
  async findById(id: string) { return this.items.get(id) ?? null; }
  async findByWorkspace(wId: string, uId: string, f?: TodoFilter) {
    const limit = clampPageLimit(f?.limit, DEFAULT_TODOS_PAGE_LIMIT, MAX_TODOS_PAGE_LIMIT);
    const offset = clampPageOffset(f?.offset);
    return Array.from(this.items.values())
      .filter(t => t.workspaceId === wId
        && (f?.onlyOwn ? t.createdBy === uId : t.createdBy === uId || getEffectiveVisibility(t) === 'workspace')
        && (f?.noteId === undefined || t.noteId === f.noteId)
        && (f?.brandId === undefined || (t.brandId ?? null) === f.brandId)
        && (f?.pieceId === undefined || (t.pieceId ?? null) === f.pieceId)
        && (f?.isDone === undefined || t.isDone === f.isDone)
        && (f?.visibility === undefined || getEffectiveVisibility(t) === f.visibility)
        && (f?.hasDueDate === undefined || (f.hasDueDate ? Boolean(t.dueDate) : !t.dueDate))
        && (f?.dueDateLte === undefined || (Boolean(t.dueDate) && t.dueDate! <= f.dueDateLte))
        && (f?.dueDateGt === undefined || (Boolean(t.dueDate) && t.dueDate! > f.dueDateGt)))
      .sort((a, b) => Number(a.isDone) - Number(b.isDone) || (a.dueDate ?? '\uffff').localeCompare(b.dueDate ?? '\uffff') || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .slice(offset, offset + limit);
  }
  async findTodayAndOverdue(wId: string, uId: string, ref: string) {
    const filtered = Array.from(this.items.values()).filter(t => t.workspaceId === wId && (t.createdBy === uId || getEffectiveVisibility(t) === 'workspace') && isToday(t, ref));
    return sortTodosForView(filtered, 'today', ref).slice(0, DEFAULT_TODOS_PAGE_LIMIT);
  }
  async save(t: Todo) { this.items.set(t.id, t); } async delete(id: string) { this.items.delete(id); }
}

export class InMemoryAgencyWorkspaceRepository implements AgencyWorkspaceRepository {
  private workspaces = new Map<string, WorkspaceEntity>();
  private members = new Map<string, WorkspaceMemberEntity>();
  private invitations = new Map<string, WorkspaceInvitationEntity>();
  private mKey = (wId: string, uId: string) => `${wId}:${uId}`;
  async findWorkspaceById(id: string) { return this.workspaces.get(id) ?? null; }
  async countAgenciesOwnedBy(uId: string) { return Array.from(this.members.values()).filter(m => m.userId === uId && m.role === 'owner' && this.workspaces.get(m.workspaceId)?.kind === 'agency').length; }
  async saveWorkspace(ws: WorkspaceEntity) { this.workspaces.set(ws.id, ws); }
  async findMember(wId: string, uId: string) { return this.members.get(this.mKey(wId, uId)) ?? null; }
  async listMembers(wId: string) { return Array.from(this.members.values()).filter(m => m.workspaceId === wId); }
  async saveMember(m: WorkspaceMemberEntity) { this.members.set(this.mKey(m.workspaceId, m.userId), m); }
  async deleteMember(wId: string, uId: string) { this.members.delete(this.mKey(wId, uId)); }
  async findInvitationById(id: string) { return this.invitations.get(id) ?? null; }
  async findInvitationByTokenHash(hash: string) { return Array.from(this.invitations.values()).find(i => i.tokenHash === hash) ?? null; }
  async listInvitations(wId: string) { return Array.from(this.invitations.values()).filter(i => i.workspaceId === wId); }
  async saveInvitation(inv: WorkspaceInvitationEntity) { this.invitations.set(inv.id, inv); }
}

// Record exhaustivo: un rol nuevo en WorkspaceRole no compila hasta que se añada aquí (revisión de #311).
const ROLE_SET: Record<WorkspaceRole, true> = { owner: true, admin: true, editor: true, viewer: true };
const KNOWN_ROLES: readonly string[] = Object.keys(ROLE_SET);
/** Falla cerrado: sin un rol conocido no hay permisos (antes se suponía `owner`). */
const roleOf = (ctx: AppContext): WorkspaceRole => {
  if (!KNOWN_ROLES.includes(ctx.role)) throw new ForbiddenWorkspaceActionError('Falta el rol de la persona en el espacio');
  return ctx.role;
};

export async function createNote(repo: NoteRepository, clock: Clock, idGen: IdGenerator, input: CreateNoteInput, ctx: AppContext): Promise<Note> {
  const vis = input.visibility ?? 'private';
  if (!canCreateWithVisibility(roleOf(ctx), vis)) throw new ForbiddenWorkspaceActionError('Un lector no puede crear notas compartidas en la agencia');
  const ts = clock.now().toISOString();
  const note: Note = { id: idGen.generate(), workspaceId: ctx.workspaceId, createdBy: ctx.userId, title: input.title ?? '', content: input.content ?? '', isPinned: false, isArchived: false, visibility: vis, version: 1, createdAt: ts, updatedAt: ts };
  await repo.save(note); return note;
}

export async function updateNote(repo: NoteRepository, clock: Clock, input: UpdateNoteInput, ctx: AppContext): Promise<Note> {
  const note = await repo.findById(input.id), role = roleOf(ctx), now = clock.now().toISOString();
  if (!note || note.workspaceId !== ctx.workspaceId || !canReadItem(ctx.userId, role, note)) throw new NoteNotFoundError(input.id);
  if (!canEditItem(ctx.userId, role, note)) throw new ForbiddenWorkspaceActionError('Sin permisos para editar esta nota');
  if (input.expectedVersion !== undefined && note.version !== input.expectedVersion) throw new ConcurrencyError(input.expectedVersion, note.version);
  const nextVis = input.visibility !== undefined ? changeItemVisibility(note, input.visibility, ctx.userId, role, now).visibility : note.visibility;
  const title = input.title ?? note.title, content = input.content !== undefined ? input.content : note.content;
  const updated: Note = { ...note, title, content, isPinned: input.isPinned !== undefined ? input.isPinned : note.isPinned, isArchived: input.isArchived !== undefined ? input.isArchived : note.isArchived, ...(nextVis !== undefined ? { visibility: nextVis } : {}), version: (title !== note.title || content !== note.content) ? note.version + 1 : note.version, updatedAt: now };
  await repo.save(updated); return updated;
}

export async function pinNote(r: NoteRepository, c: Clock, id: string, isPinned: boolean, ctx: AppContext) {
  const note = await r.findById(id), role = roleOf(ctx);
  if (!note || note.workspaceId !== ctx.workspaceId || !canReadItem(ctx.userId, role, note)) throw new NoteNotFoundError(id);
  if (!canEditItem(ctx.userId, role, note)) throw new ForbiddenWorkspaceActionError('Sin permisos para fijar esta nota');
  const updated = domainPinNote(note, isPinned, c.now().toISOString());
  await r.save(updated); return updated;
}

export async function archiveNote(r: NoteRepository, c: Clock, id: string, isArchived: boolean, ctx: AppContext) {
  const note = await r.findById(id), role = roleOf(ctx);
  if (!note || note.workspaceId !== ctx.workspaceId || !canReadItem(ctx.userId, role, note)) throw new NoteNotFoundError(id);
  if (!canEditItem(ctx.userId, role, note)) throw new ForbiddenWorkspaceActionError('Sin permisos para archivar esta nota');
  const updated = domainArchiveNote(note, isArchived, c.now().toISOString());
  await r.save(updated); return updated;
}

export const listNotes = (r: NoteRepository, ctx: AppContext, f?: NoteFilter) => r.findByWorkspace(ctx.workspaceId, ctx.userId, f);

/** Carga una página acotada de pendientes en una sola consulta preservando el orden canónico por vista y prioridad (issue 291, NV-7). */
export async function listTodosForDashboard(repo: TodoRepository, clock: Clock, ctx: AppContext, page?: PageOptions): Promise<Todo[]> {
  const limit = clampPageLimit(page?.limit, DEFAULT_TODOS_PAGE_LIMIT, MAX_TODOS_PAGE_LIMIT);
  const offset = clampPageOffset(page?.offset);
  const all = await repo.findByWorkspace(ctx.workspaceId, ctx.userId, { limit, offset }), ref = clock.todayString();
  const ordered = [
    ...sortTodosForView(all.filter(t => isToday(t, ref)), 'today', ref),
    ...sortTodosForView(all.filter(t => isUpcoming(t, ref)), 'upcoming', ref),
    ...sortTodosForView(all.filter(t => isNoDate(t)), 'no_date', ref),
    ...sortTodosForView(all.filter(t => isDoneView(t)), 'done', ref),
  ];
  const seen = new Set<string>();
  return ordered.filter(t => (seen.has(t.id) ? false : (seen.add(t.id), true)));
}

async function validateTodoContentLinks(
  params: {
    brandId: string | null | undefined;
    pieceId: string | null | undefined;
    brandChanged: boolean;
    pieceChanged: boolean;
    todoVisibility: ItemVisibility;
    ctx: AppContext;
    role: WorkspaceRole;
  },
  contentLinks?: TodoContentLinkOptions,
): Promise<void> {
  const { brandId, pieceId, brandChanged, pieceChanged, todoVisibility, ctx, role } = params;
  if (!brandId && !pieceId) return;
  if (!contentLinks?.enabled) {
    throw new ForbiddenWorkspaceActionError('El vínculo con marcas o piezas no está disponible en este espacio');
  }
  if (brandId) {
    const brand = contentLinks.findBrand ? await contentLinks.findBrand(brandId) : null;
    if (!brand || brand.workspaceId !== ctx.workspaceId || !canReadItem(ctx.userId, role, brand)) {
      throw new ForbiddenWorkspaceActionError('La marca indicada no está disponible en este espacio');
    }
    if (!canLinkTodoToBrand(ctx.userId, todoVisibility, brand, ctx.workspaceId, !brandChanged)) {
      throw new ForbiddenWorkspaceActionError('Este pendiente no puede vincularse a esa marca');
    }
  }
  if (pieceId) {
    const piece = contentLinks.findPiece ? await contentLinks.findPiece(pieceId) : null;
    if (!piece || piece.workspaceId !== ctx.workspaceId || !canReadItem(ctx.userId, role, piece)) {
      throw new ForbiddenWorkspaceActionError('La pieza indicada no está disponible en este espacio');
    }
    if (!canLinkTodoToPiece(ctx.userId, todoVisibility, piece, ctx.workspaceId, !pieceChanged)) {
      throw new ForbiddenWorkspaceActionError('Este pendiente no puede vincularse a esa pieza');
    }
  }
}

export async function createTodo(
  repo: TodoRepository,
  clock: Clock,
  idGen: IdGenerator,
  input: CreateTodoInput,
  ctx: AppContext,
  noteRepo?: NoteRepository,
  contentLinks?: TodoContentLinkOptions,
): Promise<Todo> {
  const vis = input.visibility ?? 'private', role = roleOf(ctx);
  if (!canCreateWithVisibility(role, vis)) throw new ForbiddenWorkspaceActionError('Un lector no puede crear pendientes compartidos en la agencia');
  if (input.noteId) {
    const note = noteRepo ? await noteRepo.findById(input.noteId) : null;
    if (!note || note.workspaceId !== ctx.workspaceId || !canReadItem(ctx.userId, role, note)) throw new NoteNotFoundError(input.noteId);
    if (!canLinkTodoToNote(ctx.userId, vis, note, ctx.workspaceId)) throw new ForbiddenWorkspaceActionError('Un pendiente compartido no puede vincularse a una nota privada');
  }
  await validateTodoContentLinks(
    { brandId: input.brandId, pieceId: input.pieceId, brandChanged: true, pieceChanged: true, todoVisibility: vis, ctx, role },
    contentLinks,
  );
  const ts = clock.now().toISOString();
  const todo: Todo = {
    id: idGen.generate(), workspaceId: ctx.workspaceId, createdBy: ctx.userId, noteId: input.noteId ?? null,
    ...(input.brandId !== undefined ? { brandId: input.brandId } : {}),
    ...(input.pieceId !== undefined ? { pieceId: input.pieceId } : {}),
    title: input.title, detail: input.detail ?? '', dueDate: input.dueDate ?? null, priority: input.priority ?? 'medium',
    visibility: vis, isDone: false, doneAt: null, createdAt: ts, updatedAt: ts,
  };
  await repo.save(todo); return todo;
}

export async function updateTodo(
  repo: TodoRepository,
  clock: Clock,
  input: UpdateTodoInput,
  ctx: AppContext,
  noteRepo?: NoteRepository,
  contentLinks?: TodoContentLinkOptions,
): Promise<Todo> {
  const todo = await repo.findById(input.id), role = roleOf(ctx), now = clock.now().toISOString();
  if (!todo || todo.workspaceId !== ctx.workspaceId || !canReadItem(ctx.userId, role, todo)) throw new TodoNotFoundError(input.id);
  if (!canEditItem(ctx.userId, role, todo)) throw new ForbiddenWorkspaceActionError('Sin permisos para editar este pendiente');
  const nextVis = input.visibility !== undefined ? changeItemVisibility(todo, input.visibility, ctx.userId, role, now).visibility : getEffectiveVisibility(todo);
  const targetNoteId = input.noteId !== undefined ? input.noteId : todo.noteId;
  const targetBrandId = input.brandId !== undefined ? input.brandId : (todo.brandId ?? null);
  const targetPieceId = input.pieceId !== undefined ? input.pieceId : (todo.pieceId ?? null);
  if (targetNoteId) {
    const note = noteRepo ? await noteRepo.findById(targetNoteId) : null;
    if (!note || note.workspaceId !== ctx.workspaceId || !canReadItem(ctx.userId, role, note)) throw new NoteNotFoundError(targetNoteId);
    if (!canLinkTodoToNote(ctx.userId, nextVis ?? 'private', note, ctx.workspaceId)) throw new ForbiddenWorkspaceActionError('Un pendiente compartido no puede vincularse a una nota privada');
  }
  const brandChanged = input.brandId !== undefined && input.brandId !== (todo.brandId ?? null);
  const pieceChanged = input.pieceId !== undefined && input.pieceId !== (todo.pieceId ?? null);
  const visibilityChanged = input.visibility !== undefined && input.visibility !== getEffectiveVisibility(todo);
  if (brandChanged || pieceChanged || (visibilityChanged && (targetBrandId || targetPieceId))) {
    await validateTodoContentLinks(
      { brandId: targetBrandId, pieceId: targetPieceId, brandChanged, pieceChanged, todoVisibility: nextVis ?? 'private', ctx, role },
      contentLinks,
    );
  }
  const updated: Todo = {
    ...todo,
    title: input.title ?? todo.title,
    detail: input.detail !== undefined ? (input.detail ?? '') : todo.detail,
    dueDate: input.dueDate !== undefined ? input.dueDate : todo.dueDate,
    priority: input.priority ?? todo.priority,
    ...(nextVis !== undefined ? { visibility: nextVis } : {}),
    isDone: input.isDone !== undefined ? input.isDone : todo.isDone,
    doneAt: input.isDone !== undefined ? (input.isDone ? (todo.doneAt ?? now) : null) : todo.doneAt,
    noteId: targetNoteId,
    ...(input.brandId !== undefined ? { brandId: targetBrandId } : {}),
    ...(input.pieceId !== undefined ? { pieceId: targetPieceId } : {}),
    updatedAt: now,
  };
  await repo.save(updated); return updated;
}

export async function toggleTodoDone(repo: TodoRepository, clock: Clock, id: string, ctx: AppContext): Promise<Todo> {
  const todo = await repo.findById(id), role = roleOf(ctx);
  if (!todo || todo.workspaceId !== ctx.workspaceId || !canReadItem(ctx.userId, role, todo)) throw new TodoNotFoundError(id);
  if (!canEditItem(ctx.userId, role, todo)) throw new ForbiddenWorkspaceActionError('Sin permisos para completar este pendiente');
  const updated = domainToggleTodo(todo, clock.now().toISOString());
  await repo.save(updated); return updated;
}

export async function listTodosByView(repo: TodoRepository, clock: Clock, view: TodoView, ctx: AppContext, page?: PageOptions): Promise<Todo[]> {
  const limit = clampPageLimit(page?.limit, DEFAULT_TODOS_PAGE_LIMIT, MAX_TODOS_PAGE_LIMIT);
  const offset = clampPageOffset(page?.offset);
  const ref = clock.todayString();
  const viewFilter: TodoFilter = view === 'done'
    ? { isDone: true, limit, offset }
    : view === 'today'
      ? { isDone: false, dueDateLte: ref, limit, offset }
      : view === 'upcoming'
        ? { isDone: false, dueDateGt: ref, limit, offset }
        : { isDone: false, hasDueDate: false, limit, offset };
  const all = await repo.findByWorkspace(ctx.workspaceId, ctx.userId, viewFilter);
  const filtered = all.filter(t => (view === 'done' ? isDoneView(t) : view === 'today' ? isToday(t, ref) : view === 'upcoming' ? isUpcoming(t, ref) : isNoDate(t)));
  return sortTodosForView(filtered, view, ref);
}

export async function createTodoFromNote(tRepo: TodoRepository, nRepo: NoteRepository, c: Clock, idGen: IdGenerator, noteId: string, input: Omit<CreateTodoInput, 'noteId'>, ctx: AppContext, contentLinks?: TodoContentLinkOptions): Promise<Todo> {
  const note = await nRepo.findById(noteId), role = roleOf(ctx);
  if (!note || note.workspaceId !== ctx.workspaceId || !canReadItem(ctx.userId, role, note)) throw new NoteNotFoundError(noteId);
  return createTodo(tRepo, c, idGen, { ...input, noteId }, ctx, nRepo, contentLinks);
}

async function collectOwnItemsPaginated<T extends { id: string; createdBy: string }>(
  fetchPage: (limit: number, offset: number) => Promise<T[]>,
  userId: string,
  pageSize = EXPORT_PAGE_SIZE,
  maxItems = MAX_EXPORT_ITEMS,
): Promise<{ items: T[]; hasMore: boolean }> {
  const collected: T[] = [];
  const seen = new Set<string>();
  const safeMaxItems = clampPageLimit(maxItems, MAX_EXPORT_ITEMS, MAX_EXPORT_ITEMS);
  const safePageSize = clampPageLimit(Math.min(pageSize, safeMaxItems), EXPORT_PAGE_SIZE, EXPORT_PAGE_SIZE);
  const maxPages = Math.ceil(safeMaxItems / safePageSize);
  let hasMore = false;
  let nextOffset = 0;

  for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
    const offset = pageIndex * safePageSize;
    const chunk = await fetchPage(safePageSize, offset);
    let newlySeen = 0;
    for (const item of chunk) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      newlySeen += 1;
      if (item.createdBy === userId) {
        if (collected.length < safeMaxItems) {
          collected.push(item);
        } else {
          hasMore = true;
          break;
        }
      }
    }
    nextOffset = offset + chunk.length;
    if (hasMore || chunk.length < safePageSize || newlySeen === 0) break;
    if (collected.length >= safeMaxItems) {
      // Comprueba si existe al menos un elemento propio adicional tras alcanzar el techo (Constitución #5).
      const probe = await fetchPage(1, nextOffset);
      if (probe.some((item) => !seen.has(item.id) && item.createdBy === userId)) {
        hasMore = true;
      }
      break;
    }
  }
  return { items: collected, hasMore };
}

export async function exportWorkspaceData(
  nRepo: NoteRepository,
  tRepo: TodoRepository,
  c: Clock,
  ctx: AppContext,
  options?: ExportOptions,
): Promise<{ json: ExportData; markdown: string; truncated: { notes: boolean; todos: boolean } }> {
  // Solo los elementos propios (ADR 0007) leídos por lotes paginados para proteger D1 y latencia (NV-7).
  const maxItems = clampPageLimit(options?.maxItems, MAX_EXPORT_ITEMS, MAX_EXPORT_ITEMS);
  const [notesRes, todosRes] = await Promise.all([
    collectOwnItemsPaginated((limit, offset) => nRepo.findByWorkspace(ctx.workspaceId, ctx.userId, { onlyOwn: true, limit, offset }), ctx.userId, EXPORT_PAGE_SIZE, maxItems),
    collectOwnItemsPaginated((limit, offset) => tRepo.findByWorkspace(ctx.workspaceId, ctx.userId, { onlyOwn: true, limit, offset }), ctx.userId, EXPORT_PAGE_SIZE, maxItems),
  ]);
  const truncated = { notes: notesRes.hasMore, todos: todosRes.hasMore };
  if ((truncated.notes || truncated.todos) && !options?.allowPartial) {
    throw new ExportLimitExceededError(maxItems);
  }
  const notes = notesRes.items;
  const todos = todosRes.items;
  const json: ExportData = {
    version: 1,
    exportedAt: c.now().toISOString(),
    workspaceId: ctx.workspaceId,
    notes,
    todos,
    ...(truncated.notes || truncated.todos ? { truncated } : {}),
  };
  const prios: Record<string, string> = { high: 'ALTA', medium: 'NORMAL', low: 'BAJA' };
  const mdNotes = notes.map(n => {
    const flags = [n.isPinned && 'Fijada', n.isArchived && 'Archivada'].filter(Boolean).join(', ');
    return `## ${n.title}${flags ? ` [${flags}]` : ''}\n${n.content}`;
  }).join('\n\n');
  const mdTodos = todos.map(t => {
    const meta = [`- [${t.isDone ? 'x' : ' '}]`, `[${prios[t.priority] || 'NORMAL'}]`, t.title];
    if (t.dueDate) meta.push(`(Vence: ${t.dueDate})`);
    if (t.noteId) meta.push(`(Nota: ${t.noteId})`);
    if (t.brandId) meta.push(`(Marca: ${t.brandId})`);
    if (t.pieceId) meta.push(`(Pieza: ${t.pieceId})`);
    return t.detail ? `${meta.join(' ')}\n  ${t.detail}` : meta.join(' ');
  }).join('\n');
  const notice = truncated.notes || truncated.todos
    ? `> Aviso: exportación parcial acotada a ${maxItems} elementos por tipo.\n\n`
    : '';
  return {
    json,
    markdown: `# Exportación de datos\n\n${notice}# Notas\n${mdNotes || 'Sin notas.'}\n\n# Pendientes\n${mdTodos || 'Sin pendientes.'}\n`,
    truncated,
  };
}

export async function createAgency(repo: AgencyWorkspaceRepository, clock: Clock, idGen: IdGenerator, input: CreateAgencyInput, userId: string): Promise<{ workspace: WorkspaceEntity; ownerMember: WorkspaceMemberEntity }> {
  const parsed = createAgencyInputSchema.parse(input);
  if ((await repo.countAgenciesOwnedBy(userId)) >= MAX_AGENCIES_PER_OWNER) throw new AgencyLimitExceededError();
  const now = clock.now().toISOString(), workspace: WorkspaceEntity = { id: idGen.generate(), name: parsed.name, slug: parsed.slug ?? null, kind: 'agency', createdAt: now };
  const ownerMember: WorkspaceMemberEntity = { workspaceId: workspace.id, userId, role: 'owner', createdAt: now };
  await repo.saveWorkspace(workspace); await repo.saveMember(ownerMember); return { workspace, ownerMember };
}

export async function inviteWorkspaceMember(repo: AgencyWorkspaceRepository, clock: Clock, idGen: IdGenerator, input: InviteMemberInput, tokenHash: string, actorUserId: string): Promise<WorkspaceInvitationEntity> {
  const parsed = inviteMemberInputSchema.parse(input);
  if (!/^[0-9a-f]{64}$/i.test(tokenHash)) throw new InvitationError('El hash del token de invitación debe ser SHA-256 hexadecimal de 64 caracteres');
  const ws = await repo.findWorkspaceById(parsed.workspaceId), actor = await repo.findMember(parsed.workspaceId, actorUserId);
  if (!ws || !actor) throw new UnauthorizedWorkspaceError(parsed.workspaceId);
  const nowDate = clock.now(), nowIso = nowDate.toISOString(), email = normalizeInvitationEmail(parsed.email);
  const active = (await repo.listInvitations(parsed.workspaceId)).filter(i => getInvitationStatus(i, nowIso) === 'pending');
  const check = canManageInvitation({ workspaceKind: ws.kind, actorRole: actor.role, invitedRole: parsed.role, pendingCount: active.length });
  if (!check.allowed) throw new ForbiddenWorkspaceActionError(check.reason ?? 'No autorizado para invitar');
  if (active.some(i => emailsMatchNormalized(i.email, email))) throw new InvitationError('Ya existe una invitación pendiente activa para este correo');
  const inv: WorkspaceInvitationEntity = { id: idGen.generate(), workspaceId: ws.id, email, role: parsed.role, tokenHash: tokenHash.toLowerCase(), invitedBy: actorUserId, expiresAt: new Date(nowDate.getTime() + 7 * 86400_000).toISOString(), acceptedAt: null, acceptedBy: null, revokedAt: null, createdAt: nowIso };
  await repo.saveInvitation(inv); return inv;
}

export async function acceptWorkspaceInvitation(repo: AgencyWorkspaceRepository, clock: Clock, tokenHash: string, acceptor: { userId: string; email: string; emailConfirmed: boolean }): Promise<WorkspaceMemberEntity> {
  const inv = await repo.findInvitationByTokenHash(tokenHash.toLowerCase()), nowIso = clock.now().toISOString();
  if (!inv || getInvitationStatus(inv, nowIso) !== 'pending') throw new InvitationError('Invitación inválida, caducada o ya utilizada');
  const ws = await repo.findWorkspaceById(inv.workspaceId);
  if (!ws || ws.kind !== 'agency') throw new InvitationError('El espacio de la invitación no es una agencia válida');
  if (!acceptor.emailConfirmed || !emailsMatchNormalized(acceptor.email, inv.email)) throw new InvitationError('El correo verificado de tu cuenta no coincide con el destinatario de la invitación');
  await repo.saveInvitation({ ...inv, acceptedAt: nowIso, acceptedBy: acceptor.userId });
  const existing = await repo.findMember(inv.workspaceId, acceptor.userId);
  if (existing) return existing;
  const member: WorkspaceMemberEntity = { workspaceId: inv.workspaceId, userId: acceptor.userId, role: inv.role, createdAt: nowIso };
  await repo.saveMember(member); return member;
}

export async function revokeWorkspaceInvitation(repo: AgencyWorkspaceRepository, clock: Clock, input: RevokeInvitationInput, actorUserId: string): Promise<WorkspaceInvitationEntity> {
  const parsed = revokeInvitationInputSchema.parse(input);
  const ws = await repo.findWorkspaceById(parsed.workspaceId), actor = await repo.findMember(parsed.workspaceId, actorUserId), inv = await repo.findInvitationById(parsed.invitationId);
  if (!ws || !actor) throw new UnauthorizedWorkspaceError(parsed.workspaceId);
  if (!inv || inv.workspaceId !== parsed.workspaceId) throw new InvitationError('Invitación no encontrada');
  const check = canManageInvitation({ workspaceKind: ws.kind, actorRole: actor.role, invitedRole: inv.role });
  if (!check.allowed) throw new ForbiddenWorkspaceActionError(check.reason ?? 'Sin permisos para revocar esta invitación');
  const revoked: WorkspaceInvitationEntity = { ...inv, revokedAt: clock.now().toISOString() };
  await repo.saveInvitation(revoked); return revoked;
}

export async function changeWorkspaceMemberRole(repo: AgencyWorkspaceRepository, input: ChangeMemberRoleInput, actorUserId: string): Promise<WorkspaceMemberEntity> {
  const parsed = changeMemberRoleInputSchema.parse(input);
  const ws = await repo.findWorkspaceById(parsed.workspaceId), actor = await repo.findMember(parsed.workspaceId, actorUserId), target = await repo.findMember(parsed.workspaceId, parsed.targetUserId);
  if (!ws || !actor || !target) throw new UnauthorizedWorkspaceError(parsed.workspaceId);
  const ownerCount = (await repo.listMembers(parsed.workspaceId)).filter(m => m.role === 'owner').length;
  const check = canChangeMemberRole({ workspaceKind: ws.kind, actorId: actorUserId, actorRole: actor.role, targetUserId: target.userId, targetCurrentRole: target.role, nextRole: parsed.nextRole, ownerCount });
  if (!check.allowed) throw check.reason?.includes('al menos un propietario') ? new LastOwnerProtectionError() : new ForbiddenWorkspaceActionError(check.reason ?? 'Cambio de rol no permitido');
  const updated: WorkspaceMemberEntity = { ...target, role: parsed.nextRole };
  await repo.saveMember(updated); return updated;
}

export async function removeOrLeaveWorkspaceMember(repo: AgencyWorkspaceRepository, input: RemoveMemberInput, actorUserId: string, relocation?: { noteRepo: NoteRepository; todoRepo: TodoRepository; personalWorkspaceId: string; clock: Clock }): Promise<void> {
  const parsed = removeMemberInputSchema.parse(input);
  const ws = await repo.findWorkspaceById(parsed.workspaceId), actor = await repo.findMember(parsed.workspaceId, actorUserId), target = await repo.findMember(parsed.workspaceId, parsed.targetUserId);
  if (!ws || !actor || !target) throw new UnauthorizedWorkspaceError(parsed.workspaceId);
  const ownerCount = (await repo.listMembers(parsed.workspaceId)).filter(m => m.role === 'owner').length;
  const check = canRemoveOrLeaveMember({ workspaceKind: ws.kind, actorId: actorUserId, actorRole: actor.role, targetUserId: target.userId, targetCurrentRole: target.role, ownerCount });
  if (!check.allowed) throw check.reason?.includes('al menos un propietario') ? new LastOwnerProtectionError() : new ForbiddenWorkspaceActionError(check.reason ?? 'No se puede remover al miembro');
  if (relocation) {
    const now = relocation.clock.now().toISOString(), privateNoteIds = new Set<string>();
    for (const n of await relocation.noteRepo.findByWorkspace(parsed.workspaceId, target.userId)) if (n.createdBy === target.userId && getEffectiveVisibility(n) === 'private') { privateNoteIds.add(n.id); await relocation.noteRepo.save({ ...n, workspaceId: relocation.personalWorkspaceId, updatedAt: now }); }
    for (const t of await relocation.todoRepo.findByWorkspace(parsed.workspaceId, target.userId)) if (t.createdBy === target.userId && getEffectiveVisibility(t) === 'private') { await relocation.todoRepo.save({ ...t, workspaceId: relocation.personalWorkspaceId, noteId: t.noteId && privateNoteIds.has(t.noteId) ? t.noteId : null, updatedAt: now }); }
  }
  await repo.deleteMember(parsed.workspaceId, target.userId);
}

export async function changeNoteVisibility(noteRepo: NoteRepository, todoRepo: TodoRepository, clock: Clock, noteId: string, nextVisibility: ItemVisibility, ctx: AppContext, allWorkspaceTodos?: Todo[]): Promise<Note> {
  const note = await noteRepo.findById(noteId), role = roleOf(ctx), now = clock.now().toISOString();
  if (!note || note.workspaceId !== ctx.workspaceId || !canReadItem(ctx.userId, role, note)) throw new NoteNotFoundError(noteId);
  const updated = changeItemVisibility(note, nextVisibility, ctx.userId, role, now);
  await noteRepo.save(updated);
  if (getEffectiveVisibility(note) === 'workspace' && nextVisibility === 'private') {
    const candidates = allWorkspaceTodos ?? await todoRepo.findByWorkspace(ctx.workspaceId, ctx.userId, { noteId: note.id, limit: MAX_TODOS_PAGE_LIMIT });
    for (const t of unlinkIncompatibleTodosOnNotePrivatized(updated, candidates, now)) if (t.noteId === null && candidates.find(orig => orig.id === t.id)?.noteId === note.id) await todoRepo.save(t);
  }
  return updated;
}

export async function changeTodoVisibility(
  todoRepo: TodoRepository,
  noteRepo: NoteRepository,
  clock: Clock,
  todoId: string,
  nextVisibility: ItemVisibility,
  ctx: AppContext,
  contentLinks?: TodoContentLinkOptions,
): Promise<Todo> {
  const todo = await todoRepo.findById(todoId), role = roleOf(ctx), now = clock.now().toISOString();
  if (!todo || todo.workspaceId !== ctx.workspaceId || !canReadItem(ctx.userId, role, todo)) throw new TodoNotFoundError(todoId);
  if (todo.noteId) {
    const note = await noteRepo.findById(todo.noteId);
    if (!note || !canLinkTodoToNote(ctx.userId, nextVisibility, note, ctx.workspaceId)) throw new ForbiddenWorkspaceActionError('Un pendiente compartido no puede permanecer vinculado a una nota privada');
  }
  if (todo.brandId || todo.pieceId) {
    await validateTodoContentLinks(
      { brandId: todo.brandId, pieceId: todo.pieceId, brandChanged: false, pieceChanged: false, todoVisibility: nextVisibility, ctx, role },
      contentLinks,
    );
  }
  const updated = changeItemVisibility(todo, nextVisibility, ctx.userId, role, now);
  await todoRepo.save(updated); return updated;
}

// Preferencias visuales por persona (#83). La tabla solo deja leer y escribir las propias (TenantDb); aquí se validan y se completan.
export interface UserPreferencesRepository {
  get(userId: string): Promise<UserPreferences | null>;
  upsert(userId: string, preferences: UserPreferences): Promise<UserPreferences>;
  /** Actualización atómica dedicada que no pisa preferencias visuales concurrentes (Issue #387). */
  markOnboardingCompleted?(userId: string, completedAt: string): Promise<UserPreferences>;
}

export async function getUserPreferences(repo: UserPreferencesRepository, ctx: Pick<AppContext, 'userId'>): Promise<UserPreferences> {
  const stored = await repo.get(ctx.userId);
  const parsed = stored ? userPreferencesSchema.safeParse(stored) : null;
  if (!parsed?.success) {
    return { ...DEFAULT_USER_PREFERENCES, visiblePanels: [...DEFAULT_USER_PREFERENCES.visiblePanels] };
  }
  return { ...parsed.data, onboardingCompletedAt: parsed.data.onboardingCompletedAt ?? null };
}

export async function saveUserPreferences(repo: UserPreferencesRepository, patch: UpdateUserPreferencesInput, ctx: Pick<AppContext, 'userId'>): Promise<UserPreferences> {
  const changes = updateUserPreferencesSchema.parse(patch);
  const current = await getUserPreferences(repo, ctx);
  return repo.upsert(ctx.userId, userPreferencesSchema.parse({ ...current, ...changes }));
}

/** Marca el onboarding de 60 s como completado/descartado usando el reloj del servidor (atómico, idempotente y monotónico, Issue #387). */
export async function completeUserOnboarding(repo: UserPreferencesRepository, clock: Clock, ctx: Pick<AppContext, 'userId'>): Promise<UserPreferences> {
  const nowIso = clock.now().toISOString();
  if (repo.markOnboardingCompleted) {
    const saved = await repo.markOnboardingCompleted(ctx.userId, nowIso);
    const parsed = userPreferencesSchema.safeParse(saved);
    return parsed.success
      ? { ...parsed.data, onboardingCompletedAt: parsed.data.onboardingCompletedAt ?? nowIso }
      : { ...DEFAULT_USER_PREFERENCES, visiblePanels: [...DEFAULT_USER_PREFERENCES.visiblePanels], onboardingCompletedAt: nowIso };
  }
  const current = await getUserPreferences(repo, ctx);
  if (current.onboardingCompletedAt) return current;
  return repo.upsert(ctx.userId, userPreferencesSchema.parse({ ...current, onboardingCompletedAt: nowIso }));
}


export * from "./approval";
export * from "./brand-media";
export * from "./chat";
export * from "./content";
export * from "./email";
export * from "./storage";
