import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CalendarioMes, CalendarioSemana, PiezaChip, type CalendarioPiezaItem } from "../index";

const DIA = "2026-12-09";
const PIEZAS: CalendarioPiezaItem[] = [
  { id: "propia", titulo: "Propia", marcaId: null, canal: "instagram", estado: "borrador", fecha: DIA, movible: true },
  { id: "ajena", titulo: "Ajena", marcaId: null, canal: "x", estado: "idea", fecha: DIA, movible: false },
];
const arrastrable = (html: string, id: string) => new RegExp(`data-piece-id="${id}"[^>]*draggable="true"`).test(html);

describe("Reprogramar arrastrando (issue 196)", () => {
  it.each([
    ["semana", CalendarioSemana],
    ["mes", CalendarioMes],
  ] as const)("en %s solo se arrastran las piezas que la persona puede editar", (_, Vista) => {
    const html = renderToStaticMarkup(createElement(Vista, { anchorDate: DIA, todayDate: DIA, piezas: PIEZAS, onDropPieceOnDate: vi.fn() }));
    expect(arrastrable(html, "propia")).toBe(true);
    expect(arrastrable(html, "ajena")).toBe(false);
    // Sin quien reciba la pieza (lectura) no se arrastra nada.
    const lectura = renderToStaticMarkup(createElement(Vista, { anchorDate: DIA, todayDate: DIA, piezas: PIEZAS }));
    expect(arrastrable(lectura, "propia")).toBe(false);
  });

  it.each(["CalendarioSemana", "CalendarioMes"])("%s no apaga el resaltado al pasar sobre una ficha del mismo día", (nombre) => {
    const source = readFileSync(new URL(`./${nombre}.tsx`, import.meta.url), "utf8");
    expect(source).toContain("e.currentTarget.contains(e.relatedTarget as Node | null)");
  });

  it("el detalle ofrece «Mover a» como alternativa al arrastre (WCAG 2.5.7)", () => {
    const source = readFileSync(new URL("./PiezaDetalleDialog.tsx", import.meta.url), "utf8");
    expect(source).toMatch(/<Label>Mover a<\/Label>/);
  });
});

describe("Ficha de pieza en celdas estrechas (issue 196)", () => {
  it("la hora nunca se recorta: si falta ancho, el estado baja de línea", () => {
    const html = renderToStaticMarkup(createElement(PiezaChip, { pieza: { ...PIEZAS[0]!, hora: "10:30", estado: "revision" }, compact: true }));
    const hora = /<span class="([^"]*)">· 10:30<\/span>/.exec(html);
    expect(hora?.[1]).toContain("shrink-0");
    expect(hora?.[1]).not.toContain("truncate");
    expect(html).toMatch(/class="flex w-full flex-wrap/);
  });
});
