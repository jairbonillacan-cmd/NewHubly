import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as ui from "./index";

const currentDir = fileURLToPath(new URL(".", import.meta.url));
const primitivesPath = resolve(currentDir, "heroui-primitives.ts");
const indexPath = resolve(currentDir, "index.ts");

const EXPECTED_PRIMITIVES = [
  "Alert",
  "Button",
  "Card",
  "Checkbox",
  "Chip",
  "EmptyState",
  "Input",
  "Kbd",
  "Label",
  "ListBox",
  "SearchField",
  "Select",
  "Switch",
  "Tabs",
  "TextArea",
  "TextField",
] as const;

describe("frontera use client de primitivas HeroUI en @hubly/ui (ADR 0015, issue 332)", () => {
  it("declara 'use client' en la línea 1 de heroui-primitives.ts y reexporta los componentes desde index.ts", () => {
    const primitivesSource = readFileSync(primitivesPath, "utf8");
    const firstLine = primitivesSource.split(/\r?\n/, 1)[0]?.trim();
    expect(firstLine).toBe('"use client";');

    const indexSource = readFileSync(indexPath, "utf8");
    expect(indexSource).toContain('from "./heroui-primitives"');
    expect(indexSource).not.toMatch(/export\s*\{[^}]*\}\s*from\s*["']@heroui\/react["']/);
    expect(indexSource).toMatch(/export\s+type\s*\{[^}]*\}\s*from\s*["']@heroui\/react["']/);

    for (const name of EXPECTED_PRIMITIVES) {
      expect(ui[name], `Primitiva ${name} debe seguir exportándose desde @hubly/ui`).toBeDefined();
    }
  });
});
