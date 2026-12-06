import "server-only";
import type { D1Database } from "@cloudflare/workers-types";
import { and, eq } from "drizzle-orm";
import type { WorkspaceKind, WorkspaceRole } from "@hubly/domain";
import { createRawD1Database, ensureD1ForeignKeys, type HublyD1Database } from "./d1-client";
import { workspaceMembers, workspaces } from "./schema-d1";

export interface VerifiedUserSession {
  userId: string;
  email?: string | null;
  emailVerified?: boolean;
}

export interface TenantScope {
  readonly userId: string;
  readonly workspaceId: string;
  readonly role: WorkspaceRole;
  readonly workspaceKind: WorkspaceKind;
}

export class TenantAccessError extends Error {
  constructor(message = "Acceso denegado al espacio de trabajo") {
    super(message);
    this.name = "TenantAccessError";
  }
}

export interface TenantExecutor {
  forUser<T>(fn: (db: HublyD1Database, session: Readonly<VerifiedUserSession>, binding: D1Database) => Promise<T>): Promise<T>;
  forWorkspace<T>(workspaceId: string, fn: (db: HublyD1Database, scope: TenantScope, binding: D1Database) => Promise<T>): Promise<T>;
  forAgency<T>(workspaceId: string, fn: (db: HublyD1Database, scope: TenantScope, binding: D1Database) => Promise<T>): Promise<T>;
}

/**
 * Registro privado del módulo (`WeakMap`, jamás exportado en `@hubly/db` ni `@hubly/db/internal`).
 * A diferencia de un Symbol en la instancia, no es descubrible mediante `Object.getOwnPropertySymbols` ni `Reflect.ownKeys`.
 */
const EXECUTORS = new WeakMap<TenantDb, TenantExecutor>();

export function getTenantExecutor(tenant: TenantDb): TenantExecutor {
  const exec = EXECUTORS.get(tenant);
  if (!exec) throw new TenantAccessError("Instancia de TenantDb inválida");
  return exec;
}

/**
 * Frontera cerrada multi-tenant sobre Cloudflare D1 (ADR 0015).
 * Encapsula el binding D1, el cliente Drizzle y `#resolveScope` en miembros `#private` + `WeakMap` + `Object.freeze(this)`:
 * ningún código fuera de `packages/db` puede extraer D1 crudo ni suplantar el scope mediante shadowing o subclases.
 */
export class TenantDb {
  readonly #binding: D1Database;
  readonly #db: HublyD1Database;
  readonly #session: Readonly<VerifiedUserSession>;
  #fkReady = false;

  constructor(binding: D1Database, session: VerifiedUserSession) {
    if (!session || typeof session !== "object" || typeof session.userId !== "string" || session.userId.trim() === "") {
      throw new TenantAccessError("Sesión de usuario verificada requerida");
    }
    this.#binding = binding;
    this.#db = createRawD1Database(binding);
    this.#session = Object.freeze({
      userId: session.userId.trim(),
      email: typeof session.email === "string" ? session.email.trim().toLowerCase() : null,
      emailVerified: Boolean(session.emailVerified),
    });
    EXECUTORS.set(this, {
      forUser: async (fn) => {
        await this.#ensureForeignKeys();
        return fn(this.#db, this.#session, this.#binding);
      },
      forWorkspace: async (workspaceId, fn) => {
        const scope = await this.#resolveScope(workspaceId);
        if (!scope) throw new TenantAccessError();
        return fn(this.#db, scope, this.#binding);
      },
      forAgency: async (workspaceId, fn) => {
        const scope = await this.#resolveScope(workspaceId);
        if (!scope || scope.workspaceKind !== "agency") throw new TenantAccessError("Operación exclusiva de espacios de agencia");
        return fn(this.#db, scope, this.#binding);
      },
    });
    Object.freeze(this);
  }

  get userId(): string {
    return this.#session.userId;
  }

  async #ensureForeignKeys(): Promise<void> {
    if (this.#fkReady) return;
    await ensureD1ForeignKeys(this.#binding);
    this.#fkReady = true;
  }

  async #resolveScope(rawId: string): Promise<TenantScope | null> {
    const wsId = typeof rawId === "string" ? rawId.trim() : "";
    if (!wsId) return null;
    await this.#ensureForeignKeys();
    const [row] = await this.#db
      .select({ role: workspaceMembers.role, kind: workspaces.kind })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
      .where(and(eq(workspaceMembers.workspaceId, wsId), eq(workspaceMembers.userId, this.#session.userId)))
      .limit(1);
    if (!row) return null;
    return Object.freeze({ userId: this.#session.userId, workspaceId: wsId, role: row.role, workspaceKind: row.kind });
  }

  resolveScope(workspaceId: string): Promise<TenantScope | null> {
    return this.#resolveScope(workspaceId);
  }
}
