import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ClientesPanel, type ClientesPanelProps, type MarcaItem } from "../index";

const AURORA: MarcaItem = { id: "m1", nombre: "Café Aurora", color: "arena", visibilidad: "workspace", archivada: false, esMia: true };
const PRIVADA: MarcaItem = { id: "m2", nombre: "Lumen", color: "lila", visibilidad: "private", archivada: false, esMia: true };
const VIEJA: MarcaItem = { id: "m3", nombre: "Norte", color: "verde", visibilidad: "workspace", archivada: true, esMia: false };

const render = (props: Partial<ClientesPanelProps>) => renderToStaticMarkup(createElement(ClientesPanel, {
  marcas: [AURORA, PRIVADA, VIEJA], puedeGestionar: true, puedeCompartir: true,
  onCrear: async () => null, onEditar: async () => null, onArchivar: () => {}, calendarioHref: (id: string) => `/calendario?marca=${id}`,
  ...props,
}));

describe("Pantalla de Clientes (marcas del piloto)", () => {
  it("owner/admin ven las marcas activas con sus acciones y pestañas accesibles hacia archivadas", () => {
    const html = render({});
    expect(html).toContain("Nueva marca");
    expect(html).toContain("Café Aurora");
    expect(html).toContain("Lumen");
    // La pestaña inicial es «Activas»: usa role="tablist"/role="tab"/role="tabpanel" y la archivada no aparece hasta cambiar.
    expect(html).toContain('role="tablist"');
    expect(html).toContain('role="tab"');
    expect(html).toContain('role="tabpanel"');
    expect(html).toContain('aria-selected="true"');
    expect(html).not.toContain(">Norte<");
    expect(html).toContain("Activas · 2");
    expect(html).toContain("Archivadas · 1");
    expect(html).toContain('aria-label="Editar Café Aurora"');
    expect(html).toContain('aria-label="Archivar Lumen"');
    expect(html).toContain('href="/calendario?marca=m1"');
    // Una marca privada lo dice; una compartida, no.
    expect(html.match(/Solo tú/g)).toHaveLength(1);
  });

  it("editor y viewer solo consultan: sin crear, editar ni archivar", () => {
    const html = render({ puedeGestionar: false });
    expect(html).not.toContain("Nueva marca");
    expect(html).not.toContain("Editar Café Aurora");
    expect(html).not.toContain("Archivar");
    expect(html).toContain("Ver en el calendario");
  });

  it("sin marcas invita a crear la primera solo a quien puede hacerlo", () => {
    expect(render({ marcas: [] })).toContain("Crear la primera marca");
    const viewer = render({ marcas: [], puedeGestionar: false });
    expect(viewer).toContain("Aún no hay marcas");
    expect(viewer).not.toContain("Crear la primera marca");
  });

  it("antes de la primera carga reserva la forma de las tarjetas, sin botón de crear ni indicador genérico", () => {
    const html = render({ marcas: null });
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain("Nueva marca");
    expect(html).not.toContain("Aún no hay marcas");
  });

  it("un error se anuncia con su acción de reintento y sin esqueleto", () => {
    const html = render({ marcas: null, error: "No se pudieron cargar las marcas.", onReintentar: () => {} });
    expect(html).toContain('role="alert"');
    expect(html).toContain("Reintentar");
    expect(html).not.toContain("min-h-28 rounded-xl bg-(--glass-hover)");
  });

  it("en un espacio personal no habla de equipo ni marca «Solo tú» (no hay con quién compartir)", () => {
    const html = render({ puedeCompartir: false });
    expect(html).toContain("Las marcas con las que trabajas.");
    expect(html).not.toContain("tu equipo");
    expect(html).not.toContain("Solo tú");
  });

  it("sin marcas archivadas no muestra el selector de pestañas", () => {
    expect(render({ marcas: [AURORA] })).not.toContain("Archivadas ·");
  });

  it("muestra Hubi si todas las marcas están archivadas y aplica elevación acotada en tarjetas", () => {
    const todasArchivadas = render({ marcas: [{ ...AURORA, archivada: true }] });
    expect(todasArchivadas).toContain("Todas las marcas están archivadas");
    expect(todasArchivadas).toContain("hubly-hubi");
    expect(render({ marcas: [AURORA] })).toContain("hubly-tile-interactive");
  });
});
