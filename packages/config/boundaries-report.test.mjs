import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ALLOWED_UI_EMAIL_DOMAINS,
  RETIRED_APP_ROUTES,
  RETIRED_BROWSER_STORAGE_KEYS,
  SAFE_BROWSER_PREFERENCE_KEY_RE,
  evaluateCruise,
  findBrowserStorageAndTokenViolations,
  findClientDatabaseViolations,
  findHardcodedTenantViolations,
  findHeroUiCodeViolations,
  findHeroUiCssViolations,
  findHeroUiManifestViolations,
  findOrphanRouteViolations,
  findPublicApprovalSessionIsolationViolations,
  findRawErrorLogViolations,
  findSqlReplaceViolations,
  stripTrailingDynamicSegments,
  findUndefinedCssTokenViolations,
  findUnsanitizedHtmlViolations,
  listProjectFiles,
  routePathFromAppFile,
} from "./boundaries-report.mjs";

const mod = (source) => ({ source });
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const RAW_CSS_VALUE_RE =
  /(#[0-9a-fA-F]{3,8}\b|\b(rgb|rgba|hsl|hsla|oklch|lab|lch)\(|\b[0-9]+(\.[0-9]+)?(px|rem|em|vh|vw|vmin|vmax|dvh|svh|lvh|dvw|svw|lvw|ch)\b)/;

function listCssFiles(dir) {
  const entries = readdirSync(dir, { withFileTypes: true });
  return entries.flatMap((entry) => {
    if (["node_modules", ".next", ".turbo", "dist", ".wrangler", ".vinext", ".cloudflare"].includes(entry.name)) return [];
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) return listCssFiles(full);
    return entry.name.endsWith(".css") ? [full] : [];
  });
}

export function findCssRawViolations(files) {
  const violations = [];
  for (const file of files) {
    const rel = relative(repoRoot, file).replaceAll("\\", "/");
    if (rel === "packages/ui/src/tokens.css") continue;
    const stripped = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const match = RAW_CSS_VALUE_RE.exec(stripped);
    if (match) violations.push(`${rel}: valor suelto "${match[0]}"`);
  }
  return violations;
}

export const findHeroUiViolations = findHeroUiCodeViolations;

