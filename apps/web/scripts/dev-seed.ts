/**
 * `pnpm dev:seed`: prepara el entorno LOCAL para ver Hubly completo en un minuto (docs/operacion/base-local.md).
 *
 * 1. Aplica las migraciones en la D1 local de Miniflare (`--local`, nunca `--remote`).
 * 2. Crea (o reutiliza) un usuario sintético con correo `@hubly.test` ya confirmado, su espacio personal y una agencia.
 * 3. Escribe en `apps/web/.dev.vars` los UUID de esos espacios en las listas de los pilotos de calendario y chat.
 *
 * No pasa por `/api/auth/sign-up/*` (cerrado a propósito, ver `src/app/api/auth/[...all]/route.ts`): escribe en la
 * base local con el mismo hash scrypt que usa Better Auth. Node 24 ejecuta este archivo sin compilar (type stripping),
 * por eso solo importa módulos de Node y de `better-auth`.
 */
import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

export const DEFAULT_SEED_EMAIL = "piloto@hubly.test";
export const DEFAULT_SEED_PASSWORD = "hubly-local-1234";
export const SEED_AGENCY_NAME = "Agencia de prueba";
const LOCAL_SITE_URL = "http://127.0.0.1:3100";
const SYNTHETIC_EMAIL = /^[a-z0-9._+-]{1,64}@hubly\.test$/;

/** Solo correos sintéticos `@hubly.test`: el script jamás debe parecer una cuenta real. */
export function assertSyntheticEmail(raw: string): string {
  const email = raw.trim().toLowerCase();
  if (!SYNTHETIC_EMAIL.test(email)) {
    throw new Error(`El correo de la semilla debe terminar en @hubly.test (recibido: «${raw}»).`);
  }
  return email;
}

export function assertSeedPassword(password: string): string {
  if (password.length < 8 || password.length > 128) {
    throw new Error("La contraseña de la semilla debe tener entre 8 y 128 caracteres.");
  }
  return password;
}

const sql = (value: string) => `'${value.replaceAll("'", "''")}'`;

export interface SeedSqlInput {
  email: string;
  passwordHash: string;
  /** Identificadores candidatos: se usan solo si el usuario o el espacio aún no existen. */
  userId: string;
  accountId: string;
  personalWorkspaceId: string;
  agencyWorkspaceId: string;
  nowIso: string;
  nowMs: number;
}

/**
 * SQL idempotente: si el usuario ya existe lo reutiliza, confirma su correo, restablece su contraseña de credencial
 * y solo crea el espacio personal o la agencia de prueba si faltan.
 */
export function buildSeedSql(input: SeedSqlInput): string {
  const email = sql(assertSyntheticEmail(input.email));
  const userIdOf = `(SELECT id FROM user WHERE email = ${email})`;
  const now = sql(input.nowIso);
  return [
    `INSERT OR IGNORE INTO user (id, name, email, email_verified, display_name, created_at, updated_at)
     VALUES (${sql(input.userId)}, 'Piloto Local', ${email}, 1, 'Piloto Local', ${input.nowMs}, ${input.nowMs});`,
    `UPDATE user SET email_verified = 1, updated_at = ${input.nowMs} WHERE email = ${email};`,
    `INSERT INTO account (id, account_id, provider_id, user_id, password, created_at, updated_at)
     SELECT ${sql(input.accountId)}, id, 'credential', id, ${sql(input.passwordHash)}, ${input.nowMs}, ${input.nowMs}
     FROM user WHERE email = ${email}
     ON CONFLICT (provider_id, account_id) DO UPDATE SET password = excluded.password, updated_at = excluded.updated_at;`,
    `INSERT INTO workspaces (id, name, slug, kind, created_at, updated_at)
     SELECT ${sql(input.personalWorkspaceId)}, 'Mi Espacio', ${sql(`workspace-${input.personalWorkspaceId.replaceAll("-", "").slice(0, 12)}`)}, 'personal', ${now}, ${now}
     WHERE NOT EXISTS (SELECT 1 FROM workspaces w JOIN workspace_members wm ON wm.workspace_id = w.id
                       WHERE wm.user_id = ${userIdOf} AND w.kind = 'personal');`,
    `INSERT OR IGNORE INTO workspace_members (workspace_id, user_id, role, created_at)
     SELECT id, ${userIdOf}, 'owner', ${now} FROM workspaces WHERE id = ${sql(input.personalWorkspaceId)};`,
    `INSERT INTO workspaces (id, name, slug, kind, created_at, updated_at)
     SELECT ${sql(input.agencyWorkspaceId)}, ${sql(SEED_AGENCY_NAME)}, ${sql(`agency-${input.agencyWorkspaceId.slice(0, 8)}`)}, 'agency', ${now}, ${now}
     WHERE NOT EXISTS (SELECT 1 FROM workspaces w JOIN workspace_members wm ON wm.workspace_id = w.id
                       WHERE wm.user_id = ${userIdOf} AND wm.role = 'owner' AND w.kind = 'agency' AND w.name = ${sql(SEED_AGENCY_NAME)});`,
    `INSERT OR IGNORE INTO workspace_members (workspace_id, user_id, role, created_at)
     SELECT id, ${userIdOf}, 'owner', ${now} FROM workspaces WHERE id = ${sql(input.agencyWorkspaceId)};`,
  ].join("\n");
}

