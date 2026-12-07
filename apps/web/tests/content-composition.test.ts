import { ContentAccessError } from "@hubly/application";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  countWeekContentPiecesAction,
  createBrandAction,
  createContentPieceAction,
  deleteContentPieceAction,
  loadContentPieceDetailAction,
  loadContentSnapshotAction,
  rescheduleContentPieceAction,
  transitionContentPieceStatusAction,
  updateBrandAction,
  updateContentPieceAction,
} from "../src/actions/content";
import { SessionExpiredError, getVerifiedServerClaims, getVerifiedServerSession } from "../src/server/composition/auth";
import { getContentService, isContentEnabled, isContentEnabledInRuntime } from "../src/server/composition/content";
import { setCloudflareEnvForTests, setD1DatabaseForTests } from "../src/server/composition/d1-runtime";
import { createTestD1Database, seedTestUser, type TestD1Handle } from "./helpers/test-d1";

const redirectMock = vi.fn((url: string): never => {
  throw new Error(`NEXT_REDIRECT:${url}`);
});

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ redirect: (url: string) => redirectMock(url) }));
vi.mock("../src/server/composition/auth", async (original) => ({
  ...(await original<typeof import("../src/server/composition/auth")>()),
  getVerifiedServerSession: vi.fn(),
  getVerifiedServerClaims: vi.fn(),
}));

const agencyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const personalId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const disabledId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const ownerId = "cccccccc-cccc-4ccc-8ccc-ccccccccccc1";
const editorId = "cccccccc-cccc-4ccc-8ccc-ccccccccccc2";

const ownerSession = { claims: { sub: ownerId, role: "authenticated" as const }, email: "owner@agencia.es", emailVerified: true, displayName: "Owner" };
const editorSession = { claims: { sub: editorId, role: "authenticated" as const }, email: "editor@agencia.es", emailVerified: true, displayName: "Editor" };

