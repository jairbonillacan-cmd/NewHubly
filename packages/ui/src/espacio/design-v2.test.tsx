// @vitest-environment happy-dom
import axe from "axe-core";
import { act, createElement, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PaletteOrbPicker, SegmentedPillTabs, type HublyAccent } from "../index";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const AXE_OPTIONS: axe.RunOptions = {
  runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
  rules: { "color-contrast": { enabled: false } },
  resultTypes: ["violations"],
};

async function axeViolations(element: ReactElement): Promise<string[]> {
  document.documentElement.lang = "es";
  document.title = "Hubly";
  const parsed = new DOMParser().parseFromString(`<main>${renderToStaticMarkup(element)}</main>`, "text/html");
  document.body.replaceChildren(...Array.from(parsed.body.childNodes, (node) => document.importNode(node, true)));
  const { violations } = await axe.run(document.body, AXE_OPTIONS);
  return violations.map((v) => `${v.id}: ${v.help} → ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

const roots: Array<{ unmount: () => void }> = [];
function mount(element: ReactElement) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => { root.render(element); });
  return container;
}

afterEach(() => {
  while (roots.length > 0) {
    const r = roots.pop();
    act(() => { r?.unmount(); });
  }
  document.body.replaceChildren();
});

describe("Sistema de diseño v2: PaletteOrbPicker y SegmentedPillTabs", () => {
  it("PaletteOrbPicker cambia de acento por clic y teclado (flechas, Inicio y Fin) y marca el orbe activo", () => {
    const onChange = vi.fn<(next: HublyAccent) => void>();
    const container = mount(createElement(PaletteOrbPicker, { value: "azul", onChange, label: "Paleta de acento" }));
    const radios = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
    expect(radios.length).toBeGreaterThanOrEqual(8);
    expect(radios[0]?.getAttribute("aria-checked")).toBe("true");
    expect(radios[0]?.getAttribute("data-selected")).toBe("true");
    expect(radios[0]?.tabIndex).toBe(0);
    expect(radios[1]?.tabIndex).toBe(-1);

    act(() => { radios[2]?.click(); });
    expect(onChange).toHaveBeenLastCalledWith("grafito");

    act(() => {
      radios[0]?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(onChange).toHaveBeenLastCalledWith("oled");

    act(() => {
      radios[0]?.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    });
    expect(onChange).toHaveBeenLastCalledWith("rosa");

    act(() => {
      radios[radios.length - 1]?.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    });
    expect(onChange).toHaveBeenLastCalledWith("azul");
  });

  it("SegmentedPillTabs funciona en modo radiogroup y tablist, saltando opciones desactivadas con teclado", () => {
    const onView = vi.fn<(next: "tablero" | "lista" | "cuadricula") => void>();
    const container = mount(createElement(SegmentedPillTabs<"tablero" | "lista" | "cuadricula">, {
      label: "Vista de contenido",
      value: "tablero",
      onChange: onView,
      options: [
        { id: "tablero", label: "Tablero", count: 6 },
        { id: "lista", label: "Lista", disabled: true },
        { id: "cuadricula", label: "Cuadrícula", count: 9 },
      ],
    }));
    const radios = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
    expect(radios).toHaveLength(3);
    expect(radios[0]?.getAttribute("aria-checked")).toBe("true");
    expect(radios[1]?.disabled).toBe(true);

    act(() => {
      radios[0]?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    // Salta "lista" porque está desactivada y aterriza en "cuadricula".
    expect(onView).toHaveBeenLastCalledWith("cuadricula");

    const onTab = vi.fn<(next: "copy" | "previa") => void>();
    const tabContainer = mount(createElement(SegmentedPillTabs<"copy" | "previa">, {
      label: "Secciones de pieza",
      mode: "tablist",
      idPrefix: "pieza",
      value: "copy",
      onChange: onTab,
      options: [
        { id: "copy", label: "Copy y medios" },
        { id: "previa", label: "Vista previa" },
      ],
    }));
    const tabs = Array.from(tabContainer.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    expect(tabs[0]?.id).toBe("pieza-tab-copy");
    expect(tabs[0]?.getAttribute("aria-controls")).toBe("pieza-panel-copy");
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
    act(() => { tabs[1]?.click(); });
    expect(onTab).toHaveBeenCalledWith("previa");
  });

  it("cumplen WCAG 2.1 A/AA sin infracciones en axe-core", async () => {
    const orbViolations = await axeViolations(
      createElement(PaletteOrbPicker, { value: "oled", onChange: () => {}, label: "Paleta de acento" }),
    );
    expect(orbViolations).toEqual([]);

    const radioViolations = await axeViolations(
      createElement(SegmentedPillTabs<"tablero" | "lista">, {
        label: "Vista",
        value: "tablero",
        onChange: () => {},
        options: [
          { id: "tablero", label: "Tablero", count: 4 },
          { id: "lista", label: "Lista", count: 4 },
        ],
      }),
    );
    expect(radioViolations).toEqual([]);

    const tabViolations = await axeViolations(
      createElement("div", null,
        createElement(SegmentedPillTabs<"copy" | "previa">, {
          label: "Detalle",
          mode: "tablist",
          idPrefix: "detalle",
          value: "copy",
          onChange: () => {},
          options: [
            { id: "copy", label: "Copy y medios" },
            { id: "previa", label: "Vista previa" },
          ],
        }),
        createElement("div", { id: "detalle-panel-copy", role: "tabpanel", "aria-labelledby": "detalle-tab-copy" }, "Contenido"),
      ),
    );
    expect(tabViolations).toEqual([]);
  });
});
