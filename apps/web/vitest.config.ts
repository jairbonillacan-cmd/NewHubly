import { defineConfig } from "vitest/config";

/**
 * Las pruebas de web montan Better Auth real sobre D1 (hash de contraseñas incluido) y React con happy-dom. Con
 * `pnpm test` en paralelo (turbo) superan a menudo los 5 s por defecto sin fallar de verdad, así que el margen vive aquí
 * para todo el paquete y no como `{ timeout }` en cada archivo. Un cuelgue real sigue fallando a los 30 s.
 */
const MARGEN_BAJO_CARGA_MS = 30_000;

export default defineConfig({
  test: {
    setupFiles: ["./vitest.setup.ts"],
    testTimeout: MARGEN_BAJO_CARGA_MS,
    hookTimeout: MARGEN_BAJO_CARGA_MS,
  },
});
