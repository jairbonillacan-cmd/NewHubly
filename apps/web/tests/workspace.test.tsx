import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as ui from "@hubly/ui";

vi.mock("server-only", () => ({}));
import { createTodoAction, exportWorkspaceAction, loadWorkspaceDashboardAction, saveNoteAction } from "../src/actions";
import { signOutAction } from "../src/actions/auth";
import { loadContentSnapshotAction } from "../src/actions/content";
import { HoyPage } from "../src/app/(workspace)/hub/page";
import {
  TZ_REFRESH_STORAGE_KEY, type ActionErrorState, WorkspaceScreen, classifyTodoItemForView,
  executeProtectedAction, itemPermissions, settleOverdueBatch, shouldTriggerQuickCaptureShortcut, syncTimeZoneAndMaybeRefresh, toPalettePieces,
} from "../src/components/WorkspaceScreen";
import { createSystemClock, isValidIanaTimeZone, resolveActiveWorkspaceCookie, setActiveWorkspaceCookieForTests, setBetterAuthForTests, setClockNowForTests, setD1DatabaseForTests, setSessionResolverForTests, setStoragePortForTests, setTimeZoneResolverForTests } from "../src/server/composition";
import { createTestD1Database, seedTestUser, type TestD1Handle } from "./helpers/test-d1";

