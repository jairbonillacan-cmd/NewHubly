import { describe, it, expect } from 'vitest';
import {
  MAX_NOTES_PAGE_LIMIT, MAX_TODOS_PAGE_LIMIT, NOTE_CONTENT_MAX, booleanFlagSchema, createNoteSchema, noteFilterSchema,
  safeIdentifierSchema, todoPaginationSchema, todoViewSchema, updateNoteSchema, createTodoSchema, updateTodoSchema, exportDataSchema,
  workspaceRoleSchema, invitationRoleSchema, workspaceKindSchema, itemVisibilitySchema,
  createAgencyInputSchema, inviteMemberInputSchema, acceptInvitationInputSchema,
  changeMemberRoleInputSchema, removeMemberInputSchema, changeItemVisibilityInputSchema,
  noteSchema, todoSchema,
} from './index.js';

describe('Contracts: Zod schemas', () => {
  it('valida notas admitiendo título vacío por defecto y rechazando longitud excesiva', () => {
    expect(createNoteSchema.safeParse({}).data?.title).toBe('');
    expect(createNoteSchema.safeParse({ title: 'a'.repeat(201) }).error?.issues[0]?.message).toContain('200');
    expect(createNoteSchema.safeParse({ content: 'x'.repeat(NOTE_CONTENT_MAX + 1) }).error?.issues[0]?.message).toContain('100 000');
    expect(updateNoteSchema.safeParse({ id: '1', content: 'x'.repeat(NOTE_CONTENT_MAX + 1) }).success).toBe(false);
    expect(updateNoteSchema.safeParse({ id: '1', expectedVersion: 0 }).error?.issues[0]?.message).toContain('positivo');
    expect(safeIdentifierSchema.safeParse('ws-user-b').success).toBe(true);
    expect(safeIdentifierSchema.safeParse('ws-1\nINJECTED').success).toBe(false);
    expect(safeIdentifierSchema.safeParse('').success).toBe(false);
    expect(todoViewSchema.safeParse('today').success).toBe(true);
    expect(todoViewSchema.safeParse('invalid').success).toBe(false);
    expect(booleanFlagSchema.safeParse(true).success).toBe(true);
    expect(booleanFlagSchema.safeParse('true').success).toBe(false);
    expect(noteFilterSchema.safeParse({ query: 'hola', isPinned: true, limit: 50, offset: 0 }).success).toBe(true);
    expect(noteFilterSchema.safeParse({ limit: 0 }).success).toBe(false);
    expect(noteFilterSchema.safeParse({ limit: MAX_NOTES_PAGE_LIMIT + 1 }).success).toBe(false);
    expect(noteFilterSchema.safeParse({ offset: -1 }).success).toBe(false);
    expect(noteFilterSchema.safeParse({ limit: 10.5 }).success).toBe(false);
    expect(todoPaginationSchema.safeParse({ limit: MAX_TODOS_PAGE_LIMIT, offset: 10 }).success).toBe(true);
    expect(todoPaginationSchema.safeParse({ limit: MAX_TODOS_PAGE_LIMIT + 1 }).success).toBe(false);
    expect(noteFilterSchema.safeParse({ query: 'x'.repeat(201) }).success).toBe(false);
    expect(updateNoteSchema.safeParse({ id: 'nota-1\nINJECTED', expectedVersion: 1 }).success).toBe(false);
    expect(updateTodoSchema.safeParse({ id: 'todo-1\nINJECTED' }).success).toBe(false);
    expect(createTodoSchema.safeParse({ title: 'A', noteId: 'nota-1\nINJECTED' }).success).toBe(false);
    expect(changeItemVisibilityInputSchema.safeParse({ workspaceId: 'w-1', itemId: 'n-1\nX', itemType: 'note', visibility: 'private' }).success).toBe(false);
    expect(changeMemberRoleInputSchema.safeParse({ workspaceId: 'w-1', targetUserId: 'u-1\nX', nextRole: 'editor' }).success).toBe(false);
    expect(removeMemberInputSchema.safeParse({ workspaceId: 'w-1', targetUserId: 'u-1\nX' }).success).toBe(false);
  });

  it('valida pendientes y exportDataSchema con valores por defecto y rechazos', () => {
    expect(createTodoSchema.safeParse({ title: '' }).error?.issues[0]?.message).toBe('El título es obligatorio');
    expect(createTodoSchema.safeParse({ title: 'A', priority: 'x' as unknown as 'low' }).error?.issues[0]?.message).toBe('Prioridad inválida');
    expect(createTodoSchema.safeParse({ title: 'A', dueDate: '03-11' }).error?.issues[0]?.message).toContain('YYYY-MM-DD');
    expect(createTodoSchema.safeParse({ title: 'A', noteId: '' }).error?.issues[0]?.message).toContain('ID de nota');
    const valid = createTodoSchema.safeParse({ title: 'Ok', detail: null });
    expect(valid.success && valid.data.priority === 'medium' && valid.data.detail === '').toBe(true);
    expect(updateTodoSchema.safeParse({ id: 't-1', isDone: true }).success).toBe(true);
    expect(exportDataSchema.safeParse({ version: 1, exportedAt: '2026-11-03', workspaceId: 'w-1', notes: [], todos: [] }).success).toBe(true);
  });

  it('rechaza fechas imposibles de calendario en dueDate y acepta bisiestos válidos', () => {
    expect(createTodoSchema.safeParse({ title: 'A', dueDate: '2026-02-31' }).success).toBe(false);
    expect(createTodoSchema.safeParse({ title: 'A', dueDate: '2026-02-31' }).error?.issues[0]?.message).toContain('calendario');
    expect(createTodoSchema.safeParse({ title: 'A', dueDate: '2025-02-29' }).success).toBe(false);
    expect(createTodoSchema.safeParse({ title: 'A', dueDate: '2026-04-31' }).success).toBe(false);
    expect(updateTodoSchema.safeParse({ id: 't-1', dueDate: '2026-02-31' }).success).toBe(false);
    expect(createTodoSchema.safeParse({ title: 'A', dueDate: '2024-02-29' }).success).toBe(true);
  });

  it('valida contratos de Fase 1B (roles, agencias, invitaciones y visibilidad por defecto private)', () => {
    expect(workspaceRoleSchema.safeParse('owner').success).toBe(true);
    expect(invitationRoleSchema.safeParse('owner').success).toBe(false);
    expect(workspaceKindSchema.safeParse('agency').success).toBe(true);
    expect(itemVisibilitySchema.safeParse('workspace').success).toBe(true);
    expect(createAgencyInputSchema.safeParse({ name: 'Agencia Norte', slug: 'agencia-norte' }).success).toBe(true);
    expect(createAgencyInputSchema.safeParse({ name: 'A', slug: 'Slug Invalido!' }).success).toBe(false);
    const inv = inviteMemberInputSchema.safeParse({ workspaceId: 'w-1', email: '  Ana@Agencia.es ', role: 'editor' });
    expect(inv.success && inv.data.email === 'ana@agencia.es').toBe(true);
    expect(acceptInvitationInputSchema.safeParse({ rawToken: 'corto' }).success).toBe(false);
    expect(changeMemberRoleInputSchema.safeParse({ workspaceId: 'w-1', targetUserId: 'u-2', nextRole: 'admin' }).success).toBe(true);
    expect(removeMemberInputSchema.safeParse({ workspaceId: 'w-1', targetUserId: 'u-2' }).success).toBe(true);
    expect(changeItemVisibilityInputSchema.safeParse({ workspaceId: 'w-1', itemId: 'n-1', itemType: 'note', visibility: 'workspace' }).success).toBe(true);
    expect(noteSchema.parse({ id: 'n', workspaceId: 'w', createdBy: 'u', title: 'T', content: '', isPinned: false, isArchived: false, version: 1, createdAt: '2026-11-04', updatedAt: '2026-11-04' }).visibility).toBe('private');
    expect(todoSchema.parse({ id: 't', workspaceId: 'w', createdBy: 'u', title: 'T', detail: '', priority: 'low', isDone: false, createdAt: '2026-11-04', updatedAt: '2026-11-04' }).visibility).toBe('private');
  });
});

