#!/usr/bin/env node
// Postgres local igual al de CI (issue 308). La imagen y el SQL de arranque se leen de `.github/workflows/ci.yml`,
// así no hay una segunda copia que se desincronice ni hace falta tocar el workflow (riesgo:alto).
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const CI_WORKFLOW = resolve(root, ".github/workflows/ci.yml");
export const MIGRATIONS_DIR = resolve(root, "supabase/migrations");
export const CONTAINER = "hubly-postgres-local";
export const PORT = 54322;
export const PASSWORD = "postgres";
export const DATABASE_URL = `postgresql://postgres:${PASSWORD}@127.0.0.1:${PORT}/postgres`;

/** Extrae del workflow la imagen del servicio Postgres y los bloques `Bootstrap` (psql con heredoc) en orden. */
export function parseCiDatabase(workflow) {
  const text = workflow.replace(/\r\n/g, "\n");
  const image = /services:\s*\n\s*postgres:\s*\n\s*image:\s*(\S+)/.exec(text)?.[1];
  if (!image) throw new Error("No se encontró la imagen del servicio postgres en ci.yml.");
  const bootstraps = [];
  const block = /- name: (Bootstrap[^\n]*)\n\s*run: \|\n( *)psql [^\n]*-U (\S+)[^\n]*<< 'EOF'\n([\s\S]*?)\n\s*EOF\n/g;
  for (const [, name, indent, user, body] of text.matchAll(block)) {
    const sql = body.split("\n").map((line) => (line.startsWith(indent) ? line.slice(indent.length) : line.trimStart())).join("\n");
    bootstraps.push({ name: name.trim(), user, sql: `${sql}\n` });
  }
  if (bootstraps.length === 0) throw new Error("No se encontraron pasos «Bootstrap» con psql y heredoc en ci.yml.");
  return { image, bootstraps };
}

/** Migraciones en orden de nombre, como `ls supabase/migrations/*.sql | sort` en CI. */
export function listMigrations(dir = MIGRATIONS_DIR) {
  return readdirSync(dir).filter((file) => file.endsWith(".sql")).sort().map((file) => resolve(dir, file));
}

function docker(args, options = {}) {
  const result = spawnSync("docker", args, { encoding: "utf8", ...options });
  if (result.error) throw new Error(`No se pudo ejecutar docker: ${result.error.message}. ¿Está instalado y en el PATH?`);
  return result;
}

function psql(user, sql) {
  const result = docker(
    ["exec", "-i", "-e", `PGPASSWORD=${PASSWORD}`, CONTAINER, "psql", "-h", "127.0.0.1", "-U", user, "-d", "postgres", "-q", "-v", "ON_ERROR_STOP=1"],
    { input: sql },
  );
  return result;
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function waitUntilReady() {
  // La imagen de Supabase acepta conexiones antes de terminar su propio arranque: se espera a que supabase_admin entre.
  for (let attempt = 0; attempt < 90; attempt += 1) {
    if (psql("supabase_admin", "select 1;").status === 0) return;
    sleep(1000);
  }
  throw new Error("Postgres no respondió en 90 s. Revisa `docker logs hubly-postgres-local`.");
}

function run(step, user, sql) {
  const result = psql(user, sql);
  if (result.status !== 0) throw new Error(`Falló «${step}»:\n${result.stderr || result.stdout}`);
}

function up() {
  const { image, bootstraps } = parseCiDatabase(readFileSync(CI_WORKFLOW, "utf8"));
  const exists = docker(["container", "inspect", CONTAINER], { stdio: "ignore" }).status === 0;
  if (exists) throw new Error(`El contenedor ${CONTAINER} ya existe. Usa \`pnpm db:local reset\` para empezar de cero.`);
  console.log(`Levantando ${image} en 127.0.0.1:${PORT}…`);
  // Solo en loopback: la contraseña es la de CI y no debe quedar expuesta en la red local.
  const started = docker(["run", "-d", "--name", CONTAINER, "-e", `POSTGRES_PASSWORD=${PASSWORD}`, "-p", `127.0.0.1:${PORT}:5432`, image]);
  if (started.status !== 0) throw new Error(`docker run falló:\n${started.stderr}`);
  waitUntilReady();
  for (const { name, user, sql } of bootstraps) {
    console.log(`→ ${name}`);
    run(name, user, sql);
  }
  for (const file of listMigrations()) {
    console.log(`→ ${file.slice(MIGRATIONS_DIR.length + 1)}`);
    // Con core.autocrlf la copia de Windows trae CRLF; CI aplica LF, y los cuerpos `$$` guardarían el `\r`.
    run(file, "postgres", readFileSync(file, "utf8").replace(/\r\n/g, "\n"));
  }
  console.log(`\nListo. Para las pruebas:\n  DATABASE_URL=${DATABASE_URL}`);
}

function down() {
  const removed = docker(["rm", "-f", CONTAINER], { stdio: "ignore" }).status === 0;
  console.log(removed ? `Contenedor ${CONTAINER} eliminado.` : `No había contenedor ${CONTAINER}.`);
}

function plan() {
  const { image, bootstraps } = parseCiDatabase(readFileSync(CI_WORKFLOW, "utf8"));
  console.log(`-- Imagen: ${image}`);
  for (const { name, user, sql } of bootstraps) console.log(`\n-- ${name} (como ${user})\n${sql}`);
  for (const file of listMigrations()) console.log(`-- Migración (como postgres): ${file.slice(MIGRATIONS_DIR.length + 1)}`);
}

const commands = { up, down, reset: () => { down(); up(); }, plan };

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const name = process.argv[2] ?? "";
  // Object.hasOwn: `toString` o `constructor` no deben resolverse por el prototipo.
  const command = Object.hasOwn(commands, name) ? commands[name] : undefined;
  if (!command) {
    console.error("Uso: pnpm db:local <up|down|reset|plan>");
    process.exit(2);
  }
  try {
    command();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
