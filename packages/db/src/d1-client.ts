import "server-only";
import type { D1Database } from "@cloudflare/workers-types";
import { drizzle, type DrizzleD1Database } from "drizzle-orm/d1";
import { d1Schema, type D1Schema } from "./schema-d1";

/**
 * Cliente D1 crudo encapsulado en packages/db (ADR 0015).
 * Jamás se exporta desde `@hubly/db` ni `@hubly/db/internal`; `dependency-cruiser` (`d1-client-cerrado`)
 * limita su importación exclusivamente a `tenant-db.ts` y pruebas de `packages/db`.
 */
export type HublyD1Database = DrizzleD1Database<D1Schema> & { $client: D1Database };

export function createRawD1Database(binding: D1Database): HublyD1Database {
  if (!binding || typeof binding.prepare !== "function" || typeof binding.batch !== "function") {
    throw new Error("Binding de Cloudflare D1 inválido");
  }
  return drizzle(binding as Parameters<typeof drizzle>[0], { schema: d1Schema }) as unknown as HublyD1Database;
}

export async function ensureD1ForeignKeys(binding: D1Database): Promise<void> {
  await binding.prepare("PRAGMA foreign_keys = ON").run();
}
