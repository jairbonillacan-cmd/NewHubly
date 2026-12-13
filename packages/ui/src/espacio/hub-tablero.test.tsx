// @vitest-environment happy-dom
import axe from "axe-core";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_PREFERENCIAS, EspacioHoy, HubTablero, NOTAS_EN_TABLERO, NotasVista, filtrarNotas, hubVistaDeRuta, hubVistaHref, notasDelTablero,
  type EspacioHoyProps, type EspacioNote, type HubTableroProps,
} from "../index";

const noop = () => {};
const nota = (id: string, extra: Partial<EspacioNote> = {}): EspacioNote => ({ id, title: `Nota ${id}`, content: "", isPinned: false, isArchived: false, ...extra });

const tablero: HubTableroProps = {
  nombre: "Ana Sofía Pérez",
  todayDate: "2026-12-08",
  conteos: { hoy: 2, vencidos: 1, piezasSemana: 4, notas: 3 },
  filtro: null,
  onFiltro: noop,
  onAbrirCalendario: noop,
  onAbrirNotas: noop,
  onAbrirNota: noop,
  onNuevaNota: noop,
  notas: [nota("a"), nota("b", { isPinned: true })],
  widgetDatos: { timezone: "America/Mexico_City", todos: [], todayDate: "2026-12-08", semana: { hechos: 0, total: 0 }, onToggleTodo: noop },
  pendientes: createElement("section", { id: "panel-hoy" }, "Pendientes"),
};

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

