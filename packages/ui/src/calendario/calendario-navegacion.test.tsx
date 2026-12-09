import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Carril } from "../espacio/Carril";
import { HERRAMIENTAS, herramientasDisponibles } from "../espacio/herramientas";
import {
  CalendarioBarra,
  calendarioRango,
  exportUrlForAction,
  moverAnclaCalendario,
  opcionesFiltroConActivo,
  tituloPeriodoCalendario,
  type CalendarioBarraProps,
  type CalendarioExportUrls,
} from "../index";

describe("Navegación del calendario editorial (issue 196)", () => {
  it("cada vista pide exactamente el rango que dibuja, de lunes a domingo", () => {
    // Diciembre de 2026 empieza en martes y termina en jueves: la cuadrícula va del lunes 30 nov al domingo 3 ene.
    expect(calendarioRango("mes", "2026-12-06")).toEqual({ from: "2026-11-30", to: "2027-01-03" });
    expect(calendarioRango("semana", "2026-12-06")).toEqual({ from: "2026-11-30", to: "2026-12-06" });
    expect(calendarioRango("lista", "2026-12-06")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
  });

  it("anterior y siguiente mueven una semana o un mes sin saltarse meses cortos", () => {
    expect(moverAnclaCalendario("semana", "2026-12-06", 1)).toBe("2026-12-13");
    expect(moverAnclaCalendario("semana", "2027-01-01", -1)).toBe("2026-12-25");
    // Desde el 31 de enero, «siguiente» es febrero (no marzo) porque se ancla al día 1.
    expect(moverAnclaCalendario("mes", "2027-01-31", 1)).toBe("2027-02-01");
    expect(moverAnclaCalendario("lista", "2027-01-15", -1)).toBe("2026-12-01");
  });

  it("titula el periodo en es-MX", () => {
    expect(tituloPeriodoCalendario("mes", "2026-12-06")).toBe("Diciembre de 2026");
    expect(tituloPeriodoCalendario("semana", "2026-12-06")).toMatch(/^30 nov – 6 dic 2026$/);
  });

  it("una herramienta en piloto solo está disponible donde el servidor la habilitó", () => {
    expect(HERRAMIENTAS.find((h) => h.id === "calendario")?.disponible).toBe(false);
    expect(herramientasDisponibles().find((h) => h.id === "calendario")?.disponible).toBe(false);
    expect(herramientasDisponibles(new Set(["calendario"])).find((h) => h.id === "calendario")?.disponible).toBe(true);
    expect(herramientasDisponibles(new Set(["calendario"])).find((h) => h.id === "contenido")?.disponible).toBe(false);

    const props = { expandido: true, onToggleExpandido: vi.fn(), activa: "hoy" as const, onSelect: vi.fn(), hoyPendientes: 0 };
    const sinPiloto = renderToStaticMarkup(createElement(Carril, props));
    expect(sinPiloto).toContain('aria-label="Calendario, próximamente"');
    const conPiloto = renderToStaticMarkup(createElement(Carril, { ...props, habilitadas: new Set(["calendario"] as const) }));
    expect(conPiloto).toContain('aria-label="Calendario"');
    expect(conPiloto).not.toContain('aria-label="Calendario, próximamente"');
    // Las herramientas aún no habilitadas se recogen en el desplegable «Próximamente» para no llenar el riel principal.
    expect(conPiloto).not.toContain('aria-label="Contenido"');
    expect(conPiloto).toContain('aria-label="Ver herramientas próximas"');
    const proximaActiva = renderToStaticMarkup(createElement(Carril, { ...props, activa: "contenido", habilitadas: new Set(["calendario"] as const) }));
    expect(proximaActiva).toContain('aria-label="Contenido, próximamente"');
  });

  it("la barra muestra vista activa, filtros con opciones y «Quitar filtros» solo si hay alguno", () => {
    const base: CalendarioBarraProps = {
      titulo: "Diciembre de 2026", vista: "semana", filtros: {},
      opciones: { marca: [{ id: "m1", nombre: "Café Aurora" }], canal: [{ id: "instagram", nombre: "Instagram" }], estado: [], responsable: [], campana: [] },
      onVista: vi.fn(), onAnterior: vi.fn(), onSiguiente: vi.fn(), onHoy: vi.fn(), onFiltro: vi.fn(), onLimpiarFiltros: vi.fn(),
    };
    const html = renderToStaticMarkup(createElement(CalendarioBarra, base));
    expect(html).toContain("Diciembre de 2026");
    const botonVista = (nombre: string) => html.split("<button").find((segmento) => segmento.includes(`>${nombre}</button>`)) ?? "";
    expect(botonVista("Semana")).toContain('aria-pressed="true"');
    expect(botonVista("Mes")).toContain('aria-pressed="false"');
    expect(html).toContain('aria-label="Periodo anterior"');
    expect(html).toContain('aria-label="Marca"');
    expect(html).toContain('aria-label="Canal"');
    // Sin opciones (p. ej. una sola persona en el espacio) no se ofrece un filtro vacío.
    expect(html).not.toContain('aria-label="Responsable"');
    expect(html).not.toContain("Quitar filtros");
    expect(html).not.toContain("Actualizando");

    const filtrado = renderToStaticMarkup(createElement(CalendarioBarra, { ...base, filtros: { canal: "instagram" }, cargando: true }));
    expect(filtrado).toContain("Quitar filtros");
    expect(filtrado).toContain("Actualizando");
  });

  it("ofrece exportar (.ics, .md, .json), enlace a marcas y conserva filtros activos sin opción en el periodo", () => {
    const exportar: CalendarioExportUrls = {
      vista: { json: "/api/contenido?format=json&from=2026-12-01", md: "/api/contenido?format=md&from=2026-12-01", ics: "/api/contenido?format=ics&from=2026-12-01" },
      todo: { json: "/api/contenido?format=json", md: "/api/contenido?format=md", ics: "/api/contenido?format=ics" },
      filtrado: true,
    };
    expect(exportUrlForAction(exportar, "vista:ics")).toBe(exportar.vista.ics);
    expect(exportUrlForAction(exportar, "todo:md")).toBe(exportar.todo.md);
    expect(exportUrlForAction(exportar, "todo:json")).toBe(exportar.todo.json);
    expect(exportUrlForAction(exportar, "invalida")).toBeNull();

    expect(opcionesFiltroConActivo("campana", [], "Navidad")).toEqual([{ id: "Navidad", nombre: "Navidad" }]);
    expect(opcionesFiltroConActivo("marca", [{ id: "m1", nombre: "Lumen" }], "m2")).toEqual([
      { id: "m1", nombre: "Lumen" },
      { id: "m2", nombre: "Filtro activo" },
    ]);

    const base: CalendarioBarraProps = {
      titulo: "Diciembre de 2026", vista: "mes", filtros: { campana: "Navidad" },
      opciones: { marca: [], canal: [], estado: [], responsable: [], campana: [] },
      exportar, marcasHref: "/clientes",
      onVista: vi.fn(), onAnterior: vi.fn(), onSiguiente: vi.fn(), onHoy: vi.fn(), onFiltro: vi.fn(), onLimpiarFiltros: vi.fn(),
    };
    const sinMarcas = renderToStaticMarkup(createElement(CalendarioBarra, base));
    expect(sinMarcas).toContain('aria-label="Exportar calendario"');
    expect(sinMarcas).toContain('href="/clientes"');
    expect(sinMarcas).toContain("Crear marca");
    expect(sinMarcas).toContain("Navidad");

    const conMarcas = renderToStaticMarkup(createElement(CalendarioBarra, {
      ...base,
      opciones: { ...base.opciones, marca: [{ id: "m1", nombre: "Lumen" }] },
    }));
    expect(conMarcas).toContain("Gestionar marcas");

    const conResumen = renderToStaticMarkup(createElement(CalendarioBarra, {
      ...base,
      busqueda: "cafe",
      onBusqueda: vi.fn(),
      resumen: { total: 4, atrasadas: 1, porEstado: [{ estado: "revision", cantidad: 2 }, { estado: "aprobada", cantidad: 2 }] },
      soloAtrasadas: true,
      onToggleAtrasadas: vi.fn(),
    }));
    expect(conResumen).toContain('aria-label="Buscar piezas en este periodo"');
    expect(conResumen).toContain('aria-label="Limpiar búsqueda"');
    expect(conResumen).toContain("4 piezas");
    expect(conResumen).toContain("1 atrasada");
    expect(conResumen).toContain("2 en revisión");
    expect(conResumen).toContain("2 aprobada");
  });
});
