import "server-only";
import type { D1Database, D1PreparedStatement } from "@cloudflare/workers-types";
import { and, eq, getTableName } from "drizzle-orm";
import { drizzle, type DrizzleD1Database } from "drizzle-orm/d1";
import type { WorkspaceKind, WorkspaceRole } from "@hubly/domain";
import { createRawD1Database, ensureD1ForeignKeys, type HublyD1Database } from "./d1-client";
import { account, d1Schema, session, user, verification, workspaceMembers, workspaces } from "./schema-d1";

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
 * Registro privado del módulo (`WeakMap`, jamás exportado desde `@hubly/db`).
 * A diferencia de un Symbol en la instancia, no es descubrible mediante `Object.getOwnPropertySymbols` ni `Reflect.ownKeys`.
 */
const EXECUTORS = new WeakMap<TenantDb, TenantExecutor>();

export function getTenantExecutor(tenant: TenantDb): TenantExecutor {
  const exec = EXECUTORS.get(tenant);
  if (!exec) throw new TenantAccessError("Instancia de TenantDb inválida");
  return exec;
}

export interface PublicApprovalLinkScope {
  readonly linkId: string;
  readonly workspaceId: string;
  readonly brandId: string | null;
  readonly label: string | null;
  readonly createdBy: string;
  readonly expiresAt: string;
}

export interface PublicApprovalExecutor {
  forLiveLinkByTokenHash<T>(
    tokenHash: string,
    fn: (scope: PublicApprovalLinkScope, binding: D1Database) => Promise<T>,
  ): Promise<T | null>;
  forLiveLinkById<T>(
    linkId: string,
    fn: (scope: PublicApprovalLinkScope, binding: D1Database) => Promise<T>,
  ): Promise<T | null>;
}

const PUBLIC_APPROVAL_EXECUTORS = new WeakMap<PublicApprovalDb, PublicApprovalExecutor>();
const PUBLIC_APPROVAL_TOKEN_HASH_RE = /^[0-9a-f]{64}$/;
const PUBLIC_APPROVAL_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function getPublicApprovalExecutor(publicDb: PublicApprovalDb): PublicApprovalExecutor {
  const exec = PUBLIC_APPROVAL_EXECUTORS.get(publicDb);
  if (!exec) throw new TenantAccessError("Instancia de PublicApprovalDb inválida");
  return exec;
}

/**
 * Frontera cerrada para el portal público de aprobación del cliente sin cuenta (ADR 0018).
 * Resuelve primero `(workspace_id, link_id)` desde `approval_links` vigente (sin revocar y sin caducar)
 * con `PRAGMA foreign_keys = ON`; jamás exporta el binding D1 crudo fuera de `packages/db`.
 */
export class PublicApprovalDb {
  readonly #binding: D1Database;
  #fkReady = false;

  constructor(binding: D1Database) {
    if (!binding || typeof binding.prepare !== "function" || typeof binding.batch !== "function") {
      throw new TenantAccessError("Binding de Cloudflare D1 inválido");
    }
    this.#binding = binding;
    PUBLIC_APPROVAL_EXECUTORS.set(this, {
      forLiveLinkByTokenHash: async (tokenHash, fn) => {
        if (typeof tokenHash !== "string" || !PUBLIC_APPROVAL_TOKEN_HASH_RE.test(tokenHash)) return null;
        await this.#ensureForeignKeys();
        const row = await this.#binding
          .prepare(
            `SELECT id AS linkId, workspace_id AS workspaceId, brand_id AS brandId, label,
                    created_by AS createdBy, expires_at AS expiresAt
             FROM approval_links
             WHERE token_hash = ? AND revoked_at IS NULL AND julianday(expires_at) > julianday('now')
             LIMIT 1`,
          )
          .bind(tokenHash)
          .first<PublicApprovalLinkScope>();
        if (!row) return null;
        return fn(
          Object.freeze({
            linkId: row.linkId,
            workspaceId: row.workspaceId,
            brandId: row.brandId ?? null,
            label: row.label ?? null,
            createdBy: row.createdBy,
            expiresAt: row.expiresAt,
          }),
          this.#binding,
        );
      },
      forLiveLinkById: async (linkId, fn) => {
        if (typeof linkId !== "string" || !PUBLIC_APPROVAL_UUID_RE.test(linkId)) return null;
        const normalizedLinkId = linkId.toLowerCase();
        await this.#ensureForeignKeys();
        const row = await this.#binding
          .prepare(
            `SELECT id AS linkId, workspace_id AS workspaceId, brand_id AS brandId, label,
                    created_by AS createdBy, expires_at AS expiresAt
             FROM approval_links
             WHERE id = ? AND revoked_at IS NULL AND julianday(expires_at) > julianday('now')
             LIMIT 1`,
          )
          .bind(normalizedLinkId)
          .first<PublicApprovalLinkScope>();
        if (!row) return null;
        return fn(
          Object.freeze({
            linkId: row.linkId,
            workspaceId: row.workspaceId,
            brandId: row.brandId ?? null,
            label: row.label ?? null,
            createdBy: row.createdBy,
            expiresAt: row.expiresAt,
          }),
          this.#binding,
        );
      },
    });
    Object.freeze(this);
  }

