import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { fileURLToPath } from "node:url";
import type { D1Database, D1ExecResult, D1PreparedStatement, D1Result } from "@cloudflare/workers-types";

const currentDir = dirname(fileURLToPath(import.meta.url));
const INITIAL_MIGRATION_PATH = resolve(currentDir, "../../../../packages/db/migrations/0001_initial_d1.sql");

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

/**
 * Crea un binding compatible con Cloudflare D1 sobre `node:sqlite` en memoria con la migración real `0001_initial_d1.sql`,
 * permitiendo ejecutar Better Auth 1.7.29, `createBetterAuthD1Database`, `TenantDb` y `D1UserPresenceRepository` reales en Vitest.
 */
export function createTestD1Database(): TestD1Handle {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync(INITIAL_MIGRATION_PATH, "utf8"));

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
          results.push(await stmt.all<T>());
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
