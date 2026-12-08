// @vitest-environment happy-dom
// Accesibilidad automática con axe-core sobre el marcado real de los componentes (WCAG 2.1 A/AA).
import axe from "axe-core";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PIEZA_CAMBIOS, PORTAL_PROPS, SECCION_PROPS } from "./aprobacion/aprobacion.fixtures";
import { AprobacionPiezaSeccion, AprobacionPortal, CalendarioMes, CalendarioSemana, ClientesPanel, PiezaChip, type CalendarioPiezaItem, type MarcaItem } from "./index";

/**
 * happy-dom no calcula diseño, así que el contraste de color no se puede medir aquí (lo cubren los tokens semánticos
 * y la revisión visual). Todo lo demás de WCAG 2.1 A/AA sí se comprueba sobre el DOM real.
 */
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

const DIA = "2026-12-09";
const PIEZAS: CalendarioPiezaItem[] = [
  { id: "propia", titulo: "Propia", marcaId: null, canal: "instagram", estado: "borrador", fecha: DIA, movible: true },
  { id: "ajena", titulo: "Ajena", marcaId: null, canal: "x", estado: "idea", fecha: DIA, movible: false },
];
const MARCAS: MarcaItem[] = [
  { id: "m1", nombre: "Café Aurora", color: "arena", visibilidad: "workspace", archivada: false, esMia: true },
  { id: "m2", nombre: "Lumen", color: "lila", visibilidad: "private", archivada: false, esMia: true },
  { id: "m3", nombre: "Norte", color: "verde", visibilidad: "workspace", archivada: true, esMia: false },
];

describe("accesibilidad con axe-core (WCAG 2.1 A/AA)", () => {
  it("la configuración detecta una infracción real (la prueba no es un falso verde)", async () => {
    const violations = await axeViolations(createElement("button", { type: "button" }));
    expect(violations.some((v) => v.startsWith("button-name"))).toBe(true);
  });

  it.each([
    ["Clientes con gestión", createElement(ClientesPanel, {
      marcas: MARCAS, puedeGestionar: true, puedeCompartir: true,
      onCrear: async () => null, onEditar: async () => null, onArchivar: () => {}, calendarioHref: (id: string) => `/calendario?marca=${id}`,
    })],
    ["Clientes en lectura", createElement(ClientesPanel, {
      marcas: MARCAS, puedeGestionar: false, puedeCompartir: false,
      onCrear: async () => null, onEditar: async () => null, onArchivar: () => {}, calendarioHref: (id: string) => `/calendario?marca=${id}`,
    })],
    ["Calendario semana", createElement(CalendarioSemana, { anchorDate: DIA, todayDate: DIA, piezas: PIEZAS, onDropPieceOnDate: vi.fn() })],
    ["Calendario mes", createElement(CalendarioMes, { anchorDate: DIA, todayDate: DIA, piezas: PIEZAS, onDropPieceOnDate: vi.fn() })],
    ["Ficha de pieza", createElement(PiezaChip, { pieza: PIEZAS[0]!, draggable: true, onSelect: vi.fn() })],
    ["Portal de aprobación con piezas pendientes", createElement(AprobacionPortal, PORTAL_PROPS)],
    ["Portal de aprobación listo para decidir", createElement(AprobacionPortal, { ...PORTAL_PROPS, nombre: "Ana", verificacionLista: true })],
    ["Portal de aprobación respondido", createElement(AprobacionPortal, { ...PORTAL_PROPS, piezas: [PIEZA_CAMBIOS] })],
    ["Aprobación del cliente en el detalle de pieza", createElement(AprobacionPiezaSeccion, { ...SECCION_PROPS, enAprobacion: true })],
    ["Aprobación del cliente cargando", createElement(AprobacionPiezaSeccion, { ...SECCION_PROPS, enlaces: null, decisiones: null })],
  ])("%s no tiene infracciones", async (_, element) => {
    expect(await axeViolations(element)).toEqual([]);
  });
});
