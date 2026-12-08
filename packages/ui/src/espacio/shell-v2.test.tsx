// @vitest-environment happy-dom
import axe from "axe-core";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Carril, DEFAULT_PREFERENCIAS, EspacioHoy, type EspacioHoyProps, type HerramientaId } from "../index";

const noop = () => {};
const base: EspacioHoyProps = {
  todayDate: "2026-12-08",
  todos: [],
  notes: [],
  noteSaveStates: {},
  analyzeCapture: (text: string) => ({ title: text, dueDate: null, dueKeyword: null, priority: null, noteQuery: null }),
  onCapture: async () => true,
  onToggleTodo: noop,
  onCreateNote: async () => null,
  onSaveNote: noop,
  onTogglePin: noop,
  onToggleArchive: noop,
  onExport: noop,
  onSignOut: noop,
};

const AXE_OPTIONS: axe.RunOptions = {
  runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
  rules: { "color-contrast": { enabled: false } },
  resultTypes: ["violations"],
};

async function axeViolations(element: ReactElement): Promise<string[]> {
  document.documentElement.lang = "es";
  document.title = "Hubly";
  const parsed = new DOMParser().parseFromString(`<div>${renderToStaticMarkup(element)}</div>`, "text/html");
  document.body.replaceChildren(...Array.from(parsed.body.childNodes, (node) => document.importNode(node, true)));
  const { violations } = await axe.run(document.body, AXE_OPTIONS);
  return violations.map((v) => `${v.id}: ${v.help} → ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

describe("Shell v2 y /hub estructurado por defecto", () => {
  it("usa la vista estructurada (lado) por defecto y renderiza paneles mate con notas a la izquierda y operación a la derecha", () => {
    expect(DEFAULT_PREFERENCIAS.distribucion).toBe("lado");
    const html = renderToStaticMarkup(createElement(EspacioHoy, base));
    expect(html).toContain('data-hub-vista="estructurada"');
    expect(html).toContain('data-panel-variante="matte"');
    expect(html).toContain("hubly-surface-matte");
    expect(html).toContain('aria-label="Apariencia y diseño"');
    // Lienzo libre sigue disponible como modo opcional sin romper el render.
    const libre = renderToStaticMarkup(createElement(EspacioHoy, {
      ...base,
      initialPreferences: { ...DEFAULT_PREFERENCIAS, distribucion: "libre" },
    }));
    expect(libre).not.toContain('data-hub-vista="estructurada"');
  });

  it("el carril usa .hubly-morph-pill monocromático, recoge herramientas futuras en «Próximamente» cuando hay herramientas activas y expone Apariencia", () => {
    const habilitadas = new Set<HerramientaId>(["calendario", "contenido", "clientes"]);
    const html = renderToStaticMarkup(createElement(Carril, {
      expandido: false,
      activa: "hoy",
      onToggleExpandido: noop,
      onSelect: noop,
      hoyPendientes: 2,
      habilitadas,
      onOpenApariencia: noop,
    }));
    expect(html).toContain("hubly-morph-pill");
    expect(html).toContain("bg-(--action-primary)");
    expect(html).toContain('aria-label="Calendario"');
    expect(html).toContain('aria-label="Contenido"');
    expect(html).toContain('aria-label="Clientes"');
    // Anuncios y Reportes quedan recogidos bajo el botón desplegable para mantener limpio el riel principal.
    expect(html).not.toContain('aria-label="Anuncios, próximamente"');
    expect(html).not.toContain('aria-label="Reportes, próximamente"');
    expect(html).toContain('aria-label="Ver herramientas próximas"');
    expect(html).toContain('aria-label="Apariencia y diseño"');
    expect(html).toContain('data-acento="azul"');
  });

  it("en /hub prioriza Respuestas de clientes y Piezas para hoy por encima de los pendientes y muestra punto discreto de guardado en la nota", () => {
    const html = renderToStaticMarkup(createElement(EspacioHoy, {
      ...base,
      herramientas: { contenido: createElement("div", null, "Contenido") },
      todos: [{ id: "t1", title: "Llamar a estudio", detail: "", dueDate: "2026-12-08", priority: "medium", isDone: false, noteId: null }],
      notes: [{ id: "n1", title: "Minuta", content: "Acuerdos", isPinned: true, isArchived: false }],
      avisosAprobacion: [{ id: "a1", pieceId: "p1", tipo: "cambios", titulo: "Carrusel lanzamiento", canal: "instagram", marcaColor: "arena", detalle: "Ajustar copy" }],
      contenidoResumen: {
        paraHoyOAtrasadas: [{ id: "p2", titulo: "Reel producto", marcaId: null, canal: "instagram", estado: "borrador", fecha: "2026-12-08", atrasada: false, marcaColor: "azul" }],
        enRevision: [],
      },
    }));
    const idxAvisos = html.indexOf("Respuestas de clientes");
    const idxPiezas = html.indexOf("Piezas para hoy y en revisión");
    const idxPendiente = html.indexOf("Llamar a estudio");
    expect(idxAvisos).toBeGreaterThan(-1);
    expect(idxPiezas).toBeGreaterThan(idxAvisos);
    expect(idxPendiente).toBeGreaterThan(idxPiezas);
    expect(html).toContain('data-nota-guardado="saved"');
  });

  it("el carril v2 cumple WCAG 2.1 A/AA sin infracciones en axe-core", async () => {
    const habilitadas = new Set<HerramientaId>(["calendario", "contenido", "clientes"]);
    const violations = await axeViolations(createElement(Carril, {
      expandido: true,
      activa: "contenido",
      onToggleExpandido: noop,
      onSelect: noop,
      hoyPendientes: 1,
      habilitadas,
      onOpenApariencia: noop,
    }));
    expect(violations).toEqual([]);
  });
});
