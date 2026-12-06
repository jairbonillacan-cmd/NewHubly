import { readdirSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as ui from "./index";

const currentDir = fileURLToPath(new URL(".", import.meta.url));
const primitivesPath = resolve(currentDir, "heroui-primitives.ts");
const indexPath = resolve(currentDir, "index.ts");

function collectSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectSourceFiles(fullPath));
      continue;
    }
    if (!/\.(?:ts|tsx)$/.test(entry.name)) continue;
    if (/\.(?:test|stories)\.(?:ts|tsx)$/.test(entry.name) || entry.name.endsWith(".d.ts")) continue;
    results.push(fullPath);
  }
  return results;
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\r\n]*/g, "");
}

function hasRuntimeHerouiImport(source: string): boolean {
  const clean = stripComments(source);
  if (/(?:import|require)\s*\(\s*["']@heroui\/react(?:\/[^"']*)?["']\s*\)/.test(clean)) {
    return true;
  }
  if (/(?:^|[;\r\n])\s*import\s+["']@heroui\/react(?:\/[^"']*)?["']/.test(clean)) {
    return true;
  }
  const statementPattern = /(?:^|[;\r\n])\s*(?:import|export)\s+(?!type\b)(\*(?:\s+as\s+\w+)?|\{[^;{}]*\}|\w+(?:\s*,\s*(?:\*\s+as\s+\w+|\{[^;{}]*\}))?)\s+from\s+["']@heroui\/react(?:\/[^"']*)?["']/g;
  for (const match of clean.matchAll(statementPattern)) {
    const clause = (match[1] ?? "").trim();
    if (clause.startsWith("{") && clause.endsWith("}")) {
      const specifiers = clause
        .slice(1, -1)
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
      if (specifiers.length > 0 && specifiers.every((specifier) => /^type\s+/.test(specifier))) {
        continue;
      }
    }
    return true;
  }
  return false;
}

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

  it("exige 'use client' en la línea 1 de cualquier módulo de packages/ui/src que importe en tiempo de ejecución desde @heroui/react", () => {
    const sourceFiles = collectSourceFiles(currentDir);
    expect(sourceFiles.length).toBeGreaterThan(20);

    const offenders: string[] = [];
    for (const filePath of sourceFiles) {
      const source = readFileSync(filePath, "utf8");
      const firstLine = source.split(/\r?\n/, 1)[0]?.trim();
      const hasUseClient = firstLine === '"use client";' || firstLine === "'use client';";
      if (!hasUseClient && hasRuntimeHerouiImport(source)) {
        offenders.push(relative(currentDir, filePath).replace(/\\/g, "/"));
      }
    }

    expect(offenders).toEqual([]);
  });
});
