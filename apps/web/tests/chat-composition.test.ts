import { ChatAccessError } from "@hubly/application";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionExpiredError, getVerifiedServerClaims, getVerifiedServerSession } from "../src/server/composition/auth";
import { getChatService, isChatEnabled, isChatEnabledInRuntime } from "../src/server/composition/chat";
import { setD1DatabaseForTests } from "../src/server/composition/d1-runtime";
import { setCloudflareEnvForTests } from "../src/server/composition";
import { createTestD1Database, seedTestUser, type TestD1Handle } from "./helpers/test-d1";

vi.mock("server-only", () => ({}));
vi.mock("../src/server/composition/auth", async (original) => ({
  ...await original<typeof import("../src/server/composition/auth")>(),
  getVerifiedServerSession: vi.fn(),
  getVerifiedServerClaims: vi.fn(),
}));

const agency = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const personal = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const userId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const session = { claims: { sub: userId, role: "authenticated" as const }, email: "editor@agencia.es", displayName: null };

describe("Composición autenticada del chat sobre D1 (ADR 0015)", () => {
  let d1: TestD1Handle;

  beforeEach(() => {
    vi.clearAllMocks();
    d1 = createTestD1Database();
    setD1DatabaseForTests(d1.binding);
    seedTestUser(d1, { id: userId, email: "editor@agencia.es" });
    const ts = new Date().toISOString();
    d1.sqlite.prepare("INSERT INTO workspaces (id, name, slug, kind, created_at, updated_at) VALUES (?, 'Agencia', 'agencia', 'agency', ?, ?)").run(agency, ts, ts);
    d1.sqlite.prepare("INSERT INTO workspaces (id, name, slug, kind, created_at, updated_at) VALUES (?, 'Personal', 'personal', 'personal', ?, ?)").run(personal, ts, ts);
    d1.sqlite.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'editor', ?)").run(agency, userId, ts);
    d1.sqlite.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)").run(personal, userId, ts);
    vi.stubEnv("HUBLY_CHAT_PILOT_WORKSPACE_IDS", `${agency.toUpperCase()}, ${personal}`);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    setD1DatabaseForTests(null);
    d1.close();
  });

  it("normaliza mayúsculas y espacios de la lista de pilotos y del espacio", async () => {
    expect(isChatEnabled(agency.toUpperCase())).toBe(true);
    expect(isChatEnabled("")).toBe(false);
    vi.mocked(getVerifiedServerSession).mockResolvedValue(session);
    const chat = await getChatService(agency.toUpperCase());
    await expect(chat.command({ kind: "createChannel", workspaceId: agency.toUpperCase(), slug: "produccion" }))
      .rejects.toBeInstanceOf(ChatAccessError);
  });

  it("exige sesión antes de consultar espacios en D1", async () => {
    vi.mocked(getVerifiedServerSession).mockRejectedValue(new SessionExpiredError());
    const prepareSpy = vi.spyOn(d1.binding, "prepare");
    await expect(getChatService(agency)).rejects.toBeInstanceOf(SessionExpiredError);
    expect(prepareSpy).not.toHaveBeenCalled();
  });

  it("niega agencias fuera del piloto, espacios personales y espacios ajenos", async () => {
    vi.mocked(getVerifiedServerSession).mockResolvedValue(session);
    const prepareSpy = vi.spyOn(d1.binding, "prepare");
    await expect(getChatService("dddddddd-dddd-4ddd-8ddd-dddddddddddd")).rejects.toBeInstanceOf(ChatAccessError);
    expect(prepareSpy).not.toHaveBeenCalled();
    await expect(getChatService(personal)).rejects.toBeInstanceOf(ChatAccessError);
    d1.sqlite.prepare("DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?").run(agency, userId);
    await expect(getChatService(agency)).rejects.toBeInstanceOf(ChatAccessError);
  });

  it("las lecturas validan con getVerifiedServerClaims y lo demás con getVerifiedServerSession, y ambas exigen sesión (issue 312)", async () => {
    vi.mocked(getVerifiedServerClaims).mockResolvedValue({ claims: session.claims });
    await getChatService(agency, { readOnly: true });
    expect(getVerifiedServerClaims).toHaveBeenCalledTimes(1);
    expect(getVerifiedServerSession).not.toHaveBeenCalled();

    vi.mocked(getVerifiedServerSession).mockResolvedValue(session);
    await getChatService(agency);
    expect(getVerifiedServerSession).toHaveBeenCalledTimes(1);
    expect(getVerifiedServerClaims).toHaveBeenCalledTimes(1);

    const prepareSpy = vi.spyOn(d1.binding, "prepare");
    vi.mocked(getVerifiedServerClaims).mockRejectedValue(new SessionExpiredError());
    await expect(getChatService(agency, { readOnly: true })).rejects.toBeInstanceOf(SessionExpiredError);
    expect(prepareSpy).not.toHaveBeenCalled();
  });

  it("lanzamiento general (PRD 2.5): HUBLY_CHAT_ROLLOUT=general abre agencias, nunca espacios personales ni ajenos", async () => {
    vi.stubEnv("HUBLY_CHAT_PILOT_WORKSPACE_IDS", "");
    vi.mocked(getVerifiedServerSession).mockResolvedValue(session);
    await expect(getChatService(agency)).rejects.toBeInstanceOf(ChatAccessError);

    // Solo el valor exacto abre: «true», «1» o «*» no son un lanzamiento general.
    for (const value of ["true", "1", "*", "generalx"]) {
      vi.stubEnv("HUBLY_CHAT_ROLLOUT", value);
      expect(isChatEnabled(agency)).toBe(false);
    }

    vi.stubEnv("HUBLY_CHAT_ROLLOUT", "GENERAL");
    expect(isChatEnabled(agency)).toBe(true);
    await expect(getChatService(agency)).resolves.toBeTruthy();
    await expect(getChatService(personal)).rejects.toBeInstanceOf(ChatAccessError);
    await expect(getChatService("dddddddd-dddd-4ddd-8ddd-dddddddddddd")).rejects.toBeInstanceOf(ChatAccessError);

    // Revertir es quitar la variable.
    vi.stubEnv("HUBLY_CHAT_ROLLOUT", "");
    await expect(getChatService(agency)).rejects.toBeInstanceOf(ChatAccessError);
  });

  it("lee la bandera del binding del Worker aunque process.env no la tenga (sin depender de nodejs_compat)", async () => {
    vi.stubEnv("HUBLY_CHAT_PILOT_WORKSPACE_IDS", "");
    vi.mocked(getVerifiedServerSession).mockResolvedValue(session);
    try {
      setCloudflareEnvForTests({ HUBLY_CHAT_PILOT_WORKSPACE_IDS: agency });
      expect(await isChatEnabledInRuntime(agency)).toBe(true);
      await expect(getChatService(agency)).resolves.toBeTruthy();

      setCloudflareEnvForTests({ HUBLY_CHAT_ROLLOUT: "general" });
      expect(await isChatEnabledInRuntime(agency)).toBe(true);
      await expect(getChatService(personal)).rejects.toBeInstanceOf(ChatAccessError);

      setCloudflareEnvForTests(null);
      expect(await isChatEnabledInRuntime(agency)).toBe(false);
      await expect(getChatService(agency)).rejects.toBeInstanceOf(ChatAccessError);
    } finally {
      setCloudflareEnvForTests(null);
    }
  });

  it("compone el servicio con el rol que viene de la membresía real en D1", async () => {
    vi.mocked(getVerifiedServerSession).mockResolvedValue(session);
    const chat = await getChatService(agency);
    await expect(chat.command({ kind: "createChannel", workspaceId: agency, slug: "produccion" })).rejects.toBeInstanceOf(ChatAccessError);
  });
});
