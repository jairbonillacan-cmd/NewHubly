import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const workflowsDir = resolve(repoRoot, ".github/workflows");
const ciPath = resolve(workflowsDir, "ci.yml");
const d1Path = resolve(workflowsDir, "d1-produccion.yml");
const legacySupabasePath = resolve(workflowsDir, "supabase-produccion.yml");
const SHA_USES_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._/-]+@[0-9a-f]{40}$/;

function stripYamlComments(content) {
  return content.split(/\r?\n/).filter((line) => !/^\s*#/.test(line)).join("\n");
}

function extractRunBlocks(content) {
  const lines = content.split(/\r?\n/);
  const blocks = [];
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^(\s*)(?:-\s+)?run:\s*(.+)$/.exec(lines[i]);
    if (!m) continue;
    const rhs = m[2].trim();
    if (!["|", "|-", ">"].includes(rhs)) {
      blocks.push(rhs);
      continue;
    }
    const baseIndent = m[1].length + (lines[i].trimStart().startsWith("-") ? 2 : 0);
    const body = [];
    for (let j = i + 1; j < lines.length; j += 1) {
      const ln = lines[j];
      if (ln.trim() !== "" && ln.length - ln.trimStart().length <= baseIndent) break;
      body.push(ln);
      i = j;
    }
    blocks.push(body.join("\n"));
  }
  return blocks;
}

function extractHeredoc(content, marker = "EOF") {
  const lines = content.split(/\r?\n/);
  const start = lines.findIndex((ln) => ln.includes(`<<'${marker}'`));
  const end = start === -1 ? -1 : lines.findIndex((ln, idx) => idx > start && ln.trim() === marker);
  if (end === -1) return null;
  const indent = lines[end].length - lines[end].trimStart().length;
  return lines.slice(start + 1, end).map((ln) => (ln.startsWith(" ".repeat(indent)) ? ln.slice(indent) : ln)).join("\n");
}

function evalNodeSnippet(script, { argv, cwd }) {
  expect(script.startsWith('import { readFileSync } from "node:fs";')).toBe(true);
  const body = script.replace(/^import \{ readFileSync \} from "node:fs";\r?\n/, "");
  const exitSignal = Symbol("exit");
  let status = 0;
  let stderr = "";
  const scopedRead = (p, enc) => readFileSync(resolve(cwd, p), enc);
  const fakeProcess = { argv: ["node", "script.mjs", ...argv], exit(c = 0) { status = c; throw exitSignal; } };
  const fakeConsole = { log() {}, error(...args) { stderr += `${args.join(" ")}\n`; } };
  try {
    new Function("readFileSync", "process", "console", body)(scopedRead, fakeProcess, fakeConsole);
  } catch (err) {
    if (err !== exitSignal) throw err;
  }
  return { status, stderr };
}

