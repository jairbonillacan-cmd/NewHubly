// @vitest-environment happy-dom
import axe from "axe-core";
import { act, createElement, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  ContenidoPanel,
  VistaPreviaPieza,
  truncarCopyPorCanal,
  type ContenidoMedioItem,
  type ContenidoPanelProps,
  type ContenidoPiezaItem,
} from "../index";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PIEZAS: ContenidoPiezaItem[] = [
  {
    id: "p1",
    titulo: "Carrusel lanzamiento",
    body: "Descubre el nuevo tueste de invierno pensado para mañanas frías. Disponible desde este viernes en todas las barras y tienda en línea con envío el mismo día en toda la ciudad.",
    brief: "Gancho visual",
    marcaId: "m1",
    marcaNombre: "Café Aurora",
    marcaColor: "arena",
    canal: "instagram",
    estado: "revision",
    fecha: "2026-12-09",
    hora: "10:30",
    campana: "Invierno",
    responsableId: "u1",
    responsableNombre: "Tú",
    visibilidad: "workspace",
    version: 1,
    puedeEditar: true,
    puedeEliminar: true,
    puedeCambiarVisibilidad: true,
  },
  {
    id: "p2",
    titulo: "Reel detrás de cámaras",
    body: "Proceso de tueste artesanal",
    brief: "",
    marcaId: "m1",
    marcaNombre: "Café Aurora",
    marcaColor: "arena",
    canal: "tiktok",
    estado: "aprobacion_cliente",
    fecha: "2026-12-10",
    hora: null,
    campana: "Invierno",
    responsableId: "u1",
    responsableNombre: "Tú",
    visibilidad: "workspace",
    version: 1,
    puedeEditar: true,
    puedeEliminar: true,
    puedeCambiarVisibilidad: true,
  },
];

