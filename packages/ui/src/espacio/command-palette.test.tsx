// @vitest-environment happy-dom
// Búsqueda global unificada en Ctrl+K: acciones, marcas, piezas, notas y pendientes (PRD Fase 5).
import axe from "axe-core";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CommandPalette,
  normalizePaletteSearch,
  type CommandPaletteProps,
  type PaletteBrandItem,
  type PalettePieceItem,
} from "./CommandPalette";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const AXE_OPTIONS: axe.RunOptions = {
  runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
  rules: { "color-contrast": { enabled: false } },
  resultTypes: ["violations"],
};

const BRANDS: PaletteBrandItem[] = [
  { id: "b1", nombre: "Café Aurora", color: "arena" },
  { id: "b2", nombre: "Estudio Lírica", color: "lila" },
];

const PIECES: PalettePieceItem[] = [
  { id: "p1", titulo: "Carrusel de temporada", canal: "instagram", estado: "revision", fecha: "2026-12-12", marcaNombre: "Café Aurora", campana: "Campaña invierno" },
  { id: "p2", titulo: "Boletín mensual", canal: "email", estado: "borrador", fecha: "2026-12-15", marcaNombre: "Estudio Lírica", campana: null },
];

function makeProps(overrides: Partial<CommandPaletteProps> = {}): CommandPaletteProps {
  return {
    isOpen: true,
    onOpenChange: vi.fn(),
    actions: [{ id: "nota", label: "Nueva nota", hint: "Se abre lista para escribir", icon: "nota", run: vi.fn() }],
    notes: [{ id: "n1", title: "Minuta semanal", content: "Resumen de acuerdos", isPinned: false, isArchived: false }],
    todos: [{ id: "t1", title: "Confirmar presupuesto", priority: "medium", dueDate: "2026-12-10", isDone: false, noteId: null }],
    brands: BRANDS,
    pieces: PIECES,
    onOpenNote: vi.fn(),
    onFocusTodo: vi.fn(),
    onOpenBrand: vi.fn(),
    onOpenPiece: vi.fn(),
    onCreateTodo: vi.fn(),
    ...overrides,
  };
}

let activeRoot: ReturnType<typeof createRoot> | null = null;
let activeHost: HTMLDivElement | null = null;

async function mountPalette(props: CommandPaletteProps) {
  document.documentElement.lang = "es";
  document.title = "Hubly";
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  activeHost = host;
  activeRoot = root;
  await act(async () => {
    root.render(createElement(CommandPalette, props));
  });
}

async function typeQuery(value: string) {
  const input = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return input;
}

afterEach(async () => {
  if (activeRoot) {
    await act(async () => { activeRoot?.unmount(); });
    activeRoot = null;
  }
  activeHost?.remove();
  activeHost = null;
  document.body.replaceChildren();
});

describe("CommandPalette · búsqueda global unificada en Ctrl+K", () => {
  it("normaliza diacríticos y mayúsculas para búsqueda en español", () => {
    expect(normalizePaletteSearch("Café Aurora")).toBe("cafe aurora");
    expect(normalizePaletteSearch("Campaña en Revisión")).toBe("campana en revision");
  });

  it("filtra marcas y piezas sin distinguir tildes, navega con teclado y pasa axe-core", async () => {
    const onOpenBrand = vi.fn();
    const onOpenPiece = vi.fn();
    const onOpenChange = vi.fn();
    await mountPalette(makeProps({ onOpenBrand, onOpenPiece, onOpenChange }));

    // Muestra los 5 grupos cuando el piloto de contenido está activo.
    const groups = Array.from(document.querySelectorAll<HTMLElement>('[role="group"]')).map((el) => el.getAttribute("aria-label"));
    expect(groups).toEqual(["Acciones", "Marcas", "Piezas", "Notas", "Pendientes"]);

    // La entrada delega el foco tras pintar para que react-aria no oculte la paleta 600 ms en pantallas táctiles.
    expect(document.querySelector('input[role="combobox"]')?.hasAttribute("autofocus")).toBe(false);

    // Accesibilidad WCAG 2.1 A/AA sobre la paleta abierta con marcas y piezas.
    expect((await axe.run(document.body, AXE_OPTIONS)).violations).toEqual([]);

    // Buscar «cafe» (sin tilde) encuentra la marca «Café Aurora» y la pieza ligada a esa marca.
    const input = await typeQuery("cafe");
    const options = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
    expect(options).toHaveLength(2);
    expect(options[0]?.textContent).toContain("Café Aurora");
    expect(options[1]?.textContent).toContain("Carrusel de temporada");

    // Flecha abajo selecciona la pieza y Enter la abre y cierra la paleta.
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    expect(input.getAttribute("aria-activedescendant")).toBe(options[1]?.id);
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onOpenPiece).toHaveBeenCalledWith("p1");

    // Buscar por campaña («campana invierno») y abrir marca directamente.
    await typeQuery("lirica");
    const liricaBrand = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'))[0]!;
    expect(liricaBrand.textContent).toContain("Estudio Lírica");
    await act(async () => { liricaBrand.click(); });
    expect(onOpenBrand).toHaveBeenCalledWith("b2");
  });

  it("oculta grupos de contenido fuera del piloto y anuncia carga retrasada sin falso estado vacío", async () => {
    await mountPalette(makeProps({ brands: undefined, pieces: undefined, onOpenBrand: undefined, onOpenPiece: undefined }));
    const groups = Array.from(document.querySelectorAll<HTMLElement>('[role="group"]')).map((el) => el.getAttribute("aria-label"));
    expect(groups).toEqual(["Acciones", "Notas", "Pendientes"]);

    await act(async () => {
      activeRoot!.render(createElement(CommandPalette, makeProps({ actions: [], notes: [], todos: [], brands: [], pieces: [], loadingContent: true })));
    });
    await typeQuery("sin-coincidencia");
    expect(document.querySelector('[aria-busy="true"]')?.textContent).toContain("Cargando piezas del espacio");
    expect(document.body.textContent).not.toContain("Nada coincide con");
  });
});