describe("evaluateCruise", () => {
  it("acepta un análisis que cubre todos los paquetes sin violaciones", () => {
    const result = { modules: [mod("apps/web/src/app/page.tsx"), mod("packages/db/src/index.ts")], summary: { violations: [] } };
    expect(evaluateCruise(result, ["apps/web", "packages/db"])).toEqual([]);
  });

  it("falla si no se analizó ningún módulo (verde falso)", () => {
    expect(evaluateCruise({ modules: [], summary: { violations: [] } }, ["apps/web"])).toEqual([
      "dependency-cruiser no analizó ningún módulo",
      "sin módulos analizados en apps/web",
    ]);
  });

  it("falla si un paquete quedó sin analizar", () => {
    const result = { modules: [mod("apps/web/src/app/page.tsx")], summary: { violations: [] } };
    expect(evaluateCruise(result, ["apps/web", "packages/domain"])).toEqual(["sin módulos analizados en packages/domain"]);
  });

  it("no confunde un prefijo con otro paquete", () => {
    const result = { modules: [mod("packages/domainx/src/index.ts")], summary: { violations: [] } };
    expect(evaluateCruise(result, ["packages/domain"])).toEqual(["sin módulos analizados en packages/domain"]);
  });

  it("reporta las violaciones de severidad error", () => {
    const result = {
      modules: [mod("apps/web/src/app/page.tsx")],
      summary: { violations: [{ from: "apps/web/src/app/page.tsx", to: "packages/db/src/index.ts", rule: { name: "web", severity: "error" } }] },
    };
    expect(evaluateCruise(result, ["apps/web"])).toEqual(["web: apps/web/src/app/page.tsx → packages/db/src/index.ts"]);
  });

  it("reporta violaciones de dependencia directa hacia @heroui fuera de packages/ui", () => {
    const result = {
      modules: [mod("apps/web/src/app/page.tsx")],
      summary: {
        violations: [
          {
            from: "apps/web/src/app/page.tsx",
            to: "@heroui/react",
            rule: { name: "heroui-solo-en-ui", severity: "error" },
          },
        ],
      },
    };
    expect(evaluateCruise(result, ["apps/web"])).toEqual([
      "heroui-solo-en-ui: apps/web/src/app/page.tsx → @heroui/react",
    ]);
  });

  it("reporta violaciones de importación de HeroUI Pro en cualquier paquete", () => {
    const result = {
      modules: [mod("packages/ui/src/index.ts")],
      summary: {
        violations: [
          {
            from: "packages/ui/src/index.ts",
            to: "@heroui-pro/react",
            rule: { name: "prohibido-heroui-pro", severity: "error" },
          },
        ],
      },
    };
    expect(evaluateCruise(result, ["packages/ui"])).toEqual([
      "prohibido-heroui-pro: packages/ui/src/index.ts → @heroui-pro/react",
    ]);
  });

  it("prohíbe colores o medidas sueltas en archivos .css fuera de packages/ui/src/tokens.css", () => {
    const cssFiles = [...listCssFiles(resolve(repoRoot, "apps/web")), ...listCssFiles(resolve(repoRoot, "packages/ui"))];
    expect(findCssRawViolations(cssFiles)).toEqual([]);
    expect(RAW_CSS_VALUE_RE.test("color: #ff0000;")).toBe(true);
    expect(RAW_CSS_VALUE_RE.test("min-height: 100dvh;")).toBe(true);
  });

  it("garantiza que ninguna app consume @heroui/* directamente y prohíbe @heroui-pro / @heroui/pro en todo el repo", () => {
    const codeFiles = [
      ...listProjectFiles(resolve(repoRoot, "apps"), { extensions: [".ts", ".tsx"] }),
      ...listProjectFiles(resolve(repoRoot, "packages"), { extensions: [".ts", ".tsx"] }),
    ];
    expect(findHeroUiViolations(codeFiles, { repoRoot })).toEqual([]);

    // Fixtures sintéticos para asegurar detección de variantes
    const mockViolations = findHeroUiViolations(
      [
        { path: "apps/web/src/component.tsx", content: 'import { Button } from "@heroui/react";' },
        { path: "packages/ui/src/card.tsx", content: 'import { ProCard } from "@heroui-pro/react";' },
        { path: "packages/ui/src/table.tsx", content: 'import { ProTable } from "@heroui/pro";' },
        { path: "packages/ui/src/button.tsx", content: 'import { Button } from "@heroui/react";' },
      ],
      { repoRoot: "" },
    );
    expect(mockViolations).toHaveLength(3);
    expect(mockViolations[0]).toContain("@heroui/* solo puede importarse dentro de packages/ui");
    expect(mockViolations[1]).toContain("importación prohibida de HeroUI Pro");
    expect(mockViolations[2]).toContain("importación prohibida de HeroUI Pro");
  });

  it("prohíbe menciones de HeroUI Pro en cualquier package.json o en pnpm-lock.yaml", () => {
    const manifests = [
      ...(["package.json", "pnpm-lock.yaml"].filter((f) => existsSync(resolve(repoRoot, f))).map((f) => resolve(repoRoot, f))),
      ...listProjectFiles(resolve(repoRoot, "apps"), { names: ["package.json"] }),
      ...listProjectFiles(resolve(repoRoot, "packages"), { names: ["package.json"] }),
    ];
    expect(findHeroUiManifestViolations(manifests, { repoRoot })).toEqual([]);

    // Fixtures sintéticos
    const mockViolations = findHeroUiManifestViolations(
      [
        { path: "packages/ui/package.json", content: '{"dependencies": {"@heroui-pro/react": "^1.0.0"}}' },
        { path: "apps/web/package.json", content: '{"dependencies": {"@heroui/pro": "^1.0.0"}}' },
        { path: "pnpm-lock.yaml", content: "packages:\n  /@heroui-pro/react@1.0.0:\n    resolution: ..." },
        { path: "packages/ui/package.json", content: '{"dependencies": {"@heroui/react": "^3.2.7"}}' },
      ],
      { repoRoot: "" },
    );
    expect(mockViolations).toHaveLength(3);
    expect(mockViolations[0]).toContain("mención prohibida de HeroUI Pro en manifiesto");
    expect(mockViolations[1]).toContain("mención prohibida de HeroUI Pro en manifiesto");
    expect(mockViolations[2]).toContain("mención prohibida de HeroUI Pro en manifiesto");
  });

  it("prohíbe @import de @heroui/styles en archivos CSS fuera de packages/ui y HeroUI Pro en cualquier CSS", () => {
    const cssFiles = [
      ...listProjectFiles(resolve(repoRoot, "apps"), { extensions: [".css"] }),
      ...listProjectFiles(resolve(repoRoot, "packages"), { extensions: [".css"] }),
    ];
    expect(findHeroUiCssViolations(cssFiles, { repoRoot })).toEqual([]);

    // Fixtures sintéticos
    const mockViolations = findHeroUiCssViolations(
      [
        { path: "apps/web/src/app/globals.css", content: '@import "@heroui/styles";' },
        { path: "apps/web/src/app/globals.css", content: "@import url('@heroui/styles');" },
        { path: "packages/ui/src/tokens.css", content: '@import "@heroui-pro/styles";' },
        { path: "packages/ui/src/tokens.css", content: '@import "@heroui/styles";' },
      ],
      { repoRoot: "" },
    );
    expect(mockViolations).toHaveLength(3);
    expect(mockViolations[0]).toContain("@import de @heroui/styles solo está permitido dentro de packages/ui");
    expect(mockViolations[1]).toContain("@import de @heroui/styles solo está permitido dentro de packages/ui");
    expect(mockViolations[2]).toContain("importación prohibida de HeroUI Pro en CSS");
  });

  it("invalida la caché de turbo test cuando cambian archivos CSS en apps/web o packages/ui", () => {
    const turboConfig = JSON.parse(readFileSync(resolve(repoRoot, "turbo.json"), "utf8"));
    expect(turboConfig.tasks?.test?.inputs).toEqual(
      expect.arrayContaining([
        "$TURBO_DEFAULT$",
        "$TURBO_ROOT$/apps/web/**/*.css",
        "$TURBO_ROOT$/packages/ui/**/*.css",
      ]),
    );
  });
});

