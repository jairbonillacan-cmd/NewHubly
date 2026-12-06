import { describe, expect, it } from "vitest";
import { createCambiosPieza } from "../src/components/calendario/cambios-pieza";

describe("Cambios encadenados de una pieza en el calendario (issue 367)", () => {
  it("un movimiento anterior que responde tarde ya no es el último y no revierte el nuevo", async () => {
    const cambios = createCambiosPieza();
    let fallarPrimero!: () => void;
    const primero = new Promise<void>((resolve) => { fallarPrimero = resolve; });
    const esUltimoPrimero = cambios.iniciar("p");
    const esUltimoSegundo = cambios.iniciar("p");
    expect(esUltimoSegundo()).toBe(true);
    fallarPrimero();
    await primero;
    expect(esUltimoPrimero()).toBe(false);
  });

  it("«Deshacer» caduca si la pieza cambia por otra vía, pero no por cambios en otra pieza", () => {
    const cambios = createCambiosPieza();
    const deshacer = cambios.iniciar("p");
    cambios.iniciar("otra");
    expect(deshacer()).toBe(true);
    cambios.iniciar("p");
    expect(deshacer()).toBe(false);
  });
});