  async #ensureForeignKeys(): Promise<void> {
    if (this.#fkReady) return;
    await ensureD1ForeignKeys(this.#binding);
    this.#fkReady = true;
  }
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

export const betterAuthD1Schema = Object.freeze({
  user,
  session,
  account,
  verification,
});

export type BetterAuthD1Schema = typeof betterAuthD1Schema;
export type BetterAuthD1Drizzle = DrizzleD1Database<BetterAuthD1Schema>;

export interface BetterAuthD1Database {
  readonly db: BetterAuthD1Drizzle;
  readonly schema: BetterAuthD1Schema;
  readonly provider: "sqlite";
}

const ALLOWED_AUTH_TABLES = new Set(["user", "session", "account", "verification"]);
const ALLOWED_START_KEYWORDS = new Set(["select", "insert", "update", "delete"]);
const FORBIDDEN_AUTH_SQL_KEYWORDS = new Set([
  "attach", "detach", "drop", "alter", "create", "vacuum", "pragma", "reindex", "explain",
  "analyze", "with", "replace", "begin", "commit", "rollback", "savepoint", "release",
  "union", "intersect", "except", "load_extension", "indexed", "window",
]);
// Derivado automáticamente de `d1Schema` excluyendo las 4 tablas de Better Auth (Corrections as Code):
// cualquier tabla de negocio nueva queda bloqueada en el proxy de Auth sin posibilidad de deriva.
const FORBIDDEN_BUSINESS_TABLES: ReadonlySet<string> = new Set(
  Object.values(d1Schema)
    .map((table) => getTableName(table) as string)
    .filter((name) => !ALLOWED_AUTH_TABLES.has(name)),
);
/**
 * Palabras clave reservadas de SQLite que cierran una cláusula FROM a su nivel de paréntesis.
 * Nota: `on` y `using` NO cierran `FROM`; `offset` y `window` tampoco porque SQLite los admite como alias sin comillas
 * (`FROM user offset, 'notes'`), mientras que `limit` ya cierra `FROM` antes de cualquier `OFFSET` legítimo.
 * `set` y `values` no cierran `FROM`; `union`/`intersect`/`except` ya se rechazan arriba.
 */
const FROM_CLAUSE_TERMINATORS = new Set([
  "where", "group", "having", "order", "limit", "returning",
]);
const FORBIDDEN_AS_ALIAS_KEYWORDS = new Set([
  ...FROM_CLAUSE_TERMINATORS,
  ...ALLOWED_START_KEYWORDS,
  "in", "from", "join", "into", "on", "using", "as",
]);
const PRAGMA_FK_RE = /^PRAGMA[ \t\r\n\f]+foreign_keys[ \t\r\n\f]*=[ \t\r\n\f]*ON$/i;

interface SqlToken {
  kind: "word" | "ident" | "string" | "number" | "param" | "lparen" | "rparen" | "comma" | "dot" | "other";
  value: string;
}

function isSqliteSpaceCode(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d;
}

function isAsciiDigit(code: number): boolean {
  return code >= 0x30 && code <= 0x39;
}

function isAsciiHexDigit(code: number): boolean {
  return isAsciiDigit(code) || (code >= 0x41 && code <= 0x46) || (code >= 0x61 && code <= 0x66);
}

function isSqliteIdStart(code: number): boolean {
  return (code >= 0x61 && code <= 0x7a)
    || (code >= 0x41 && code <= 0x5a)
    || code === 0x5f
    || (code >= 0x80 && code !== 0xfeff);
}

function isSqliteIdContinue(code: number): boolean {
  return isSqliteIdStart(code) || isAsciiDigit(code) || code === 0x24 || code === 0xfeff;
}

function toAsciiLowerCase(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    out += code >= 0x41 && code <= 0x5a ? String.fromCharCode(code + 0x20) : input.charAt(i);
  }
  return out;
}

function trimSqliteSpace(input: string): string {
  let start = 0;
  let end = input.length;
  while (start < end && isSqliteSpaceCode(input.charCodeAt(start))) start += 1;
  while (end > start && isSqliteSpaceCode(input.charCodeAt(end - 1))) end -= 1;
  return input.slice(start, end);
}

function tokenizeAuthSql(query: string): SqlToken[] {
  const tokens: SqlToken[] = [];
  let i = 0;
  const len = query.length;
  while (i < len) {
    const code = query.charCodeAt(i);
    const ch = query.charAt(i);
    // Espacios ASCII exactos de SQLite (CC_SPACE: 0x20, 0x09, 0x0a, 0x0c, 0x0d); jamás \s de JS ni NBSP/BOM.
    if (isSqliteSpaceCode(code)) {
      i += 1;
      continue;
    }
    // Control ASCII fuera de CC_SPACE (incl. \v 0x0b y 0x7f) y UTF-8 BOM (0xfeff) al inicio de token.
    if (code < 0x20 || code === 0x7f || code === 0xfeff) {
      throw new TenantAccessError("Carácter de control o BOM SQL no permitido en el cliente de autenticación");
    }
    // Literal BLOB de SQLite: x'...' / X'...' (paridad con CC_X: sin escape '' y pares hexadecimales exactos).
    if ((ch === "x" || ch === "X") && query.charAt(i + 1) === "'") {
      i += 2;
      let hexLen = 0;
      while (i < len && isAsciiHexDigit(query.charCodeAt(i))) {
        i += 1;
        hexLen += 1;
      }
      if (i >= len || query.charAt(i) !== "'" || hexLen % 2 !== 0) {
        throw new TenantAccessError("Literal BLOB SQL inválido en el cliente de autenticación");
      }
      i += 1;
      tokens.push({ kind: "string", value: "" });
      continue;
    }
    if (ch === "'") {
      i += 1;
      let closed = false;
      while (i < len) {
        if (query.charAt(i) === "'") {
          if (query.charAt(i + 1) === "'") {
            i += 2;
            continue;
          }
          i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) throw new TenantAccessError("Literal SQL sin cerrar en el cliente de autenticación");
      tokens.push({ kind: "string", value: "" });
      continue;
    }
    if (ch === '"' || ch === "`" || ch === "[") {
      const closeCh = ch === "[" ? "]" : ch;
      i += 1;
      let content = "";
      let closed = false;
      while (i < len) {
        const cur = query.charAt(i);
        if (cur === closeCh) {
          if (closeCh !== "]" && query.charAt(i + 1) === closeCh) {
            content += closeCh;
            i += 2;
            continue;
          }
          i += 1;
          closed = true;
          break;
        }
        content += cur;
        i += 1;
      }
      if (!closed || content.trim().length === 0) {
        throw new TenantAccessError("Identificador SQL inválido en el cliente de autenticación");
      }
      tokens.push({ kind: "ident", value: toAsciiLowerCase(content) });
      continue;
    }
    // Parámetros nombrados de SQLite (:, @, $, #): Drizzle SQLite usa exclusivamente ? posicionales.
    if (ch === ":" || ch === "@" || ch === "$" || ch === "#") {
      throw new TenantAccessError("No se permiten parámetros nombrados SQL en el cliente de autenticación");
    }
    if (ch === "?") {
      const start = i;
      i += 1;
      while (i < len && isAsciiDigit(query.charCodeAt(i))) {
        i += 1;
      }
      tokens.push({ kind: "param", value: query.slice(start, i) });
      continue;
    }
    if (isAsciiDigit(code) || (ch === "." && i + 1 < len && isAsciiDigit(query.charCodeAt(i + 1)))) {
      const start = i;
      if (ch === "0" && (query.charAt(i + 1) === "x" || query.charAt(i + 1) === "X")) {
        i += 2;
        let hexCount = 0;
        while (i < len) {
          const c = query.charCodeAt(i);
          if (isAsciiHexDigit(c)) {
            i += 1;
            hexCount += 1;
          } else if (c === 0x5f && hexCount > 0 && i + 1 < len && isAsciiHexDigit(query.charCodeAt(i + 1))) {
            i += 2;
            hexCount += 1;
          } else {
            break;
          }
        }
        if (hexCount === 0 || (i < len && isSqliteIdContinue(query.charCodeAt(i)))) {
          throw new TenantAccessError("Literal numérico hexadecimal SQL inválido en el cliente de autenticación");
        }
        tokens.push({ kind: "number", value: query.slice(start, i) });
        continue;
      }
      let hasDot = false;
      if (ch === ".") {
        hasDot = true;
        i += 1;
      }
      while (i < len) {
        const c = query.charCodeAt(i);
        if (isAsciiDigit(c)) {
          i += 1;
        } else if (c === 0x5f && i + 1 < len && isAsciiDigit(query.charCodeAt(i + 1))) {
          i += 2;
        } else {
          break;
        }
      }
      if (!hasDot && i < len && query.charAt(i) === ".") {
        hasDot = true;
        i += 1;
        let fracDigits = 0;
        while (i < len) {
          const c = query.charCodeAt(i);
          if (isAsciiDigit(c)) {
            i += 1;
            fracDigits += 1;
          } else if (c === 0x5f && fracDigits > 0 && i + 1 < len && isAsciiDigit(query.charCodeAt(i + 1))) {
            i += 2;
            fracDigits += 1;
          } else {
            break;
          }
        }
      }
      if (i < len && (query.charAt(i) === "e" || query.charAt(i) === "E")) {
        i += 1;
        if (i < len && (query.charAt(i) === "+" || query.charAt(i) === "-")) {
          i += 1;
        }
        let expDigits = 0;
        while (i < len) {
          const c = query.charCodeAt(i);
          if (isAsciiDigit(c)) {
            i += 1;
            expDigits += 1;
          } else if (c === 0x5f && expDigits > 0 && i + 1 < len && isAsciiDigit(query.charCodeAt(i + 1))) {
            i += 2;
            expDigits += 1;
          } else {
            break;
          }
        }
        if (expDigits === 0) {
          throw new TenantAccessError("Literal numérico SQL inválido en el cliente de autenticación");
        }
      }
      if (i < len && isSqliteIdContinue(query.charCodeAt(i))) {
        throw new TenantAccessError("Literal numérico SQL inválido en el cliente de autenticación");
      }
      tokens.push({ kind: "number", value: query.slice(start, i) });
      continue;
    }
    if (isSqliteIdStart(code)) {
      const start = i;
      i += 1;
      while (i < len && isSqliteIdContinue(query.charCodeAt(i))) {
        i += 1;
      }
      tokens.push({ kind: "word", value: toAsciiLowerCase(query.slice(start, i)) });
      continue;
    }
    if (ch === "(") {
      tokens.push({ kind: "lparen", value: "(" });
      i += 1;
      continue;
    }
    if (ch === ")") {
      tokens.push({ kind: "rparen", value: ")" });
      i += 1;
      continue;
    }
    if (ch === ",") {
      tokens.push({ kind: "comma", value: "," });
      i += 1;
      continue;
    }
    if (ch === ".") {
      tokens.push({ kind: "dot", value: "." });
      i += 1;
      continue;
    }
    tokens.push({ kind: "other", value: ch });
    i += 1;
  }
  return tokens;
}

function assertAuthScopedSql(rawQuery: string): void {
  if (typeof rawQuery !== "string") {
    throw new TenantAccessError("Consulta SQL inválida en el cliente de autenticación");
  }
  const trimmed = trimSqliteSpace(rawQuery);
  if (
    trimmed.length === 0
    || trimmed.includes("\0")
    || trimmed.includes(";")
    || trimmed.includes("--")
    || trimmed.includes("/*")
    || trimmed.includes("*/")
  ) {
    throw new TenantAccessError("Consulta SQL no permitida en el cliente de autenticación");
  }
  if (PRAGMA_FK_RE.test(trimmed)) return;

  const tokens = tokenizeAuthSql(trimmed);
  const first = tokens[0];
  if (!first || first.kind !== "word" || !ALLOWED_START_KEYWORDS.has(first.value)) {
    throw new TenantAccessError("Solo se permiten consultas SELECT/INSERT/UPDATE/DELETE en el cliente de autenticación");
  }

  for (const tok of tokens) {
    if (tok.kind === "string") continue;
    if (tok.kind === "word" && FORBIDDEN_AUTH_SQL_KEYWORDS.has(tok.value)) {
      throw new TenantAccessError(`Cláusula SQL prohibida en el cliente de autenticación: ${tok.value}`);
    }
    if (tok.kind === "word" || tok.kind === "ident") {
      if (
        tok.value === "d1_migrations"
        || tok.value.startsWith("_cf_")
        || tok.value.startsWith("sqlite_")
        || tok.value.startsWith("pragma_")
        || tok.value.startsWith("chat_")
        || FORBIDDEN_BUSINESS_TABLES.has(tok.value)
      ) {
        throw new TenantAccessError(`Acceso denegado a la tabla o catálogo "${tok.value}" desde autenticación`);
      }
    }
  }

  let referencedTables = 0;
  const assertTableTarget = (idx: number, allowParenAfter = false): number => {
    const target = tokens[idx];
    if (!target) {
      throw new TenantAccessError("Falta tabla destino en consulta de autenticación");
    }
    if ((target.kind !== "word" && target.kind !== "ident") || !ALLOWED_AUTH_TABLES.has(target.value)) {
      throw new TenantAccessError(`Tabla no permitida en el cliente de autenticación: ${target.value}`);
    }
    const afterTarget = tokens[idx + 1];
    if (afterTarget?.kind === "dot") {
      throw new TenantAccessError("No se permiten referencias calificadas por esquema en el cliente de autenticación");
    }
    if (!allowParenAfter && afterTarget?.kind === "lparen") {
      throw new TenantAccessError("No se permiten funciones de tabla en el cliente de autenticación");
    }
    referencedTables += 1;
    return idx + 1;
  };

  let depth = 0;
  const inFromAtDepth = new Set<number>();

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i]!;

    if (tok.kind === "lparen") {
      depth += 1;
      continue;
    }
    if (tok.kind === "rparen") {
      if (depth === 0) {
        throw new TenantAccessError("Paréntesis desbalanceados en la consulta de autenticación");
      }
      inFromAtDepth.delete(depth);
      depth -= 1;
      continue;
    }
    if (tok.kind === "comma") {
      if (inFromAtDepth.has(depth)) {
        throw new TenantAccessError("No se permiten uniones implícitas por coma en el cliente de autenticación");
      }
      continue;
    }

    if (tok.kind !== "word") continue;

    const prev = i > 0 ? tokens[i - 1] : undefined;
    const next = tokens[i + 1];
    const precededByDot = prev?.kind === "dot";
    const precededByAs = prev?.kind === "word" && prev.value === "as";

    if (precededByAs && FORBIDDEN_AS_ALIAS_KEYWORDS.has(tok.value)) {
      throw new TenantAccessError(`Alias SQL reservado no permitido tras AS en el cliente de autenticación: ${tok.value}`);
    }

    if (FROM_CLAUSE_TERMINATORS.has(tok.value) && !precededByDot && !precededByAs) {
      inFromAtDepth.delete(depth);
    }

    if (tok.value === "in") {
      if (!precededByDot && next?.kind !== "lparen") {
        throw new TenantAccessError("El operador IN debe ir seguido de paréntesis en el cliente de autenticación");
      }
    } else if (tok.value === "insert") {
      if (!next || next.kind !== "word" || next.value !== "into") {
        throw new TenantAccessError("INSERT debe usar la forma parametrizada INSERT INTO en autenticación");
      }
    } else if (tok.value === "into") {
      assertTableTarget(i + 1, true);
    } else if (tok.value === "update") {
      if (i !== 0) {
        throw new TenantAccessError("Cláusula UPDATE anidada no permitida en el cliente de autenticación");
      }
      assertTableTarget(i + 1);
    } else if (tok.value === "delete") {
      if (!next || next.kind !== "word" || next.value !== "from") {
        throw new TenantAccessError("DELETE debe especificar FROM en el cliente de autenticación");
      }
    } else if (tok.value === "from") {
      assertTableTarget(i + 1);
      inFromAtDepth.add(depth);
    } else if (tok.value === "join") {
      assertTableTarget(i + 1);
      inFromAtDepth.add(depth);
    }
  }

