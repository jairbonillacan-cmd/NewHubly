import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  BibliotecaMedios,
  ContenidoPanel,
  HoyPanel,
  formatBytes,
  parseMediaTags,
  piezaListaParaAprobar,
  splitFileName,
  type BibliotecaMediosProps,
  type ContenidoMedioItem,
  type ContenidoPanelProps,
  type ContenidoPiezaItem,
  type EspacioMarcaBadge,
} from "../index";

const PIEZA_X: ContenidoPiezaItem = {
  id: "p1",
  titulo: "Hilo de lanzamiento",
  body: "A".repeat(310),
  brief: "Destacar propuesta de valor",
  marcaId: "m1",
  marcaNombre: "Café Aurora",
  marcaColor: "arena",
  canal: "x",
  estado: "revision",
  fecha: "2026-12-08",
  hora: "10:00",
  campana: "Lanzamiento",
  responsableId: "u1",
  responsableNombre: "Tú",
  visibilidad: "workspace",
  version: 2,
  puedeEditar: true,
  puedeEliminar: true,
  puedeCambiarVisibilidad: true,
};

const MEDIO_IMG: ContenidoMedioItem = {
  id: "a1",
  brandId: "m1",
  brandNombre: "Café Aurora",
  brandColor: "arena",
  fileName: "foto-principal-campana-verano.webp",
  mimeType: "image/webp",
  byteSize: 204_800,
  width: 1200,
  height: 900,
  tags: ["producto", "verano"],
  visibility: "workspace",
  archived: false,
  usageCount: 2,
  url: "/api/media/brands/a1?workspaceId=ws1",
  downloadUrl: "/api/media/brands/a1?workspaceId=ws1&download=1",
  esMio: true,
  puedeEditar: true,
  puedeEliminar: true,
  createdAt: "2026-12-07T12:00:00.000Z",
};

const MEDIO_VIDEO: ContenidoMedioItem = {
  ...MEDIO_IMG,
  id: "a2",
  fileName: "reel-apertura.mp4",
  mimeType: "video/mp4",
  byteSize: 4_194_304,
  visibility: "private",
  usageCount: 0,
  url: "/api/media/brands/a2?workspaceId=ws1",
  downloadUrl: "/api/media/brands/a2?workspaceId=ws1&download=1",
};

const noopAsync = async () => null;

function renderPanel(overrides: Partial<ContenidoPanelProps> = {}) {
  const props: ContenidoPanelProps = {
    todayDate: "2026-12-07",
    piezas: [PIEZA_X],
    marcas: [{ id: "m1", nombre: "Café Aurora", color: "arena", compartida: true, archivada: false }],
    personas: [{ id: "u1", nombre: "Tú" }],
    usuarioId: "u1",
    puedeCrear: true,
    puedeSubirMedios: true,
    puedeCompartir: true,
    piezaSeleccionadaId: "p1",
    onSeleccionarPieza: () => {},
    detalleMedios: [MEDIO_IMG],
    detalleComentarios: [
      { id: "c1", authorId: "u2", authorNombre: "Ana", body: "Me gusta el gancho inicial.", createdAt: "2026-12-07T13:00:00.000Z", puedeEliminar: false },
      { id: "c2", authorId: "u1", authorNombre: "Tú", body: "Ajusto el cierre hoy.", createdAt: "2026-12-07T13:10:00.000Z", puedeEliminar: true },
    ],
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
    medios: [MEDIO_IMG, MEDIO_VIDEO],
    usoMedios: { usedBytes: 4_399_104, maxBytes: 262_144_000, assetCount: 2, maxCount: 500 },
    mediosFiltroMarcaId: null,
    mediosFiltroUso: "all",
    mediosMostrarArchivados: false,
    onMediosFiltroMarca: () => {},
    onMediosFiltroUso: () => {},
    onMediosToggleArchivados: () => {},
    onSubirMedio: noopAsync,
    onArchivarMedio: noopAsync,
    onEliminarMedio: noopAsync,
    exportar: { json: "/api/contenido?format=json", md: "/api/contenido?format=md", ics: "/api/contenido?format=ics" },
    onNuevaPieza: () => {},
    ...overrides,
  };
  return renderToStaticMarkup(createElement(ContenidoPanel, props));
}

function renderBiblioteca(overrides: Partial<BibliotecaMediosProps> = {}) {
  const props: BibliotecaMediosProps = {
    medios: [MEDIO_IMG, MEDIO_VIDEO],
    uso: { usedBytes: 4_399_104, maxBytes: 262_144_000, assetCount: 2, maxCount: 500 },
    marcas: [{ id: "m1", nombre: "Café Aurora", color: "arena", compartida: true, archivada: false }],
    puedeSubir: true,
    puedeCompartir: true,
    filtroMarcaId: null,
    filtroUso: "all",
    mostrarArchivados: false,
    onCambiarFiltroMarca: () => {},
    onCambiarFiltroUso: () => {},
    onToggleArchivados: () => {},
    onSubir: noopAsync,
    onArchivar: noopAsync,
    onEliminar: noopAsync,
    ...overrides,
  };
  return renderToStaticMarkup(createElement(BibliotecaMedios, props));
}

