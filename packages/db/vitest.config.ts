import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    exclude: ["tests/d1-*.test.ts", "**/node_modules/**"],
  },
});
