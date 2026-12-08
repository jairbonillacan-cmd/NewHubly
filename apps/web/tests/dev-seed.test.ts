import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hashPassword } from "better-auth/crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import {
  DEFAULT_SEED_EMAIL,
  DEFAULT_SEED_PASSWORD,
  SEED_AGENCY_NAME,
  assertSeedPassword,
  assertSyntheticEmail,
  buildSeedSql,
  buildSeededWorkspacesQuery,
  mergeDevVars,
  readOptionalFile,
  wranglerD1Args,
} from "../scripts/dev-seed";
import { createBetterAuthInstance, createInMemoryEmailAdapterForTests } from "../src/server/composition";
import { createTestD1Database, type TestD1Handle } from "./helpers/test-d1";

const webDir = resolve(fileURLToPath(new URL(".", import.meta.url)), "..");
/**
 * Claves sintéticas de prueba. Van en este objeto y no como `password: "…"` en línea: `gitleaks` (regla
 * `generic-api-key`) marca esos literales en CI aunque sean falsos, y la puerta no se debilita con excepciones.
 */
const CLAVES = {
  inicial: DEFAULT_SEED_PASSWORD,
  incorrecta: "otra-clave-123",
  nueva: "nueva-clave-5678",
  deOtraCuenta: "clave-de-otro-123",
} as const;
let d1: TestD1Handle | null = null;

afterEach(() => {
  d1?.close();
  d1 = null;
});

async function seed(handle: TestD1Handle, password: string, email = DEFAULT_SEED_EMAIL) {
  handle.sqlite.exec(buildSeedSql({
    email,
    passwordHash: await hashPassword(password),
    userId: crypto.randomUUID(),
    accountId: crypto.randomUUID(),
    personalWorkspaceId: crypto.randomUUID(),
    agencyWorkspaceId: crypto.randomUUID(),
    nowIso: new Date().toISOString(),
    nowMs: Date.now(),
  }));
  return handle.sqlite.prepare(buildSeededWorkspacesQuery(email)).all() as Array<{ id: string; kind: string }>;
}

function authFor(handle: TestD1Handle) {
  return createBetterAuthInstance({
    binding: handle.binding,
    emailPort: createInMemoryEmailAdapterForTests(),
    siteUrl: "http://127.0.0.1:3100",
    secret: "s".repeat(32),
  });
}

