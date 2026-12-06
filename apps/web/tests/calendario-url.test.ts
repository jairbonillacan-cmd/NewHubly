import { describe, expect, it } from "vitest";
import { parseCalendarioUrl, serializeCalendarioUrl, toContentFilter } from "../src/components/calendario/calendario-url";

const MARCA = "8f6b2a6e-3c1d-4b7a-9e2f-1a2b3c4d5e6f";

describe("Estado del calendario en la URL (issue 196)", () => {
  it("lee vista, fecha y filtros válidos", () => {
    expect(parseCalendarioUrl(`?vista=semana&fecha=2026-12-06&marca=${MARCA}&canal=tiktok&estado=revision&campana=Reto%20diciembre`)).toEqual({
      vista: "semana", fecha: "2026-12-06", filtros: { marca: MARCA, canal: "tiktok", estado: "revision", campana: "Reto diciembre" },
    });
  });

  it("ignora valores inválidos en vez de romper la pantalla o mandarlos al servidor", () => {
    const state = parseCalendarioUrl("?vista=anio&fecha=2026-02-30&marca=no-es-uuid&canal=myspace&estado=borrado&responsable=1&campana=%20%20");
    expect(state).toEqual({ vista: "mes", fecha: null, filtros: {} });
    expect(parseCalendarioUrl("", "lista").vista).toBe("lista");
  });

  it("escribe solo lo que no es por defecto y conserva otros parámetros", () => {
    expect(serializeCalendarioUrl({ vista: "mes", fecha: null, filtros: {} })).toBe("");
    expect(serializeCalendarioUrl({ vista: "lista", fecha: "2026-12-01", filtros: { canal: "email" } }, "?otro=1&canal=x"))
      .toBe("?otro=1&vista=lista&fecha=2026-12-01&canal=email");
    // En móvil la lista es la vista por defecto, así que elegir «mes» sí se guarda.
    expect(serializeCalendarioUrl({ vista: "mes", fecha: null, filtros: {} }, "", "lista")).toBe("?vista=mes");
  });

  it("ida y vuelta sin perder nada", () => {
    const state = { vista: "semana" as const, fecha: "2027-01-04", filtros: { responsable: MARCA, campana: "Otoño" } };
    expect(parseCalendarioUrl(serializeCalendarioUrl(state))).toEqual(state);
  });

  it("traduce los filtros al contrato del servicio editorial", () => {
    expect(toContentFilter({ marca: MARCA, canal: "blog", estado: "idea", responsable: MARCA, campana: "Otoño" }, { from: "2026-11-30", to: "2027-01-03" })).toEqual({
      from: "2026-11-30", to: "2027-01-03", brandId: MARCA, channel: "blog", status: "idea", assigneeId: MARCA, campaign: "Otoño",
    });
    expect(toContentFilter({}, { from: "2026-12-01", to: "2026-12-31" })).toEqual({ from: "2026-12-01", to: "2026-12-31" });
  });
});