const MEDIOS: ContenidoMedioItem[] = [
  {
    id: "a1",
    brandId: "m1",
    brandNombre: "Café Aurora",
    brandColor: "arena",
    fileName: "portada-invierno.webp",
    mimeType: "image/webp",
    byteSize: 180_000,
    width: 1080,
    height: 1350,
    tags: ["invierno"],
    visibility: "workspace",
    archived: false,
    usageCount: 1,
    url: "/api/media/brands/a1?workspaceId=ws1",
    downloadUrl: "/api/media/brands/a1?workspaceId=ws1&download=1",
    esMio: true,
    puedeEditar: true,
    puedeEliminar: true,
    createdAt: "2026-12-07T12:00:00.000Z",
  },
  {
    id: "a2",
    brandId: "m1",
    brandNombre: "Café Aurora",
    brandColor: "arena",
    fileName: "taza-detalle.webp",
    mimeType: "image/webp",
    byteSize: 150_000,
    width: 1080,
    height: 1350,
    tags: ["invierno"],
    visibility: "workspace",
    archived: false,
    usageCount: 1,
    url: "/api/media/brands/a2?workspaceId=ws1",
    downloadUrl: "/api/media/brands/a2?workspaceId=ws1&download=1",
    esMio: true,
    puedeEditar: true,
    puedeEliminar: true,
    createdAt: "2026-12-07T12:05:00.000Z",
  },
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

const noopAsync = async () => null;

function panelProps(overrides: Partial<ContenidoPanelProps> = {}): ContenidoPanelProps {
  return {
    todayDate: "2026-12-08",
    piezas: PIEZAS,
    marcas: [{ id: "m1", nombre: "Café Aurora", color: "arena", compartida: true, archivada: false }],
    personas: [{ id: "u1", nombre: "Tú" }],
    usuarioId: "u1",
    puedeCrear: true,
    puedeSubirMedios: true,
    puedeCompartir: true,
    piezaSeleccionadaId: "p1",
    onSeleccionarPieza: () => {},
    detalleMedios: MEDIOS,
    detalleComentarios: [{ id: "c1", authorId: "u1", authorNombre: "Tú", body: "Revisar portada", createdAt: "2026-12-07T12:00:00.000Z", puedeEliminar: true }],
    detalleHistorial: [{ id: "e1", texto: "Tú: creó la pieza", momento: "2026-12-07T10:00:00.000Z" }],
    siguientesEstados: ["borrador", "aprobada"],
    onRecargarPieza: () => {},
    onGuardarPieza: noopAsync,
    onCambiarEstado: noopAsync,
    onEliminarPieza: noopAsync,
    onAdjuntarMedio: noopAsync,
    onDesadjuntarMedio: noopAsync,
    onCrearComentario: noopAsync,
    onEliminarComentario: noopAsync,
    medios: MEDIOS,
    usoMedios: { usedBytes: 330_000, maxBytes: 262_144_000, assetCount: 2, maxCount: 500 },
    mediosFiltroMarcaId: null,
    mediosFiltroUso: "all",
    mediosMostrarArchivados: false,
    onMediosFiltroMarca: () => {},
    onMediosFiltroUso: () => {},
    onMediosToggleArchivados: () => {},
    onSubirMedio: noopAsync,
    onArchivarMedio: noopAsync,
    onEliminarMedio: noopAsync,
    ...overrides,
  };
}

describe("Contenido v2: Tablero Kanban, Modal squircle y Vista previa visual", () => {
  it("truncarCopyPorCanal respeta límites de palabra según el canal", () => {
    expect(truncarCopyPorCanal("Copy corto", "instagram")).toEqual({ texto: "Copy corto", truncado: false });
    const largo = truncarCopyPorCanal(PIEZAS[0]!.body, "instagram");
    expect(largo.truncado).toBe(true);
    expect(largo.texto.endsWith("…")).toBe(true);
    expect(largo.texto.length).toBeLessThanOrEqual(126);
    expect(truncarCopyPorCanal(PIEZAS[0]!.body, "x").truncado).toBe(false);
  });

  it("VistaPreviaPieza navega el carrusel de medios y despliega «Ver más» sin métricas falsas", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(createElement(VistaPreviaPieza, {
        titulo: PIEZAS[0]!.titulo,
        body: PIEZAS[0]!.body,
        canal: "instagram",
        marcaNombre: "Café Aurora",
        marcaColor: "arena",
        fecha: "2026-12-09",
        hora: "10:30",
        medios: [
          { id: "a1", url: MEDIOS[0]!.url, tipo: "imagen", nombre: MEDIOS[0]!.fileName },
          { id: "a2", url: MEDIOS[1]!.url, tipo: "imagen", nombre: MEDIOS[1]!.fileName },
        ],
      }));
    });

    expect(container.textContent).toContain("1 / 2");
    expect(container.querySelector("img")?.getAttribute("alt")).toBe("portada-invierno.webp");
    const nextBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Medio siguiente"]')!;
    await act(async () => { nextBtn.click(); });
    expect(container.textContent).toContain("2 / 2");
    expect(container.querySelector("img")?.getAttribute("alt")).toBe("taza-detalle.webp");

    const verMas = Array.from(container.querySelectorAll("button")).find((b) => b.textContent === "Ver más")!;
    expect(verMas.getAttribute("aria-expanded")).toBe("false");
    await act(async () => { verMas.click(); });
    expect(container.textContent).toContain("Ver menos");
    expect(container.textContent).toContain("envío el mismo día");

    await act(async () => root.unmount());
    container.remove();
  });

  it("ContenidoPanel en modo Tablero renderiza las 6 columnas por estado y abre el modal squircle con Vista previa", async () => {
    const onSelect = vi.fn();
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(createElement(ContenidoPanel, panelProps({ vistaInicial: "tablero", onSeleccionarPieza: onSelect })));
    });

    const cols = Array.from(container.querySelectorAll("[data-kanban-col]")).map((el) => el.getAttribute("data-kanban-col"));
    expect(cols).toEqual(["idea", "borrador", "revision", "aprobacion_cliente", "aprobada", "publicada"]);
    expect(container.querySelector('[data-kanban-col="revision"]')?.textContent).toContain("Carrusel lanzamiento");
    expect(container.querySelector('[data-kanban-col="aprobacion_cliente"]')?.textContent).toContain("Reel detrás de cámaras");

    const cardBtn = Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.includes("Carrusel lanzamiento"))!;
    await act(async () => { cardBtn.click(); });
    expect(onSelect).toHaveBeenCalledWith("p1");

    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain("Carrusel lanzamiento");

    const previewTab = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((b) => b.textContent?.includes("Vista previa"))!;
    await act(async () => { previewTab.click(); });
    expect(document.body.querySelector('[data-vista-previa-canal="instagram"]')).not.toBeNull();

    const closeBtn = document.body.querySelector<HTMLButtonElement>('button[aria-label="Cerrar detalle de la pieza"]')!;
    await act(async () => { closeBtn.click(); });
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();

    await act(async () => root.unmount());
    container.remove();
  });

  it("Tablero Kanban y VistaPreviaPieza cumplen WCAG 2.1 A/AA sin infracciones en axe-core", async () => {
    expect(await axeViolations(createElement(ContenidoPanel, panelProps({ vistaInicial: "tablero" })))).toEqual([]);
    expect(await axeViolations(createElement(VistaPreviaPieza, {
      titulo: PIEZAS[0]!.titulo,
      body: PIEZAS[0]!.body,
      canal: "instagram",
      marcaNombre: "Café Aurora",
      marcaColor: "arena",
      fecha: "2026-12-09",
      hora: "10:30",
      medios: [{ id: "a1", url: MEDIOS[0]!.url, tipo: "imagen", nombre: MEDIOS[0]!.fileName }],
    }))).toEqual([]);
  });
});
