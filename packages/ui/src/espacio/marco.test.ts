import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Carril, DEFAULT_PREFERENCIAS, EspacioHoy, Proximamente, herramientaPorId, resumenSemana, type CarrilProps, type EspacioHoyProps } from "../index";
import * as commandPalette from "./CommandPalette";
import { mobileNavGridClass } from "./EspacioHoy";

const noop = () => {};
const base: EspacioHoyProps = {
  todayDate: "2026-11-05", todos: [], notes: [], noteSaveStates: {}, analyzeCapture: (text: string) => ({ title: text, dueDate: null, dueKeyword: null, priority: null, noteQuery: null }),
  onCapture: async () => true, onToggleTodo: noop, onCreateNote: async () => null, onSaveNote: noop, onTogglePin: noop, onToggleArchive: noop, onExport: noop, onSignOut: noop,
};
const librePrefs = { ...DEFAULT_PREFERENCIAS, distribucion: "libre" as const };
const render = (props: Partial<EspacioHoyProps> = {}) => renderToStaticMarkup(createElement(EspacioHoy, { ...base, ...props }));

describe("Marco de Tu espacio: HUD minimalista por defecto y marco clásico en Lienzo libre", () => {
  it("en escritorio ocupa la altura completa sin barras fijas encadenadas y con desplazamiento acotado", () => {
    const minimalista = render();
    expect(minimalista).toContain('data-shell-modo="minimalista"');
    expect(minimalista).toMatch(/class="[^"]*lg:h-dvh lg:flex-row lg:overflow-hidden/);
    expect(minimalista).not.toMatch(/lg:absolute/);

    // Modo Lienzo libre conserva la cuadrícula clásica con barra superior y dock.
    const libre = render({ initialPreferences: librePrefs });
    expect(libre).toContain('data-shell-modo="lienzo"');
    expect(libre).toMatch(/class="[^"]*lg:grid lg:h-dvh[^"]*lg:overflow-hidden/);
    expect(libre).toMatch(/<main id="contenido" tabindex="-1" class="[^"]*lg:overflow-y-auto/);
    expect(libre).not.toMatch(/lg:absolute/);
  });

  it("empieza con un enlace para saltar al contenido", () => {
    const html = render();
    expect(html.indexOf('href="#contenido"')).toBeGreaterThan(-1);
    expect(html.indexOf('href="#contenido"')).toBeLessThan(html.indexOf("<aside"));
    expect(html).toContain("Saltar al contenido");

    const libre = render({ initialPreferences: librePrefs });
    expect(libre.indexOf('href="#contenido"')).toBeGreaterThan(-1);
    expect(libre.indexOf('href="#contenido"')).toBeLessThan(libre.indexOf('role="toolbar"'));
  });

  it("en modo minimalista sustituye la barra superior por riel flotante + Opciones, y en Lienzo libre conserva los controles ordenados", () => {
    const minimalista = render({ userEmail: "ana@agencia.es" });
    expect(minimalista).not.toContain('aria-label="Controles del espacio"');
    expect(minimalista).toContain('aria-label="Opciones"');
    expect(minimalista).toContain('aria-label="Buscar o ejecutar (Ctrl K)"');

    const libre = render({ userEmail: "ana@agencia.es", initialPreferences: librePrefs });
    const toolbar = libre.slice(libre.indexOf('role="toolbar" aria-label="Controles del espacio"'));
    // Sin repetidos: el tema vive en Apariencia; Enfoque abre el grupo, a la izquierda.
    const order = ["Enfoque", "Buscar o ejecutar (Ctrl K)", "Avisos", "Ayuda y atajos", "Vista y aspecto"].map((label) => toolbar.indexOf(label));
    expect(toolbar).not.toContain("Cambiar a tema");
    expect(order.every((index) => index > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(libre).toContain('aria-label="Menú de tu cuenta"');
    expect(libre).toMatch(/>A<\/span>/);
  });

  it("el botón Enfoque refleja el modo enfoque guardado", () => {
    const enfoque = render({ initialPreferences: { fondo: "contornos", opacidad: 78, distribucion: "enfoque", paneles: { hoy: true, nota: true, notas: true } } });
    expect(enfoque).toMatch(/aria-label="Salir del modo enfoque"[^>]*aria-pressed="true"/);
    expect(render()).toMatch(/aria-label="Modo enfoque"[^>]*aria-pressed="false"/);
  });

  it("en móvil muestra píldora flotante + orbe de Opciones en minimalista y conserva columnas exactas en Lienzo libre", () => {
    const minimalNav = render({
      herramientas: { calendario: createElement("div", null, "Cal"), contenido: createElement("div", null, "Cont") },
    }).match(/<nav aria-label="Navegación del espacio"[^>]*>(.*?)<\/nav>/s)?.[0] ?? "";
    expect(minimalNav).toContain("hubly-mobile-pill-dock");
    expect(minimalNav).toMatch(/<button[^>]*aria-label="Hub"[^>]*aria-current="page"/);
    expect(minimalNav).toContain('aria-label="Calendario"');
    expect(minimalNav).toContain('aria-label="Contenido"');
    expect(render()).toContain("hubly-mobile-options-orb");

    // En modo Lienzo libre sigue usando la cuadrícula móvil sin huecos.
    const mobileNav = render({ initialPreferences: librePrefs }).match(/<nav aria-label="Navegación del espacio"[^>]*>(.*?)<\/nav>/s)?.[0] ?? "";
    expect(mobileNav).toContain("grid-cols-4");
    expect(mobileNav).toMatch(/<button[^>]*aria-current="page"[^>]*>[\s\S]*<span>Hub<\/span><\/button>/);
    const mobileButtons = mobileNav.match(/<button\b[^>]*>/g) ?? [];
    expect(mobileButtons.length).toBe(4);
    for (const btn of mobileButtons) expect(btn).toContain("w-full");

    const calNav = render({ initialPreferences: librePrefs, initialHerramienta: "calendario", herramientas: { calendario: createElement("div", null, "Cal") } })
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
    expect(sinPiloto).toContain("Calendario sin activar");
    expect(palette.mock.lastCall?.[0]?.actions.some((a) => a.id === "calendario")).toBe(false);

    const conPiloto = render({
      herramientas: { calendario: createElement("div", null, "Cal"), clientes: createElement("div", null, "Cli") },
      calendarioResumen: { piezasSemana: 3 },
    });
    // En el tablero del Hub el conteo vive en el indicador «Piezas» del resumen del día, no en la cabecera de pendientes.
    expect(conPiloto).toContain("piezas esta semana");
    expect(conPiloto).not.toContain("data-hoy-calendario-semana");
    expect(conPiloto.indexOf('aria-label="Resumen del día"')).toBeLessThan(conPiloto.indexOf("piezas esta semana"));
    const ids = palette.mock.lastCall?.[0]?.actions.map((a) => a.id) ?? [];
    // En modo enfoque solo queda el panel de pendientes: el chip vuelve a su cabecera.
    const enfoque = render({
      herramientas: { calendario: createElement("div", null, "Cal") },
      calendarioResumen: { piezasSemana: 3 },
      initialPreferences: { ...DEFAULT_PREFERENCIAS, distribucion: "enfoque" },
    });
    expect(enfoque).toContain("3 piezas esta semana");
    expect(enfoque.indexOf('id="panel-hoy"')).toBeLessThan(enfoque.indexOf('data-hoy-calendario-semana="3"'));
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
    expect(una).toContain(">pieza esta semana<");
    const cero = render({ herramientas: { calendario: createElement("div") }, calendarioResumen: { piezasSemana: 0 } });
    expect(cero).toContain("Sin piezas esta semana");
  });

  it("muestra los atajos del calendario cuando la herramienta calendario está abierta", () => {
    const enCalendario = render({ initialHerramienta: "calendario", herramientas: { calendario: createElement("div", null, "Cal") } });
    expect(enCalendario).toContain('aria-label="Opciones"');
    const enCalendarioLibre = render({ initialPreferences: librePrefs, initialHerramienta: "calendario", herramientas: { calendario: createElement("div", null, "Cal") } });
    expect(enCalendarioLibre).toContain('aria-label="Ayuda y atajos"');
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
    activa: "hoy", onSelect: noop, hoyPendientes: 3,
    ...props,
  }));

  it("en modo orbes marca Hub como página activa y muestra contador de pendientes sin caja envolvente", () => {
    const html = renderRail();
    expect(html).toContain('data-nav-style="riel"');
    expect(html).toContain("bg-transparent");
    expect(html).toContain("hubly-orb-btn");
    expect(html).toMatch(/<button[^>]*(?=[^>]*aria-label="Hub")(?=[^>]*aria-current="page")/);
    expect(html).toContain(">3<");
    expect(html).not.toContain("Tu semana");
    expect(html).not.toContain("<progress");
  });

  it("marca solo una página activa y permite seleccionar herramientas próximas", () => {
    const html = renderRail({ activa: "calendario", onOpenSearch: noop, onOpenApariencia: noop });
    expect(html).toMatch(/<button[^>]*(?=[^>]*aria-label="Calendario, próximamente")(?=[^>]*aria-current="page")/);
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toContain('aria-label="Buscar o ejecutar (Ctrl K)"');
    expect(html).toContain('data-carril-final="true"');
    expect(html).not.toContain(">Tu semana<");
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
    expect(content(render())).toContain('data-hub-vista="tablero"');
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

  it("define las medidas del riel minimalista y del marco clásico como tokens y los aplica", () => {
    expect(px("--orb-nav-size")).toBe(56);
    expect(px("--orb-nav-compact")).toBe(44);
    expect(px("--rail-w-orb")).toBe(80);
    expect(px("--rail-w-editorial")).toBeLessThan(240);
    expect(px("--frame-topbar-h")).toBeLessThan(56);
    expect(px("--frame-dock-h")).toBeLessThan(64);

    const minimalista = render();
    expect(minimalista).toContain("w-(--rail-w-orb)");

    const libre = render({ initialPreferences: librePrefs });
    expect(libre).toContain("lg:grid-rows-[var(--frame-topbar-h)_minmax(0,1fr)_auto]");
    expect(libre).toContain("h-(--frame-topbar-h)");
    expect(libre).toContain("h-(--frame-dock-h)");
  });

  it("los orbes del carril garantizan al menos 44 px táctiles y usan tokens de ancho", () => {
    expect(px("--orb-nav-size")).toBeGreaterThanOrEqual(44);
    expect(px("--orb-nav-compact")).toBeGreaterThanOrEqual(44);
    const rail = renderToStaticMarkup(createElement(Carril, { activa: "hoy", onSelect: noop, hoyPendientes: 0 }));
    expect(rail).toContain("w-(--rail-w-orb)");
    expect(/<button[^>]*aria-label="Hub"[^>]*>/.exec(rail)![0]).toContain("hubly-orb-btn");
  });
});