describe("Workflows de GitHub Actions para Cloudflare (Issue #336)", () => {
  const ciRaw = readFileSync(ciPath, "utf8");
  const d1Raw = readFileSync(d1Path, "utf8");

  it("elimina supabase-produccion.yml y cumple invariantes de seguridad en ci.yml y d1-produccion.yml", () => {
    expect(existsSync(legacySupabasePath)).toBe(false);
    expect(existsSync(ciPath)).toBe(true);
    expect(existsSync(d1Path)).toBe(true);

    for (const raw of [ciRaw, d1Raw]) {
      expect(raw).not.toContain("\t");
      const code = stripYamlComments(raw);
      expect(code).toMatch(/^permissions:\r?\n  contents: read$/m);
      expect(code).not.toContain("continue-on-error");
      expect(code).not.toContain("|| true");
      expect(code).not.toContain("write-all");

      const uses = [...code.matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1]);
      expect(uses.length).toBeGreaterThan(0);
      for (const ref of uses) expect(ref).toMatch(SHA_USES_RE);
      for (const block of extractRunBlocks(raw)) expect(block).not.toMatch(/\$\{\{\s*(inputs|github\.event)\./);
    }
  });

  it("conserva los jobs protegidos de ci.yml y valida vinext + presupuesto < 3 MiB gzip", () => {
    for (const job of ["install", "lint", "typecheck", "boundaries", "test", "build", "secrets", "audit"]) {
      expect(ciRaw).toMatch(new RegExp(`^  ${job}:\\r?\\n    name: ${job}$`, "m"));
    }

    const buildSection = ciRaw.slice(ciRaw.indexOf("  build:"), ciRaw.indexOf("  secrets:"));
    expect(buildSection).not.toContain("secrets.");
    for (const expected of [
      "pnpm build",
      "pnpm --filter @hubly/web build:vinext",
      "pnpm --filter @hubly/web deploy:dry-run",
      "CLOUDFLARE_ENV=production pnpm --filter @hubly/web build:vinext",
      "CLOUDFLARE_ENV=production pnpm --filter @hubly/web deploy:dry-run",
      "hubly-web",
      "hubly-web-prod",
    ]) {
      expect(buildSection).toContain(expected);
    }

    const script = extractHeredoc(buildSection);
    expect(script).toBeTruthy();

    const dir = mkdtempSync(join(tmpdir(), "hubly-ci-bundle-"));
    try {
      const scriptPath = join(dir, "check-bundle.mjs");
      const logPath = join(dir, "dry-run.log");
      mkdirSync(join(dir, "apps/web/dist/server"), { recursive: true });
      writeFileSync(scriptPath, script, "utf8");
      writeFileSync(join(dir, "apps/web/dist/server/wrangler.json"), JSON.stringify({ name: "hubly-web" }), "utf8");
      writeFileSync(logPath, "Total Upload: 3191.37 KiB / gzip: 920.76 KiB\n", "utf8");
      expect(spawnSync(process.execPath, [scriptPath, logPath, "hubly-web"], { cwd: dir, encoding: "utf8" }).status).toBe(0);

      const cases = [
        ["Total Upload: 3191.37 KiB / gzip: 920.76 KiB\n", "hubly-web", "hubly-web", 0],
        ["\u001b[32mTotal Upload: 3191.37 KiB / gzip: 920.78 KiB\u001b[0m\n", "hubly-web-prod", "hubly-web-prod", 0],
        ["Total Upload: 900 B / gzip: 512 B\n", "hubly-web", "hubly-web", 0],
        ["Total Upload: 8.50 MiB / gzip: 2.99 MiB\n", "hubly-web", "hubly-web", 0],
        ["Total Upload: 10.00 MiB / gzip: 3.00 MiB\n", "hubly-web", "hubly-web", 1],
        ["Total Upload: 10.00 MiB / gzip: 3072 KiB\n", "hubly-web", "hubly-web", 1],
        ["Total Upload: 10.00 MiB / gzip: 3072.01 KiB\n", "hubly-web", "hubly-web", 1],
        ["Total Upload: 4.00 MB / gzip: 3.20 MB\n", "hubly-web", "hubly-web", 1],
        ["Total Upload: 100 KiB / gzip: 0 B\n", "hubly-web", "hubly-web", 1],
        ["--dry-run: exiting now.\n", "hubly-web", "hubly-web", 1],
        ["Total Upload: 3191.37 KiB / gzip: 920.76 KiB\n", "hubly-web-prod", "hubly-web", 1],
      ];
      for (const [logText, expectedName, actualName, status] of cases) {
        writeFileSync(join(dir, "apps/web/dist/server/wrangler.json"), JSON.stringify({ name: actualName }), "utf8");
        writeFileSync(logPath, logText, "utf8");
        expect(evalNodeSnippet(script, { argv: [logPath, expectedName], cwd: dir }).status).toBe(status);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("endurece d1-produccion.yml con ADR 0013, aprobación humana y validación fail-closed de wrangler.jsonc", () => {
    expect(d1Raw).not.toContain("refs/heads/main");
    for (const expected of [
      "name: Migraciones de D1 en producción",
      "group: d1-produccion",
      "cancel-in-progress: false",
      "if: github.ref == 'refs/heads/produccion'",
      "EXPECTED_SHA: ${{ inputs.sha_simulado }}",
      "^[0-9a-f]{40}$",
      'test "$EXPECTED_SHA" = "$GITHUB_SHA"',
      "required_reviewers",
      "custom_branch_policies == true",
      "environment: production",
      "persist-credentials: false",
      "wrangler d1 migrations list DB --remote --env production --config wrangler.jsonc",
      "wrangler d1 migrations apply DB --remote --env production --config wrangler.jsonc --force < /dev/null",
      "No migrations to apply!",
    ]) {
      expect(d1Raw).toContain(expected);
    }

    const script = extractHeredoc(d1Raw);
    expect(script).toBeTruthy();

    const dir = mkdtempSync(join(tmpdir(), "hubly-d1-wf-"));
    try {
      const realPath = resolve(repoRoot, "apps/web/wrangler.jsonc");
      const realConfig = readFileSync(realPath, "utf8");
      const withProdDbId = (id) =>
        realConfig.replace(/("database_name":\s*"hubly-prod"[\s\S]*?"database_id":\s*")[^"]*(")/, `$1${id}$2`);

      // Ejecución real en subproceso ESM sobre apps/web/wrangler.jsonc (sin romper "https://hubly.mx")
      const realRes = spawnSync(process.execPath, ["--input-type=module", "-", realPath], { input: script, encoding: "utf8" });
      expect(realRes.stderr).not.toContain("SyntaxError");
      if (realRes.status !== 0) expect(realRes.stderr).toContain("placeholder");

      const placeholderPath = join(dir, "placeholder.jsonc");
      writeFileSync(placeholderPath, withProdDbId("00000000-0000-0000-0000-000000000000"), "utf8");
      const placeholderRes = evalNodeSnippet(script, { argv: [placeholderPath], cwd: dir });
      expect(placeholderRes.status).toBe(1);
      expect(placeholderRes.stderr).toContain("placeholder");

      const validPath = join(dir, "valid.jsonc");
      writeFileSync(validPath, withProdDbId("550e8400-e29b-41d4-a716-446655440000"), "utf8");
      expect(evalNodeSnippet(script, { argv: [validPath], cwd: dir }).status).toBe(0);

      const badUuidPath = join(dir, "bad-uuid.jsonc");
      writeFileSync(badUuidPath, JSON.stringify({ env: { production: { d1_databases: [{ binding: "DB", database_id: "not-a-uuid" }] } } }), "utf8");
      expect(evalNodeSnippet(script, { argv: [badUuidPath], cwd: dir }).status).toBe(1);

      const badBindingPath = join(dir, "bad-binding.jsonc");
      writeFileSync(
        badBindingPath,
        JSON.stringify({ env: { production: { d1_databases: [{ binding: "OTHER", database_id: "550e8400-e29b-41d4-a716-446655440000" }] } } }),
        "utf8",
      );
      expect(evalNodeSnippet(script, { argv: [badBindingPath], cwd: dir }).status).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
