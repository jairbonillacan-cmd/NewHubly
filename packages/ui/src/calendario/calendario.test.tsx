import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  Calendar,
  CalendarioLista,
  CalendarioMes,
  CalendarioSemana,
  DateField,
  DatePicker,
  PiezaChip,
  buildMonthGrid,
  buildWeekDays,
  esPiezaAtrasada,
  filtrarPiezasTexto,
  resumenPeriodoCalendario,
  sumarDiasIso,
  type CalendarioPiezaItem,
} from "../index";

const TODAY = "2026-11-06";

const PIEZAS: CalendarioPiezaItem[] = [
  { id: "p1", titulo: "Reel de proceso", marcaId: "m1", marcaNombre: "Café Aurora", marcaColor: "arena", canal: "instagram", estado: "publicada", fecha: TODAY, hora: "09:00", campana: "Otoño", responsableNombre: "Ana" },
  { id: "p2", titulo: "Hilo técnico", marcaId: "m2", marcaNombre: "Lumen", marcaColor: "azul", canal: "x", estado: "aprobada", fecha: TODAY, hora: "11:00" },
  { id: "p3", titulo: "Post de cultura", marcaId: "m3", marcaNombre: "Pulso", marcaColor: "verde", canal: "linkedin", estado: "revision", fecha: TODAY, hora: "13:00" },
  { id: "p4", titulo: "Boletín mensual", marcaId: "m4", marcaNombre: "Nube", marcaColor: "lila", canal: "email", estado: "borrador", fecha: TODAY, hora: "16:00" },
  { id: "p5", titulo: "Guía de cierre", marcaId: null, marcaNombre: null, marcaColor: null, canal: "blog", estado: "idea", fecha: TODAY, hora: "18:00" },
];

