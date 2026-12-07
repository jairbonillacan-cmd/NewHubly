import { describe, expect, it } from "vitest";
import { CALENDARIO_BUSQUEDA_MAX, parseCalendarioUrl, serializeCalendarioUrl, toContentFilter } from "../src/components/calendario/calendario-url";

const MARCA = "8f6b2a6e-3c1d-4b7a-9e2f-1a2b3c4d5e6f";
const BASE = { vista: "mes" as const, fecha: null, filtros: {}, busqueda: "", soloAtrasadas: false };

describe("Estado del calendario en la URL (issue 196)", () => {
  it("lee vista, fecha y filtros válidos", () => {
    expect(parseCalendarioUrl(`?vista=semana&fecha=2026-12-06&marca=${MARCA}&canal=tiktok&estado=revision&campana=Reto%20diciembre`)).toEqual({
      vista: "semana", fecha: "2026-12-06", filtros: { marca: MARCA, canal: "tiktok", estado: "revision", campana: "Reto diciembre" }, busqueda: "", soloAtrasadas: false,
    });
  });

  it("ignora valores inválidos en vez de romper la pantalla o mandarlos al servidor", () => {
    const state = parseCalendarioUrl("?vista=anio&fecha=2026-02-30&marca=no-es-uuid&canal=myspace&estado=borrado&responsable=1&campana=%20%20");
    expect(state).toEqual({ vista: "mes", fecha: null, filtros: {}, busqueda: "", soloAtrasadas: false });
    expect(parseCalendarioUrl("", "lista").vista).toBe("lista");
  });

  it("escribe solo lo que no es por defecto y conserva otros parámetros", () => {
    expect(serializeCalendarioUrl({ ...BASE })).toBe("");
    expect(serializeCalendarioUrl({ ...BASE, vista: "lista", fecha: "2026-12-01", filtros: { canal: "email" } }, "?otro=1&canal=x"))
      .toBe("?otro=1&vista=lista&fecha=2026-12-01&canal=email");
    // En móvil la lista es la vista por defecto, así que elegir «mes» sí se guarda.
    expect(serializeCalendarioUrl({ ...BASE }, "", "lista")).toBe("?vista=mes");
  });

  it("ida y vuelta sin perder nada", () => {
    const state = { vista: "semana" as const, fecha: "2027-01-04", busqueda: "reto de oto", soloAtrasadas: true, filtros: { responsable: MARCA, campana: "Otoño" } };
    expect(parseCalendarioUrl(serializeCalendarioUrl(state))).toEqual(state);
  });

  it("traduce los filtros al contrato del servicio editorial", () => {
    expect(toContentFilter({ marca: MARCA, canal: "blog", estado: "idea", responsable: MARCA, campana: "Otoño" }, { from: "2026-11-30", to: "2027-01-03" })).toEqual({
      from: "2026-11-30", to: "2027-01-03", brandId: MARCA, channel: "blog", status: "idea", assigneeId: MARCA, campaign: "Otoño",
    });
    expect(toContentFilter({}, { from: "2026-12-01", to: "2026-12-31" })).toEqual({ from: "2026-12-01", to: "2026-12-31" });
  });

  it("la búsqueda y «Solo atrasadas» sobreviven a recargar y a compartir el enlace", () => {
    expect(serializeCalendarioUrl({ ...BASE, busqueda: "Black Friday", soloAtrasadas: true })).toBe("?q=Black+Friday&atrasadas=1");
    expect(parseCalendarioUrl("?q=Black+Friday&atrasadas=1")).toMatchObject({ busqueda: "Black Friday", soloAtrasadas: true });
    // Una búsqueda en blanco no ensucia la URL, y «atrasadas» solo se activa con el valor exacto.
    expect(serializeCalendarioUrl({ ...BASE, busqueda: "   " })).toBe("");
    expect(parseCalendarioUrl("?atrasadas=true").soloAtrasadas).toBe(false);
    // Al desactivarlas se borran de la query sin tocar otros parámetros.
    expect(serializeCalendarioUrl({ ...BASE }, "?otro=1&q=viejo&atrasadas=1")).toBe("?otro=1");
  });

  it("acota la búsqueda para que un enlace manipulado no meta textos enormes en la pantalla", () => {
    const larga = "x".repeat(CALENDARIO_BUSQUEDA_MAX + 50);
    expect(parseCalendarioUrl(`?q=${larga}`).busqueda).toHaveLength(CALENDARIO_BUSQUEDA_MAX);
    expect(new URLSearchParams(serializeCalendarioUrl({ ...BASE, busqueda: larga })).get("q")).toHaveLength(CALENDARIO_BUSQUEDA_MAX);
  });
});
