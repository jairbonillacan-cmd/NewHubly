import { parseColor } from "react-aria-components";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sincronizarEstadoSelectorColor } from "../espacio/Dock";

// Los colores se arman a partir de sus canales RGB, como en acento.test.ts.
const rgb = (r: number, g: number, b: number) => `#${[r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("")}`.toUpperCase();

// Una pestaña mínima: localStorage, matchMedia, eventos de window, atributos y variables de <html>, y los tokens
// de color que lee el acento libre. El almacén del tema se carga de cero en cada prueba.
function fakeTab(initial: string | null) {
  const store = new Map<string, string>(initial ? [["hubly-theme", initial]] : []);
  const target = new EventTarget();
  const html = new Map<string, string>();
  const vars = new Map<string, string>();
  const setItem = vi.fn((k: string, v: string) => void store.set(k, v));
  const localStorageObj = { getItem: (k: string) => store.get(k) ?? null, setItem };
  const sessionStorageObj = { getItem: () => null, setItem: vi.fn() };
  const surfaceByEstilo: Record<string, string> = {
    papel: rgb(230, 222, 200),
    medianoche: rgb(16, 22, 34),
  };
  const readToken = (k: string) => {
    if (k === "--surface-canvas") {
      const estilo = html.get("data-estilo");
      if (estilo && surfaceByEstilo[estilo]) return surfaceByEstilo[estilo];
      return html.get("data-theme") === "dark" ? rgb(24, 24, 27) : rgb(255, 255, 255);
    }
    if (k === "--accent-on-claro") return rgb(255, 255, 255);
    if (k === "--accent-on-oscuro") return rgb(17, 17, 17);
    return "";
  };
  const metaAttrs = new Map<string, string>();
  const fakeMeta = { setAttribute: (k: string, v: string) => void metaAttrs.set(k, v), getAttribute: (k: string) => metaAttrs.get(k) ?? null };
  let metaMounted = false;
  vi.stubGlobal("document", {
    documentElement: {
      setAttribute: (k: string, v: string) => void html.set(k, v),
      getAttribute: (k: string) => html.get(k) ?? null,
      removeAttribute: (k: string) => void html.delete(k),
      style: { setProperty: (k: string, v: string) => void vars.set(k, v) },
    },
    head: { appendChild: () => { metaMounted = true; } },
    querySelector: (selector: string) => (selector === 'meta[name="theme-color"]' && metaMounted ? fakeMeta : null),
    createElement: () => fakeMeta,
  });
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: readToken }));
  vi.stubGlobal("window", {
    localStorage: localStorageObj,
    sessionStorage: sessionStorageObj,
    matchMedia: () => ({ matches: false, addEventListener: () => {} }),
    addEventListener: target.addEventListener.bind(target),
  });
  const otherTabSets = (newValue: string | null, key: string | null = "hubly-theme", storageArea: unknown = localStorageObj) => {
    const event = Object.assign(new Event("storage"), { key, newValue, storageArea });
    target.dispatchEvent(event);
  };
  return { otherTabSets, sessionStorageObj, setItem, attr: (k: string) => html.get(k), cssVar: (k: string) => vars.get(k), dataTheme: () => html.get("data-theme"), themeColor: () => metaAttrs.get("content") };
}

// Se importa sin window (como en el servidor) y la pestaña aparece después: el almacén mira window al iniciarse,
// así la prueba no depende de lo que @heroui/react consulta al importarse.
async function openTab(initial: string | null) {
  const theme = await import("./ThemeToggle");
  const tab = fakeTab(initial);
  theme.getThemePreference(); // como al montar: el almacén se inicia y empieza a escuchar
  return { theme, tab };
}

beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllGlobals());

