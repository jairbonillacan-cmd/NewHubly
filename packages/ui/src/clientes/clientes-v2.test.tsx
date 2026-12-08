// @vitest-environment happy-dom
import axe from "axe-core";
import { act, createElement, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ClientesPanel,
  type ClientesPanelProps,
  type MarcaItem,
  type MarcaResumenMedio,
  type MarcaResumenPieza,
} from "../index";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const MARCAS: MarcaItem[] = [
  { id: "m1", nombre: "Café Aurora", color: "arena", visibilidad: "workspace", archivada: false, esMia: true },
  { id: "m2", nombre: "Lumen Studio", color: "lila", visibilidad: "private", archivada: false, esMia: true },
];

const PIEZAS: MarcaResumenPieza[] = [
  { id: "p1", titulo: "Carrusel de cata", marcaId: "m1", canal: "instagram", estado: "borrador", fecha: "2026-12-09", hora: "10:00", campana: "Invierno" },
  { id: "p2", titulo: "Video apertura", marcaId: "m1", canal: "tiktok", estado: "aprobacion_cliente", fecha: "2026-12-10", hora: null, campana: "Invierno" },
  { id: "p3", titulo: "Post de Lumen", marcaId: "m2", canal: "linkedin", estado: "publicada", fecha: "2026-12-05", hora: null, campana: "" },
];

const MEDIOS: MarcaResumenMedio[] = [
  { id: "a1", brandId: "m1", fileName: "cafe-hero.webp", mimeType: "image/webp", byteSize: 204_800, usageCount: 2, url: "/api/media/brands/a1", archived: false },
];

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

function makeProps(over: Partial<ClientesPanelProps> = {}): ClientesPanelProps {
  return {
    marcas: MARCAS,
    piezas: PIEZAS,
    medios: MEDIOS,
    puedeGestionar: true,
    puedeCompartir: true,
    onCrear: async () => null,
    onEditar: async () => null,
    onArchivar: () => {},
    calendarioHref: (id) => `/calendario?marca=${id}`,
    contenidoPiezaHref: (pieceId) => `/contenido?pieza=${pieceId}`,
    contenidoHref: "/contenido",
    ...over,
  };
}

describe("Clientes v2: tarjetas cuadradas 1:1 y Lobby de marca con datos reales", () => {
  it("muestra tarjetas cuadradas con conteos reales de piezas, aprobaciones y medios", () => {
    const html = renderToStaticMarkup(createElement(ClientesPanel, makeProps()));
    expect(html).toContain('data-marca-card="square"');
    expect(html).toContain("sm:aspect-square");
    expect(html).toContain("1 activa");
    expect(html).toContain("1 en aprobación");
    expect(html).toContain("1 medio");
  });

  it("al pulsar una marca abre su Lobby, cambia entre pestañas reales y vuelve a la rejilla", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => { root.render(createElement(ClientesPanel, makeProps())); });

    const abrirAurora = Array.from(container.querySelectorAll("button")).find((b) => b.textContent === "Café Aurora")!;
    await act(async () => { abrirAurora.click(); });

    expect(container.querySelector('[data-marca-lobby="m1"]')).not.toBeNull();
    expect(container.textContent).toContain("Carrusel de cata");
    expect(container.querySelector('a[href="/contenido?pieza=p1"]')).not.toBeNull();
    // No filtra piezas de otra marca.
    expect(container.textContent).not.toContain("Post de Lumen");

    const tabAprob = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((t) => t.textContent?.includes("Aprobaciones"))!;
    await act(async () => { tabAprob.click(); });
    expect(container.textContent).toContain("Video apertura");

    const tabMedios = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((t) => t.textContent?.includes("Medios"))!;
    await act(async () => { tabMedios.click(); });
    expect(container.textContent).toContain("cafe-hero.webp");

    const tabResumen = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((t) => t.textContent?.includes("Resumen"))!;
    await act(async () => { tabResumen.click(); });
    expect(container.textContent).toContain("Medios en biblioteca");

    // Accesibilidad WCAG 2.1 A/AA del lobby abierto.
    document.documentElement.lang = "es";
    document.title = "Hubly";
    const { violations } = await axe.run(container, AXE_OPTIONS);
    expect(violations).toEqual([]);

    const volver = Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.includes("Todas las marcas"))!;
    await act(async () => { volver.click(); });
    expect(container.querySelector('[data-marca-lobby="m1"]')).toBeNull();
    expect(container.querySelectorAll('[data-marca-card="square"]').length).toBe(2);

    await act(async () => root.unmount());
    container.remove();
  });

  it("la rejilla cuadrada de Clientes cumple WCAG 2.1 A/AA sin infracciones en axe-core", async () => {
    expect(await axeViolations(createElement(ClientesPanel, makeProps()))).toEqual([]);
  });
});
