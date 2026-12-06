import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Corrections as Code (Codex en #359): los comandos de despliegue del runbook deben seleccionar el entorno en la
// propia invocación de Wrangler y no saltarse el config que genera `vite build` (`.wrangler/deploy/config.json`).
const repoRoot = resolve(fileURLToPath(new URL(".", import.meta.url)), "../..");
const runbook = readFileSync(resolve(repoRoot, "docs/operacion/despliegue-cloudflare.md"), "utf8");

const deployCommands = [...runbook.matchAll(/`([^`]*wrangler (?:deploy|versions upload)[^`]*)`/g)].map((m) => m[1]);

describe("runbook de despliegue Cloudflare (docs/operacion/despliegue-cloudflare.md)", () => {
  it("documenta comandos de despliegue", () => {
    expect(deployCommands.length).toBeGreaterThan(0);
  });

  it("nunca pasa --config wrangler.jsonc a deploy/versions upload (saltaría el bundle de vinext)", () => {
    for (const cmd of deployCommands) {
      expect(cmd, cmd).not.toMatch(/--config\s+wrangler\.jsonc/);
    }
  });

  it("todo deploy de producción selecciona el entorno con CLOUDFLARE_ENV=production en la misma invocación", () => {
    const production = deployCommands.filter((cmd) => /production|hubly-web-prod/.test(cmd) || /--env production/.test(cmd));
    for (const cmd of production) {
      expect(cmd, cmd).toMatch(/CLOUDFLARE_ENV=production\s+pnpm .*wrangler (?:deploy|versions upload)/);
      expect(cmd, cmd).not.toMatch(/--env production/);
    }
  });
});