/** Consulta los espacios sembrados (personal primero) para escribirlos en las listas de pilotos. */
export function buildSeededWorkspacesQuery(email: string): string {
  const safe = sql(assertSyntheticEmail(email));
  return `SELECT w.id, w.kind FROM workspaces w JOIN workspace_members wm ON wm.workspace_id = w.id
    JOIN user u ON u.id = wm.user_id
    WHERE u.email = ${safe} AND wm.role = 'owner' AND (w.kind = 'personal' OR w.name = ${sql(SEED_AGENCY_NAME)})
    ORDER BY CASE WHEN w.kind = 'personal' THEN 0 ELSE 1 END, w.created_at ASC;`;
}

export interface SeededWorkspaces {
  personalId: string;
  agencyId: string;
}

export interface DevVarsUpdate extends SeededWorkspaces {
  /** Se usa solo si `.dev.vars` aún no define `BETTER_AUTH_SECRET`. */
  generatedSecret: string;
}

const ENV_LINE = /^\s*([A-Z0-9_]+)\s*=(.*)$/;

const unquote = (value: string) => value.trim().replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1");

/**
 * Fusiona `.dev.vars` sin perder lo que ya tenía: añade los UUID a las listas de pilotos (sin duplicar)
 * y solo completa las variables locales básicas que falten. Nunca toca otros secretos.
 */
export function mergeDevVars(existing: string, update: DevVarsUpdate): string {
  const lines = existing.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  const indexOf = new Map<string, number>();
  lines.forEach((line, i) => {
    const match = ENV_LINE.exec(line);
    if (match?.[1]) indexOf.set(match[1], i);
  });

  const setValue = (key: string, value: string) => {
    const line = `${key}=${value}`;
    const i = indexOf.get(key);
    if (i === undefined) {
      indexOf.set(key, lines.push(line) - 1);
    } else {
      lines[i] = line;
    }
  };
  const currentValue = (key: string) => {
    const i = indexOf.get(key);
    const match = i === undefined ? null : ENV_LINE.exec(lines[i] ?? "");
    return match ? unquote(match[2] ?? "") : "";
  };
  const setIfMissing = (key: string, value: string) => {
    if (!currentValue(key)) setValue(key, value);
  };
  const addToList = (key: string, ids: string[]) => {
    const merged = currentValue(key).split(",").map((entry) => entry.trim()).filter(Boolean);
    for (const id of ids) {
      if (!merged.some((entry) => entry.toLowerCase() === id.toLowerCase())) merged.push(id);
    }
    setValue(key, merged.join(","));
  };

  if (lines.length === 0) lines.push("# Solo desarrollo local (ignorado por Git). Nunca claves de producción.");
  setIfMissing("SITE_URL", LOCAL_SITE_URL);
  setIfMissing("NEXT_PUBLIC_SITE_URL", LOCAL_SITE_URL);
  setIfMissing("EMAIL_PROVIDER", "memory");
  setIfMissing("BETTER_AUTH_SECRET", update.generatedSecret);
  addToList("HUBLY_CONTENT_PILOT_WORKSPACE_IDS", [update.personalId, update.agencyId]);
  addToList("HUBLY_CHAT_PILOT_WORKSPACE_IDS", [update.agencyId]);
  return `${lines.join("\n")}\n`;
}

