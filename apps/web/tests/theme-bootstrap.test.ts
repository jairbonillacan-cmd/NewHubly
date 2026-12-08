import { HUBLY_ACCENTS, HUBLY_ESTILOS, HUBLY_NAV_STYLES } from "@hubly/ui";
import { describe, expect, it } from "vitest";
import { BOOTSTRAP_ACCENTS, BOOTSTRAP_NAV_STYLES, THEME_BOOTSTRAP } from "../src/app/theme-bootstrap";

describe("Arranque del tema antes de pintar (issue 239)", () => {
  const runBootstrap = (stored: Record<string, string>) => {
    const attributes = new Map<string, string>();
    const element = { classList: { add() {} }, setAttribute: (name: string, value: string) => attributes.set(name, value), style: { setProperty() {} } };
    const storage = { getItem: (key: string) => stored[key] ?? null };
    new Function("document", "localStorage", "window", THEME_BOOTSTRAP)({ documentElement: element }, storage, { matchMedia: () => ({ matches: false }) });
    return attributes;
  };

  it("acepta exactamente los acentos de @hubly/ui salvo el azul, que no lleva data-accent", () => {
    expect([...BOOTSTRAP_ACCENTS].sort()).toEqual(HUBLY_ACCENTS.map((accent) => accent.id).filter((id) => id !== "azul").sort());
  });

  it("acepta exactamente los estilos de navegación distintos al riel por defecto", () => {
    expect([...BOOTSTRAP_NAV_STYLES].sort()).toEqual(HUBLY_NAV_STYLES.map((style) => style.id).filter((id) => id !== "riel").sort());
  });

  it("acepta exactamente los estilos que cambian colores", () => {
    const originales = ["sistema", "hubly-claro", "hubly-oscuro"];
    const variantes = HUBLY_ESTILOS.map((estilo) => estilo.id).filter((id) => !originales.includes(id));
    expect(THEME_BOOTSTRAP).toContain(`/^(${variantes.join("|")})$/`);
  });

  it("descarta acentos y estilos de navegación desconocidos antes de pintar", () => {
    expect(runBootstrap({ "hubly-accent": "rojo" }).get("data-accent")).toBeUndefined();
    expect(runBootstrap({ "hubly-accent": "azul" }).get("data-accent")).toBeUndefined();
    expect(runBootstrap({ "hubly-accent": "oled" }).get("data-accent")).toBe("oled");
    expect(runBootstrap({ "hubly-accent": "coral" }).get("data-accent")).toBe("coral");
    expect(runBootstrap({ "hubly-accent": "verde" }).get("data-accent")).toBe("verde");

    expect(runBootstrap({ "hubly-nav-style": "riel" }).get("data-nav-style")).toBeUndefined();
    expect(runBootstrap({ "hubly-nav-style": "lateral" }).get("data-nav-style")).toBeUndefined();
    expect(runBootstrap({ "hubly-nav-style": "clasica" }).get("data-nav-style")).toBe("clasica");
    expect(runBootstrap({ "hubly-nav-style": "compacta" }).get("data-nav-style")).toBe("compacta");
  });
});