describe('Preferencias por persona (#83)', () => {
  it('acepta las preferencias por defecto y valida rangos, valores y paneles repetidos', async () => {
    const { DEFAULT_USER_PREFERENCES, userPreferencesSchema, updateUserPreferencesSchema } = await import('./index');
    expect(userPreferencesSchema.parse(DEFAULT_USER_PREFERENCES)).toEqual(DEFAULT_USER_PREFERENCES);
    expect(DEFAULT_USER_PREFERENCES.theme).toBe('light');
    expect(updateUserPreferencesSchema.safeParse({ panelOpacity: 59 }).success).toBe(false);
    expect(updateUserPreferencesSchema.safeParse({ panelOpacity: 99 }).success).toBe(false);
    expect(updateUserPreferencesSchema.safeParse({ panelOpacity: 70.5 }).success).toBe(false);
    expect(updateUserPreferencesSchema.safeParse({ wallpaper: 'mi-foto' }).success).toBe(false);
    expect(updateUserPreferencesSchema.safeParse({ layoutMode: 'libre' }).success).toBe(false);
    expect(updateUserPreferencesSchema.safeParse({ visiblePanels: ['today', 'today'] }).success).toBe(false);
    expect(updateUserPreferencesSchema.safeParse({}).success).toBe(false);
    expect(updateUserPreferencesSchema.parse({ wallpaper: 'tinta', visiblePanels: [] })).toEqual({ wallpaper: 'tinta', visiblePanels: [] });
  });
});