describe("Pantalla Hoy conectada a Server Actions, zona horaria local, errores recuperables y HeroUI (#27 y #46)", () => {
  let d1: TestD1Handle | null = null;

  afterEach(() => {
    setBetterAuthForTests(null); setSessionResolverForTests(null); setD1DatabaseForTests(null); setStoragePortForTests(null);
    setTimeZoneResolverForTests(null); setClockNowForTests(null);
    d1?.close();
    d1 = null;
  });

  const setupD1 = (instant: Date) => {
    d1 = createTestD1Database();
    const iso = instant.toISOString();
    seedTestUser(d1, { id: "u-1", email: "ana@agencia.es" });
    d1.sqlite.prepare("INSERT INTO workspaces (id, name, slug, kind, created_at, updated_at) VALUES ('w-1', 'Mi Espacio', 'w-1', 'personal', ?, ?)").run(iso, iso);
    d1.sqlite.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES ('w-1', 'u-1', 'owner', ?)").run(iso);
    d1.sqlite.prepare(
      "INSERT INTO notes (id, workspace_id, created_by, visibility, title, content, is_pinned, is_archived, version, created_at, updated_at) VALUES ('n-1', 'w-1', 'u-1', 'private', 'Estrategia Q4', 'Objetivos', 1, 0, 2, ?, ?)",
    ).run(iso, iso);
    d1.sqlite.prepare(
      "INSERT INTO todos (id, workspace_id, created_by, note_id, visibility, title, detail, due_date, priority, is_done, done_at, created_at, updated_at) VALUES ('t-1', 'w-1', 'u-1', 'n-1', 'private', 'Revisar presupuesto', 'Hoy local', '2026-11-03', 'high', 0, NULL, ?, ?)",
    ).run(iso, iso);

    const tableCounts = new Map<string, number>();
    const origPrepare = d1.binding.prepare.bind(d1.binding);
    const wrappedBinding = {
      ...d1.binding,
      prepare(query: string) {
        if (/from\s+["'`]?todos["'`]?/i.test(query)) {
          tableCounts.set("todos", (tableCounts.get("todos") ?? 0) + 1);
        }
        return origPrepare(query);
      },
    };
    const getSessionSpy = vi.fn().mockResolvedValue({ claims: { sub: "u-1", role: "authenticated" as const }, email: "ana@agencia.es", displayName: null });
    setD1DatabaseForTests(wrappedBinding as typeof d1.binding);
    setSessionResolverForTests(getSessionSpy);
    return { getUserSpy: getSessionSpy, tableCounts };
  };

  it("renderiza los 4 estados obligatorios de pantalla terminada (carga, sin sesión, error y listo/vacío), conteos HeroUI y botón Cerrar sesión", async () => {
    expect(renderToStaticMarkup(<WorkspaceScreen initialStatus="loading" />)).toContain("Cargando tu espacio de trabajo…");
    expect(renderToStaticMarkup(<WorkspaceScreen initialStatus="unauthenticated" />)).toContain("Volver a iniciar sesión");
    const errorHtml = renderToStaticMarkup(<WorkspaceScreen initialStatus="error" errorMessage="Fallo de red" />);
    expect(errorHtml).toContain("Reintentar");
    expect(errorHtml).toContain("/marca/hubi-volumen-reparar-claro-256.webp");
    expect(errorHtml).toContain("/marca/hubi-volumen-reparar-oscuro-256.webp");
    const emptyHtml = renderToStaticMarkup(<WorkspaceScreen initialStatus="ready" todayDate="2026-11-04" />);
    // Espacio con paneles de cristal (#75): exportar y cerrar sesión viven en el menú de cuenta, que se abre al pulsarlo.
    expect(emptyHtml).toContain("No tienes pendientes para hoy.");
    expect(emptyHtml).toContain('aria-label="Menú de tu cuenta"');
    expect(emptyHtml).toContain("Buscar o ejecutar");
    expect(emptyHtml).toContain("Capturar pendiente");
    expect(emptyHtml).toContain("Nueva nota");
    expect(emptyHtml).toContain("0 vencidos");
    expect(emptyHtml).toContain("0 para hoy");
    // El guardado y el modo de paneles salieron del dock a la barra del lienzo (issue 147).
    expect(emptyHtml).toContain('aria-label="Lienzo y vista"');

    const signOutSpy = vi.fn().mockResolvedValue({ headers: new Headers(), response: { success: true } });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    setBetterAuthForTests({ api: { signOut: signOutSpy } } as any);
    setActiveWorkspaceCookieForTests("ws-anterior");
    expect(await signOutAction()).toEqual({ ok: true });
    expect(signOutSpy).toHaveBeenCalledTimes(1);
    expect(await resolveActiveWorkspaceCookie()).toBeNull();
  });

  it("calcula Hoy en America/Mexico_City a las 19:00 local (2026-11-04T01:00:00Z = 2026-11-03 local) y limita recarga por zona horaria a un intento por sesión", async () => {
    expect(isValidIanaTimeZone("America/Mexico_City")).toBe(true);
    expect(isValidIanaTimeZone("Zona/Invalida")).toBe(false);
    const instant = new Date("2026-11-04T01:00:00.000Z");
    setClockNowForTests(() => instant);
    setTimeZoneResolverForTests(() => "America/Mexico_City");
    expect(createSystemClock("America/Mexico_City").todayIsoDate()).toBe("2026-11-03");
    const { getUserSpy, tableCounts } = setupD1(instant);

    const dashboard = await loadWorkspaceDashboardAction("w-1");
    expect(getUserSpy).toHaveBeenCalledTimes(1);
    // Una sola lectura de todos en lugar de 4 consultas redundantes por vista (issue 291).
    expect(tableCounts.get("todos")).toBe(1);
    expect(dashboard.todayDate).toBe("2026-11-03");
    expect(dashboard.timezone).toBe("America/Mexico_City");

    const html = renderToStaticMarkup(await HoyPage());
    // El pendiente con fecha del día local (3 nov) cae en «Hoy» y no en «Vencidos».
    expect(html).toContain("3 de noviembre");
    expect(html).toContain("Hoy · 1");
    expect(html).not.toContain("Vencidos ·");
    expect(html).toContain("1 para hoy");
    expect(html).toContain("Nota de origen: Estrategia Q4");
    expect(html).toContain("Revisar presupuesto · Pendiente");

    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
    const onRefresh = vi.fn();
    expect(syncTimeZoneAndMaybeRefresh("Europe/Madrid", "America/Mexico_City", storage, onRefresh)).toBe(true);
    expect(store.get(TZ_REFRESH_STORAGE_KEY)).toBe("Europe/Madrid");
    expect(syncTimeZoneAndMaybeRefresh("Europe/Madrid", "America/Mexico_City", storage, onRefresh)).toBe(false);
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("muestra aviso con botón Reintentar (sin onClick duplicado), re-ejecuta la acción una sola vez al pulsarlo y redirige a /login ante Sesión caducada", async () => {
    let currentError: ActionErrorState | null = null;
    const onExpired = vi.fn();
    const flakyAction = vi.fn().mockRejectedValueOnce(new Error("Fallo temporal al marcar pendiente")).mockResolvedValueOnce(undefined);
    await executeProtectedAction("No se pudo actualizar.", flakyAction, onExpired, (st) => { currentError = st; });
    expect(onExpired).not.toHaveBeenCalled();
    expect(flakyAction).toHaveBeenCalledTimes(1);
    const alertHtml = renderToStaticMarkup(<WorkspaceScreen todayDate="2026-11-03" initialActionError={currentError} />);
    expect(alertHtml).toContain("Fallo temporal al marcar pendiente");
    expect(alertHtml).toContain("Reintentar");
    await currentError!.retry();
    expect(flakyAction).toHaveBeenCalledTimes(2);
    expect(currentError).toBeNull();
    await executeProtectedAction("Error", async () => { throw new Error("Sesión caducada"); }, onExpired, (st) => { currentError = st; });
    expect(onExpired).toHaveBeenCalledTimes(1);
    expect(currentError).toBeNull();
    // En producción Next oculta el mensaje y añade «digest»: se muestra el mensaje propio de la acción, en español (#92).
    const sanitized = Object.assign(new Error("An error occurred in the Server Components render."), { digest: "1234567" });
    await executeProtectedAction("No se pudo guardar la nota.", async () => { throw sanitized; }, onExpired, (st) => { currentError = st; });
    expect(currentError!.message).toBe("No se pudo guardar la nota.");
    // La redirección de una Server Action es la sesión caducada, no un error que mostrar (revisión de #94).
    const redirectToLogin = Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/login;307;" });
    await executeProtectedAction("No se pudo guardar la nota.", async () => { throw redirectToLogin; }, onExpired, (st) => { currentError = st; });
    expect(onExpired).toHaveBeenCalledTimes(2);
    expect(currentError).toBeNull();
    // Cualquier NEXT_REDIRECT se trata igual, también si la ruta no es /login.
    const redirectElsewhere = Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;push;/hub;307;" });
    await executeProtectedAction("No se pudo guardar la nota.", async () => { throw redirectElsewhere; }, onExpired, (st) => { currentError = st; });
    expect(onExpired).toHaveBeenCalledTimes(3);
    expect(currentError).toBeNull();
  });

  it("evalúa atajos globales 'c' y '/', clasifica vistas y valida Server Actions con fecha de exportación local", async () => {
    expect(shouldTriggerQuickCaptureShortcut("c", "DIV", false)).toBe(true);
    expect(shouldTriggerQuickCaptureShortcut("/", "BODY", false)).toBe(true);
    expect(shouldTriggerQuickCaptureShortcut("c", "INPUT", false)).toBe(false);
    const base = { id: "1", workspaceId: "w", createdBy: "u", noteId: null, title: "T", detail: "", priority: "medium" as const, isDone: false, doneAt: null, createdAt: "", updatedAt: "" };
    expect(classifyTodoItemForView({ ...base, dueDate: "2026-11-02" }, "2026-11-03")).toBe("today");
    expect(classifyTodoItemForView({ ...base, dueDate: "2026-11-05" }, "2026-11-03")).toBe("upcoming");
    expect(classifyTodoItemForView({ ...base, dueDate: null }, "2026-11-03")).toBe("no_date");
    expect(classifyTodoItemForView({ ...base, isDone: true }, "2026-11-03")).toBe("done");

    const instant = new Date("2026-11-04T01:00:00.000Z");
    setClockNowForTests(() => instant);
    setTimeZoneResolverForTests(() => "America/Mexico_City");
    setupD1(instant);

    await expect(saveNoteAction({ id: "n-1", content: "Sin versión" }, "w-1")).rejects.toThrow();
    await expect(createTodoAction({ title: "   " }, "w-1")).rejects.toThrow("El título es obligatorio");
    const exp = await exportWorkspaceAction("w-1");
    expect(exp.jsonFilename).toBe("hubly-export-2026-11-03.json");
    expect(exp.mdFilename).toBe("hubly-export-2026-11-03.md");
    expect(exp.markdownContent).toContain("## Estrategia Q4 [Fijada]");
  });
});

describe("Agencias en Hoy: permisos de interfaz por elemento (#64, #78)", () => {
  const agency = { id: "ag-1", name: "Agencia Pulso", slug: "pulso", kind: "agency" as const, role: "viewer" as const };
  it("solo el autor con rol distinto de lectura cambia la visibilidad; el lector no edita lo ajeno", () => {
    expect(itemPermissions(undefined, "u1", "u1")).toEqual({});
    expect(itemPermissions({ ...agency, kind: "personal" }, "u1", "u1")).toEqual({});
    expect(itemPermissions({ ...agency, role: "editor" }, "u1", "u1")).toEqual({ canChangeVisibility: true, readOnly: false });
    expect(itemPermissions({ ...agency, role: "editor" }, "u1", "u2")).toEqual({ canChangeVisibility: false, readOnly: false });
    expect(itemPermissions(agency, "u1", "u1")).toEqual({ canChangeVisibility: false, readOnly: false });
    expect(itemPermissions(agency, "u1", "u2")).toEqual({ canChangeVisibility: false, readOnly: true });
    // Sin usuario conocido, falla cerrado (observación 5 de la revisión de #86).
    expect(itemPermissions({ ...agency, role: "owner" }, "", "u2")).toEqual({ canChangeVisibility: false, readOnly: false });
  });

  it("pinta la agencia activa y la lista de espacios que llega del servidor", () => {
    using espacio = vi.spyOn(ui, "EspacioHoy");
    const personal = { id: "p-1", name: "Mi Espacio", slug: "mi-espacio", kind: "personal" as const, role: "owner" as const };
    const html = renderToStaticMarkup(
      <WorkspaceScreen todayDate="2026-11-05" currentUserId="u1" initialActiveWorkspace={agency}
        initialWorkspaces={[personal, agency]} />,
    );
    expect(html).toContain("Cambiar de espacio (actual: Agencia Pulso)");
    expect(espacio.mock.calls[0]?.[0]).toMatchObject({
      activeWorkspace: { id: agency.id, name: agency.name },
      workspaces: [{ id: personal.id, kind: "personal" }, { id: agency.id, kind: "agency" }],
    });
  });

  it("reprograma vencidos en paralelo preservando en remaining solo los fallidos para reintentar (issue 292)", async () => {
    const remaining = new Set(["t-1", "t-2", "t-3"]);
    let failSecond = true;
    const called: string[] = [];
    const updateOne = async (id: string) => {
      called.push(id);
      if (id === "t-2" && failSecond) throw new Error("Error temporal");
      return { dueDate: "2026-11-05" };
    };

    const first = await settleOverdueBatch(remaining, updateOne);
    expect(first.updates.get("t-1")).toBe("2026-11-05");
    expect(first.updates.get("t-3")).toBe("2026-11-05");
    expect(first.updates.has("t-2")).toBe(false);
    expect(first.firstError).toBeInstanceOf(Error);
    expect([...remaining]).toEqual(["t-2"]);

    failSecond = false;
    called.length = 0;
    const retry = await settleOverdueBatch(remaining, updateOne);
    expect(called).toEqual(["t-2"]);
    expect(retry.firstError).toBeNull();
    expect(retry.updates.get("t-2")).toBe("2026-11-05");
    expect([...remaining]).toEqual([]);
  });

  it("la carga de /hub no tiene N+1: el número de sentencias D1 no crece con marcas, piezas, notas, pendientes, miembros ni conversaciones (PRD 2.3)", async () => {
    const agencyId = "33333333-3333-4333-8333-333333333333";
    const instant = new Date("2026-11-04T18:00:00.000Z");
    const iso = instant.toISOString();
    setClockNowForTests(() => instant);
    setTimeZoneResolverForTests(() => "America/Mexico_City");
    vi.stubEnv("HUBLY_CHAT_PILOT_WORKSPACE_IDS", agencyId);
    vi.stubEnv("HUBLY_CONTENT_PILOT_WORKSPACE_IDS", agencyId);

    const localD1 = createTestD1Database();
    seedTestUser(localD1, { id: "u-1", email: "ana@agencia.es" });
    localD1.sqlite.prepare("INSERT INTO workspaces (id, name, slug, kind, created_at, updated_at) VALUES (?, 'Agencia Escala', 'escala', 'agency', ?, ?)").run(agencyId, iso, iso);
    localD1.sqlite.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, 'u-1', 'owner', ?)").run(agencyId, iso);

    let n = 0;
    /** Añade `k` elementos de cada tipo que pinta /hub (todo visible para u-1 y dentro de la semana actual). */
    const grow = (k: number) => {
      for (let i = 0; i < k; i += 1) {
        n += 1;
        const peer = `peer-${n}`;
        seedTestUser(localD1, { id: peer, email: `peer${n}@agencia.es` });
        localD1.sqlite.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'editor', ?)").run(agencyId, peer, iso);
        localD1.sqlite.prepare("INSERT INTO brands (id, workspace_id, created_by, visibility, name, created_at, updated_at) VALUES (?, ?, 'u-1', 'workspace', ?, ?, ?)").run(`b-${n}`, agencyId, `Marca ${n}`, iso, iso);
        for (const [suffix, status, date, assignee] of [["hoy", "borrador", "2026-11-04", "u-1"], ["rev", "revision", "2026-11-05", null], ["venc", "idea", "2026-11-02", "u-1"]] as const) {
          localD1.sqlite.prepare(
            "INSERT INTO content_pieces (id, workspace_id, brand_id, created_by, visibility, title, channel, planned_date, assignee_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'workspace', 'Pieza', 'instagram', ?, ?, ?, ?, ?)",
          ).run(`p-${suffix}-${n}`, agencyId, `b-${n}`, peer, date, assignee, status, iso, iso);
        }
        localD1.sqlite.prepare(
          "INSERT INTO notes (id, workspace_id, created_by, visibility, title, content, is_pinned, is_archived, version, created_at, updated_at) VALUES (?, ?, 'u-1', 'workspace', 'Nota', '', 0, 0, 1, ?, ?)",
        ).run(`n-${n}`, agencyId, iso, iso);
        localD1.sqlite.prepare(
          "INSERT INTO todos (id, workspace_id, created_by, visibility, title, detail, due_date, priority, is_done, brand_id, created_at, updated_at) VALUES (?, ?, 'u-1', 'workspace', 'Pendiente', '', '2026-11-04', 'medium', 0, ?, ?, ?)",
        ).run(`t-${n}`, agencyId, `b-${n}`, iso, iso);
        localD1.sqlite.prepare("INSERT INTO chat_conversations (workspace_id, id, kind, slug, created_at, last_message_number, last_change_number) VALUES (?, ?, 'channel', ?, ?, 0, 0)").run(agencyId, `c-${n}`, `canal-${n}`, iso);
      }
    };

    let statements = 0;
    const origPrepare = localD1.binding.prepare.bind(localD1.binding);
    setD1DatabaseForTests({ ...localD1.binding, prepare(query: string) { statements += 1; return origPrepare(query); } } as typeof localD1.binding);
    setSessionResolverForTests(() => ({ claims: { sub: "u-1", role: "authenticated" }, email: "ana@agencia.es", displayName: null }));

    const countLoad = async () => {
      statements = 0;
      const dash = await loadWorkspaceDashboardAction(agencyId);
      return { statements, dash };
    };

    try {
      grow(1);
      const small = await countLoad();
      grow(24);
      const large = await countLoad();

      // Comprobación de que la carga grande sí pinta más datos (si no, la igualdad no probaría nada).
      expect(large.dash.notes.length).toBeGreaterThan(small.dash.notes.length);
      expect(large.dash.todos.length).toBeGreaterThan(small.dash.todos.length);
      expect(large.dash.members.length).toBeGreaterThan(small.dash.members.length);
      expect(large.dash.content).toMatchObject({ enabled: true });
      const sum = (d: typeof small.dash) => d.content?.enabled ? d.content : null;
      expect(sum(large.dash)?.brands?.length).toBeGreaterThan(sum(small.dash)?.brands?.length ?? 0);
      expect(sum(large.dash)?.weekCount).toBeGreaterThan(sum(small.dash)?.weekCount ?? 0);
      expect(small.statements).toBeGreaterThan(0);
      expect(large.statements).toBe(small.statements);
    } finally {
      vi.unstubAllEnvs();
      localD1.close();
    }
  });

  it("consolida todos en una sola lectura preservando prioridad y carga el resumen de chat en paralelo con fallback (issue 291)", async () => {
    const agencyId = "11111111-1111-4111-8111-111111111111";
    const peerId = "22222222-2222-4222-8222-222222222222";
    const previousPilot = process.env.HUBLY_CHAT_PILOT_WORKSPACE_IDS;
    const previousContentPilot = process.env.HUBLY_CONTENT_PILOT_WORKSPACE_IDS;
    delete process.env.HUBLY_CONTENT_PILOT_WORKSPACE_IDS;
    const instant = new Date("2026-11-04T01:00:00.000Z");
    const iso = instant.toISOString();
    setClockNowForTests(() => instant);
    setTimeZoneResolverForTests(() => "America/Mexico_City");
    process.env.HUBLY_CHAT_PILOT_WORKSPACE_IDS = agencyId;

    const localD1 = createTestD1Database();
    seedTestUser(localD1, { id: "u-1", email: "ana@agencia.es" });
    seedTestUser(localD1, { id: peerId, email: "peer@agencia.es" });
    localD1.sqlite.prepare("INSERT INTO workspaces (id, name, slug, kind, created_at, updated_at) VALUES (?, 'Agencia Pulso', 'pulso', 'agency', ?, ?)").run(agencyId, iso, iso);
    localD1.sqlite.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, 'u-1', 'owner', ?)").run(agencyId, iso);
    localD1.sqlite.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'editor', ?)").run(agencyId, peerId, iso);
    for (const [id, title, dueDate, priority] of [
      ["t-low", "Baja", "2026-11-03", "low"],
      ["t-high", "Alta", "2026-11-03", "high"],
      ["t-over", "Vencido", "2026-11-01", "medium"],
    ] as const) {
      localD1.sqlite.prepare(
        "INSERT INTO todos (id, workspace_id, created_by, visibility, title, detail, due_date, priority, is_done, created_at, updated_at) VALUES (?, ?, 'u-1', 'private', ?, '', ?, ?, 0, ?, ?)",
      ).run(id, agencyId, title, dueDate, priority, iso, iso);
    }
    localD1.sqlite.prepare("INSERT INTO chat_conversations (workspace_id, id, kind, slug, created_at, last_message_number, last_change_number) VALUES (?, 'c-1', 'channel', 'general', ?, 1, 1)").run(agencyId, iso);
    localD1.sqlite.prepare("INSERT INTO chat_conversations (workspace_id, id, kind, slug, created_at, last_message_number, last_change_number) VALUES (?, 'c-2', 'channel', 'equipo', ?, 0, 0)").run(agencyId, iso);
    localD1.sqlite.prepare("INSERT INTO chat_messages (workspace_id, conversation_id, id, author_id, retry_key, message_number, change_number, body, created_at) VALUES (?, 'c-1', 'm-1', ?, 'r-1', 1, 1, 'Hola', ?)").run(agencyId, peerId, iso);

    let chatFails = false;
    let chatExecuted = 0;
    const tableCounts = new Map<string, number>();
    const origPrepare = localD1.binding.prepare.bind(localD1.binding);
    const wrappedBinding = {
      ...localD1.binding,
      prepare(query: string) {
        if (/from\s+["'`]?todos["'`]?/i.test(query)) {
          tableCounts.set("todos", (tableCounts.get("todos") ?? 0) + 1);
        }
        if (query.includes("chat_conversations")) {
          chatExecuted += 1;
          if (chatFails) throw new Error("Chat no disponible");
        }
        return origPrepare(query);
      },
    };
    setD1DatabaseForTests(wrappedBinding as typeof localD1.binding);
    setSessionResolverForTests(() => ({ claims: { sub: "u-1", role: "authenticated" }, email: "ana@agencia.es", displayName: null }));

    try {
      const dash = await loadWorkspaceDashboardAction(agencyId);
      expect(tableCounts.get("todos")).toBe(1);
      expect(dash.todos.map((t) => t.id)).toEqual(["t-over", "t-high", "t-low"]);
      expect(chatExecuted).toBe(1);
      expect(dash.chat).toEqual({ unread: 1 });

      chatFails = true;
      const dashFallback = await loadWorkspaceDashboardAction(agencyId);
      expect(dashFallback.chat).toEqual({ unread: null });
      expect(dashFallback.content).toEqual({ enabled: false, weekCount: null });

      // Con piloto del calendario activo: cuenta piezas visibles de la semana actual (lunes 2026-11-02 a domingo 2026-11-08) sin contar privadas ajenas.
      process.env.HUBLY_CONTENT_PILOT_WORKSPACE_IDS = agencyId;
      for (const [id, createdBy, visibility, plannedDate] of [
        ["cp-1", "u-1", "private", "2026-11-03"],
        ["cp-2", peerId, "workspace", "2026-11-08"],
        ["cp-ajena", peerId, "private", "2026-11-04"],
        ["cp-fuera", "u-1", "workspace", "2026-11-09"],
      ] as const) {
        localD1.sqlite.prepare(
          "INSERT INTO content_pieces (id, workspace_id, brand_id, created_by, visibility, title, brief, campaign, channel, planned_date, planned_time, assignee_id, status, published_date, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?, 'Pieza', '', '', 'instagram', ?, NULL, NULL, 'idea', NULL, NULL, ?, ?)",
        ).run(id, agencyId, createdBy, visibility, plannedDate, iso, iso);
      }
      const dashWithContent = await loadWorkspaceDashboardAction(agencyId);
      expect(dashWithContent.content).toMatchObject({
        enabled: true,
        weekCount: 2,
        brands: [],
        hubSummary: {
          dueTodayOrOverdue: [expect.objectContaining({ id: "cp-1", plannedDate: "2026-11-03" })],
          pendingReview: [],
        },
      });

      // Carga bajo demanda de Ctrl+K: devuelve solo piezas visibles (nunca privadas ajenas ni archivadas) y mapea la marca.
      localD1.sqlite.prepare(
        "INSERT INTO brands (id, workspace_id, created_by, visibility, name, color, created_at, updated_at) VALUES ('b-ctrlk', ?, 'u-1', 'workspace', 'Café Aurora', 'arena', ?, ?)",
      ).run(agencyId, iso, iso);
      localD1.sqlite.prepare(
        "INSERT INTO content_pieces (id, workspace_id, brand_id, created_by, visibility, title, brief, campaign, channel, planned_date, planned_time, assignee_id, status, published_date, archived_at, created_at, updated_at) VALUES ('cp-arch', ?, 'b-ctrlk', 'u-1', 'workspace', 'Archivada', '', '', 'instagram', '2026-11-05', NULL, NULL, 'idea', NULL, ?, ?, ?)",
      ).run(agencyId, iso, iso, iso);
      localD1.sqlite.prepare(
        "UPDATE content_pieces SET brand_id = 'b-ctrlk', campaign = 'Invierno' WHERE id = 'cp-2'",
      ).run();
      const snap = await loadContentSnapshotAction(agencyId, { limit: 200 });
      expect(snap.ok).toBe(true);
      if (snap.ok) {
        const items = toPalettePieces(snap.data.pieces, snap.data.brands);
        expect(items.map((p) => p.id)).not.toContain("cp-ajena");
        expect(items.map((p) => p.id)).not.toContain("cp-arch");
        expect(items.find((p) => p.id === "cp-2")).toMatchObject({
          marcaNombre: "Café Aurora",
          campana: "Invierno",
        });
      }
    } finally {
      if (previousContentPilot === undefined) delete process.env.HUBLY_CONTENT_PILOT_WORKSPACE_IDS;
      else process.env.HUBLY_CONTENT_PILOT_WORKSPACE_IDS = previousContentPilot;
      if (previousPilot === undefined) delete process.env.HUBLY_CHAT_PILOT_WORKSPACE_IDS;
      else process.env.HUBLY_CHAT_PILOT_WORKSPACE_IDS = previousPilot;
      setSessionResolverForTests(null);
      setD1DatabaseForTests(null);
      setStoragePortForTests(null);
      setTimeZoneResolverForTests(null);
      setClockNowForTests(null);
      localD1.close();
    }
  });
});