describe("Tema entre pestañas (issue 271)", () => {
  it("lo que elige otra pestaña se ve aquí y avisa a la vista, sin volver a guardarlo en la cuenta", async () => {
    const { theme, tab } = await openTab("dark");
    const save = vi.fn(), view = vi.fn();
    theme.onThemePreferenceChosen(save);
    theme.subscribeToTheme(view);
    expect(tab.dataTheme()).toBe("dark");
    tab.otherTabSets("light");
    expect(theme.getThemePreference()).toBe("light");
    expect(tab.dataTheme()).toBe("light");
    expect(view).toHaveBeenCalledOnce();
    expect(save).not.toHaveBeenCalled();
  });

  it("después, elegir aquí el tema que esta pestaña mostraba antes sí se guarda", async () => {
    const { theme, tab } = await openTab("dark");
    const save = vi.fn();
    theme.onThemePreferenceChosen(save);
    tab.otherTabSets("light");
    theme.setThemePreference("dark");
    expect(save.mock.calls).toEqual([["dark"]]);
  });

  it("ignora otras claves, valores no válidos y borrados", async () => {
    const { theme, tab } = await openTab("dark");
    tab.otherTabSets("light", "hubly-accent");
    tab.otherTabSets("morado");
    tab.otherTabSets(null);
    tab.otherTabSets("light", null);
    expect(theme.getThemePreference()).toBe("dark");
  });
});

