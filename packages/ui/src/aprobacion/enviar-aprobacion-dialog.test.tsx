// @vitest-environment happy-dom
// Diálogo de envío a aprobación del cliente con correo opcional (ADR 0018 v1.1).
import axe from "axe-core";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EnviarAprobacionDialog, type EnviarAprobacionDialogProps, type EnviarAprobacionPieza } from "./EnviarAprobacionDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const AXE_OPTIONS: axe.RunOptions = {
  runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
  rules: { "color-contrast": { enabled: false } },
  resultTypes: ["violations"],
};

const PIEZAS: EnviarAprobacionPieza[] = [
  { id: "p1", titulo: "Carrusel de temporada", canal: "instagram", fecha: "2026-12-12", marcaNombre: "Café Aurora", motivo: null },
];

function makeProps(overrides: Partial<EnviarAprobacionDialogProps> = {}): EnviarAprobacionDialogProps {
  return {
    isOpen: true,
    piezas: PIEZAS,
    preseleccionIds: ["p1"],
    maxPiezas: 20,
    diasPorDefecto: 7,
    diasMax: 14,
    etiquetaMax: 80,
    enviando: false,
    error: null,
    enlace: null,
    onEnviar: vi.fn(),
    onCerrar: vi.fn(),
    ...overrides,
  };
}

let activeRoot: ReturnType<typeof createRoot> | null = null;
let activeHost: HTMLDivElement | null = null;

async function mountDialog(props: EnviarAprobacionDialogProps) {
  document.documentElement.lang = "es";
  document.title = "Hubly";
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  activeHost = host;
  activeRoot = root;
  await act(async () => {
    root.render(createElement(EnviarAprobacionDialog, props));
  });
}

afterEach(async () => {
  if (activeRoot) {
    await act(async () => { activeRoot?.unmount(); });
    activeRoot = null;
  }
  activeHost?.remove();
  activeHost = null;
  document.body.replaceChildren();
});

describe("EnviarAprobacionDialog · correo opcional del cliente (ADR 0018 v1.1)", () => {
  it("envía correoCliente recortado cuando se completa y lo omite si queda vacío", async () => {
    const onEnviar = vi.fn();
    await mountDialog(makeProps({ onEnviar }));

    const emailInput = document.querySelector<HTMLInputElement>('input[type="email"]');
    expect(emailInput).not.toBeNull();

    // Envío sin correo: no incluye correoCliente.
    const form = document.querySelector("form")!;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(onEnviar).toHaveBeenLastCalledWith({ pieceIds: ["p1"], etiqueta: "", dias: 7 });

    // Envío con correo: pasa recortado.
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(emailInput!, "  cliente@ejemplo.com  ");
      emailInput!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(onEnviar).toHaveBeenLastCalledWith({
      pieceIds: ["p1"],
      etiqueta: "",
      dias: 7,
      correoCliente: "cliente@ejemplo.com",
    });

    const { violations } = await axe.run(document.body, AXE_OPTIONS);
    expect(violations).toEqual([]);
  });

  it("muestra confirmación cuando el correo se envió y aviso recuperable cuando falla sin ocultar el enlace", async () => {
    const url = `https://hubly.mx/aprobar#${"A".repeat(42)}_`;
    await mountDialog(
      makeProps({
        enlace: {
          url,
          caducaEl: "2026-12-20T18:00:00.000Z",
          totalPiezas: 1,
          correoEnvio: { estado: "enviado", correo: "cliente@ejemplo.com" },
        },
      }),
    );
    expect(document.body.textContent).toContain("También enviamos el enlace por correo a cliente@ejemplo.com.");
    expect(document.querySelector<HTMLInputElement>('input[readonly]')?.value).toBe(url);
    expect((await axe.run(document.body, AXE_OPTIONS)).violations).toEqual([]);

    await act(async () => {
      activeRoot!.render(
        createElement(
          EnviarAprobacionDialog,
          makeProps({
            enlace: {
              url,
              caducaEl: "2026-12-20T18:00:00.000Z",
              totalPiezas: 1,
              correoEnvio: { estado: "fallo", correo: "cliente@ejemplo.com" },
            },
          }),
        ),
      );
    });
    const alert = document.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("no pudimos enviar el correo a cliente@ejemplo.com");
    expect(document.querySelector<HTMLInputElement>('input[readonly]')?.value).toBe(url);
    expect((await axe.run(document.body, AXE_OPTIONS)).violations).toEqual([]);

    await act(async () => {
      activeRoot!.render(
        createElement(
          EnviarAprobacionDialog,
          makeProps({
            enlace: {
              url,
              caducaEl: "2026-12-20T18:00:00.000Z",
              totalPiezas: 1,
              correoEnvio: { estado: "limitado", correo: "cliente@ejemplo.com" },
            },
          }),
        ),
      );
    });
    const limitAlert = document.querySelector('[role="alert"]');
    expect(limitAlert?.textContent).toContain("límite temporal de envíos por correo");
    expect(document.querySelector<HTMLInputElement>('input[readonly]')?.value).toBe(url);
    expect((await axe.run(document.body, AXE_OPTIONS)).violations).toEqual([]);
  });
});
