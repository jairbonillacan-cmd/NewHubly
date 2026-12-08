import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Carril, EspacioHoy, Proximamente, herramientaPorId, resumenSemana, type CarrilProps, type EspacioHoyProps } from "../index";
import * as commandPalette from "./CommandPalette";
import { mobileNavGridClass } from "./EspacioHoy";

const noop = () => {};
const base: EspacioHoyProps = {
  todayDate: "2026-11-05", todos: [], notes: [], noteSaveStates: {}, analyzeCapture: (text: string) => ({ title: text, dueDate: null, dueKeyword: null, priority: null, noteQuery: null }),
  onCapture: async () => true, onToggleTodo: noop, onCreateNote: async () => null, onSaveNote: noop, onTogglePin: noop, onToggleArchive: noop, onExport: noop, onSignOut: noop,
};
const render = (props: Partial<EspacioHoyProps> = {}) => renderToStaticMarkup(createElement(EspacioHoy, { ...base, ...props }));

describe("Marco fijo de Tu espacio (issue 105): barra superior, carril y dock fijos; solo el contenido se desliza", () => {
  it("en escritorio es una cuadrícula a pantalla completa y solo el contenido tiene desplazamiento propio", () => {
    const html = render();
    expect(html).toMatch(/class="[^"]*lg:grid lg:h-dvh[^"]*lg:overflow-hidden/);
    expect(html).toMatch(/<main id="contenido" tabindex="-1" class="[^"]*lg:overflow-y-auto/);
    // Nada del marco se posiciona con position: fixed encadenado en escritorio.
    expect(html).not.toMatch(/lg:absolute/);
  });

  it("empieza con un enlace para saltar al contenido", () => {
    const html = render();
    expect(html.indexOf('href="#contenido"')).toBeGreaterThan(-1);
    expect(html.indexOf('href="#contenido"')).toBeLessThan(html.indexOf('role="toolbar"'));
    expect(html).toContain("Saltar al contenido");
  });

  it("la barra superior tiene el grupo de controles en orden y el avatar con la inicial del correo", () => {
    const html = render({ userEmail: "ana@agencia.es" });
    const toolbar = html.slice(html.indexOf('role="toolbar" aria-label="Controles del espacio"'));
    // Sin repetidos: el tema vive en Apariencia; Enfoque abre el grupo, a la izquierda.
    const order = ["Enfoque", "Buscar o ejecutar (Ctrl K)", "Avisos", "Ayuda y atajos", "Vista y aspecto"].map((label) => toolbar.indexOf(label));
    expect(toolbar).not.toContain("Cambiar a tema");
    expect(order.every((index) => index > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toContain('aria-label="Menú de tu cuenta"');
    expect(html).toMatch(/>A<\/span>/);
  });

  it("el botón Enfoque refleja el modo enfoque guardado", () => {
    const enfoque = render({ initialPreferences: { fondo: "contornos", opacidad: 78, distribucion: "enfoque", paneles: { hoy: true, nota: true, notas: true } } });
    expect(enfoque).toMatch(/aria-pressed="true"[^>]*>(?:(?!<\/button>).)*Enfoque/);
    expect(render()).toMatch(/aria-pressed="false"[^>]*>(?:(?!<\/button>).)*Enfoque/);
  });

  it("llama Hub a la página activa en la navegación móvil y ajusta columnas exactas sin huecos", () => {
    const mobileNav = render().match(/<nav aria-label="Navegación del espacio"[^>]*>(.*?)<\/nav>/s)?.[0] ?? "";
    expect(mobileNav).toContain("grid-cols-4");
    expect(mobileNav).toMatch(/<button[^>]*aria-current="page"[^>]*>[\s\S]*<span>Hub<\/span><\/button>/);
    expect(mobileNav).toContain("aria-[current=page]:border-(--accent-primary)");
    // Todos los botones de la barra móvil ocupan todo el ancho de su columna (w-full) para respetar 44 px táctiles.
    const mobileButtons = mobileNav.match(/<button\b[^>]*>/g) ?? [];
    expect(mobileButtons.length).toBe(4);
    for (const btn of mobileButtons) expect(btn).toContain("w-full");

    // En herramientas fuera del Hub (sin dock y sin chat), la barra móvil usa 2 columnas en vez de dejar 2 vacías.
    const calNav = render({ initialHerramienta: "calendario", herramientas: { calendario: createElement("div", null, "Cal") } })
      .match(/<nav aria-label="Navegación del espacio"[^>]*>(.*?)<\/nav>/s)?.[0] ?? "";
    expect(calNav).toContain("grid-cols-2");
    expect(calNav).toContain('data-activo="true"');
    expect(calNav).toContain("<span>Calendario</span>");

    expect(mobileNavGridClass(false, false)).toBe("grid-cols-2");
    expect(mobileNavGridClass(true, false)).toBe("grid-cols-3");
    expect(mobileNavGridClass(false, true)).toBe("grid-cols-4");
    expect(mobileNavGridClass(true, true)).toBe("grid-cols-5");
  });

  it("ofrece Volver al Hub como acción y ejemplo del buscador en Chat", () => {
    using palette = vi.spyOn(commandPalette, "CommandPalette");
    render({ chat: { href: "/chat", todayHref: "/hub", unreadHref: "/chat/sin-leer", unread: 0, active: true } });
    const props = palette.mock.lastCall?.[0];
    expect(props?.actions.find((action) => action.id === "hoy")?.label).toBe("Volver al Hub");
    expect(props?.examples?.[0]).toBe("Volver al Hub");
  });

  it("muestra el chip semanal del calendario en Hoy y sus accesos en la paleta solo con el piloto activo (issue 196)", () => {
    using palette = vi.spyOn(commandPalette, "CommandPalette");
    const sinPiloto = render({ calendarioResumen: { piezasSemana: 3 } });
    expect(sinPiloto).not.toContain("data-hoy-calendario-semana");
    expect(palette.mock.lastCall?.[0]?.actions.some((a) => a.id === "calendario")).toBe(false);

    const conPiloto = render({
      herramientas: { calendario: createElement("div", null, "Cal"), clientes: createElement("div", null, "Cli") },
      calendarioResumen: { piezasSemana: 3 },
    });
    expect(conPiloto).toContain('data-hoy-calendario-semana="3"');
    expect(conPiloto).toContain("3 piezas esta semana");
    // Vive dentro de la cabecera del panel Hoy para no encimarse nunca con el lienzo libre en escritorio.
    expect(conPiloto.indexOf('id="panel-hoy"')).toBeLessThan(conPiloto.indexOf('data-hoy-calendario-semana="3"'));
    const ids = palette.mock.lastCall?.[0]?.actions.map((a) => a.id) ?? [];
    expect(ids).toContain("calendario");
    expect(ids).toContain("clientes");

    // Búsqueda global en Ctrl+K: marcas y piezas solo llegan con el piloto activo y nunca en modo Chat.
    const marcasDemo = [{ id: "b1", nombre: "Café Aurora", color: "arena" as const }];
    const piezasDemo = [{ id: "p1", titulo: "Reel de invierno", canal: "instagram" as const, estado: "revision" as const, fecha: "2026-12-12", marcaNombre: "Café Aurora" }];
    render({ contenidoMarcas: marcasDemo, palettePieces: piezasDemo });
    expect(palette.mock.lastCall?.[0]?.brands).toBeUndefined();
    expect(palette.mock.lastCall?.[0]?.pieces).toBeUndefined();

    render({
      herramientas: { calendario: createElement("div"), contenido: createElement("div") },
      contenidoMarcas: marcasDemo,
      palettePieces: piezasDemo,
    });
    expect(palette.mock.lastCall?.[0]?.brands).toEqual(marcasDemo);
    expect(palette.mock.lastCall?.[0]?.pieces).toEqual(piezasDemo);
    expect(palette.mock.lastCall?.[0]?.onOpenBrand).toBeTypeOf("function");
    expect(palette.mock.lastCall?.[0]?.onOpenPiece).toBeTypeOf("function");

    render({
      herramientas: { calendario: createElement("div"), contenido: createElement("div") },
      contenidoMarcas: marcasDemo,
      palettePieces: piezasDemo,
      chat: { href: "/chat", todayHref: "/hub", unreadHref: "/chat/sin-leer", unread: 0, active: true },
    });
    expect(palette.mock.lastCall?.[0]?.brands).toBeUndefined();
    expect(palette.mock.lastCall?.[0]?.pieces).toBeUndefined();

    const una = render({ herramientas: { calendario: createElement("div") }, calendarioResumen: { piezasSemana: 1 } });
    expect(una).toContain("1 pieza esta semana");
    const cero = render({ herramientas: { calendario: createElement("div") }, calendarioResumen: { piezasSemana: 0 } });
    expect(cero).toContain("Sin piezas esta semana");
  });

  it("muestra los atajos del calendario en Ayuda cuando la herramienta calendario está abierta", () => {
    const enCalendario = render({ initialHerramienta: "calendario", herramientas: { calendario: createElement("div", null, "Cal") } });
    // TopBar usa Popover (contenido lazy en cliente); validamos la configuración en EspacioHoy.tsx y que el render no rompa.
    expect(enCalendario).toContain('aria-label="Ayuda y atajos"');
    const source = readFileSync(new URL("./EspacioHoy.tsx", import.meta.url), "utf8");
    expect(source).toContain("calendarHelpShortcuts");
  });

  it("la barra superior no anida <button> dentro de <button> y el aviso del espacio pausa al interactuar", () => {
    const html = render();
    expect(html).not.toMatch(/<button\b[^>]*>(?:(?!<\/button>).)*<button\b/s);
    const topbar = readFileSync(new URL("./TopBar.tsx", import.meta.url), "utf8");
    expect(topbar).not.toContain("<Popover.Trigger>");
    const espacio = readFileSync(new URL("./EspacioHoy.tsx", import.meta.url), "utf8");
    expect(espacio).toContain("visibilitychange");
    expect(espacio).toContain("setToastPaused");
  });
});

describe("Carril de herramientas", () => {
  const renderRail = (props: Partial<CarrilProps> = {}) => renderToStaticMarkup(createElement(Carril, {
    expandido: false, activa: "hoy", onToggleExpandido: noop, onSelect: noop, hoyPendientes: 3,
    ...props,
  }));

  it("en compacto marca Hub como página activa y permite expandir el carril", () => {
    const html = renderRail();
    expect(html).toMatch(/<button[^>]*(?=[^>]*aria-label="Hub")(?=[^>]*aria-current="page")/);
    expect(html).toMatch(/<button[^>]*(?=[^>]*aria-label="Expandir el carril")(?=[^>]*aria-expanded="false")/);
    expect(html).not.toContain("Tu semana");
  });

  it("en completo muestra las fichas y la acción de agregar desactivada", () => {
    const html = renderRail({ expandido: true, activa: "calendario" });
    expect(html).toMatch(/<button[^>]*(?=[^>]*aria-label="Calendario, próximamente")(?=[^>]*aria-current="page")/);
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toMatch(/<button[^>]*(?=[^>]*aria-label="Contraer el carril")(?=[^>]*aria-expanded="true")/);
    expect(html).toMatch(/<button[^>]*(?=[^>]*aria-label="Agregar una herramienta, muy pronto")(?=[^>]* disabled="")/);
    expect(html).toContain(">Pronto<");
    expect(html).not.toContain(">Tu semana<"); // ahora vive en la bandeja, abajo a la izquierda
    expect(html).not.toContain("<progress");
  });

  it("presenta una herramienta futura con su icono, nombre y descripción", () => {
    const tool = herramientaPorId("calendario");
    const html = renderToStaticMarkup(createElement(Proximamente, { herramienta: tool }));
    expect(html).toContain("<svg");
    expect(html).toContain(">Próximamente<");
    expect(html).toContain(">Calendario</h2>");
    expect(html).toContain(tool.descripcion);
  });

  it("abre Calendario desde el estado inicial y muestra Próximamente en lugar de los paneles", () => {
    // El contenido va dentro de la escena del espacio y de la envoltura que anima el cambio de sección.
    const content = (html: string) => html.match(/<main\b[^>]*>(?:<div class="hubly-espacio-escena[^>]*>)?(?:<div class="[^"]*hubly-seccion-[^"]*">)?(.*?)(?:<\/div>)?(?:<\/div>)?<\/main>/s)?.[1];
    expect(content(render())).toContain("Hoy");
    expect(content(render({ initialHerramienta: "calendario" }))).toMatch(/^<section[^>]*aria-labelledby="proximamente-titulo"[\s\S]*>Calendario<\/h2>[\s\S]*<\/section>$/);
  });

  it.each(["2026-11-02", "2026-11-05", "2026-11-08"])("incluye lunes y domingo de la semana de %s", (date) => {
    expect(resumenSemana([
      { dueDate: "2026-11-01", isDone: true },
      { dueDate: "2026-11-02", isDone: true },
      { dueDate: "2026-11-04", isDone: false },
      { dueDate: "2026-11-08", isDone: true },
      { dueDate: "2026-11-09", isDone: true },
      { dueDate: null, isDone: true },
    ], date)).toEqual({ hechos: 2, total: 3 });
  });
});

describe("Marco compacto: medidas por tokens y objetivos táctiles de 44 px", () => {
  const css = readFileSync(new URL("../tokens.css", import.meta.url), "utf8");
  const px = (name: string) => Number(new RegExp(`${name}:\\s*([\\d.]+)rem`).exec(css)![1]) * 16;

  it("define el ancho del carril y la altura de la barra y del dock como tokens, y el marco los usa", () => {
    expect(px("--frame-rail-w")).toBe(56);
    expect(px("--frame-rail-w-open")).toBeLessThan(240);
    expect(px("--frame-topbar-h")).toBeLessThan(56);
    expect(px("--frame-dock-h")).toBeLessThan(64);
    const html = render();
    expect(html).toContain("lg:grid-rows-[var(--frame-topbar-h)_minmax(0,1fr)_auto]");
    expect(html).toContain("h-(--frame-topbar-h)");
    expect(html).toContain("h-(--frame-dock-h)");
  });

  it("el carril retraído deja 44 px útiles por botón (ancho menos el relleno) y el desplegado usa su token", () => {
    expect(px("--frame-rail-w") - 2 * px("--frame-rail-pad")).toBeGreaterThanOrEqual(44);
    const rail = (expandido: boolean) => renderToStaticMarkup(createElement(Carril, { expandido, activa: "hoy", onToggleExpandido: noop, onSelect: noop, hoyPendientes: 0 }));
    expect(rail(false)).toContain("w-(--frame-rail-w) ");
    expect(rail(true)).toContain("w-(--frame-rail-w-open)");
    // Cada herramienta usa --rail-item: 44 px en táctil (valor base); con ratón el token baja a 36 px.
    expect(px("--rail-item")).toBeGreaterThanOrEqual(44);
    expect(/<button[^>]*aria-label="Hub"[^>]*>/.exec(rail(false))![0]).toContain(" h-(--rail-item) ");
  });
});