describe("Estilo, acento y tamaño del HUD entre pestañas (issue 273)", () => {
  it("el estilo de otra pestaña se ve aquí, recalcula el acento libre y avisa a la vista, sin guardarlo de nuevo", async () => {
    const { theme, tab } = await openTab("light");
    const save = vi.fn(), view = vi.fn();
    theme.onThemePreferenceChosen(save);
    theme.subscribeToEstilo(view);
    tab.otherTabSets(rgb(100, 120, 240), "hubly-accent-color");
    tab.otherTabSets("personalizado", "hubly-accent");
    const antes = tab.cssVar("--accent-custom");
    tab.otherTabSets("papel", "hubly-estilo");
    expect(tab.attr("data-estilo")).toBe("papel");
    expect(theme.getHublyEstilo()).toBe("papel");
    const despues = tab.cssVar("--accent-custom");
    expect(despues).toMatch(/^#[0-9A-F]{6}$/);
    expect(despues).not.toBe(antes); // cambiar la superficie del estilo reajusta el contraste del acento libre
    tab.otherTabSets("hubly-claro", "hubly-estilo");
    expect(tab.attr("data-estilo")).toBeUndefined();
    expect(theme.getHublyEstilo()).toBe("hubly-claro");
    expect(view).toHaveBeenCalledTimes(2);
    expect(save).not.toHaveBeenCalled();
    expect(tab.setItem).not.toHaveBeenCalled();
  });

  it("el acento y su color libre de otra pestaña se ven aquí, ajustados al tema, sin guardarlos de nuevo", async () => {
    const { theme, tab } = await openTab("light");
    const view = vi.fn();
    theme.subscribeToAccent(view);
    tab.otherTabSets("verde", "hubly-accent");
    expect(tab.attr("data-accent")).toBe("verde");
    expect(theme.getHublyAccent()).toBe("verde");
    tab.otherTabSets(rgb(255, 255, 0), "hubly-accent-color"); // llega antes que el acento, como cuando la otra pestaña elige un color libre
    expect(theme.getHublyAccentColor()).toBe(rgb(255, 255, 0));
    expect(tab.cssVar("--accent-custom")).toBeUndefined(); // aún no es el acento elegido
    tab.otherTabSets("personalizado", "hubly-accent");
    const acento = tab.cssVar("--accent-custom");
    expect(acento).toMatch(/^#[0-9A-F]{6}$/);
    expect(acento).not.toBe(rgb(255, 255, 0)); // amarillo sobre blanco no se lee: se oscurece
    tab.otherTabSets(rgb(0, 0, 170), "hubly-accent-color"); // ya es el elegido: cambia solo el color
    expect(theme.getHublyAccentColor()).toBe(rgb(0, 0, 170));
    expect(tab.cssVar("--accent-custom")).toBe(rgb(0, 0, 170));
    tab.otherTabSets("azul", "hubly-accent");
    expect(tab.attr("data-accent")).toBeUndefined();
    expect(theme.getHublyAccent()).toBe("azul");
    expect(view).toHaveBeenCalledTimes(5);
    expect(tab.setItem).not.toHaveBeenCalled();
  });

  it("el tamaño del HUD de otra pestaña se ve aquí y avisa a la vista, sin guardarlo de nuevo", async () => {
    const { theme, tab } = await openTab("light");
    const view = vi.fn();
    theme.subscribeToHud(view);
    tab.otherTabSets("muy-grande", "hubly-hud");
    expect(tab.attr("data-hud")).toBe("muy-grande");
    expect(theme.getHublyHud()).toBe("muy-grande");
    tab.otherTabSets("normal", "hubly-hud");
    expect(tab.attr("data-hud")).toBeUndefined();
    expect(theme.getHublyHud()).toBe("normal");
    expect(view).toHaveBeenCalledTimes(2);
    expect(tab.setItem).not.toHaveBeenCalled();
  });

  it("ignora valores no válidos, borrados (incluido clear con key null) y eventos de sessionStorage", async () => {
    const { theme, tab } = await openTab("light");
    const view = vi.fn();
    theme.subscribeToEstilo(view);
    theme.subscribeToAccent(view);
    theme.subscribeToHud(view);
    for (const key of ["hubly-estilo", "hubly-accent", "hubly-accent-color", "hubly-hud"]) {
      tab.otherTabSets("morado", key);
      tab.otherTabSets(null, key);
    }
    tab.otherTabSets(null, null); // localStorage.clear()
    tab.otherTabSets("medianoche", "hubly-estilo", tab.sessionStorageObj);
    tab.otherTabSets("verde", "hubly-accent", tab.sessionStorageObj);
    tab.otherTabSets("muy-grande", "hubly-hud", tab.sessionStorageObj);
    tab.otherTabSets(rgb(1, 2, 3).slice(0, -1), "hubly-accent-color"); // cinco cifras
    expect([tab.attr("data-estilo"), tab.attr("data-accent"), tab.attr("data-hud"), tab.cssVar("--accent-custom")]).toEqual([undefined, undefined, undefined, undefined]);
    expect(view).not.toHaveBeenCalled();
  });

  it("sincroniza el selector de acento libre cuando otra pestaña cambia el color sin borrar el aviso de una edición local", () => {
    const inicial = { color: parseColor(rgb(0, 102, 204)), subido: true };
    // Mismo color (eco de la edición local): conserva el estado y la nota de saturación mínima.
    const mismo = sincronizarEstadoSelectorColor(inicial, rgb(0, 102, 204));
    expect(mismo).toBe(inicial);
    // Color distinto desde otra pestaña: actualiza el selector y limpia la nota anterior.
    const externo = sincronizarEstadoSelectorColor(inicial, rgb(220, 38, 38));
    expect(externo.color?.toString("hex").toUpperCase()).toBe(rgb(220, 38, 38));
    expect(externo.subido).toBe(false);
    // Valor inválido: mantiene el estado actual.
    expect(sincronizarEstadoSelectorColor(externo, "no-es-color")).toBe(externo);
  });

  it("sincroniza la etiqueta meta theme-color con --surface-canvas al cambiar tema o estilo", async () => {
    const { theme, tab } = await openTab("light");
    expect(tab.themeColor()).toBe(rgb(255, 255, 255));
    theme.setThemePreference("dark");
    expect(tab.themeColor()).toBe(rgb(24, 24, 27));
    theme.setEstilo("papel");
    expect(tab.themeColor()).toBe(rgb(230, 222, 200));
    theme.setEstilo("medianoche");
    expect(tab.themeColor()).toBe(rgb(16, 22, 34));
  });

  it("el estilo de navegación de otra pestaña se sincroniza y descarta valores inválidos", async () => {
    const { theme, tab } = await openTab("light");
    const view = vi.fn();
    theme.subscribeToNavStyle(view);
    expect(theme.getHublyNavStyle()).toBe("riel");
    tab.otherTabSets("clasica", "hubly-nav-style");
    expect(tab.attr("data-nav-style")).toBe("clasica");
    expect(theme.getHublyNavStyle()).toBe("clasica");
    tab.otherTabSets("compacta", "hubly-nav-style");
    expect(tab.attr("data-nav-style")).toBe("compacta");
    tab.otherTabSets("invalida", "hubly-nav-style");
    expect(theme.getHublyNavStyle()).toBe("compacta");
    tab.otherTabSets("riel", "hubly-nav-style");
    expect(tab.attr("data-nav-style")).toBeUndefined();
    expect(theme.getHublyNavStyle()).toBe("riel");
    expect(view).toHaveBeenCalledTimes(3);
    expect(tab.setItem).not.toHaveBeenCalled();
  });
});
