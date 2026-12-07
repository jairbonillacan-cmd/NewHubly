import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("../src/actions/content", () => ({ loadContentSnapshotAction: vi.fn() }));

import {
  buildCalendarioExportUrls,
  datosVisibles,
  memberNames,
  mergeKnownBrands,
  resolverAtajoCalendario,
  toPiezaItem,
  upsertPieceInRange,
} from "../src/components/calendario/CalendarioScreen";

const ME = "11111111-1111-4111-8111-111111111111";
const OTRA = "22222222-2222-4222-8222-222222222222";
const MARCA = "33333333-3333-4333-8333-333333333333";

describe("Piezas del servicio editorial en el calendario (issue 196)", () => {
  it("nombra a la persona: «Tú», su nombre visible, su correo o su rol, nunca su id ni dos personas iguales", () => {
    const TERCERA = "44444444-4444-4444-8444-444444444444";
    const CUARTA = "55555555-5555-4555-8555-555555555555";
    const nombres = memberNames([
      { userId: ME, role: "owner", displayName: "Ana" },
      { userId: OTRA, role: "editor", displayName: "  Bea  " },
      { userId: TERCERA, role: "editor", displayName: " ", email: "carla@agencia.mx" },
      { userId: CUARTA, role: "viewer" },
    ], ME);
    expect([...nombres.values()]).toEqual(["Tú", "Bea", "carla", "Persona del equipo · Lectura"]);

    // Dos personas sin nombre con el mismo rol no se confunden entre sí.
    const anonimos = memberNames([{ userId: OTRA, role: "editor" }, { userId: TERCERA, role: "editor" }, { userId: CUARTA, role: "owner" }], ME);
    expect([...anonimos.values()]).toEqual(["Persona del equipo · Editor 1", "Persona del equipo · Editor 2", "Persona del equipo · Propietario"]);
    expect([...anonimos.values()].join(" ")).not.toContain(OTRA.slice(0, 8));
  });

  it("une la pieza con su marca y su responsable; sin marca o sin campaña queda vacío, no inventado", () => {
    const brands = new Map([[MARCA, { id: MARCA, workspaceId: "w", createdBy: ME, name: "Café Aurora", color: "arena" as const, visibility: "workspace" as const, archivedAt: null, createdAt: "", updatedAt: "" }]]);
    const nombres = new Map([[ME, "Tú"]]);
    const base = {
      id: "p1", workspaceId: "w", brandId: MARCA, createdBy: ME, title: "Reel", brief: "", campaign: "Invierno", channel: "instagram" as const,
      plannedDate: "2026-12-07", plannedTime: "09:00", assigneeId: ME, status: "revision" as const, publishedDate: null, visibility: "workspace" as const,
      archivedAt: null, createdAt: "", updatedAt: "",
    };
    expect(toPiezaItem(base, brands, nombres)).toMatchObject({
      id: "p1", titulo: "Reel", marcaNombre: "Café Aurora", marcaColor: "arena", canal: "instagram", estado: "revision",
      fecha: "2026-12-07", hora: "09:00", campana: "Invierno", responsableNombre: "Tú", visibilidad: "workspace",
    });
    expect(toPiezaItem({ ...base, brandId: null, campaign: "", assigneeId: OTRA }, brands, nombres)).toMatchObject({
      marcaId: null, marcaNombre: null, marcaColor: null, campana: null, responsableNombre: null,
    });
  });

  it("no deja los datos de otro periodo o filtro bajo el título nuevo si la carga falla (issue 362)", () => {
    const datos = { pieces: [] };
    expect(datosVisibles(datos, "marzo", "marzo", false)).toBe(datos);
    expect(datosVisibles(datos, "marzo", "abril", true)).toBe(datos);
    expect(datosVisibles(datos, "marzo", "abril", false)).toBeNull();
    expect(datosVisibles(null, null, "abril", true)).toBeNull();
  });

  it("construye URLs de exportación de vista filtrada y de todo el calendario sobre /api/contenido", () => {
    const urls = buildCalendarioExportUrls(
      "ws-1",
      { from: "2026-12-01", to: "2026-12-31", brandId: MARCA, channel: "instagram" },
      true,
    );
    expect(urls.filtrado).toBe(true);
    expect(urls.vista.ics).toContain("/api/contenido?workspaceId=ws-1&format=ics&from=2026-12-01&to=2026-12-31");
    expect(urls.vista.ics).toContain(`brandId=${MARCA}`);
    expect(urls.vista.md).toContain("format=md");
    expect(urls.todo.json).toBe("/api/contenido?workspaceId=ws-1&format=json");
    expect(urls.todo.ics).toBe("/api/contenido?workspaceId=ws-1&format=ics");
  });

  it("retira una pieza al moverla fuera del rango visible y la reincorpora al deshacer (issue 196)", () => {
    const pieza = {
      id: "p1", workspaceId: "w", brandId: null, createdBy: ME, title: "Reel", brief: "", campaign: "", channel: "instagram" as const,
      plannedDate: "2026-12-10", plannedTime: null, assigneeId: ME, status: "idea" as const, publishedDate: null, visibility: "private" as const,
      archivedAt: null, createdAt: "", updatedAt: "",
    };
    const rango = { from: "2026-12-01", to: "2026-12-31" };
    const movidaFuera = upsertPieceInRange([pieza], { ...pieza, plannedDate: "2027-01-15" }, rango);
    expect(movidaFuera).toEqual([]);
    const deshecha = upsertPieceInRange(movidaFuera, pieza, rango);
    expect(deshecha).toEqual([pieza]);
  });

  it("conserva nombre y color de una marca archivada ya conocida cuando la pieza abierta sale del periodo visible", () => {
    const archivada = { id: MARCA, workspaceId: "w", createdBy: ME, name: "Lumen Estudio", color: "azul" as const, visibility: "workspace" as const, archivedAt: "2026-12-01T00:00:00Z", createdAt: "", updatedAt: "" };
    const activa = { id: "44444444-4444-4444-8444-444444444444", workspaceId: "w", createdBy: ME, name: "Café Aurora", color: "arena" as const, visibility: "workspace" as const, archivedAt: null, createdAt: "", updatedAt: "" };
    const inicial = mergeKnownBrands(new Map(), [archivada, activa]);
    // Al recargar el periodo sin piezas de la marca archivada, el servidor solo devuelve la marca activa; se conserva la archivada para el detalle abierto y se actualizan cambios de la activa.
    const trasMover = mergeKnownBrands(inicial, [{ ...activa, name: "Café Aurora MX" }]);
    expect(trasMover.get(MARCA)?.name).toBe("Lumen Estudio");
    expect(trasMover.get(activa.id)?.name).toBe("Café Aurora MX");
  });

  it("resuelve atajos N/H/M/S/L/[/] solo fuera de campos, modales y menús, y respeta permisos de creación", () => {
    const ev = (key: string, extra: Partial<KeyboardEvent> = {}) => ({
      key, defaultPrevented: false, repeat: false, isComposing: false, ctrlKey: false, metaKey: false, altKey: false,
      target: { tagName: "DIV", isContentEditable: false, closest: () => null } as unknown as EventTarget,
      ...extra,
    });
    expect(resolverAtajoCalendario(ev("n"), { puedeCrear: true, modalAbierto: false })).toBe("nueva");
    expect(resolverAtajoCalendario(ev("n"), { puedeCrear: false, modalAbierto: false })).toBeNull();
    expect(resolverAtajoCalendario(ev("H"), { puedeCrear: false, modalAbierto: false })).toBe("hoy");
    expect(resolverAtajoCalendario(ev("m"), { puedeCrear: true, modalAbierto: false })).toBe("mes");
    expect(resolverAtajoCalendario(ev("s"), { puedeCrear: true, modalAbierto: false })).toBe("semana");
    expect(resolverAtajoCalendario(ev("l"), { puedeCrear: true, modalAbierto: false })).toBe("lista");
    expect(resolverAtajoCalendario(ev("["), { puedeCrear: true, modalAbierto: false })).toBe("anterior");
    expect(resolverAtajoCalendario(ev("]"), { puedeCrear: true, modalAbierto: false })).toBe("siguiente");

    expect(resolverAtajoCalendario(ev("n"), { puedeCrear: true, modalAbierto: true })).toBeNull();
    expect(resolverAtajoCalendario(ev("n", { ctrlKey: true }), { puedeCrear: true, modalAbierto: false })).toBeNull();
    expect(resolverAtajoCalendario(ev("h", { target: { tagName: "INPUT" } as unknown as EventTarget }), { puedeCrear: true, modalAbierto: false })).toBeNull();
    expect(resolverAtajoCalendario(ev("s", { target: { tagName: "DIV", closest: () => ({}) } as unknown as EventTarget }), { puedeCrear: true, modalAbierto: false })).toBeNull();
  });

  it("pausa el autocierre de CalendarioAviso mientras haya un modal abierto para no perder Deshacer", () => {
    const source = readFileSync(new URL("../src/components/calendario/CalendarioScreen.tsx", import.meta.url), "utf8");
    expect(source).toContain("pausado={detalleId !== null || formulario !== null}");
  });
});