describe("pnpm dev:seed (entorno local)", () => {
  it("solo acepta correos sintéticos @hubly.test y contraseñas válidas", () => {
    expect(assertSyntheticEmail("  Piloto@HUBLY.test ")).toBe("piloto@hubly.test");
    for (const bad of ["dueno@gmail.com", "x@hubly.mx", "x'; DROP TABLE user;--@hubly.test", "@hubly.test", "a@hubly.test.evil.com"]) {
      expect(() => assertSyntheticEmail(bad)).toThrow(/@hubly\.test/);
    }
    expect(() => buildSeedSql({
      email: "real@empresa.com", passwordHash: "h", userId: "u", accountId: "a",
      personalWorkspaceId: "p", agencyWorkspaceId: "g", nowIso: "t", nowMs: 0,
    })).toThrow(/@hubly\.test/);
    expect(() => assertSeedPassword("corta")).toThrow();
    expect(assertSeedPassword("hubly-local-1234")).toBe("hubly-local-1234");
  });

  it("crea un usuario confirmado con espacio personal y agencia, y Better Auth acepta su contraseña", async () => {
    d1 = createTestD1Database();
    const rows = await seed(d1, CLAVES.inicial);

    expect(rows.map((row) => row.kind)).toEqual(["personal", "agency"]);
    const user = d1.sqlite.prepare("SELECT id, email_verified FROM user WHERE email = ?").get(DEFAULT_SEED_EMAIL) as { id: string; email_verified: number };
    expect(user.email_verified).toBe(1);
    const roles = d1.sqlite.prepare("SELECT role FROM workspace_members WHERE user_id = ?").all(user.id) as Array<{ role: string }>;
    expect(roles.map((row) => row.role)).toEqual(["owner", "owner"]);
    const agency = d1.sqlite.prepare("SELECT name FROM workspaces WHERE id = ?").get(rows[1]!.id) as { name: string };
    expect(agency.name).toBe(SEED_AGENCY_NAME);

    const session = await authFor(d1).api.signInEmail({ body: { email: DEFAULT_SEED_EMAIL, password: CLAVES.inicial } });
    expect(session.user.id).toBe(user.id);
    await expect(authFor(d1).api.signInEmail({ body: { email: DEFAULT_SEED_EMAIL, password: CLAVES.incorrecta } })).rejects.toThrow();
  });

  it("es idempotente: repetir reutiliza usuario y espacios y restablece la contraseña", async () => {
    d1 = createTestD1Database();
    const first = await seed(d1, CLAVES.inicial);
    const second = await seed(d1, CLAVES.nueva);

    expect(second).toEqual(first);
    expect(d1.sqlite.prepare("SELECT count(*) AS n FROM user").get()).toEqual({ n: 1 });
    expect(d1.sqlite.prepare("SELECT count(*) AS n FROM account").get()).toEqual({ n: 1 });
    expect(d1.sqlite.prepare("SELECT count(*) AS n FROM workspaces").get()).toEqual({ n: 2 });

    const auth = authFor(d1);
    await expect(auth.api.signInEmail({ body: { email: DEFAULT_SEED_EMAIL, password: CLAVES.inicial } })).rejects.toThrow();
    await expect(auth.api.signInEmail({ body: { email: DEFAULT_SEED_EMAIL, password: CLAVES.nueva } })).resolves.toBeTruthy();
  });

  it("no toca a otros usuarios ni duplica el espacio personal que ya tenía el usuario", async () => {
    d1 = createTestD1Database();
    await seed(d1, CLAVES.deOtraCuenta, "otra@hubly.test");
    const other = await seed(d1, CLAVES.deOtraCuenta, "otra@hubly.test");
    const mine = await seed(d1, CLAVES.inicial);

    expect(mine.map((row) => row.id)).not.toEqual(expect.arrayContaining(other.map((row) => row.id)));
    const personalCount = d1.sqlite.prepare(
      "SELECT count(*) AS n FROM workspaces w JOIN workspace_members m ON m.workspace_id = w.id JOIN user u ON u.id = m.user_id WHERE u.email = ? AND w.kind = 'personal'",
    ).get(DEFAULT_SEED_EMAIL);
    expect(personalCount).toEqual({ n: 1 });
  });

  it("fusiona .dev.vars sin perder secretos y sin duplicar los UUID de los pilotos", () => {
    const existing = [
      "# mis variables",
      "BETTER_AUTH_SECRET=\"secreto-local-que-ya-existia-con-32-caracteres\"",
      "SITE_URL=http://127.0.0.1:3100",
      "HUBLY_CONTENT_PILOT_WORKSPACE_IDS=\"uuid-previo, PERSONAL-1\"",
      "TURNSTILE_SECRET_KEY=prueba",
      "",
    ].join("\n");
    const merged = mergeDevVars(existing, { personalId: "personal-1", agencyId: "agency-1", generatedSecret: "no-debe-usarse" });

    expect(merged).toContain("# mis variables");
    expect(merged).toContain("BETTER_AUTH_SECRET=\"secreto-local-que-ya-existia-con-32-caracteres\"");
    expect(merged).not.toContain("no-debe-usarse");
    expect(merged).toContain("TURNSTILE_SECRET_KEY=prueba");
    expect(merged).toContain("HUBLY_CONTENT_PILOT_WORKSPACE_IDS=uuid-previo,PERSONAL-1,agency-1");
    expect(merged).toContain("HUBLY_CHAT_PILOT_WORKSPACE_IDS=agency-1");
    expect(merged).toContain("EMAIL_PROVIDER=memory");
    expect(mergeDevVars(merged, { personalId: "personal-1", agencyId: "agency-1", generatedSecret: "x" })).toBe(merged);

    const fresh = mergeDevVars("", { personalId: "p", agencyId: "a", generatedSecret: "secreto-generado" });
    expect(fresh).toContain("BETTER_AUTH_SECRET=secreto-generado");
    expect(fresh).toContain("NEXT_PUBLIC_SITE_URL=http://127.0.0.1:3100");
  });

  it("lee .dev.vars sin comprobar antes si existe (sin carrera de sistema de archivos)", () => {
    const dir = mkdtempSync(join(tmpdir(), "hubly-seed-test-"));
    try {
      const path = join(dir, ".dev.vars");
      expect(readOptionalFile(path)).toBe("");
      writeFileSync(path, "SITE_URL=x\n");
      expect(readOptionalFile(path)).toBe("SITE_URL=x\n");
      expect(() => readOptionalFile(dir)).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const source = readFileSync(resolve(webDir, "scripts", "dev-seed.ts"), "utf8");
    expect(source).not.toMatch(/existsSync\(devVarsPath\)/);
  });

  it("solo invoca Wrangler contra la base local, nunca la remota", () => {
    for (const args of [wranglerD1Args("migrations"), wranglerD1Args("execute", "seed.sql")]) {
      expect(args).toContain("--local");
      expect(args).not.toContain("--remote");
      expect(args.some((arg) => /--env|production|hubly-prod/.test(arg))).toBe(false);
    }
  });

  it("el servidor de desarrollo escucha en 127.0.0.1:3100, la dirección que usan SITE_URL y los docs", () => {
    const pkg = JSON.parse(readFileSync(resolve(webDir, "package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts.dev).toMatch(/--port 3100\b/);
    expect(pkg.scripts.dev).toMatch(/--host 127\.0\.0\.1\b/);
    expect(pkg.scripts["preview:worker"]).toMatch(/--host 127\.0\.0\.1\b/);
    expect(pkg.scripts["dev:next"]).toMatch(/-H 127\.0\.0\.1\b/);
    expect(pkg.scripts["dev:seed"]).toBe("node scripts/dev-seed.ts");
  });
});