describe("Calendario editorial en @hubly/ui (ADR 0011, issues 195 y 228)", () => {
  it("reexporta DatePicker, DateField y Calendar de HeroUI v3 OSS desde la frontera cliente de @hubly/ui", () => {
    expect(typeof DatePicker).toBe("function");
    expect(typeof DateField).toBe("function");
    expect(typeof Calendar).toBe("function");
  });

  it("construye mes y semana en es-MX iniciando siempre en lunes (Lun a Dom)", () => {
    const days = buildWeekDays("2026-11-06", TODAY);
    expect(days.map((d) => d.weekdayLabel)).toEqual(["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"]);
    expect(days[0]?.date).toBe("2026-11-02");
    expect(days[6]?.date).toBe("2026-11-08");
    expect(days.find((d) => d.isToday)?.date).toBe(TODAY);

    const weeks = buildMonthGrid("2026-11-06", TODAY);
    expect(weeks.length).toBeGreaterThanOrEqual(5);
    expect(weeks[0]?.[0]?.date).toBe("2026-10-26");
    expect(weeks[0]?.[0]?.inCurrentMonth).toBe(false);
    expect(weeks[0]?.[6]?.date).toBe("2026-11-01");
    expect(weeks[0]?.[6]?.inCurrentMonth).toBe(true);
  });

  it("CalendarioMes renderiza jerarquía ARIA grid/row/gridcell, cabeceras Lun..Dom y expande «+N más»", () => {
    const html = renderToStaticMarkup(
      createElement(CalendarioMes, {
        anchorDate: TODAY,
        todayDate: TODAY,
        piezas: PIEZAS,
        onCreateOnDate: vi.fn(),
        onDropPieceOnDate: vi.fn(),
      }),
    );
    expect(html).toContain('role="grid"');
    expect(html).toContain('aria-label="Calendario mensual"');
    expect(html).toContain('overflow-x-auto');
    expect(html).toContain('min-w-(--calendario-mes-min)');
    expect(html).toContain('size-6 shrink-0');
    expect(html).toContain('role="gridcell"');
    const headers = Array.from(html.matchAll(/role="columnheader"[^>]*>([^<]+)<\/div>/g), (m) => m[1]);
    expect(headers).toEqual(["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"]);
    expect(html).toContain("+2 más");
    expect(html).toContain("Reel de proceso");
    expect(html).not.toContain("Guía de cierre");

    const expandedHtml = renderToStaticMarkup(
      createElement(CalendarioMes, {
        anchorDate: TODAY,
        todayDate: TODAY,
        piezas: PIEZAS,
        defaultExpandedDates: [TODAY],
      }),
    );
    expect(expandedHtml).toContain("Guía de cierre");
    expect(expandedHtml).not.toContain("+2 más");
    expect(expandedHtml).toContain("Ver menos");
  });

  it("CalendarioSemana, CalendarioLista y PiezaChip renderizan colores semánticos, piezas sin marca (issue 228) y callbacks", () => {
    const semanaHtml = renderToStaticMarkup(
      createElement(CalendarioSemana, { anchorDate: TODAY, todayDate: TODAY, piezas: PIEZAS.slice(0, 2), onCreateOnDate: vi.fn() }),
    );
    expect(semanaHtml).toContain('aria-label="Calendario semanal"');
    expect(semanaHtml).toContain("Sin entregas");
    expect(semanaHtml).toContain('aria-label="Crear pieza el viernes, 6 de noviembre"');

    const listaHtml = renderToStaticMarkup(
      createElement(CalendarioLista, { todayDate: TODAY, piezas: PIEZAS.slice(0, 2), onCreatePieza: vi.fn() }),
    );
    expect(listaHtml).toContain('aria-label="Agenda editorial"');
    expect(listaHtml).toContain("2 piezas");
    expect(listaHtml).toContain(">Hoy<");
    expect(listaHtml).toContain('aria-label="Crear pieza el viernes, 6 de noviembre"');

    // Regresión: ninguna etiqueta accesible de las tres vistas lee una fecha ISO («2026-11-06») en voz alta.
    const mesHtml = renderToStaticMarkup(
      createElement(CalendarioMes, { anchorDate: TODAY, todayDate: TODAY, piezas: PIEZAS, onCreateOnDate: vi.fn() }),
    );
    for (const html of [semanaHtml, listaHtml, mesHtml]) {
      expect(html).not.toMatch(/aria-label="[^"]*\d{4}-\d{2}-\d{2}[^"]*"/);
    }
    expect(mesHtml).toContain('aria-label="Crear pieza el lunes, 2 de noviembre"');

    const vaciaHtml = renderToStaticMarkup(
      createElement(CalendarioLista, { todayDate: TODAY, piezas: [], onCreatePieza: vi.fn(), onClearFilters: vi.fn() }),
    );
    expect(vaciaHtml).toContain('role="status"');
    expect(vaciaHtml).toContain("Sin piezas en este periodo");
    expect(vaciaHtml).toContain("Nueva pieza");
    expect(vaciaHtml).toContain("Quitar filtros");

    const onSelect = vi.fn();
    const chipEl = PiezaChip({ pieza: PIEZAS[0]!, draggable: true, selected: true, onSelect });
    chipEl.props.onClick();
    expect(onSelect).toHaveBeenCalledWith("p1");

    const chipHtml = renderToStaticMarkup(createElement(PiezaChip, { pieza: PIEZAS[0]!, draggable: true, selected: true, onSelect }));
    expect(chipHtml).toContain("<button");
    expect(chipHtml).toContain('data-piece-id="p1"');
    expect(chipHtml).toContain('data-brand-color="arena"');
    expect(chipHtml).toContain("var(--tint-sand)");
    expect(chipHtml).toContain('aria-pressed="true"');
    expect(chipHtml).toContain("Campaña Otoño");
    expect(chipHtml).toContain("Responsable Ana");
    expect(chipHtml).toContain("Publicada");
    expect(chipHtml).toContain(">IG<");
    expect(chipHtml).not.toMatch(/<button[^>]*>\s*<\/button>/);

    // Sin `onSelect`, la ficha se renderiza como contenido no interactivo (sin botón inerte).
    const readOnlyHtml = renderToStaticMarkup(createElement(PiezaChip, { pieza: PIEZAS[4]! }));
    expect(readOnlyHtml).toContain("<div");
    expect(readOnlyHtml).not.toContain("<button");
    expect(readOnlyHtml).not.toContain("aria-label=");
    expect(readOnlyHtml).toContain("Sin marca");
    expect(readOnlyHtml).toContain("var(--surface-raised)");
    expect(readOnlyHtml).not.toContain("data-brand-color=");
  });

  it("detecta piezas atrasadas, resume el periodo, filtra texto sin tildes y suma días cruzando año (issue 196)", () => {
    const ayer = "2026-11-05";
    expect(esPiezaAtrasada({ fecha: ayer, estado: "revision" }, TODAY)).toBe(true);
    expect(esPiezaAtrasada({ fecha: ayer, estado: "publicada" }, TODAY)).toBe(false);
    expect(esPiezaAtrasada({ fecha: ayer, estado: "medida" }, TODAY)).toBe(false);
    expect(esPiezaAtrasada({ fecha: TODAY, estado: "borrador" }, TODAY)).toBe(false);

    const mix: CalendarioPiezaItem[] = [
      { ...PIEZAS[2]!, fecha: ayer }, // revision atrasada
      { ...PIEZAS[0]!, fecha: ayer }, // publicada ayer -> no atrasada
      PIEZAS[3]!, // borrador hoy
    ];
    expect(resumenPeriodoCalendario(mix, TODAY)).toEqual({
      total: 3,
      atrasadas: 1,
      porEstado: [
        { estado: "borrador", cantidad: 1 },
        { estado: "revision", cantidad: 1 },
        { estado: "publicada", cantidad: 1 },
      ],
    });

    const briefs = new Map([["p4", "Descuentos de temporada navideña"]]);
    expect(filtrarPiezasTexto(PIEZAS, "cafe", briefs).map((p) => p.id)).toEqual(["p1"]);
    expect(filtrarPiezasTexto(PIEZAS, "navidena", briefs).map((p) => p.id)).toEqual(["p4"]);
    expect(filtrarPiezasTexto(PIEZAS, "en revision", briefs).map((p) => p.id)).toEqual(["p3"]);
    expect(sumarDiasIso("2026-12-31", 1)).toBe("2027-01-01");
    expect(sumarDiasIso("2026-12-28", 7)).toBe("2027-01-04");

    const atrasadaHtml = renderToStaticMarkup(createElement(PiezaChip, { pieza: mix[0]!, atrasada: true, onSelect: vi.fn() }));
    expect(atrasadaHtml).toContain(">Atrasada<");
    expect(atrasadaHtml).toContain("· Atrasada ·");
    expect(atrasadaHtml).toContain('class="shrink-0">IN</span>');
  });
});