describe("Composición y Server Actions del calendario editorial sobre D1 (ADR 0011, ADR 0015)", () => {
  let d1: TestD1Handle;

  beforeEach(() => {
    vi.clearAllMocks();
    d1 = createTestD1Database();
    setD1DatabaseForTests(d1.binding);
    setCloudflareEnvForTests(null);
    seedTestUser(d1, { id: ownerId, email: "owner@agencia.es", displayName: "Owner" });
    seedTestUser(d1, { id: editorId, email: "editor@agencia.es", displayName: "Editor" });
    const ts = new Date().toISOString();
    d1.sqlite.prepare("INSERT INTO workspaces (id, name, slug, kind, created_at, updated_at) VALUES (?, 'Agencia', 'agencia', 'agency', ?, ?)").run(agencyId, ts, ts);
    d1.sqlite.prepare("INSERT INTO workspaces (id, name, slug, kind, created_at, updated_at) VALUES (?, 'Personal', 'personal', 'personal', ?, ?)").run(personalId, ts, ts);
    d1.sqlite.prepare("INSERT INTO workspaces (id, name, slug, kind, created_at, updated_at) VALUES (?, 'Sin Piloto', 'sin-piloto', 'agency', ?, ?)").run(disabledId, ts, ts);
    d1.sqlite.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)").run(agencyId, ownerId, ts);
    d1.sqlite.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'editor', ?)").run(agencyId, editorId, ts);
    d1.sqlite.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)").run(personalId, ownerId, ts);
    d1.sqlite.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)").run(disabledId, ownerId, ts);
    vi.stubEnv("HUBLY_CONTENT_PILOT_WORKSPACE_IDS", `${agencyId.toUpperCase()}, ${personalId}`);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    setCloudflareEnvForTests(null);
    setD1DatabaseForTests(null);
    d1.close();
  });

  it("falla cerrado en isContentEnabled y lee bindings de Cloudflare Workers en tiempo de ejecución", async () => {
    expect(isContentEnabled(agencyId.toUpperCase())).toBe(true);
    expect(isContentEnabled(personalId)).toBe(true);
    expect(isContentEnabled(disabledId)).toBe(false);
    expect(isContentEnabled("")).toBe(false);
    expect(isContentEnabled(agencyId, "")).toBe(false);
    expect(isContentEnabled(agencyId, undefined)).toBe(false);

    setCloudflareEnvForTests({ HUBLY_CONTENT_PILOT_WORKSPACE_IDS: disabledId });
    expect(await isContentEnabledInRuntime(disabledId)).toBe(true);
    expect(await isContentEnabledInRuntime(agencyId)).toBe(false);
  });

  it("lanzamiento general (PRD 2.5): HUBLY_CONTENT_ROLLOUT=general abre todos los espacios y quitarlo revierte", async () => {
    vi.stubEnv("HUBLY_CONTENT_PILOT_WORKSPACE_IDS", "");
    expect(isContentEnabled(disabledId)).toBe(false);

    vi.stubEnv("HUBLY_CONTENT_ROLLOUT", " General ");
    expect(isContentEnabled(disabledId)).toBe(true);
    expect(isContentEnabled("")).toBe(false);
    // Con argumentos explícitos no se hereda el lanzamiento del entorno.
    expect(isContentEnabled(disabledId, "")).toBe(false);

    // El binding del Worker (`vars` en wrangler) también lo activa y lo revierte en caliente.
    vi.stubEnv("HUBLY_CONTENT_ROLLOUT", "");
    setCloudflareEnvForTests({ HUBLY_CONTENT_ROLLOUT: "general" });
    expect(await isContentEnabledInRuntime(disabledId)).toBe(true);
    setCloudflareEnvForTests({ HUBLY_CONTENT_ROLLOUT: "" });
    expect(await isContentEnabledInRuntime(disabledId)).toBe(false);

    // Abrir el módulo no abre espacios ajenos: la membresía real en D1 sigue mandando.
    setCloudflareEnvForTests({ HUBLY_CONTENT_ROLLOUT: "general" });
    vi.mocked(getVerifiedServerSession).mockResolvedValue(ownerSession);
    const service = await getContentService(disabledId);
    expect(service).toBeTruthy();
    vi.mocked(getVerifiedServerSession).mockResolvedValue(editorSession);
    await expect(getContentService(disabledId)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("exige sesión verificada y piloto habilitado antes de consultar D1", async () => {
    vi.mocked(getVerifiedServerSession).mockRejectedValueOnce(new SessionExpiredError());
    const prepareSpy = vi.spyOn(d1.binding, "prepare");
    await expect(getContentService(agencyId)).rejects.toBeInstanceOf(SessionExpiredError);
    expect(prepareSpy).not.toHaveBeenCalled();

    vi.mocked(getVerifiedServerSession).mockResolvedValue(ownerSession);
    await expect(getContentService(disabledId)).rejects.toMatchObject({ code: "PILOT_DISABLED" });
    expect(prepareSpy).not.toHaveBeenCalled();

    // Rechaza membresía ausente con NOT_FOUND.
    await expect(getContentService(personalId)).resolves.toBeDefined();
    vi.mocked(getVerifiedServerSession).mockResolvedValue(editorSession);
    await expect(getContentService(personalId)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("usa getVerifiedServerClaims en readOnly y getVerifiedServerSession en mutaciones", async () => {
    vi.mocked(getVerifiedServerClaims).mockResolvedValue({ claims: ownerSession.claims });
    await getContentService(agencyId, { readOnly: true });
    expect(getVerifiedServerClaims).toHaveBeenCalledTimes(1);
    expect(getVerifiedServerSession).not.toHaveBeenCalled();

    vi.mocked(getVerifiedServerSession).mockResolvedValue(ownerSession);
    await getContentService(agencyId);
    expect(getVerifiedServerSession).toHaveBeenCalledTimes(1);
  });

  it("ejecuta flujo completo de Server Actions sobre D1 respetando roles, visibilidad privada por defecto y redirección por sesión", async () => {
    vi.mocked(getVerifiedServerSession).mockResolvedValue(ownerSession);
    vi.mocked(getVerifiedServerClaims).mockResolvedValue({ claims: ownerSession.claims });

    // Owner crea y actualiza marca compartida en agencia.
    const brandRes = await createBrandAction(agencyId, { name: "Café Aurora", color: "arena" });
    expect(brandRes.ok).toBe(true);
    if (!brandRes.ok) return;

    const updatedBrand = await updateBrandAction(agencyId, { brandId: brandRes.data.id, color: "verde" });
    expect(updatedBrand).toMatchObject({ ok: true, data: { id: brandRes.data.id, color: "verde" } });

    // Editor no puede crear marcas, pero sí crear piezas (privadas por defecto).
    vi.mocked(getVerifiedServerSession).mockResolvedValue(editorSession);
    vi.mocked(getVerifiedServerClaims).mockResolvedValue({ claims: editorSession.claims });

    const forbiddenBrand = await createBrandAction(agencyId, { name: "Sin permiso" });
    expect(forbiddenBrand).toMatchObject({ ok: false, code: "FORBIDDEN" });

    const pieceRes = await createContentPieceAction(agencyId, {
      brandId: brandRes.data.id,
      title: "Carrusel editorial",
      campaign: "Q4",
      plannedDate: "2026-12-15",
      plannedTime: "10:00",
    });
    expect(pieceRes.ok).toBe(true);
    if (!pieceRes.ok) return;
    expect(pieceRes.data.visibility).toBe("private");

    // Owner no ve la pieza privada del editor en el snapshot ni en el detalle.
    vi.mocked(getVerifiedServerClaims).mockResolvedValue({ claims: ownerSession.claims });
    const ownerSnap = await loadContentSnapshotAction(agencyId);
    expect(ownerSnap.ok).toBe(true);
    if (ownerSnap.ok) expect(ownerSnap.data.pieces).toHaveLength(0);
    expect(await loadContentPieceDetailAction(agencyId, pieceRes.data.id)).toMatchObject({ ok: false, code: "NOT_FOUND" });

    // Editor comparte, reprograma, avanza estado, consulta conteo y borra su pieza.
    vi.mocked(getVerifiedServerSession).mockResolvedValue(editorSession);
    vi.mocked(getVerifiedServerClaims).mockResolvedValue({ claims: editorSession.claims });

    expect(await updateContentPieceAction(agencyId, { pieceId: pieceRes.data.id, visibility: "workspace" })).toMatchObject({
      ok: true,
      data: { visibility: "workspace" },
    });
    expect(await rescheduleContentPieceAction(agencyId, { pieceId: pieceRes.data.id, plannedDate: "2026-12-16", plannedTime: "11:00" })).toMatchObject({
      ok: true,
      data: { plannedDate: "2026-12-16", plannedTime: "11:00" },
    });
    expect(await transitionContentPieceStatusAction(agencyId, { pieceId: pieceRes.data.id, status: "borrador" })).toMatchObject({
      ok: true,
      data: { status: "borrador" },
    });
    // Transición inválida devuelve CONFLICT como dato sin lanzar.
    expect(await transitionContentPieceStatusAction(agencyId, { pieceId: pieceRes.data.id, status: "publicada" })).toMatchObject({
      ok: false,
      code: "CONFLICT",
    });

    const detail = await loadContentPieceDetailAction(agencyId, pieceRes.data.id);
    expect(detail.ok).toBe(true);
    if (detail.ok) expect(detail.data.events.map((e) => e.kind)).toEqual(["created", "rescheduled", "status"]);
    expect(await countWeekContentPiecesAction(agencyId, "2026-12-14", "2026-12-20")).toEqual({ ok: true, data: 1 });
    expect(await deleteContentPieceAction(agencyId, { pieceId: pieceRes.data.id })).toEqual({ ok: true, data: { deleted: true } });

    // Espacio sin piloto y espacio ajeno devuelven el mismo NOT_FOUND (sin oráculo).
    expect(await loadContentSnapshotAction(disabledId)).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(await loadContentSnapshotAction(personalId)).toMatchObject({ ok: false, code: "NOT_FOUND" });

    // Sesión caducada redirige a /login (issue 92).
    vi.mocked(getVerifiedServerClaims).mockRejectedValueOnce(new SessionExpiredError());
    await expect(loadContentSnapshotAction(agencyId)).rejects.toThrow("NEXT_REDIRECT:/login");
    expect(redirectMock).toHaveBeenCalledWith("/login");
  });

  it("admite espacios personales habilitados en piloto (ADR 0011)", async () => {
    vi.mocked(getVerifiedServerSession).mockResolvedValue(ownerSession);
    vi.mocked(getVerifiedServerClaims).mockResolvedValue({ claims: ownerSession.claims });

    const created = await createContentPieceAction(personalId, {
      title: "Post de mi marca personal",
      plannedDate: "2026-12-18",
    });
    expect(created).toMatchObject({ ok: true, data: { workspaceId: personalId, visibility: "private" } });
    const snap = await loadContentSnapshotAction(personalId);
    expect(snap.ok).toBe(true);
    if (snap.ok) expect(snap.data.pieces).toHaveLength(1);
    expect(ContentAccessError).toBeDefined();
  });
});
