import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createIndicadorCarga } from "../src/components/indicador-carga";

describe("Indicador de carga retrasado (movimiento.md, regla 4)", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("no aparece si la carga dura menos de 300 ms", () => {
    const cambios: boolean[] = [];
    const indicador = createIndicadorCarga((v) => cambios.push(v));
    indicador.iniciar();
    vi.advanceTimersByTime(299);
    indicador.terminar();
    vi.advanceTimersByTime(1000);
    expect(cambios).toEqual([]);
  });

  it("si aparece, dura al menos 500 ms aunque la carga termine antes", () => {
    const cambios: boolean[] = [];
    const indicador = createIndicadorCarga((v) => cambios.push(v));
    indicador.iniciar();
    vi.advanceTimersByTime(300);
    expect(cambios).toEqual([true]);
    vi.advanceTimersByTime(50);
    indicador.terminar();
    vi.advanceTimersByTime(449);
    expect(cambios).toEqual([true]);
    vi.advanceTimersByTime(1);
    expect(cambios).toEqual([true, false]);
  });

  it("se oculta en cuanto termina si ya cumplió los 500 ms", () => {
    const cambios: boolean[] = [];
    const indicador = createIndicadorCarga((v) => cambios.push(v));
    indicador.iniciar();
    vi.advanceTimersByTime(900);
    indicador.terminar();
    expect(cambios).toEqual([true, false]);
  });

  it("una carga nueva durante el mínimo mantiene el indicador sin parpadear", () => {
    const cambios: boolean[] = [];
    const indicador = createIndicadorCarga((v) => cambios.push(v));
    indicador.iniciar();
    vi.advanceTimersByTime(300);
    indicador.terminar();
    vi.advanceTimersByTime(100);
    indicador.iniciar();
    vi.advanceTimersByTime(2000);
    expect(cambios).toEqual([true]);
    indicador.terminar();
    expect(cambios).toEqual([true, false]);
  });
});