describe("Reglas de CI de higiene de rutas y fronteras de cliente (#69)", () => {
  const allCodeFiles = [
    ...listProjectFiles(resolve(repoRoot, "apps"), { extensions: [".ts", ".tsx", ".mjs"] }),
    ...listProjectFiles(resolve(repoRoot, "packages"), { extensions: [".ts", ".tsx", ".mjs"] }),
  ];

  it("Regla 1 (Sin rutas huérfanas ni retiradas): permite rutas nuevas enlazadas y detecta rutas huérfanas o retiradas (ADR 0016)", () => {
    expect(routePathFromAppFile("apps/web/src/app/page.tsx")).toBe("/");
    expect(routePathFromAppFile("apps/web/src/app/(workspace)/hub/page.tsx")).toBe("/hub");
    expect(routePathFromAppFile("apps/web/src/app/(public)/login/page.tsx")).toBe("/login");
    expect(routePathFromAppFile("apps/web/src/app/auth/callback/route.ts")).toBe("/auth/callback");
    expect(routePathFromAppFile("apps/web/src/app/api/auth/[...all]/route.ts")).toBe("/api/auth/[...all]");
    expect(routePathFromAppFile("apps/web/src/app/api/media/avatars/[userId]/route.ts")).toBe("/api/media/avatars/[userId]");
    expect(routePathFromAppFile("apps/web/src/app/api/media/wallpaper/route.ts")).toBe("/api/media/wallpaper");

    const routeFiles = listProjectFiles(resolve(repoRoot, "apps/web/src/app"), { names: ["page.tsx", "route.ts"] });
    const webSourceFiles = listProjectFiles(resolve(repoRoot, "apps/web/src"), { extensions: [".ts", ".tsx"] });
    expect(findOrphanRouteViolations(routeFiles, webSourceFiles, { repoRoot })).toEqual([]);
    expect(RETIRED_APP_ROUTES.has("/auth/callback")).toBe(true);
    expect(RETIRED_APP_ROUTES.has("/auth/confirm")).toBe(true);
    expect(RETIRED_APP_ROUTES.has("/hoy")).toBe(true);

    expect(
      findOrphanRouteViolations(
        [
          { path: "apps/web/src/app/api/auth/[...all]/route.ts", content: "export const GET = () => {};" },
          { path: "apps/web/src/app/api/media/avatars/[userId]/route.ts", content: "export const GET = () => {};" },
          { path: "apps/web/src/app/api/media/wallpaper/route.ts", content: "export const GET = () => {};" },
          { path: "apps/web/src/app/api/aprobacion/media/[linkId]/[assetId]/route.ts", content: "export const GET = () => {};" },
          { path: "apps/web/src/app/(workspace)/nueva-pantalla/page.tsx", content: "export default function Nueva() {}" },
        ],
        [
          { path: "apps/web/src/actions/auth.ts", content: 'fetch("/api/auth/get-session")' },
          { path: "apps/web/src/server/composition/profile.ts", content: 'export const AVATAR_MEDIA_BASE_PATH = "/api/media/avatars";' },
          { path: "apps/web/src/server/composition/wallpaper-storage.ts", content: 'export const WALLPAPER_MEDIA_PATH = "/api/media/wallpaper";' },
          { path: "apps/web/src/server/composition/approval-public.ts", content: 'export const APPROVAL_PUBLIC_MEDIA_BASE_PATH = "/api/aprobacion/media";' },
          { path: "apps/web/src/components/Nav.tsx", content: '<a href="/nueva-pantalla">Nueva</a>' },
        ],
        { repoRoot: "" },
      ),
    ).toEqual([]);

    expect(stripTrailingDynamicSegments("/api/aprobacion/media/[linkId]/[assetId]")).toBe("/api/aprobacion/media");
    expect(stripTrailingDynamicSegments("/api/auth/[...all]")).toBe("/api/auth");
    expect(stripTrailingDynamicSegments("/[slug]")).toBe("");
    expect(stripTrailingDynamicSegments("/hub")).toBe("/hub");
    expect(stripTrailingDynamicSegments("/a/[id]/b")).toBe("/a/[id]/b");
    const dotsStarted = Date.now();
    stripTrailingDynamicSegments(`/x/[${"...".repeat(50_000)}]/[${"a]/[".repeat(20_000)}`);
    expect(Date.now() - dotsStarted).toBeLessThan(500);

    // CodeQL (retroceso exponencial): un segmento dinámico malicioso con muchos `]/[` debe resolverse rápido.
    const hostileRoute = `apps/web/src/app/x/[${"a]/[".repeat(5_000)}b/page.tsx`;
    const started = performance.now();
    findOrphanRouteViolations([{ path: hostileRoute, content: "" }], [], { repoRoot: "" });
    expect(performance.now() - started).toBeLessThan(500);

    const violations = findOrphanRouteViolations(
      [
        { path: "apps/web/src/app/page.tsx", content: '<a href="/hub">Hub</a>' },
        { path: "apps/web/src/app/(workspace)/hub/page.tsx", content: "export default function Hub() {}" },
        { path: "apps/web/src/app/vieja-pantalla/page.tsx", content: "export default function Vieja() {}" },
        { path: "apps/web/src/app/auth/callback/route.ts", content: "export const GET = () => {};" },
        { path: "apps/web/src/app/(public)/terminos/page.tsx", content: "export default function Terminos() {}" },
      ],
      [
        { path: "apps/web/src/app/page.tsx", content: '<a href="/hub">Hub</a><a href="/auth/callback">Old</a>' },
      ],
      { repoRoot: "" },
    );
    expect(violations).toHaveLength(3);
    expect(violations[0]).toContain('la ruta "/vieja-pantalla" es huérfana');
    expect(violations[1]).toContain('la ruta "/auth/callback" fue retirada');
    expect(violations[2]).toContain('la ruta "/terminos" es huérfana');

    // Rutas dinámicas huérfanas en raíz (/[orphan], /[...slug]) no pueden burlar la detección al normalizar referencePath a ""
    const rootDynamicViolations = findOrphanRouteViolations(
      [
        { path: "apps/web/src/app/[orphan]/page.tsx", content: "export default function Orphan() {}" },
        { path: "apps/web/src/app/[...slug]/page.tsx", content: "export default function CatchAll() {}" },
      ],
      [{ path: "apps/web/src/app/page.tsx", content: '<a href="/hub">Hub</a>' }],
      { repoRoot: "" },
    );
    expect(rootDynamicViolations).toHaveLength(2);
    expect(rootDynamicViolations[0]).toContain('la ruta "/[orphan]" es huérfana');
    expect(rootDynamicViolations[1]).toContain('la ruta "/[...slug]" es huérfana');
  });

  it("Regla 2 (Base de datos solo en servidor): prohíbe importar @hubly/db, Supabase o Drizzle en archivos con 'use client'", () => {
    expect(findClientDatabaseViolations(allCodeFiles, { repoRoot })).toEqual([]);

    const violations = findClientDatabaseViolations(
      [
        { path: "apps/web/src/server/db.ts", content: 'import { createDb } from "@hubly/db";' },
        { path: "apps/web/src/components/OkClient.tsx", content: '"use client";\nimport { Button } from "@hubly/ui";' },
        { path: "apps/web/src/components/BadDb.tsx", content: '"use client";\nimport { notes } from "@hubly/db";' },
        { path: "apps/web/src/components/BadIntegrations.tsx", content: '"use client";\nimport { createResendEmailAdapter } from "@hubly/integrations";' },
        { path: "apps/web/src/components/BadBetterAuth.tsx", content: '"use client";\nimport { betterAuth } from "better-auth";' },
        { path: "apps/web/src/components/BadSupa.tsx", content: "'use client';\nimport { createBrowserClient } from '@supabase/ssr';" },
        { path: "apps/web/src/components/BadDrizzle.tsx", content: '"use client";\nimport { eq } from "drizzle-orm";' },
      ],
      { repoRoot: "" },
    );
    expect(violations).toHaveLength(5);
    expect(violations[0]).toContain('no puede importar "@hubly/db"');
    expect(violations[1]).toContain('no puede importar "@hubly/integrations"');
    expect(violations[2]).toContain('no puede importar "better-auth"');
    expect(violations[3]).toContain('no puede importar "@supabase/ssr"');
    expect(violations[4]).toContain('no puede importar "drizzle-orm"');
  });

  it("Regla 3 (Nada de sesión ni tokens en el navegador): exige prefijo seguro hubly-*/hubly_* y prohíbe claves sensibles, retiradas o tokens en Server Actions (ADR 0016)", () => {
    expect(findBrowserStorageAndTokenViolations(allCodeFiles, { repoRoot })).toEqual([]);
    expect(SAFE_BROWSER_PREFERENCE_KEY_RE.test("hubly-theme")).toBe(true);
    expect(SAFE_BROWSER_PREFERENCE_KEY_RE.test("hubly_tz_refresh_attempted")).toBe(true);
    // Las preferencias del espacio viven en D1 (#83); la clave temporal «hubly-espacio» sigue retirada.
    expect(RETIRED_BROWSER_STORAGE_KEYS.has("hubly-espacio")).toBe(true);

    const violations = findBrowserStorageAndTokenViolations(
      [
        {
          path: "packages/ui/src/ThemeToggle.tsx",
          content: 'const K = "hubly-theme"; localStorage.getItem(K); localStorage.setItem("hubly-vista-compacta", "1");',
        },
        {
          path: "apps/web/src/components/BadStorage.tsx",
          content:
            'localStorage.setItem("sb-access-token", tok); localStorage.setItem("hubly-session-id", "x"); localStorage.setItem("hubly-espacio", "1"); sessionStorage.getItem("otra_clave"); localStorage.auth_jwt = "x"; localStorage.getItem(dynamicVar);',
        },
        {
          path: "apps/web/src/actions/ok.ts",
          content: '"use server";\nexport async function act() { return { ok: true }; }',
        },
        {
          path: "apps/web/src/actions/leak.ts",
          content: '"use server";\nexport async function bad() { return { access_token: "secreto" }; }',
        },
        {
          path: "apps/web/src/app/api/aprobacion/ver/route.ts",
          content: 'export async function POST() { return Response.json({ token_hash: "abc" }); }',
        },
        {
          path: "apps/web/src/app/(aprobacion)/aprobar/page.tsx",
          content: 'export default function P() { return String({ tokenHash: "abc" }); }',
        },
      ],
      { repoRoot: "" },
    );
    expect(violations).toHaveLength(9);
    expect(violations[0]).toContain('clave "sb-access-token" no permitida');
    expect(violations[1]).toContain('clave "hubly-session-id" no permitida');
    expect(violations[2]).toContain('clave "hubly-espacio" no permitida');
    expect(violations[3]).toContain('clave "otra_clave" no permitida');
    expect(violations[4]).toContain('clave "dynamicVar" no permitida');
    expect(violations[5]).toContain('clave "auth_jwt" no permitida');
    expect(violations[6]).toContain('Server Action ("use server") no puede exponer ni manipular el campo de token "access_token"');
    expect(violations[7]).toContain('la ruta pública de aprobación no puede exponer ni manipular el campo de token "token_hash"');
    expect(violations[8]).toContain('la ruta pública de aprobación no puede exponer ni manipular el campo de token "tokenHash"');
  });

  it("Regla 4 (Nada fijo de un cliente en código): prohíbe UUIDs literales, correos externos y condicionales por cliente permitiendo dominios oficiales/placeholder (ADR 0016)", () => {
    expect(findHardcodedTenantViolations(allCodeFiles, { repoRoot })).toEqual([]);
    for (const domain of ["hubly.mx", "hubly.es", "agencia.es", "example.com", "hubly.test"]) {
      expect(ALLOWED_UI_EMAIL_DOMAINS.has(domain)).toBe(true);
    }
    // Solo el TLD reservado exacto: un dominio real que lo imite sigue prohibido.
    expect(ALLOWED_UI_EMAIL_DOMAINS.has("hubly.test.com")).toBe(false);
    expect(ALLOWED_UI_EMAIL_DOMAINS.has("test.com")).toBe(false);

    const violations = findHardcodedTenantViolations(
      [
        { path: "apps/web/src/app/(public)/login/page.tsx", content: '<Input placeholder="equipo@agencia.es" />' },
        { path: "apps/web/src/app/(public)/privacidad/page.tsx", content: '<a href="mailto:privacidad@hubly.es">privacidad@hubly.es</a><a href="mailto:legal@hubly.es">legal@hubly.es</a><a href="mailto:soporte@hubly.es">hola@hubly.es</a>' },
        { path: "packages/application/src/ok-from.ts", content: 'export const FROM = "Hubly <no-responder@hubly.mx>";' },
        { path: "packages/application/src/ok-redos.ts", content: `export const LONG = "!@${"!.".repeat(20000)}";` },
        { path: "apps/web/tests/fixture.test.ts", content: 'const id = "550e8400-e29b-41d4-a716-446655440000"; const e = "a@b.com";' },
        { path: "packages/application/src/bad-uuid.ts", content: 'const FIXED = "550e8400-e29b-41d4-a716-446655440000";' },
        { path: "packages/application/src/bad-email.ts", content: 'const VIP = "vip@cliente.com";' },
        { path: "packages/application/src/bad-hyphen-email.ts", content: 'const VIP2 = "vip-uno@cliente.com";' },
        { path: "packages/application/src/bad-period-email.ts", content: 'const MSG = "Escribe a vip@cliente.com.";' },
        { path: "packages/application/src/bad-suffix-hyphen.ts", content: 'const MSG2 = "vip@cliente.com-algo";' },
        { path: "packages/application/src/bad-escaped-quote.ts", content: 'const MSG3 = "El cliente \\"vip@cliente.com";' },
        { path: "packages/application/src/bad-escaped-quotes.ts", content: 'const MSG4 = "El cliente \\"vip@cliente.com\\"";' },
        { path: "packages/application/src/bad-regex-quote.ts", content: 'const re = /"/; const bad = "vip@cliente.com";' },
        { path: "packages/application/src/bad-regex-escaped-quote.ts", content: 'const re = /\\"/; const bad = "vip@cliente.com";' },
        { path: "packages/application/src/bad-jsx-apostrophe.tsx", content: "const x = <p>It's fine</p>; const bad = 'vip@cliente.com';" },
        { path: "packages/application/src/bad-regex-backtick.ts", content: 'const re = /`/;\nconst bad = `vip3@cliente.com`;' },
        { path: "packages/application/src/bad-branch.ts", content: 'if (workspaceId === "agencia-especial") { return true; }' },
      ],
      { repoRoot: "" },
    );
    expect(violations).toHaveLength(12);
    expect(violations[0]).toContain("UUID literal");
    expect(violations[1]).toContain('correo electrónico literal "vip@cliente.com"');
    expect(violations[2]).toContain('correo electrónico literal "vip-uno@cliente.com"');
    expect(violations[3]).toContain('correo electrónico literal "vip@cliente.com"');
    expect(violations[4]).toContain('correo electrónico literal "vip@cliente.com"');
    expect(violations[5]).toContain('correo electrónico literal "vip@cliente.com"');
    expect(violations[6]).toContain('correo electrónico literal "vip@cliente.com"');
    expect(violations[7]).toContain('correo electrónico literal "vip@cliente.com"');
    expect(violations[8]).toContain('correo electrónico literal "vip@cliente.com"');
    expect(violations[9]).toContain('correo electrónico literal "vip@cliente.com"');
    expect(violations[10]).toContain('correo electrónico literal "vip3@cliente.com"');
    expect(violations[11]).toContain("condicional por identificador o nombre de cliente/agencia fijo");

    const perfStart = Date.now();
    expect(
      findHardcodedTenantViolations(
        [
          { path: "packages/application/src/perf-backtick.ts", content: "\\`".repeat(20_000) },
          { path: "packages/application/src/perf-quote.ts", content: '\\"'.repeat(20_000) },
        ],
        { repoRoot: "" },
      ),
    ).toEqual([]);
    expect(Date.now() - perfStart).toBeLessThan(150);
  });

  it("Regla 5 (Sin HTML sin sanitizar): prohíbe dangerouslySetInnerHTML sin justificación e innerHTML en código y en ESLint", () => {
    expect(findUnsanitizedHtmlViolations(allCodeFiles, { repoRoot })).toEqual([]);
    const eslintSource = readFileSync(resolve(repoRoot, "packages/config/eslint.config.mjs"), "utf8");
    expect(eslintSource).toContain("JSXAttribute[name.name='dangerouslySetInnerHTML']");
    expect(eslintSource).toContain("AssignmentExpression[left.property.name='innerHTML']");

    const violations = findUnsanitizedHtmlViolations(
      [
        {
          path: "apps/web/src/app/layout.tsx",
          content: "// hubly-allow-dangerously-set-inner-html: script de tema estático sin entrada de usuario\n<script dangerouslySetInnerHTML={{ __html: code }} />",
        },
        { path: "apps/web/src/components/BadHtml.tsx", content: "<div dangerouslySetInnerHTML={{ __html: raw }} />" },
        { path: "apps/web/src/components/BadDom.ts", content: "el.innerHTML = rawUserText;" },
      ],
      { repoRoot: "" },
    );
    expect(violations).toHaveLength(2);
    expect(violations[0]).toContain("uso prohibido de dangerouslySetInnerHTML sin comentario de excepción justificado");
    expect(violations[1]).toContain("asignación directa a innerHTML/outerHTML prohibida");
  });

  it("Regla 6 (Cero secretos en logs): el código del Worker no registra errores completos, solo { name, code } (NV-12)", () => {
    expect(findRawErrorLogViolations(allCodeFiles, { repoRoot })).toEqual([]);

    const violations = findRawErrorLogViolations(
      [
        { path: "apps/web/src/server/a.ts", content: 'console.error("fallo", err);' },
        { path: "apps/web/src/server/b.ts", content: '\n/* bloque\nde\ncomentario */\n\nconsole.warn("x", { id }, error.message);' },
        { path: "packages/db/src/c.ts", content: 'console.log(`ctx`, e.stack)' },
        // Permitidos: solo campos saneados, texto fijo, comentarios y código fuera del Worker.
        { path: "apps/web/src/server/ok.ts", content: 'console.error("fallo", { name: (error as Error | null)?.name, code });' },
        { path: "apps/web/src/server/ok2.ts", content: 'console.error("fallo", logSafeError(err)); console.error("a, b", errors);' },
        { path: "apps/web/src/server/ok3.ts", content: '// console.error("fallo", err);' },
        { path: "apps/web/scripts/cli.ts", content: 'console.error(error);' },
        { path: "apps/web/tests/x.test.ts", content: 'console.error(err);' },
      ],
      { repoRoot: "" },
    );
    expect(violations).toEqual([
      "apps/web/src/server/a.ts:1: no registres el error completo («err»); registra solo { name, code } (ADR 0016, cero secretos en logs)",
      "apps/web/src/server/b.ts:6: no registres el error completo («error.message»); registra solo { name, code } (ADR 0016, cero secretos en logs)",
      "packages/db/src/c.ts:1: no registres el error completo («e.stack»); registra solo { name, code } (ADR 0016, cero secretos en logs)",
    ]);
  });

  it("Regla 7 (ADR 0018): sin OR REPLACE ni REPLACE INTO en SQL de producción ni migraciones (saltan los triggers de inmutabilidad)", () => {
    const migrationSqlFiles = listProjectFiles(resolve(repoRoot, "packages/db/migrations"), { extensions: [".sql"] });
    expect(migrationSqlFiles.length).toBeGreaterThan(0);
    expect(findSqlReplaceViolations([...allCodeFiles, ...migrationSqlFiles], { repoRoot })).toEqual([]);

    const violations = findSqlReplaceViolations(
      [
        { path: "packages/db/src/a.ts", content: 'db.prepare("INSERT OR REPLACE INTO approval_decisions (id) VALUES (?)");' },
        { path: "packages/db/src/b.ts", content: "\n\nconst sql = `replace into approval_links (id) values (?)`;" },
        { path: "apps/web/src/c.ts", content: 'run("UPDATE  OR  REPLACE approval_link_pieces SET state = ?")' },
        { path: "apps/web/src/d.ts", content: 'fetch("https://x.test"); run("REPLACE INTO t VALUES (1)")' },
        { path: "packages/db/src/e.ts", content: 'const u = "a // b"; db.prepare("INSERT OR REPLACE INTO t VALUES (1)");' },
        { path: "packages/db/src/f.ts", content: 'const c = "/* x */"; db.prepare("REPLACE INTO t (id) SELECT id FROM s");' },
        { path: "packages/db/migrations/0099_bad.sql", content: "-- INSERT OR REPLACE en comentario\nINSERT OR REPLACE INTO t VALUES (1);\n/* REPLACE INTO t VALUES (2); */\nUPDATE OR REPLACE t SET a = 1;" },
        // Permitidos: conflicto explícito, comentarios JS/SQL, prosa libre, pruebas y scripts.
        { path: "packages/db/src/ok.ts", content: 'db.prepare("INSERT INTO x (id) VALUES (?) ON CONFLICT (id) DO UPDATE SET v = excluded.v");' },
        { path: "packages/db/src/ok2.ts", content: "// INSERT OR REPLACE está prohibido" },
        { path: "packages/db/src/ok3.ts", content: 'run(sql); // nunca INSERT OR REPLACE aquí' },
        { path: "packages/db/src/ok4.ts", content: 'const msg = "Do not replace into this directory";' },
        { path: "packages/db/migrations/0099_ok.sql", content: "-- Sin INSERT OR REPLACE\n/* tampoco REPLACE INTO x VALUES (1) */\nSELECT 1;" },
        { path: "packages/db/tests/x.test.ts", content: 'db.prepare("INSERT OR REPLACE INTO t VALUES (1)")' },
      ],
      { repoRoot: "" },
    );
    expect(violations).toEqual([
      "packages/db/src/a.ts:1: «INSERT OR REPLACE» prohibido: salta los triggers de inmutabilidad de D1 (ADR 0018)",
      "packages/db/src/b.ts:3: «replace into» prohibido: salta los triggers de inmutabilidad de D1 (ADR 0018)",
      "apps/web/src/c.ts:1: «UPDATE  OR  REPLACE» prohibido: salta los triggers de inmutabilidad de D1 (ADR 0018)",
      "apps/web/src/d.ts:1: «REPLACE INTO» prohibido: salta los triggers de inmutabilidad de D1 (ADR 0018)",
      "packages/db/src/e.ts:1: «INSERT OR REPLACE» prohibido: salta los triggers de inmutabilidad de D1 (ADR 0018)",
      "packages/db/src/f.ts:1: «REPLACE INTO» prohibido: salta los triggers de inmutabilidad de D1 (ADR 0018)",
      "packages/db/migrations/0099_bad.sql:2: «INSERT OR REPLACE» prohibido: salta los triggers de inmutabilidad de D1 (ADR 0018)",
      "packages/db/migrations/0099_bad.sql:4: «UPDATE OR REPLACE» prohibido: salta los triggers de inmutabilidad de D1 (ADR 0018)",
    ]);
  });

  it("Regla 8 (ADR 0018 §4): /aprobar, /api/aprobacion/* y approval-public.ts jamás importan auth, better-auth ni cookies()", () => {
    expect(findPublicApprovalSessionIsolationViolations(allCodeFiles, { repoRoot })).toEqual([]);

    const violations = findPublicApprovalSessionIsolationViolations(
      [
        {
          path: "apps/web/src/app/(aprobacion)/aprobar/page.tsx",
          content: 'import { getVerifiedServerSession } from "../../../server/composition/auth";\nexport default function Page() { return null; }',
        },
        {
          path: "apps/web/src/app/api/aprobacion/ver/route.ts",
          content: 'import { cookies } from "next/headers";\nexport async function POST() { const c = await cookies(); return Response.json({ ok: Boolean(c) }); }',
        },
        {
          path: "apps/web/src/app/api/aprobacion/decision/route.ts",
          content: 'import { getBetterAuth } from "../../../../server/composition";\nexport async function POST() { return Response.json({ ok: Boolean(getBetterAuth) }); }',
        },
        {
          path: "apps/web/src/server/composition/approval-public.ts",
          content: 'import { getVerifiedServerClaims } from "./auth";\nexport const x = getVerifiedServerClaims;',
        },
        // Permitidos: composición pública aislada, comentarios y rutas fuera de la superficie pública de aprobación.
        {
          path: "apps/web/src/app/api/aprobacion/ver/route.ts",
          content: '// Sin ./auth ni cookies()\nimport { viewPublicApprovalPortal } from "../../../../server/composition/approval-public";\nexport const x = viewPublicApprovalPortal;',
        },
        {
          path: "apps/web/src/app/api/contenido/route.ts",
          content: 'import { SessionExpiredError } from "../../../server/composition/auth";\nexport const x = SessionExpiredError;',
        },
      ],
      { repoRoot: "" },
    );
    expect(violations).toEqual([
      'apps/web/src/app/(aprobacion)/aprobar/page.tsx:1: la superficie pública de aprobación no puede importar "../../../server/composition/auth" (ADR 0018 §4, sin sesión)',
      'apps/web/src/app/api/aprobacion/ver/route.ts:1: la superficie pública de aprobación no puede importar cookies de "next/headers" (ADR 0018 §4, sin sesión)',
      'apps/web/src/app/api/aprobacion/ver/route.ts:2: la superficie pública de aprobación no puede invocar cookies() (ADR 0018 §4, sin sesión)',
      'apps/web/src/app/api/aprobacion/decision/route.ts:1: la superficie pública de aprobación no puede importar "../../../../server/composition" (ADR 0018 §4, sin sesión)',
      'apps/web/src/server/composition/approval-public.ts:1: la superficie pública de aprobación no puede importar "./auth" (ADR 0018 §4, sin sesión)',
    ]);
  });

  it("registra packages/integrations, d1-client-cerrado, cloudflare:* y directorios de build Cloudflare (ADR 0015)", () => {
    const depCruiser = readFileSync(resolve(repoRoot, "packages/config/dependency-cruiser.cjs"), "utf8");
    const eslintSource = readFileSync(resolve(repoRoot, "packages/config/eslint.config.mjs"), "utf8");
    expect(depCruiser).toContain('onlyTo("integrations", "packages/integrations", ["packages/application", "packages/domain", "packages/contracts"])');
    expect(depCruiser).not.toContain("db-internal-restringido");
    expect(depCruiser).toContain("d1-client-cerrado");
    expect(depCruiser).toContain('pathNot: "^(packages/db/src/(d1-client|tenant-db)\\\\.ts$|packages/db/tests/.*\\\\.test\\\\.ts$)"');
    expect(depCruiser).toContain("domain-sin-cloudflare");
    expect(depCruiser).toContain('pathNot: "^cloudflare:"');
    for (const dir of ["dist", ".wrangler", ".vinext", ".cloudflare"]) {
      expect(depCruiser).toContain(dir.replace(".", "\\."));
      expect(eslintSource).toContain(`**/${dir}/**`);
    }
    expect(eslintSource).toContain('{ type: "integrations", pattern: "packages/integrations" }');
    expect(eslintSource).toContain('allowTo("integrations", "integrations", "application", "domain", "contracts")');
    expect(eslintSource).toContain('allowTo("web-composition", "web-composition", "application", "contracts", "db", "integrations")');
  });

  it("Regla 9 (tokens definidos): el repo no usa tokens CSS inexistentes y la regla detecta uno nuevo (ADR 0018 PR 5b)", () => {
    const cssFiles = [
      ...listProjectFiles(resolve(repoRoot, "apps"), { extensions: [".css"] }),
      ...listProjectFiles(resolve(repoRoot, "packages"), { extensions: [".css"] }),
    ];
    expect(findUndefinedCssTokenViolations(allCodeFiles, cssFiles, { repoRoot })).toEqual([]);

    const css = [{ path: "packages/ui/src/tokens.css", content: ":root { --status-warning-bg: #fff; --accent-primary: #00f; }" }];
    const code = [
      { path: "packages/ui/src/a/Insignia.tsx", content: 'const a = "bg-(--status-info-bg) text-(--accent-primary)";\nconst b = { color: "var(--no-existe)" };' },
      { path: "apps/web/src/b.ts", content: 'el.style.setProperty("--accent-custom", c); const c = "bg-(--accent-custom)";' },
      { path: "packages/ui/src/a/Insignia.test.tsx", content: 'const t = "bg-(--solo-en-pruebas)";' },
    ];
    expect(findUndefinedCssTokenViolations(code, css, { repoRoot: "" })).toEqual([
      "packages/ui/src/a/Insignia.tsx:1: el token --status-info-bg no está definido en ningún CSS (sistema de diseño, tokens semánticos)",
      "packages/ui/src/a/Insignia.tsx:2: el token --no-existe no está definido en ningún CSS (sistema de diseño, tokens semánticos)",
    ]);
  });
});
