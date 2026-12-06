import { describe, expect, it, vi } from "vitest";

vi.mock("../src/actions/content", () => ({ loadContentSnapshotAction: vi.fn() }));

import { datosVisibles, memberName, toPiezaItem } from "../src/components/calendario/CalendarioScreen";

const ME = "11111111-1111-4111-8111-111111111111";
const OTRA = "22222222-2222-4222-8222-222222222222";
const MARCA = "33333333-3333-4333-8333-333333333333";

describe("Piezas del servicio editorial en el calendario (issue 196)", () => {
  it("nombra a la persona: «Tú», su nombre visible, su correo o un genérico, nunca su id", () => {
    expect(memberName({ userId: ME, role: "owner", displayName: "Ana" }, ME)).toBe("Tú");
    expect(memberName({ userId: OTRA, role: "editor", displayName: "  Bea  " }, ME)).toBe("Bea");
    expect(memberName({ userId: OTRA, role: "editor", displayName: " ", email: "bea@agencia.mx" }, ME)).toBe("bea");
    expect(memberName({ userId: OTRA, role: "viewer" }, ME)).toBe("Persona del equipo");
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
});