describe("Hub como tablero y Notas como vista dentro del Hub", () => {
  it("las rutas del Hub distinguen el tablero (/hub) de las notas (/hub/notas)", () => {
    expect(hubVistaHref("tablero")).toBe("/hub");
    expect(hubVistaHref("notas")).toBe("/hub/notas");
    expect(hubVistaDeRuta("/hub")).toBe("tablero");
    expect(hubVistaDeRuta("/hub/notas")).toBe("notas");
    expect(hubVistaDeRuta("/hub/notas/")).toBe("notas");
    expect(hubVistaDeRuta("/notas")).toBe("tablero");
    expect(hubVistaDeRuta("/calendario")).toBe("tablero");
  });

  it("la tarjeta de notas muestra primero las fijadas, sin archivadas y con un tope", () => {
    const notas = [nota("1"), nota("2", { isArchived: true }), nota("3", { isPinned: true }), nota("4"), nota("5"), nota("6")];
    const visibles = notasDelTablero(notas);
    expect(visibles.map((n) => n.id)).toEqual(["3", "1", "4", "5"]);
    expect(visibles).toHaveLength(NOTAS_EN_TABLERO);
  });

  it("la búsqueda de notas ignora mayúsculas y acentos, y busca también en el contenido", () => {
    const notas = [nota("1", { title: "Brief campaña verano" }), nota("2", { content: "Acuerdos con CAFÉ Aurora" }), nota("3", { title: "Otra" })];
    expect(filtrarNotas(notas, "campana").map((n) => n.id)).toEqual(["1"]);
    expect(filtrarNotas(notas, "cafe aurora").map((n) => n.id)).toEqual(["2"]);
    expect(filtrarNotas(notas, "   ")).toHaveLength(3);
    expect(filtrarNotas(notas, "nada")).toEqual([]);
  });

  it("el tablero saluda por nombre y resume el día en indicadores accionables", () => {
    const html = renderToStaticMarkup(createElement(HubTablero, tablero));
    expect(html).toContain("Hola, Ana");
    expect(html).toContain('aria-label="Resumen del día"');
    for (const texto of ["Para hoy", "Vencidos", "Piezas", "piezas esta semana", "Notas", "Tu semana", "Enfoque", "Ver todas"]) {
      expect(html, texto).toContain(texto);
    }
    // La nota fijada va primero en la tarjeta.
    expect(html.indexOf("Nota b")).toBeLessThan(html.indexOf("Nota a"));
    // Sin calendario activo el indicador no inventa datos.
    const sinCalendario = renderToStaticMarkup(createElement(HubTablero, { ...tablero, conteos: { ...tablero.conteos, piezasSemana: null }, onAbrirCalendario: undefined }));
    expect(sinCalendario).toContain("Calendario sin activar");
    // Hay más notas en el servidor que las cargadas: «N+».
    expect(renderToStaticMarkup(createElement(HubTablero, { ...tablero, conteos: { ...tablero.conteos, hayMasNotas: true } }))).toContain(">3+<");
  });

  it("el filtro activo se marca en su indicador", () => {
    const html = renderToStaticMarkup(createElement(HubTablero, { ...tablero, filtro: "vencidos" }));
    expect(html).toMatch(/aria-pressed="true"[^>]*>[\s\S]*?Vencidos/);
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
  });

  it("la vista Notas lista fijadas, resto y archivadas aparte, con el editor al lado", () => {
    const html = renderToStaticMarkup(createElement(NotasVista, {
      notes: [nota("1"), nota("2", { isPinned: true }), nota("3", { isArchived: true })],
      openNoteId: "1",
      onOpen: noop,
      onCreateNote: noop,
      onVolver: noop,
      editor: createElement("div", { id: "editor" }, "Editor"),
    }));
    expect(html).toContain('data-hub-vista="notas"');
    expect(html).toContain('aria-label="Volver al Hub"');
    expect(html).toContain("Fijadas · 1");
    expect(html).toContain("Todas · 1");
    expect(html).toContain("Ver archivadas (1)");
    expect(html).not.toContain("Nota 3");
    expect(html).toMatch(/aria-current="true"[^>]*>[\s\S]*?Nota 1/);
    expect(html).toContain('id="editor"');
  });

  it("tablero y notas cumplen WCAG 2.1 A/AA en axe-core", async () => {
    expect(await axeViolations(createElement(HubTablero, tablero))).toEqual([]);
    expect(await axeViolations(createElement(NotasVista, {
      notes: [nota("1"), nota("2", { isPinned: true })], openNoteId: "1", onOpen: noop, onCreateNote: noop, onVolver: noop,
      editor: createElement("div", null, "Editor"),
    }))).toEqual([]);
  });

  it("el espacio monta el tablero en /hub y la vista de notas en /hub/notas; el modo enfoque deja solo pendientes", () => {
    const base: EspacioHoyProps = {
      todayDate: "2026-12-08", todos: [], notes: [nota("n1", { title: "Minuta", isPinned: true })], noteSaveStates: {},
      analyzeCapture: (text: string) => ({ title: text, dueDate: null, dueKeyword: null, priority: null, noteQuery: null }),
      onCapture: async () => true, onToggleTodo: noop, onCreateNote: async () => null, onSaveNote: noop, onTogglePin: noop,
      onToggleArchive: noop, onExport: noop, onSignOut: noop,
    };
    const hub = renderToStaticMarkup(createElement(EspacioHoy, base));
    expect(hub).toContain('data-hub-vista="tablero"');
    expect(hub).toContain('id="panel-hoy"');
    expect(hub).not.toContain('id="nota-titulo"');

    const notas = renderToStaticMarkup(createElement(EspacioHoy, { ...base, initialHubVista: "notas" }));
    expect(notas).toContain('data-hub-vista="notas"');
    expect(notas).toContain('id="nota-titulo"');
    expect(notas).not.toContain('id="panel-hoy"');

    const enfoque = renderToStaticMarkup(createElement(EspacioHoy, { ...base, initialPreferences: { ...DEFAULT_PREFERENCIAS, distribucion: "enfoque" } }));
    expect(enfoque).toContain('data-hub-vista="enfoque"');
    expect(enfoque).not.toContain('data-hub-vista="tablero"');
  });
});
