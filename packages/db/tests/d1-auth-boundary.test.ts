import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { eq, inArray } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import {
  betterAuthD1Schema,
  createBetterAuthD1Database,
  TenantAccessError,
} from "../src/index";
import * as dbInternal from "../src/internal";
import * as dbPublic from "../src/index";

type TestEnv = { DB: D1Database; TEST_MIGRATIONS: D1Migration[] };
const testEnv = env as unknown as TestEnv;

describe("Frontera SQL acotada createBetterAuthD1Database sobre D1 local (Issue #327, ADR 0015)", () => {
  beforeAll(async () => {
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it("congela la salida, solo expone las 4 tablas de Better Auth y jamás expone el binding crudo ni createRawD1Database", () => {
    expect("createRawD1Database" in dbPublic).toBe(false);
    expect("createRawD1Database" in dbInternal).toBe(false);
    expect(() => createBetterAuthD1Database(null as unknown as D1Database)).toThrow(TenantAccessError);

    const authDb = createBetterAuthD1Database(testEnv.DB);
    expect(Object.isFrozen(authDb)).toBe(true);
    expect(Object.isFrozen(authDb.schema)).toBe(true);
    expect(authDb.provider).toBe("sqlite");
    expect(Object.keys(authDb.schema).sort()).toEqual(["account", "session", "user", "verification"]);
    const client = (authDb.db as unknown as { $client: D1Database }).$client;
    expect(Object.isFrozen(client)).toBe(true);
    expect(client).not.toBe(testEnv.DB);
    expect(Object.isFrozen(betterAuthD1Schema)).toBe(true);
  });

  it("permite CRUD parametrizado completo en user, session, account y verification con PRAGMA foreign_keys = ON", async () => {
    const { db, schema } = createBetterAuthD1Database(testEnv.DB);
    const userId = crypto.randomUUID();
    const sessionId = crypto.randomUUID();
    const accountId = crypto.randomUUID();
    const verificationId = crypto.randomUUID();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 3600_000);

    // 1. user: INSERT, SELECT, UPDATE
    const [insertedUser] = await db.insert(schema.user).values({
      id: userId,
      name: "",
      email: "auth-boundary@hubly.mx",
      emailVerified: false,
      displayName: null,
      workspaceName: "Estudio Norte",
      hasAvatar: false,
      createdAt: now,
      updatedAt: now,
    }).returning();
    expect(insertedUser?.id).toBe(userId);
    expect(insertedUser?.workspaceName).toBe("Estudio Norte");

    const [updatedUser] = await db.update(schema.user)
      .set({ emailVerified: true, displayName: "Ana Norte", updatedAt: new Date(now.getTime() + 1000) })
      .where(eq(schema.user.id, userId))
      .returning();
    expect(updatedUser?.emailVerified).toBe(true);
    expect(updatedUser?.displayName).toBe("Ana Norte");

    // 2. account: INSERT, SELECT
    const [insertedAccount] = await db.insert(schema.account).values({
      id: accountId,
      accountId: userId,
      providerId: "credential",
      userId,
      password: "hashed-password-placeholder",
      createdAt: now,
      updatedAt: now,
    }).returning();
    expect(insertedAccount?.providerId).toBe("credential");

    // 3. session: INSERT, SELECT
    const [insertedSession] = await db.insert(schema.session).values({
      id: sessionId,
      token: `tok-${crypto.randomUUID()}`,
      userId,
      expiresAt,
      createdAt: now,
      updatedAt: now,
    }).returning();
    expect(insertedSession?.userId).toBe(userId);

    // 4. verification: INSERT + subquery consumeOne (DELETE ... WHERE id IN (SELECT id FROM verification ...))
    await db.insert(schema.verification).values({
      id: verificationId,
      identifier: `magic-link:${crypto.randomUUID()}`,
      value: JSON.stringify({ type: "magic-link", email: "auth-boundary@hubly.mx" }),
      expiresAt,
      createdAt: now,
      updatedAt: now,
    });
    const targetIds = db.select({ id: schema.verification.id }).from(schema.verification).where(eq(schema.verification.id, verificationId)).limit(1);
    const [consumed] = await db.delete(schema.verification).where(inArray(schema.verification.id, targetIds)).returning();
    expect(consumed?.id).toBe(verificationId);

    // 5. Foreign keys activas: insertar sesión para usuario inexistente falla por FK, y borrar usuario hace CASCADE.
    await expect(db.insert(schema.session).values({
      id: crypto.randomUUID(),
      token: `orphan-${crypto.randomUUID()}`,
      userId: crypto.randomUUID(),
      expiresAt,
      createdAt: now,
      updatedAt: now,
    })).rejects.toThrow();

    await db.delete(schema.user).where(eq(schema.user.id, userId));
    expect(await db.select().from(schema.session).where(eq(schema.session.userId, userId))).toEqual([]);
    expect(await db.select().from(schema.account).where(eq(schema.account.userId, userId))).toEqual([]);
  });

  it("bloquea con TenantAccessError consultas a tablas de negocio/chat, catálogos sqlite_*, PRAGMAs distintos, comentarios, sentencias apiladas y uniones por coma", async () => {
    const authDb = createBetterAuthD1Database(testEnv.DB);
    const client = (authDb.db as unknown as { $client: D1Database }).$client;

    const forbiddenQueries = [
      "",
      "   ",
      "SELECT 1",
      "SELECT * FROM notes",
      'SELECT * FROM "notes"',
      "SELECT * FROM workspaces",
      "SELECT * FROM workspace_members",
      "SELECT * FROM workspace_invitations",
      "SELECT * FROM todos",
      "SELECT * FROM user_preferences",
      "SELECT * FROM user_presence",
      "SELECT * FROM chat_conversations",
      "SELECT * FROM chat_messages",
      "SELECT * FROM chat_attachments",
      "SELECT * FROM sqlite_master",
      'SELECT name FROM "sqlite_schema"',
      "SELECT * FROM pragma_table_info('notes')",
      "SELECT * FROM user, notes",
      "SELECT * FROM user, 'notes'",
      'SELECT * FROM "user" AS u, "workspaces" AS w',
      "SELECT * FROM user JOIN workspaces ON user.id = workspaces.id",
      "SELECT * FROM main.user",
      "SELECT * FROM user.notes",
      "SELECT * FROM user UNION SELECT id FROM notes",
      "WITH cte AS (SELECT * FROM notes) SELECT * FROM user",
      "SELECT * FROM user; DROP TABLE notes",
      "SELECT * FROM user; SELECT * FROM workspaces",
      "SELECT * FROM user -- comentario",
      "SELECT /* comentario */ * FROM user",
      "PRAGMA foreign_keys = OFF",
      "PRAGMA table_info(user)",
      "DROP TABLE user",
      "ALTER TABLE user ADD COLUMN pwn TEXT",
      "CREATE TABLE pwn (id TEXT)",
      "ATTACH DATABASE ':memory:' AS pwn",
      "DETACH DATABASE main",
      "VACUUM",
      "INSERT OR REPLACE INTO user (id, email) VALUES ('1', 'a@b.mx')",
      "UPDATE notes SET title = 'pwn'",
      "DELETE FROM workspaces",
      "SELECT * FROM (SELECT * FROM user)",
      // Vectores de regresión (auditoría v1 PR #329): comas tras JOIN/ON/USING, modificadores INDEXED, literales de cadena, catálogos D1/_cf_ y subconsultas.
      "SELECT * FROM user JOIN session ON 1=1, 'notes'",
      "SELECT * FROM user JOIN session USING (id), 'notes'",
      "SELECT * FROM user NOT INDEXED, 'notes'",
      "SELECT * FROM user INDEXED BY session_user_id_idx, 'notes'",
      "SELECT tbl_name FROM user JOIN session ON 1=1, 'sqlite_master'",
      "SELECT d1_migrations.name FROM user JOIN session ON 1=1, d1_migrations",
      "SELECT * FROM 'notes'",
      "SELECT * FROM 'user'",
      "SELECT * FROM _cf_KV",
      'SELECT * FROM "_cf_METADATA"',
      "SELECT * FROM user offset, 'notes'",
      "SELECT * FROM user AS offset, 'notes'",
      "SELECT * FROM user window, 'notes'",
      "SELECT * FROM user AS window, 'notes'",
      "SELECT (SELECT id FROM session JOIN user ON 1=1, 'notes' LIMIT 1) FROM user",
      "UPDATE user SET name = 'x' FROM session JOIN account ON 1=1, 'notes'",
      "SELECT * FROM user JOIN session ON user.id IN (SELECT user_id FROM account WHERE 1=1), 'notes'",
      "SELECT * FROM user JOIN session ON 1=1)",
      "SELECT * FROM user WHERE (1=1",
    ];

    for (const sqlText of forbiddenQueries) {
      expect(() => client.prepare(sqlText), `prepare debió bloquear: ${sqlText}`).toThrow(TenantAccessError);
      await expect(client.exec(sqlText), `exec debió bloquear: ${sqlText}`).rejects.toThrow(TenantAccessError);
    }

    // Consultas legítimas con funciones con comas en ON/USING, LIMIT/OFFSET y RETURNING con varias columnas siguen funcionando.
    expect(() => client.prepare("PRAGMA foreign_keys = ON")).not.toThrow();
    expect(() => client.prepare("SELECT user.id, session.token FROM user JOIN session ON coalesce(user.id, '') = session.user_id LIMIT 10 OFFSET 0")).not.toThrow();
    expect(() => client.prepare("DELETE FROM verification WHERE id = ? RETURNING id, identifier")).not.toThrow();

    // No se puede colar un D1PreparedStatement externo ni de otra instancia del proxy en batch(), ni llamar a dump()/withSession().
    const foreignStmt = testEnv.DB.prepare("SELECT * FROM notes");
    await expect(client.batch([foreignStmt])).rejects.toThrow(TenantAccessError);

    const otherAuthDb = createBetterAuthD1Database(testEnv.DB);
    const otherClient = (otherAuthDb.db as unknown as { $client: D1Database }).$client;
    const stmtFromOtherProxy = otherClient.prepare("SELECT id FROM user LIMIT 1");
    await expect(client.batch([stmtFromOtherProxy])).rejects.toThrow(TenantAccessError);
    await expect(client.batch([stmtFromOtherProxy.bind()])).rejects.toThrow(TenantAccessError);

    await expect(client.dump()).rejects.toThrow(TenantAccessError);
    expect(() => (client as unknown as { withSession: () => void }).withSession()).toThrow(TenantAccessError);
  });

  it("ejecuta consultas concurrentes en createBetterAuthD1Database sin compartir una Promise de I/O de PRAGMA entre invocaciones", async () => {
    const authDb = createBetterAuthD1Database(testEnv.DB);
    const client = (authDb.db as unknown as { $client: D1Database }).$client;
    const [r1, r2] = await Promise.all([
      client.prepare("SELECT id FROM user LIMIT 1").all(),
      client.prepare("SELECT id FROM session LIMIT 1").all(),
    ]);
    expect(r1.success).toBe(true);
    expect(r2.success).toBe(true);
  });
});
