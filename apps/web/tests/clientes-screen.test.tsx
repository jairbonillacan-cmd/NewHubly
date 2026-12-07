// @vitest-environment happy-dom
import "@hubly/ui";
import type { Brand } from "@hubly/application";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({
  loadBrandsOverviewAction: vi.fn(),
  createBrandAction: vi.fn(),
  updateBrandAction: vi.fn(),
}));
vi.mock("../src/actions/content", () => actions);

import { ClientesScreen, calendarioDeMarca, ordenarMarcas, toMarcaItem } from "../src/components/clientes/ClientesScreen";
import { parseCalendarioUrl } from "../src/components/calendario/calendario-url";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const WS = "11111111-1111-4111-8111-111111111111";
const ME = "44444444-4444-4444-8444-444444444444";
const OTRA = "55555555-5555-4555-8555-555555555555";
const brand = (over: Partial<Brand>): Brand => ({
  id: "22222222-2222-4222-8222-222222222222", workspaceId: WS, createdBy: ME, name: "Café Aurora", color: "arena",
  visibility: "workspace", archivedAt: null, createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z", ...over,
});

let root: Root | null = null;
let container: HTMLElement | null = null;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

async function mount() {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(<ClientesScreen workspaceId={WS} currentUserId={ME} workspaceKind="agency" />));
  await flush();
}

beforeEach(() => { Object.values(actions).forEach((fn) => fn.mockReset()); });
afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe("Clientes: datos del servicio en pantalla", () => {
  it("convierte la marca sin exponer ids de personas y marca cuáles son mías", () => {
    expect(toMarcaItem(brand({}), ME)).toEqual({ id: brand({}).id, nombre: "Café Aurora", color: "arena", visibilidad: "workspace", archivada: false, esMia: true });
    expect(toMarcaItem(brand({ createdBy: OTRA, archivedAt: "2026-12-02T00:00:00.000Z" }), ME)).toMatchObject({ archivada: true, esMia: false });
  });

  it("ordena activas antes que archivadas y por nombre en español", () => {
    const items = [brand({ id: "a", name: "Zeta" }), brand({ id: "b", name: "Ábaco", archivedAt: "x" }), brand({ id: "c", name: "Ñandú" })].map((b) => toMarcaItem(b, ME));
    expect(ordenarMarcas(items).map((m) => m.nombre)).toEqual(["Ñandú", "Zeta", "Ábaco"]);
  });

  it("«Ver en el calendario» abre el calendario con el filtro de marca que el calendario entiende (issue 196)", () => {
    const id = brand({}).id;
    const url = new URL(calendarioDeMarca(id), "https://hubly.mx");
    expect(url.pathname).toBe("/calendario");
    expect(parseCalendarioUrl(url.search).filtros.marca).toBe(id);
  });
});

