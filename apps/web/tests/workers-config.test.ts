import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const currentDir = fileURLToPath(new URL(".", import.meta.url));
const webDir = resolve(currentDir, "..");

function stripJsonComments(source: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i] ?? "";
    const next = source[i + 1] ?? "";
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") i++;
      out += "\n";
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) i++;
      i++;
      continue;
    }
    out += ch;
  }
  return out;
}

describe("configuración Cloudflare Workers + vinext en apps/web (ADR 0015, issue 332)", () => {
  it("define wrangler.jsonc con bindings D1/R2/ASSETS, observabilidad y sin secretos", () => {
    const raw = readFileSync(resolve(webDir, "wrangler.jsonc"), "utf8");
    const parsed = JSON.parse(stripJsonComments(raw)) as {
      name: string;
      compatibility_flags: string[];
      main: string;
      assets: { binding: string; directory: string };
      d1_databases: Array<{ binding: string; database_name: string; migrations_dir: string }>;
      r2_buckets: Array<{ binding: string; bucket_name: string }>;
      ratelimits: Array<{ name: string; namespace_id: string; simple: { limit: number; period: number } }>;
      observability: { enabled: boolean; redact_query_string: boolean; logs: { enabled: boolean; invocation_logs: boolean }; traces: { enabled: boolean } };
      vars: Record<string, string>;
      env: {
        production: {
          name: string;
          d1_databases: Array<{ binding: string; database_name: string; migrations_dir: string }>;
          r2_buckets: Array<{ binding: string; bucket_name: string }>;
          ratelimits: Array<{ name: string; namespace_id: string; simple: { limit: number; period: number } }>;
          observability: { enabled: boolean; redact_query_string: boolean; logs: { enabled: boolean; invocation_logs: boolean }; traces: { enabled: boolean } };
          vars: Record<string, string>;
        };
      };
    };

    expect(parsed.name).toBe("hubly-web");
    // Fase 6: `main` en preview.hubly.mx y cada PR en su URL de versión (ambos detrás de Access); el workers.dev
    // base apagado. `preview_urls: false` dejaría a los PR sin URL alcanzable (hallazgo P1 de Codex en #358).
    const rootRouting = parsed as unknown as { workers_dev?: boolean; preview_urls?: boolean; routes?: unknown };
    expect(rootRouting.workers_dev).toBe(false);
    expect(rootRouting.preview_urls).toBe(true);
    expect(rootRouting.routes).toEqual([{ pattern: "preview.hubly.mx", custom_domain: true }]);
    expect(parsed.compatibility_flags).toContain("nodejs_compat");
    expect(parsed.main).toBe("vinext/server/fetch-handler");
    expect(parsed.assets.binding).toBe("ASSETS");
    expect(parsed.d1_databases).toEqual([
      expect.objectContaining({ binding: "DB", database_name: "hubly-dev", migrations_dir: "../../packages/db/migrations" }),
    ]);
    expect(parsed.r2_buckets).toEqual([{ binding: "MEDIA_BUCKET", bucket_name: "hubly-media-dev" }]);
    expect(parsed.ratelimits).toEqual([
      { name: "APPROVAL_LIMITER", namespace_id: "1005", simple: { limit: 30, period: 60 } },
    ]);
    expect(parsed.observability).toEqual({
      enabled: true,
      redact_query_string: true,
      logs: { enabled: true, invocation_logs: true },
      traces: { enabled: true },
    });
    expect(parsed.vars).toEqual({
      EMAIL_FROM: "Hubly <no-responder@send.hubly.mx>",
    });
    expect(parsed.vars.SITE_URL).toBeUndefined();
    expect(parsed.vars.NEXT_PUBLIC_SITE_URL).toBeUndefined();
    expect(parsed.vars.EMAIL_PROVIDER).toBeUndefined();

    const prod = parsed.env.production;
    expect(prod.name).toBe("hubly-web-prod");
    // Fase 6: producción solo en el dominio canónico, nunca expuesta en *.workers.dev ni en URLs de preview.
    const prodRouting = prod as unknown as { workers_dev?: boolean; preview_urls?: boolean; routes?: unknown };
    expect(prodRouting.workers_dev).toBe(false);
    expect(prodRouting.preview_urls).toBe(false);
    expect(prodRouting.routes).toEqual([{ pattern: "hubly.mx", custom_domain: true }]);
    // En Wrangler, `keep_vars` es estrictamente de nivel raíz: dentro de `env.production` Wrangler emite advertencia,
    // lo ignora y `@cloudflare/vite-plugin` lo omite de `dist/server/wrangler.json`, borrando variables del panel al desplegar.
    expect((parsed as unknown as { keep_vars?: boolean }).keep_vars).toBe(true);
    expect((prod as unknown as { keep_vars?: boolean }).keep_vars).toBeUndefined();
    // Los UUID de espacios de clientes nunca se escriben en el repo público.
    for (const key of Object.keys(prod.vars)) expect(key).not.toMatch(/^HUBLY_(CHAT|CONTENT)_PILOT_WORKSPACE_IDS$/);
    expect(prod.d1_databases).toEqual([
      expect.objectContaining({ binding: "DB", database_name: "hubly-prod", migrations_dir: "../../packages/db/migrations" }),
    ]);
    expect(prod.r2_buckets).toEqual([{ binding: "MEDIA_BUCKET", bucket_name: "hubly-media-prod" }]);
    expect(prod.ratelimits).toEqual([
      { name: "APPROVAL_LIMITER", namespace_id: "1004", simple: { limit: 30, period: 60 } },
    ]);
    // El namespace es por cuenta: previews y producción nunca comparten contadores (NB3 de #406).
    expect(parsed.ratelimits[0]?.namespace_id).not.toBe(prod.ratelimits[0]?.namespace_id);
    expect(prod.vars).toEqual({
      SITE_URL: "https://hubly.mx",
      NEXT_PUBLIC_SITE_URL: "https://hubly.mx",
      EMAIL_PROVIDER: "resend",
      EMAIL_FROM: "Hubly <no-responder@send.hubly.mx>",
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: expect.stringMatching(/^0x4[A-Za-z0-9_-]{18,}$/),
      TURNSTILE_ALLOWED_HOSTNAMES: "hubly.mx",
    });
    expect(prod.observability).toEqual({
      enabled: true,
      redact_query_string: true,
      logs: { enabled: true, invocation_logs: true },
      traces: { enabled: true },
    });

    // Fase 6: los UUID de D1 deben ser reales y distintos entre dev y prod (nunca el placeholder nulo
    // ni la misma base para previews y producción).
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    const devId = (parsed.d1_databases[0] as { database_id?: string }).database_id;
    const prodId = (prod.d1_databases[0] as { database_id?: string }).database_id;
    expect(devId).toMatch(uuid);
    expect(prodId).toMatch(uuid);
    expect(devId).not.toBe("00000000-0000-0000-0000-000000000000");
    expect(prodId).not.toBe("00000000-0000-0000-0000-000000000000");
    expect(devId).not.toBe(prodId);
    // La raíz (previews/local) nunca hereda la Site Key ni los hostnames de producción.
    expect(parsed.vars.NEXT_PUBLIC_TURNSTILE_SITE_KEY).toBeUndefined();
    expect(parsed.vars.TURNSTILE_ALLOWED_HOSTNAMES).toBeUndefined();

    // El remitente debe pertenecer al dominio verificado en Resend (`send.hubly.mx`); con `@hubly.mx`
    // Resend rechaza todos los envíos (hallazgo de Fase 6).
    for (const from of [parsed.vars.EMAIL_FROM, prod.vars.EMAIL_FROM]) {
      expect(from).toMatch(/<[^@\s>]+@send\.hubly\.mx>$/);
    }

    for (const secretKey of ["BETTER_AUTH_SECRET", "RESEND_API_KEY", "R2_SECRET_ACCESS_KEY", "TURNSTILE_SECRET_KEY"]) {
      expect(parsed.vars[secretKey]).toBeUndefined();
      expect(prod.vars[secretKey]).toBeUndefined();
    }
  });

  it("configura vite.config.ts con vinext, cloudflare RSC/SSR y puerto 3100 (nunca 3000)", () => {
    const viteConfig = readFileSync(resolve(webDir, "vite.config.ts"), "utf8");
    expect(viteConfig).toContain('from "vinext"');
    expect(viteConfig).toContain('from "@cloudflare/vite-plugin"');
    expect(viteConfig).toContain('name: "rsc"');
    expect(viteConfig).toContain('childEnvironments: ["ssr"]');
    expect(viteConfig).toContain("port: 3100");
    expect(viteConfig).not.toContain("3000");
  });
});