  if (depth !== 0) {
    throw new TenantAccessError("Paréntesis sin cerrar en la consulta de autenticación");
  }

  if (referencedTables === 0) {
    throw new TenantAccessError("La consulta de autenticación debe operar sobre una tabla de autenticación permitida");
  }
}

function createAuthScopedD1Proxy(binding: D1Database): D1Database {
  if (!binding || typeof binding.prepare !== "function" || typeof binding.batch !== "function") {
    throw new TenantAccessError("Binding de Cloudflare D1 inválido");
  }
  // Registro privado por instancia del proxy: impide cruzar statements entre proxies o bindings distintos.
  const scopedStatements = new WeakMap<object, D1PreparedStatement>();
  // Bandera booleana sin Promise en vuelo compartida: evita violar el aislamiento I/O por petición en workerd.
  let fkReady = false;
  const ensureFk = async (): Promise<void> => {
    if (fkReady) return;
    await ensureD1ForeignKeys(binding);
    fkReady = true;
  };

  const wrapStatement = (rawStmt: D1PreparedStatement, isFkPragma: boolean): D1PreparedStatement => {
    const wrapped = Object.freeze({
      bind(...values: unknown[]) {
        return wrapStatement(rawStmt.bind(...values), isFkPragma);
      },
      async first<T = Record<string, unknown>>(colName?: string) {
        if (!isFkPragma) await ensureFk();
        return colName !== undefined ? rawStmt.first<T>(colName) : rawStmt.first<T>();
      },
      async run<T = Record<string, unknown>>() {
        if (!isFkPragma) await ensureFk();
        return rawStmt.run<T>();
      },
      async all<T = Record<string, unknown>>() {
        if (!isFkPragma) await ensureFk();
        return rawStmt.all<T>();
      },
      async raw<T = unknown[]>(options?: { columnNames?: boolean }) {
        if (!isFkPragma) await ensureFk();
        if (options?.columnNames) {
          return rawStmt.raw({ columnNames: true }) as Promise<[string[], ...T[]]>;
        }
        return rawStmt.raw<T>();
      },
    }) as unknown as D1PreparedStatement;
    scopedStatements.set(wrapped, rawStmt);
    return wrapped;
  };

  const scopedBinding = Object.freeze({
    prepare(query: string): D1PreparedStatement {
      assertAuthScopedSql(query);
      const isFkPragma = PRAGMA_FK_RE.test(trimSqliteSpace(query));
      return wrapStatement(binding.prepare(query), isFkPragma);
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]) {
      if (!Array.isArray(statements)) throw new TenantAccessError("Lote D1 inválido en el cliente de autenticación");
      const rawStatements: D1PreparedStatement[] = [];
      for (const stmt of statements) {
        const inner = stmt && typeof stmt === "object" ? scopedStatements.get(stmt) : undefined;
        if (!inner) {
          throw new TenantAccessError("Todas las sentencias del lote deben crearse desde el proxy de autenticación");
        }
        rawStatements.push(inner);
      }
      await ensureFk();
      return binding.batch<T>(rawStatements);
    },
    async exec(query: string) {
      assertAuthScopedSql(query);
      if (!PRAGMA_FK_RE.test(trimSqliteSpace(query))) await ensureFk();
      return binding.exec(query);
    },
    async dump(): Promise<ArrayBuffer> {
      throw new TenantAccessError("Operación dump no permitida en el cliente de autenticación");
    },
    withSession(): never {
      throw new TenantAccessError("Operación withSession no permitida en el cliente de autenticación");
    },
  });

  return scopedBinding as unknown as D1Database;
}

/**
 * Puente acotado para Better Auth sobre Cloudflare D1 (ADR 0015).
 * Expone únicamente un cliente Drizzle restringido por lista blanca SQL a las 4 tablas de autenticación
 * (`user`, `session`, `account`, `verification`) + `PRAGMA foreign_keys = ON`, sin exportar jamás el binding crudo.
 */
export function createBetterAuthD1Database(binding: D1Database): BetterAuthD1Database {
  const scopedBinding = createAuthScopedD1Proxy(binding);
  const db = drizzle(scopedBinding as Parameters<typeof drizzle>[0], { schema: betterAuthD1Schema });
  return Object.freeze({
    db,
    schema: betterAuthD1Schema,
    provider: "sqlite" as const,
  });
}