describe("Helpers y componentes de /contenido y biblioteca de medios (ADR 0017)", () => {
  it("formatea bytes, separa extensiones para truncado y normaliza etiquetas hasta el máximo de 8", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");

    expect(splitFileName("campana-verano-2026.webp")).toEqual({ base: "campana-verano-2026", ext: ".webp" });
    expect(splitFileName("sinextension")).toEqual({ base: "sinextension", ext: "" });

    expect(parseMediaTags("Verano, verano, Reel, , a, b, c, d, e, f, g")).toEqual([
      "Verano", "Reel", "a", "b", "c", "d", "e", "f",
    ]);

    expect(piezaListaParaAprobar("   ", 0)).toBe(false);
    expect(piezaListaParaAprobar("Hola", 0)).toBe(true);
    expect(piezaListaParaAprobar("", 1)).toBe(true);
  });

  it("muestra pestañas ARIA, aviso no bloqueante de límite de canal, comentarios y banner de conflicto 409", () => {
    const html = renderPanel({ conflictoVersion: true });
    expect(html).toContain('role="tablist"');
    expect(html).toContain("Piezas · 1");
    expect(html).toContain("Biblioteca de medios · 2");
    expect(html).toContain("El copy supera la guía de X (280 caracteres)");
    expect(html).toContain("Alguien guardó una versión más reciente de esta pieza");
    expect(html).toContain("Recargar pieza");
    expect(html).toContain("Me gusta el gancho inicial.");
    expect(html).toContain("Ajusto el cierre hoy.");
    expect(html).toContain("Guardar cambios");
  });

  it("avisa cuando aprobar/publicar requiere copy o medios, y respeta rol de solo lectura", () => {
    const vacia = renderPanel({
      piezas: [{ ...PIEZA_X, body: "" }],
      detalleMedios: [],
    });
    expect(vacia).toContain("Para aprobar o publicar, redacta copy o adjunta al menos un medio.");

    const lector = renderPanel({
      puedeCrear: false,
      puedeSubirMedios: false,
      piezas: [{ ...PIEZA_X, puedeEditar: false, puedeEliminar: false, puedeCambiarVisibilidad: false }],
      siguientesEstados: [],
    });
    expect(lector).not.toContain("Nueva pieza");
    expect(lector).not.toContain("Guardar cambios");
    expect(lector).not.toContain("Agregar comentario");
    expect(lector).not.toContain("Eliminar pieza");
  });

  it("BibliotecaMedios muestra barra de cuota, aviso honesto EXIF/MP4, imagen, video y oculta subida para lectura", () => {
    const html = renderBiblioteca();
    expect(html).toContain("<progress");
    expect(html).toContain("2 / 500 archivos");
    expect(html).toContain("eliminan metadatos EXIF/GPS automáticamente");
    expect(html).toContain("validan estructura sin reescribir metadatos internos");
    expect(html).toContain("<img");
    expect(html).toContain("<video");
    expect(html).toContain('preload="metadata"');
    expect(html).toContain("En 2 piezas");
    expect(html).toContain("Solo tú");

    const personal = renderBiblioteca({ puedeCompartir: false, puedeSubir: false });
    expect(personal).not.toContain("Subir medio a la biblioteca");
    expect(personal).not.toContain("Solo tú");
  });

  it("HoyPanel muestra «Piezas para hoy y en revisión» solo cuando hay piezas y distintivo de marca en pendientes vinculados", () => {
    const conBloque = renderToStaticMarkup(createElement(HoyPanel, {
      todos: [{ id: "t1", title: "Revisar arte", priority: "medium", dueDate: "2026-12-07", isDone: false, noteId: null, brandId: "m1" }],
      notes: [],
      todayDate: "2026-12-07",
      filter: null,
      recentlyDone: new Set<string>(),
      freshIds: new Set<string>(),
      marcasPorId: new Map<string, EspacioMarcaBadge>([["m1", { id: "m1", nombre: "Café Aurora", color: "arena" }]]),
      contenidoResumen: {
        paraHoyOAtrasadas: [{ id: "p1", titulo: "Carrusel diciembre", marcaId: "m1", marcaNombre: "Café Aurora", marcaColor: "arena", canal: "instagram", estado: "borrador", fecha: "2026-12-06", atrasada: true }],
        enRevision: [{ id: "p2", titulo: "Video apertura", marcaId: null, canal: "tiktok", estado: "revision", fecha: "2026-12-09", atrasada: false }],
      },
      onToggle: () => {},
      onClearFilter: () => {},
    }));
    expect(conBloque).toContain("Piezas para hoy y en revisión");
    expect(conBloque).toContain("Carrusel diciembre");
    expect(conBloque).toContain("Atrasada");
    expect(conBloque).toContain("Video apertura");
    expect(conBloque).toContain("Café Aurora");

    const sinBloque = renderToStaticMarkup(createElement(HoyPanel, {
      todos: [],
      notes: [],
      todayDate: "2026-12-07",
      filter: null,
      recentlyDone: new Set<string>(),
      freshIds: new Set<string>(),
      contenidoResumen: { paraHoyOAtrasadas: [], enRevision: [] },
      onToggle: () => {},
      onClearFilter: () => {},
    }));
    expect(sinBloque).not.toContain("Piezas para hoy y en revisión");
  });
});
