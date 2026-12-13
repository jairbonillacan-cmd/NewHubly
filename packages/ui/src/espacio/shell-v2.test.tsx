// @vitest-environment happy-dom
import axe from "axe-core";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Carril, DEFAULT_PREFERENCIAS, EspacioEstado, EspacioHoy, HerramientaIcono, Icon, type EspacioHoyProps, type HerramientaId } from "../index";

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

describe("Shell minimalista estilo Planealo y /hub estructurado por defecto", () => {
  it("usa el HUD minimalista y la vista estructurada (lado) por defecto sin TopBar, wallpaper ni bandeja, manteniendo Lienzo libre opcional", () => {
    expect(DEFAULT_PREFERENCIAS.distribucion).toBe("lado");
    const html = renderToStaticMarkup(createElement(EspacioHoy, base));
    expect(html).toContain('data-shell-modo="minimalista"');
    // /hub es un tablero: resumen del día, pendientes y tarjetas; las notas viven en su propia vista (/hub/notas).
    expect(html).toContain('data-hub-vista="tablero"');
    expect(html).not.toContain('data-hub-vista="notas"');
    expect(html).toContain('data-panel-variante="planealo"');
    expect(html).toContain('aria-label="Opciones"');
    expect(html).toContain("hubly-mobile-pill-dock");
    expect(html).toContain("hubly-mobile-options-orb");
    expect(html).not.toContain('aria-label="Controles del espacio"');
    expect(html).not.toContain('aria-label="Widgets en bandeja"');
    // Lienzo libre sigue disponible como modo opcional sin romper el render.
    const libre = renderToStaticMarkup(createElement(EspacioHoy, {
      ...base,
      initialPreferences: { ...DEFAULT_PREFERENCIAS, distribucion: "libre" },
    }));
    expect(libre).toContain('data-shell-modo="lienzo"');
    expect(libre).not.toContain('data-hub-vista="tablero"');
  });

  it("el carril usa orbes flotantes .hubly-orb-btn sin caja, recoge herramientas futuras en «Próximamente» y expone Opciones", () => {
    const habilitadas = new Set<HerramientaId>(["calendario", "contenido", "clientes"]);
    const html = renderToStaticMarkup(createElement(Carril, {
      activa: "hoy",
      onSelect: noop,
      hoyPendientes: 2,
      habilitadas,
      onOpenSearch: noop,
      onOpenApariencia: noop,
    }));
    expect(html).toContain("hubly-orb-btn");
    expect(html).toContain("bg-transparent");
    expect(html).toContain('aria-label="Calendario"');
    expect(html).toContain('aria-label="Contenido"');
    expect(html).toContain('aria-label="Clientes"');
    // Anuncios y Reportes quedan recogidos bajo el botón desplegable para mantener limpio el riel principal.
    expect(html).not.toContain('aria-label="Anuncios, próximamente"');
    expect(html).not.toContain('aria-label="Reportes, próximamente"');
    expect(html).toContain('aria-label="Ver herramientas próximas"');
    expect(html).toContain('aria-label="Buscar o ejecutar (Ctrl K)"');
    expect(html).toContain('aria-label="Opciones y apariencia"');
  });

  it("en /hub prioriza Respuestas de clientes y Piezas para hoy por encima de los pendientes; en /hub/notas muestra punto discreto de guardado", () => {
    const props: EspacioHoyProps = {
      ...base,
      herramientas: { contenido: createElement("div", null, "Contenido") },
      todos: [{ id: "t1", title: "Llamar a estudio", detail: "", dueDate: "2026-12-08", priority: "medium", isDone: false, noteId: null }],
      notes: [{ id: "n1", title: "Minuta", content: "Acuerdos", isPinned: true, isArchived: false }],
      avisosAprobacion: [{ id: "a1", pieceId: "p1", tipo: "cambios", titulo: "Carrusel lanzamiento", canal: "instagram", marcaColor: "arena", detalle: "Ajustar copy" }],
      contenidoResumen: {
        paraHoyOAtrasadas: [{ id: "p2", titulo: "Reel producto", marcaId: null, canal: "instagram", estado: "borrador", fecha: "2026-12-08", atrasada: false, marcaColor: "azul" }],
        enRevision: [],
      },
    };
    const html = renderToStaticMarkup(createElement(EspacioHoy, props));
    const idxAvisos = html.indexOf("Respuestas de clientes");
    const idxPiezas = html.indexOf("Piezas para hoy y en revisión");
    const idxPendiente = html.indexOf("Llamar a estudio");
    expect(idxAvisos).toBeGreaterThan(-1);
    expect(idxPiezas).toBeGreaterThan(idxAvisos);
    expect(idxPendiente).toBeGreaterThan(idxPiezas);
    // La nota fijada se asoma en la tarjeta del tablero; el editor queda en /hub/notas.
    expect(html).toContain("Minuta");
    expect(html).not.toContain('data-nota-guardado="saved"');
    const notas = renderToStaticMarkup(createElement(EspacioHoy, { ...props, initialHubVista: "notas" }));
    expect(notas).toContain('data-hub-vista="notas"');
    expect(notas).toContain('data-nota-guardado="saved"');
    expect(notas).not.toContain("Llamar a estudio");
  });

  it("el carril y el shell minimalista cumplen WCAG 2.1 A/AA sin infracciones en axe-core", async () => {
    const habilitadas = new Set<HerramientaId>(["calendario", "contenido", "clientes"]);
    const railViolations = await axeViolations(createElement(Carril, {
      activa: "contenido",
      onSelect: noop,
      hoyPendientes: 1,
      habilitadas,
      onOpenSearch: noop,
      onOpenApariencia: noop,
    }));
    expect(railViolations).toEqual([]);

    const shellViolations = await axeViolations(createElement(EspacioHoy, {
      ...base,
      herramientas: { calendario: createElement("div", null, "Cal"), contenido: createElement("div", null, "Cont") },
      notes: [{ id: "n1", title: "Ideas", content: "Borrador", isPinned: false, isArchived: false }],
      todos: [{ id: "t1", title: "Revisar entrega", detail: "", dueDate: "2026-12-08", priority: "medium", isDone: false, noteId: null }],
    }));
    expect(shellViolations).toEqual([]);

    const estadoHtml = renderToStaticMarkup(createElement(EspacioEstado, {
      title: "Sesión caducada",
      message: "Inicia sesión para continuar.",
      action: { label: "Volver a entrar", onPress: noop },
    }));
    expect(estadoHtml).toContain("bg-(--surface-canvas)");
    expect(estadoHtml).not.toContain("hubly-glass");
    const estadoViolations = await axeViolations(createElement(EspacioEstado, {
      title: "Sesión caducada",
      message: "Inicia sesión para continuar.",
      action: { label: "Volver a entrar", onPress: noop },
    }));
    expect(estadoViolations).toEqual([]);
  });

  it("los iconos del HUD usan currentColor sin gradientes globales con id fijo (evita pérdida en contenedores ocultos e invertidos)", () => {
    for (const name of ["mas", "buscar", "imagen", "salir", "chat"] as const) {
      const svg = renderToStaticMarkup(createElement(Icon, { name }));
      expect(svg, name).toContain('stroke="currentColor"');
      expect(svg, name).not.toContain("<linearGradient");
    }
    for (const id of ["hoy", "calendario", "contenido", "clientes"] as const) {
      const svg = renderToStaticMarkup(createElement(HerramientaIcono, { id, activo: true }));
      expect(svg, id).toContain('stroke="currentColor"');
      expect(svg, id).not.toContain("<linearGradient");
    }
  });
});
