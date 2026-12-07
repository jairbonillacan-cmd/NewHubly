import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { fileURLToPath } from "node:url";
import type { D1Database, D1ExecResult, D1PreparedStatement, D1Result } from "@cloudflare/workers-types";

const currentDir = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = resolve(currentDir, "../../../../packages/db/migrations");

function coerceParam(value: unknown): SQLInputValue {
  if (value === undefined || value === null) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string" || typeof value === "number" || typeof value === "bigint" || value instanceof Uint8Array) {
    return value;
  }
  return String(value);
}

const makeMeta = (changes = 0, lastRowId = 0) => ({
  duration: 0,
  size_after: 0,
  rows_read: 0,
  rows_written: changes,
  last_row_id: lastRowId,
  changed_db: changes > 0,
  changes,
});

export interface TestD1Handle {
  binding: D1Database;
  sqlite: DatabaseSync;
  close(): void;
}

export interface SeedTestUserInput {
  id: string;
  email: string;
  name?: string;
  emailVerified?: boolean;
  displayName?: string | null;
  hasAvatar?: boolean;
  avatarUpdatedAt?: string | null;
}

/** Inserta o actualiza un usuario en la tabla `user` de D1 local para pruebas de integración. */
export function seedTestUser(handle: TestD1Handle, input: SeedTestUserInput): void {
  const nowMs = Date.now();
  handle.sqlite
    .prepare(
      `INSERT INTO user (id, name, email, email_verified, display_name, has_avatar, avatar_updated_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         email = excluded.email,
         email_verified = excluded.email_verified,
         display_name = excluded.display_name,
         has_avatar = excluded.has_avatar,
         avatar_updated_at = excluded.avatar_updated_at,
         updated_at = excluded.updated_at`,
    )
    .run(
      input.id,
      input.name ?? "",
      input.email.trim().toLowerCase(),
      input.emailVerified === false ? 0 : 1,
      input.displayName ?? null,
      input.hasAvatar ? 1 : 0,
      input.avatarUpdatedAt ?? null,
      nowMs,
      nowMs,
    );
}

/**
 * Crea un binding compatible con Cloudflare D1 sobre `node:sqlite` en memoria aplicando todas las migraciones SQL
 * de `packages/db/migrations/` en orden (`0001_initial_d1.sql`, `0002_chat_d1.sql`, `0003_user_avatar_updated_at.sql`).
 */
export function createTestD1Database(): TestD1Handle {
  const sqlite = new DatabaseSync(":memory:");
  const migrationFiles = readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith(".sql"))
    .sort();
  for (const file of migrationFiles) {
    sqlite.exec(readFileSync(resolve(MIGRATIONS_DIR, file), "utf8"));
  }

  const createStatement = (sqlText: string, params: SQLInputValue[] = []): D1PreparedStatement => {
    const executeAll = <T = Record<string, unknown>>(): D1Result<T> => {
      const stmt = sqlite.prepare(sqlText);
      const cols = stmt.columns();
      if (cols.length > 0) {
        const rawRows = stmt.all(...params) as Array<Record<string, unknown>>;
        const results = rawRows.map((row) => ({ ...row }) as T);
        return { success: true, results, meta: makeMeta(results.length, 0) } as D1Result<T>;
      }
      const info = stmt.run(...params);
      return {
        success: true,
        results: [] as T[],
        meta: makeMeta(Number(info.changes ?? 0), Number(info.lastInsertRowid ?? 0)),
      } as D1Result<T>;
    };

    const statement = {
      bind(...values: unknown[]) {
        return createStatement(sqlText, values.map(coerceParam));
      },
      async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
        const res = executeAll<Record<string, unknown>>();
        const row = res.results[0];
        if (!row) return null;
        if (colName !== undefined) return (row[colName] ?? null) as T | null;
        return row as T;
      },
      async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        return executeAll<T>();
      },
      async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        return executeAll<T>();
      },
      async raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<T[] | [string[], ...T[]]> {
        const stmt = sqlite.prepare(sqlText);
        const cols = stmt.columns().map((c) => c.name);
        if (cols.length === 0) {
          stmt.run(...params);
          return options?.columnNames ? [[]] : [];
        }
        const rawRows = stmt.all(...params) as Array<Record<string, unknown>>;
        const tuples = rawRows.map((row) => cols.map((name) => row[name]) as T);
        if (options?.columnNames) {
          return [cols, ...tuples];
        }
        return tuples;
      },
      _execSync: executeAll,
    };

    return statement as unknown as D1PreparedStatement;
  };

  const binding = {
    prepare(query: string): D1PreparedStatement {
      return createStatement(query);
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
      sqlite.exec("BEGIN");
      try {
        const results: D1Result<T>[] = [];
        for (const stmt of statements) {
          const execSync = (stmt as unknown as { _execSync?: <R>() => D1Result<R> })._execSync;
          results.push(execSync ? execSync<T>() : await stmt.all<T>());
        }
        sqlite.exec("COMMIT");
        return results;
      } catch (err) {
        sqlite.exec("ROLLBACK");
        throw err;
      }
    },
    async exec(query: string): Promise<D1ExecResult> {
      sqlite.exec(query);
      return { count: 1, duration: 0 };
    },
    async dump(): Promise<ArrayBuffer> {
      return new ArrayBuffer(0);
    },
  } as unknown as D1Database;

  return {
    binding,
    sqlite,
    close() {
      sqlite.close();
    },
  };
}