/** Argumentos de Wrangler: siempre `--local`. El script no ofrece ninguna forma de apuntar a una base remota. */
export function wranglerD1Args(command: "migrations" | "execute", file?: string): string[] {
  const base = ["--local", "--config", "wrangler.jsonc"];
  if (command === "migrations") return ["d1", "migrations", "apply", "DB", ...base];
  if (!file) throw new Error("Falta el archivo SQL");
  return ["d1", "execute", "DB", ...base, "--file", file, "--json"];
}

function runWrangler(webDir: string, args: string[], captureJson = false): string {
  // Node ejecuta el CLI de Wrangler directamente: sin `shell`, los argumentos nunca pasan por un intérprete de comandos.
  // `wrangler` no exporta `./bin/wrangler.js` en `exports`, así que se ubica en el `node_modules` de apps/web.
  const wranglerCli = join(webDir, "node_modules", "wrangler", "bin", "wrangler.js");
  if (!existsSync(wranglerCli)) throw new Error("No se encontró Wrangler; ejecuta «pnpm install» primero.");
  const result = spawnSync(process.execPath, [wranglerCli, ...args], {
    cwd: webDir,
    encoding: "utf8",
    // Sin preguntas interactivas de Wrangler: la base es local y desechable.
    env: { ...process.env, CI: "true" },
    stdio: captureJson ? ["ignore", "pipe", "inherit"] : "inherit",
  });
  if (result.status !== 0) {
    throw new Error(`wrangler ${args.slice(0, 3).join(" ")} falló (código ${result.status ?? "desconocido"}).`);
  }
  return result.stdout ?? "";
}

/**
 * Lee el archivo si existe; si no, devuelve "". Sin `existsSync` previo: comprobar y luego leer abre una carrera
 * de sistema de archivos (CodeQL `js/file-system-race`).
 */
export function readOptionalFile(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

function parseSeededWorkspaces(stdout: string): SeededWorkspaces {
  const start = stdout.indexOf("[");
  const parsed = JSON.parse(stdout.slice(start)) as Array<{ results?: Array<{ id: string; kind: string }> }>;
  const rows = parsed.flatMap((entry) => entry.results ?? []);
  const personalId = rows.find((row) => row.kind === "personal")?.id;
  const agencyId = rows.find((row) => row.kind === "agency")?.id;
  if (!personalId || !agencyId) throw new Error("No se encontraron los espacios sembrados en la base local.");
  return { personalId, agencyId };
}

async function main() {
  const { values } = parseArgs({
    options: {
      email: { type: "string", default: DEFAULT_SEED_EMAIL },
      password: { type: "string", default: DEFAULT_SEED_PASSWORD },
    },
  });
  const email = assertSyntheticEmail(values.email);
  const password = assertSeedPassword(values.password);
  const webDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const { hashPassword } = await import("better-auth/crypto");

  console.log("1/3 Aplicando migraciones en la D1 local…");
  runWrangler(webDir, wranglerD1Args("migrations"));

  console.log(`2/3 Sembrando ${email}, su espacio personal y «${SEED_AGENCY_NAME}»…`);
  const tmp = mkdtempSync(join(tmpdir(), "hubly-seed-"));
  let seeded: SeededWorkspaces;
  try {
    const seedFile = join(tmp, "seed.sql");
    writeFileSync(seedFile, buildSeedSql({
      email,
      passwordHash: await hashPassword(password),
      userId: randomUUID(),
      accountId: randomUUID(),
      personalWorkspaceId: randomUUID(),
      agencyWorkspaceId: randomUUID(),
      nowIso: new Date().toISOString(),
      nowMs: Date.now(),
    }));
    runWrangler(webDir, wranglerD1Args("execute", seedFile), true);
    const queryFile = join(tmp, "query.sql");
    writeFileSync(queryFile, buildSeededWorkspacesQuery(email));
    seeded = parseSeededWorkspaces(runWrangler(webDir, wranglerD1Args("execute", queryFile), true));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  console.log("3/3 Activando los pilotos en apps/web/.dev.vars…");
  const devVarsPath = join(webDir, ".dev.vars");
  writeFileSync(devVarsPath, mergeDevVars(readOptionalFile(devVarsPath), { ...seeded, generatedSecret: randomBytes(48).toString("base64") }));

  console.log(`
Listo. Arranca (o reinicia) el servidor con «pnpm dev» y entra en ${LOCAL_SITE_URL}/login
  Correo:      ${email}
  Contraseña:  ${password}   (solo local)
  Personal:    ${seeded.personalId}  → /calendario y /clientes
  Agencia:     ${seeded.agencyId}  → además /chat
`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
