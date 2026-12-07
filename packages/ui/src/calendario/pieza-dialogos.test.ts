import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { accionEstado, debeAutoCerrarAviso, fechaPiezaValida, marcasDisponibles, responsablesDisponibles, type PiezaFormMarca } from "../index";

const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");
const ME = "yo";

describe("Diálogos de pieza del calendario (issue 196)", () => {
  it.each(["PiezaFormDialog", "PiezaDetalleDialog"])("%s usa el contenedor común: hoja inferior en móvil, cuerpo con scroll y acciones fijas", (name) => {
    const source = read(`./${name}.tsx`);
    expect(source).toContain("hubly-modal-overlay");
    expect(source).toContain("hubly-modal ");
    expect(source).toMatch(/min-h-0[^"]*overflow-y-auto/);
    expect(source).toMatch(/shrink-0[^"]*border-t/);
    expect(source).toMatch(/shrink-0[^"]*border-b/);
    // Mientras se guarda no se puede cerrar a medias.
    expect(source).toMatch(/isDismissable=\{!(guardando|ocupado)\}/);
  });

  it("una pieza compartida solo usa marcas compartidas y nunca archivadas, salvo la que ya tenía (issue 228)", () => {
    const marcas: PiezaFormMarca[] = [
      { id: "comp", nombre: "Compartida", compartida: true, archivada: false },
      { id: "priv", nombre: "Privada", compartida: false, archivada: false },
      { id: "arch", nombre: "Archivada", compartida: true, archivada: true },
    ];
    expect(marcasDisponibles(marcas, true, null).map((m) => m.id)).toEqual(["comp"]);
    expect(marcasDisponibles(marcas, false, null).map((m) => m.id)).toEqual(["comp", "priv"]);
    expect(marcasDisponibles(marcas, true, "arch").map((m) => m.id)).toEqual(["comp", "arch"]);
  });

  it("una pieza privada solo puede tener a quien la crea como responsable (issue 354)", () => {
    const personas = [{ id: ME, nombre: "Tú" }, { id: "bea", nombre: "Bea" }];
    expect(responsablesDisponibles(personas, false, ME).map((p) => p.id)).toEqual([ME]);
    expect(responsablesDisponibles(personas, true, ME).map((p) => p.id)).toEqual([ME, "bea"]);
  });

  it("los botones de estado dicen la acción, no «Pasar a en revisión»", () => {
    expect(accionEstado("revision")).toBe("Enviar a revisión");
    expect(accionEstado("aprobada")).toBe("Aprobar");
    expect(accionEstado("idea")).toBe("Volver a idea");
  });

  it("el formulario no guarda sin una fecha válida (issue 365)", () => {
    expect(fechaPiezaValida("2026-12-09")).toBe(true);
    expect(fechaPiezaValida("")).toBe(false);
    expect(fechaPiezaValida("2026-02-30")).toBe(false);
    expect(fechaPiezaValida("2026-12")).toBe(false);
    expect(read("PiezaFormDialog.tsx")).toContain("fechaInvalida");
  });

  it("el detalle ofrece Duplicar, accesos rápidos de fecha, color de marca y metadatos sin recorte en móvil; el aviso pausa con modal o pestaña oculta", () => {
    const detalle = read("PiezaDetalleDialog.tsx");
    expect(detalle).toContain("Duplicar");
    expect(detalle).toContain("Mañana");
    expect(detalle).toContain("+1 semana");
    expect(detalle).toContain("ESTADO_BADGE_CLASS");
    expect(detalle).toContain("MARCA_COLOR_BG");
    expect(detalle).toContain("grid-cols-1 gap-3 sm:grid-cols-2");
    expect(detalle).toContain("fechaPiezaValida(destino)");

    expect(debeAutoCerrarAviso("info", false, false)).toBe(true);
    expect(debeAutoCerrarAviso("info", true, false)).toBe(false);
    expect(debeAutoCerrarAviso("info", false, true)).toBe(false);
    expect(debeAutoCerrarAviso("error", false, false)).toBe(false);

    const aviso = read("CalendarioAviso.tsx");
    expect(aviso).toContain("AUTO_CLOSE_INFO_MS");
    expect(aviso).toContain("debeAutoCerrarAviso");
    expect(aviso).toContain("visibilitychange");
  });
});
