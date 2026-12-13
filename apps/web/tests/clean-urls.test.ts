import { HERRAMIENTAS, herramientaDeRuta, herramientaHref, hubVistaDeRuta, hubVistaHref } from "@hubly/ui";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { middleware } from "../src/middleware";
import { setSessionResolverForTests } from "../src/server/composition";
import { HUB_SUBPATHS, TOOL_PATHS, cleanLegacyUrl } from "../src/server/composition/clean-urls";

const workspace = "10AA8F3D-11E9-46B3-8E1E-99F5B269BB78";
const signedIn = () =>
  setSessionResolverForTests(() => ({ claims: { sub: "u-1", role: "authenticated" }, email: null, displayName: null }));

describe("URL limpias, sin datos internos", () => {
  afterEach(() => setSessionResolverForTests(null));

  it("cada herramienta del carril tiene su ruta y el middleware la conoce", () => {
    expect([...TOOL_PATHS].sort()).toEqual(HERRAMIENTAS.map((h) => herramientaHref(h.id)).sort());
    expect(herramientaDeRuta("/calendario")).toBe("calendario");
    expect(herramientaDeRuta("/chat")).toBe("hoy");
  });

  it("las notas viven dentro del Hub en /hub/notas y el middleware también las protege", async () => {
    expect([...HUB_SUBPATHS]).toEqual([hubVistaHref("notas")]);
    expect(hubVistaHref("tablero")).toBe("/hub");
    expect(herramientaDeRuta("/hub/notas")).toBe("hoy");
    expect(hubVistaDeRuta("/hub/notas")).toBe("notas");
    expect(hubVistaDeRuta("/hub")).toBe("tablero");
    expect(hubVistaDeRuta("/calendario")).toBe("tablero");
    setSessionResolverForTests(() => null);
    const sinSesion = await middleware(new NextRequest("http://localhost:3100/hub/notas"));
    expect(sinSesion.headers.get("location")).toBe("http://localhost:3100/login");
    signedIn();
    expect((await middleware(new NextRequest("http://localhost:3100/hub/notas"))).status).toBe(200);
  });

  it("en /calendario conserva «vista» (mes, semana o lista) y sigue limpiando los parámetros heredados", () => {
    expect(cleanLegacyUrl(new URL("http://localhost:3100/calendario?vista=semana&fecha=2026-12-07"))).toBeNull();
    const cleaned = cleanLegacyUrl(new URL("http://localhost:3100/calendario?vista=lista&herramienta=hoy"));
    expect(cleaned?.target.search).toBe("?vista=lista");
    expect(cleanLegacyUrl(new URL("http://localhost:3100/hub?vista=hechos"))?.target.search).toBe("");
  });

  it("deja igual una URL ya limpia", () => {
    expect(cleanLegacyUrl(new URL("http://localhost:3100/hub"))).toBeNull();
    expect(cleanLegacyUrl(new URL("http://localhost:3100/hub?bienvenida=1"))).toBeNull();
  });

  it("la ruta anterior /hoy redirige de forma permanente al Hub, y ?herramienta se limpia en /hub", async () => {
    const { default: nextConfig } = await import("../next.config");
    expect(await nextConfig.redirects?.()).toContainEqual({ source: "/hoy", destination: "/hub", permanent: true });
    expect(cleanLegacyUrl(new URL("http://localhost:3100/hub?herramienta=calendario"))?.target.pathname).toBe("/calendario");
  });

  it("lleva los enlaces viejos a su ruta limpia y guarda el espacio en la cookie", async () => {
    signedIn();
    const cases: Array<[string, string]> = [
      [`/chat?workspaceId=${workspace}&vista=sin-leer`, "/chat/sin-leer"],
      [`/chat?workspaceId=${workspace}`, "/chat"],
      [`/hub?workspaceId=${workspace}&herramienta=calendario`, "/calendario"],
      ["/hub?herramienta=desconocida", "/hub"],
    ];
    for (const [from, to] of cases) {
      const res = await middleware(new NextRequest(`http://localhost:3100${from}`));
      expect(res.status).toBe(307);
      expect(res.headers.get("location")).toBe(`http://localhost:3100${to}`);
    }
    const res = await middleware(new NextRequest(`http://localhost:3100/chat?workspaceId=${workspace}`));
    expect(res.cookies.get("hubly_ws")?.value).toBe(workspace.toLowerCase());
    expect(res.cookies.get("hubly_ws")?.httpOnly).toBe(true);
  });

  it("no guarda en la cookie un espacio que no sea un UUID", async () => {
    signedIn();
    const res = await middleware(new NextRequest("http://localhost:3100/hub?workspaceId=no-es-uuid"));
    expect(res.headers.get("location")).toBe("http://localhost:3100/hub");
    expect(res.cookies.get("hubly_ws")).toBeUndefined();
  });

  it("«Crear cuenta» vive en /registro; sin sesión se muestra, con sesión lleva a Hoy", async () => {
    setSessionResolverForTests(() => null);
    const legacy = await middleware(new NextRequest("http://localhost:3100/login?modo=registro"));
    expect(legacy.headers.get("location")).toBe("http://localhost:3100/registro");
    expect((await middleware(new NextRequest("http://localhost:3100/registro"))).status).toBe(200);
    const tool = await middleware(new NextRequest("http://localhost:3100/calendario"));
    expect(tool.headers.get("location")).toBe("http://localhost:3100/login");
    signedIn();
    expect((await middleware(new NextRequest("http://localhost:3100/registro"))).headers.get("location")).toBe("http://localhost:3100/hub");
  });
});
