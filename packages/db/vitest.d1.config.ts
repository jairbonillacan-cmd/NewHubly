import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const currentDir = dirname(fileURLToPath(import.meta.url));

export default defineConfig(async () => {
  const migrations = await readD1Migrations(resolve(currentDir, "migrations"));
  return {
    resolve: {
      alias: {
        "server-only": resolve(currentDir, "node_modules/server-only/empty.js"),
      },
    },
    plugins: [
      cloudflareTest({
        miniflare: {
          compatibilityDate: "2026-12-05",
          compatibilityFlags: ["nodejs_compat"],
          d1Databases: ["DB"],
          bindings: { TEST_MIGRATIONS: migrations },
        },
      }),
    ],
    test: {
      include: ["tests/d1-*.test.ts"],
      // D1 real en Miniflare: con la suite completa en paralelo las pruebas superan los 5 s por defecto sin fallar de verdad.
      testTimeout: 30_000,
      hookTimeout: 30_000,
    },
  };
});
