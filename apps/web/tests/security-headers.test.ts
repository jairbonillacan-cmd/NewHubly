import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { middleware } from "../src/middleware";
import { buildContentSecurityPolicy, createNonce, staticSecurityHeaders, TURNSTILE_ORIGIN } from "../src/security-headers";
import { setBetterAuthForTests } from "../src/server/composition";

describe("CSP con nonce y cabeceras estrictas para Cloudflare Workers + Turnstile (#91)", () => {
  afterEach(() => setBetterAuthForTests(null));

  it("construye una CSP de producción estricta compatible con vinext y Cloudflare Turnstile", () => {
    const csp = buildContentSecurityPolicy({ nonce: "abc123", isDev: false });
    expect(csp).toContain(`script-src 'self' 'nonce-abc123' 'strict-dynamic' ${TURNSTILE_ORIGIN}`);
    expect(csp).not.toContain("unsafe-eval");
    expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(csp).toContain(`frame-src ${TURNSTILE_ORIGIN}`);
    expect(csp).toContain(`connect-src 'self' ${TURNSTILE_ORIGIN}`);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).toContain("img-src 'self' data: blob:");
    expect(csp).toContain("upgrade-insecure-requests");
    expect(csp).not.toContain("supabase");

    const devCsp = buildContentSecurityPolicy({ nonce: "abc123", isDev: true });
    expect(devCsp).toContain("'unsafe-eval'");
    expect(devCsp).toContain("ws:");
    expect(devCsp).not.toContain("upgrade-insecure-requests");
  });

  it("genera nonces criptográficos únicos de 128 bits", () => {
    const a = createNonce();
    const b = createNonce();
    expect(a).not.toBe(b);
    expect(atob(a)).toHaveLength(16);
  });

  it("aplica HSTS progresivo (fase inicial 24 h sin includeSubDomains y endurecido con opt-in) y X-Robots-Tag en previews", () => {
    const prodRollout = staticSecurityHeaders({ isProduction: true, isHttps: true, hostname: "hubly.mx" });
    expect(prodRollout["Strict-Transport-Security"]).toBe("max-age=86400");
    expect(prodRollout["Strict-Transport-Security"]).not.toContain("includeSubDomains");
    expect(prodRollout["X-Robots-Tag"]).toBeUndefined();
    expect(prodRollout["X-Frame-Options"]).toBe("DENY");
    expect(prodRollout["X-Content-Type-Options"]).toBe("nosniff");
    expect(prodRollout["Cross-Origin-Opener-Policy"]).toBe("same-origin");

    const prodHardened = staticSecurityHeaders({ isProduction: true, isHttps: true, hostname: "hubly.mx", hstsHardened: true });
    expect(prodHardened["Strict-Transport-Security"]).toBe("max-age=31536000; includeSubDomains");
    expect(prodHardened["Strict-Transport-Security"]).not.toContain("preload");

    const prodPreview = staticSecurityHeaders({ isProduction: true, isHttps: true, hostname: "abc-hubly-web.example.workers.dev" });
    expect(prodPreview["Strict-Transport-Security"]).toBeUndefined();
    expect(prodPreview["X-Robots-Tag"]).toBe("noindex, nofollow");

    const prodCustomPreview = staticSecurityHeaders({ isProduction: true, isHttps: true, hostname: "pr-91.preview.hubly.mx" });
    expect(prodCustomPreview["X-Robots-Tag"]).toBe("noindex, nofollow");

    expect(staticSecurityHeaders({ isProduction: false, isHttps: true, hostname: "hubly.mx" })["Strict-Transport-Security"]).toBeUndefined();
    expect(staticSecurityHeaders({ isProduction: true, isHttps: false, hostname: "hubly.mx" })["Strict-Transport-Security"]).toBeUndefined();
    expect(staticSecurityHeaders({ isProduction: true, isHttps: true, hostname: "localhost" })["Strict-Transport-Security"]).toBeUndefined();
  });

  it("el middleware inyecta CSP con nonce único y cabeceras estrictas en páginas públicas, /hub, redirecciones e /invitacion", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    setBetterAuthForTests({ api: { getSession: vi.fn().mockResolvedValue(null) } } as any);

    const seenNonces = new Set<string>();
    for (const url of ["http://localhost:3100/", "http://localhost:3100/privacidad", "http://localhost:3100/login", "http://localhost:3100/hub"]) {
      const res = await middleware(new NextRequest(url));
      const csp = res.headers.get("content-security-policy") ?? "";
      const match = /'nonce-([A-Za-z0-9+/=]+)'/.exec(csp);
      expect(match?.[1], url).toBeTruthy();
      if (match?.[1]) seenNonces.add(match[1]);
      expect(csp, url).toContain(`frame-src ${TURNSTILE_ORIGIN}`);
      expect(res.headers.get("x-frame-options"), url).toBe("DENY");
      expect(res.headers.get("x-content-type-options"), url).toBe("nosniff");
      expect(res.headers.get("referrer-policy"), url).toBe("strict-origin-when-cross-origin");
    }
    expect(seenNonces.size).toBe(4);

    // La redirección de /hub -> /login también lleva CSP y cabeceras estrictas
    const redirectRes = await middleware(new NextRequest("http://localhost:3100/hub"));
    expect(redirectRes.status).toBe(307);
    expect(redirectRes.headers.get("content-security-policy")).toMatch(/'nonce-/);
    expect(redirectRes.headers.get("x-frame-options")).toBe("DENY");

    // En /invitacion se refuerza Referrer-Policy: no-referrer para no filtrar el fragmento del token (#64)
    const inv = await middleware(new NextRequest("http://localhost:3100/invitacion"));
    expect(inv.headers.get("referrer-policy")).toBe("no-referrer");
    expect(inv.headers.get("content-security-policy")).toMatch(/'nonce-/);
  });

  it("aplica no-referrer, noindex/nofollow, private/no-store y cero sesión/Set-Cookie en /aprobar y /api/aprobacion/* (ADR 0018 §4)", async () => {
    const getSession = vi.fn().mockResolvedValue({ session: { id: "s1" }, user: { id: "u1" } });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    setBetterAuthForTests({ api: { getSession } } as any);

    const paths = [
      "https://hubly.mx/aprobar",
      "https://hubly.mx/api/aprobacion/ver",
      "https://hubly.mx/api/aprobacion/decision",
      "https://hubly.mx/api/aprobacion/media/11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222",
    ];
    for (const url of paths) {
      const req = new NextRequest(url, {
        headers: { cookie: "better-auth.session_token=sesion-interna" },
      });
      const res = await middleware(req);
      expect(res.headers.get("referrer-policy"), url).toBe("no-referrer");
      expect(res.headers.get("x-robots-tag"), url).toBe("noindex, nofollow");
      expect(res.headers.get("cache-control"), url).toBe("private, no-store");
      expect(res.headers.get("set-cookie"), url).toBeNull();
      expect(res.headers.get("x-frame-options"), url).toBe("DENY");
      expect(res.headers.get("x-content-type-options"), url).toBe("nosniff");
      const csp = res.headers.get("content-security-policy") ?? "";
      if (url.includes("/api/aprobacion/media/")) {
        // NB1 de #406: vinext fusiona estas cabeceras sobre el route handler; los medios conservan `sandbox`.
        expect(csp, url).toMatch(/^sandbox;/);
        expect(csp, url).not.toMatch(/'nonce-/);
      } else {
        expect(csp, url).toMatch(/'nonce-/);
      }
    }
    // Ninguna ruta del portal público consulta sesión ni refresca cookies.
    expect(getSession).not.toHaveBeenCalled();
  });

  it("los medios subidos (aprobación, /api/media y adjuntos de chat) reciben CSP `sandbox` y nunca la CSP con nonce", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    setBetterAuthForTests({ api: { getSession: vi.fn().mockResolvedValue(null) } } as any);
    for (const url of [
      "https://hubly.mx/api/media/avatars/11111111-1111-4111-8111-111111111111",
      "https://hubly.mx/api/media/wallpaper",
      "https://hubly.mx/api/chat/attachments/11111111-1111-4111-8111-111111111111",
    ]) {
      const res = await middleware(new NextRequest(url));
      const csp = res.headers.get("content-security-policy") ?? "";
      expect(csp, url).toMatch(/^sandbox;/);
      expect(csp, url).toContain("default-src 'none'");
      expect(res.headers.get("x-content-type-options"), url).toBe("nosniff");
    }
    // Una página normal sigue con la CSP con nonce.
    const page = await middleware(new NextRequest("https://hubly.mx/privacidad"));
    expect(page.headers.get("content-security-policy")).toMatch(/'nonce-/);
  });
});
