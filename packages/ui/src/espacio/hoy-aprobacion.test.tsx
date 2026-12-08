// @vitest-environment happy-dom
// Bloque «Respuestas de clientes» de Hoy (ADR 0018, PR 5c): visibilidad, texto plano, apertura de la pieza y accesibilidad.
import axe from "axe-core";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { HoyPanel, type HoyPanelProps } from "./HoyPanel";
import type { EspacioAprobacionAviso } from "./types";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const AVISOS: EspacioAprobacionAviso[] = [
  { id: "cambios-d1", pieceId: "p1", tipo: "cambios", titulo: "Carrusel de cata", canal: "instagram", marcaColor: "arena", detalle: "Lucía: <b>Cambia la foto</b>" },
  { id: "vencido-l1-p2", pieceId: "p2", tipo: "vencido", titulo: "Boletín de enero", canal: "email", marcaColor: null, detalle: "Venció el 14 de diciembre sin respuesta. Reenvíalo o retírala de aprobación." },
];

function props(over: Partial<HoyPanelProps> = {}): HoyPanelProps {
  return {
    todos: [],
    notes: [],
    todayDate: "2026-12-07",
    filter: null,
    recentlyDone: new Set<string>(),
    freshIds: new Set<string>(),
    onToggle: () => {},
    onClearFilter: () => {},
    ...over,
  };
}

describe("HoyPanel · Respuestas de clientes", () => {
  it("lista cambios pedidos y enlaces vencidos con su distintivo y escapa el comentario del cliente", () => {
    const html = renderToStaticMarkup(createElement(HoyPanel, props({ avisosAprobacion: AVISOS })));
    expect(html).toContain("Respuestas de clientes · 2");
    expect(html).toContain("Pidió cambios");
    expect(html).toContain("Enlace vencido");
    expect(html).toContain("Carrusel de cata");
    expect(html).toContain("Venció el 14 de diciembre sin respuesta");
    expect(html).toContain("&lt;b&gt;Cambia la foto&lt;/b&gt;");
    expect(html).not.toContain("<b>Cambia la foto</b>");
  });

  it("se oculta sin avisos o con un filtro activo de pendientes", () => {
    expect(renderToStaticMarkup(createElement(HoyPanel, props({ avisosAprobacion: [] })))).not.toContain("Respuestas de clientes");
    expect(renderToStaticMarkup(createElement(HoyPanel, props()))).not.toContain("Respuestas de clientes");
    expect(renderToStaticMarkup(createElement(HoyPanel, props({ avisosAprobacion: AVISOS, filter: "vencidos" })))).not.toContain("Respuestas de clientes");
  });

  it("abre la pieza del aviso al pulsarlo", async () => {
    const onAbrirPieza = vi.fn();
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => { root.render(createElement(HoyPanel, props({ avisosAprobacion: AVISOS, onAbrirPieza }))); });
    const boton = Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.includes("Boletín de enero"))!;
    await act(async () => { boton.click(); });
    expect(onAbrirPieza).toHaveBeenCalledWith("p2");
    await act(async () => root.unmount());
    container.remove();
  });

  it("no tiene infracciones de axe (WCAG 2.1 A/AA)", async () => {
    document.documentElement.lang = "es";
    document.title = "Hubly";
    const parsed = new DOMParser().parseFromString(`<main>${renderToStaticMarkup(createElement(HoyPanel, props({ avisosAprobacion: AVISOS })))}</main>`, "text/html");
    document.body.replaceChildren(...Array.from(parsed.body.childNodes, (node) => document.importNode(node, true)));
    const { violations } = await axe.run(document.body, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      rules: { "color-contrast": { enabled: false } },
      resultTypes: ["violations"],
    });
    expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  });
});