describe("Clientes: montaje con acciones", () => {
  it("carga las marcas y muestra el error del servidor con reintento", async () => {
    actions.loadBrandsOverviewAction.mockResolvedValueOnce({ ok: false, code: "NOT_FOUND", message: "Calendario editorial no disponible en este espacio." });
    await mount();
    expect(container!.querySelector('[role="alert"]')?.textContent).toContain("no disponible");
    expect(actions.loadBrandsOverviewAction).toHaveBeenCalledWith(WS);

    actions.loadBrandsOverviewAction.mockResolvedValueOnce({ ok: true, data: { brands: [brand({})], canManage: false } });
    const retry = Array.from(container!.querySelectorAll("button")).find((b) => b.textContent === "Reintentar")!;
    await act(async () => { retry.click(); });
    await flush();
    expect(container!.textContent).toContain("Café Aurora");
    expect(container!.textContent).not.toContain("Nueva marca");
    expect(container!.querySelector('[role="alert"]')).toBeNull();
  });

  it("archivar cambia al instante y, si el servidor falla, se revierte y lo explica", async () => {
    actions.loadBrandsOverviewAction.mockResolvedValue({ ok: true, data: { brands: [brand({}), brand({ id: "33333333-3333-4333-8333-333333333333", name: "Lumen" })], canManage: true } });
    let resolver: (value: unknown) => void = () => {};
    actions.updateBrandAction.mockReturnValueOnce(new Promise((r) => { resolver = r; }));
    await mount();

    const archivar = container!.querySelector<HTMLButtonElement>('button[aria-label="Archivar Café Aurora"]')!;
    await act(async () => { archivar.click(); });
    // Optimista: ya no está entre las activas y aparece la pestaña de archivadas.
    expect(container!.querySelector('[aria-label="Marcas activas"]')?.textContent).not.toContain("Café Aurora");
    expect(container!.textContent).toContain("Archivadas · 1");
    expect(actions.updateBrandAction).toHaveBeenCalledWith(WS, { brandId: brand({}).id, archived: true });

    await act(async () => { resolver({ ok: false, code: "FORBIDDEN", message: "No autorizado" }); });
    await flush();
    expect(container!.querySelector('[aria-label="Marcas activas"]')?.textContent).toContain("Café Aurora");
    expect(container!.querySelector('[role="alert"]')?.textContent).toContain("No autorizado");
  });

  it("al restaurar la última archivada vuelve a «Activas» en lugar de quedarse en una pestaña vacía sin selector", async () => {
    const vieja = brand({ id: "33333333-3333-4333-8333-333333333333", name: "Norte", archivedAt: "2026-12-02T00:00:00.000Z" });
    actions.loadBrandsOverviewAction.mockResolvedValue({ ok: true, data: { brands: [brand({}), vieja], canManage: true } });
    actions.updateBrandAction.mockResolvedValueOnce({ ok: true, data: { ...vieja, archivedAt: null } });
    await mount();

    const archivadas = Array.from(container!.querySelectorAll<HTMLElement>('[role="tab"]')).find((t) => t.textContent?.startsWith("Archivadas"))!;
    await act(async () => { archivadas.click(); });
    await act(async () => { container!.querySelector<HTMLButtonElement>('button[aria-label="Restaurar Norte"]')!.click(); });
    await flush();

    expect(container!.textContent).not.toContain("Archivadas ·");
    expect(container!.textContent).not.toContain("No hay marcas archivadas");
    const activas = container!.querySelector('[aria-label="Marcas activas"]')?.textContent;
    expect(activas).toContain("Café Aurora");
    expect(activas).toContain("Norte");

    // Al archivar otra marca después, permanece en «Activas» y no salta por sorpresa a «Archivadas».
    actions.updateBrandAction.mockResolvedValueOnce({ ok: true, data: { ...brand({}), archivedAt: "2026-12-03T00:00:00.000Z" } });
    await act(async () => { container!.querySelector<HTMLButtonElement>('button[aria-label="Archivar Café Aurora"]')!.click(); });
    await flush();
    expect(container!.querySelector('[aria-label="Marcas activas"]')?.textContent).toContain("Norte");
    expect(container!.querySelector('[aria-label="Marcas archivadas"]')).toBeNull();
  });

  it("avisa antes de privatizar una marca compartida que las piezas del equipo quedarán sin marca", async () => {
    actions.loadBrandsOverviewAction.mockResolvedValue({ ok: true, data: { brands: [brand({})], canManage: true } });
    await mount();

    await act(async () => { container!.querySelector<HTMLButtonElement>('button[aria-label="Editar Café Aurora"]')!.click(); });
    await flush();
    expect(document.body.textContent).not.toContain("quedarán sin marca");
    const interruptor = document.body.querySelector<HTMLInputElement>('[role="dialog"] input[role="switch"]')!;
    await act(async () => { interruptor.click(); });
    expect(document.body.textContent).toContain("las piezas del equipo que la usan quedarán sin marca");
  });

  it("guardar una marca con éxito retira el aviso de un error anterior", async () => {
    actions.loadBrandsOverviewAction.mockResolvedValue({ ok: true, data: { brands: [brand({})], canManage: true } });
    actions.updateBrandAction.mockResolvedValueOnce({ ok: false, code: "FORBIDDEN", message: "No autorizado" });
    actions.createBrandAction.mockResolvedValueOnce({ ok: true, data: brand({ id: "44444444-4444-4444-8444-444444444445", name: "Brisa" }) });
    await mount();

    await act(async () => { container!.querySelector<HTMLButtonElement>('button[aria-label="Archivar Café Aurora"]')!.click(); });
    await flush();
    expect(container!.querySelector('[role="alert"]')?.textContent).toContain("No autorizado");

    await act(async () => { Array.from(container!.querySelectorAll("button")).find((b) => b.textContent === "Nueva marca")!.click(); });
    await flush();
    const nombre = document.body.querySelector<HTMLInputElement>('[role="dialog"] input[type="text"], [role="dialog"] input:not([type])')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(nombre, "Brisa");
      nombre.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { document.body.querySelector<HTMLFormElement>('[role="dialog"] form')!.requestSubmit(); });
    await flush();

    expect(actions.createBrandAction).toHaveBeenCalledWith(WS, { name: "Brisa", color: "azul", visibility: "workspace" });
    expect(container!.querySelector('[role="alert"]')).toBeNull();
    expect(container!.querySelector('[aria-label="Marcas activas"]')?.textContent).toContain("Brisa");
  });
});
