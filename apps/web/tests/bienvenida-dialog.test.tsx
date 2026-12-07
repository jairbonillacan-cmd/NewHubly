// @vitest-environment happy-dom
import { BienvenidaDialog } from "@hubly/ui";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLElement | null = null;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

function setNativeInputValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

async function mountDialog(el: React.ReactElement) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root!.render(el); });
  await flush();
}

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe("BienvenidaDialog interactivo: Onboarding 60 s y variante invitada (PRD Módulo 2.4)", () => {
  it("recorre los 3 pasos (Tu agencia -> primera marca -> primera pieza), persiste datos reales y cierra", async () => {
    const onClose = vi.fn();
    const onCreateAgency = vi.fn().mockResolvedValue(null);
    const onCreateBrand = vi.fn().mockResolvedValue({ id: "brand-1" });
    const onCreateFirstPiece = vi.fn().mockResolvedValue(null);
    const onCreateFirstTodo = vi.fn().mockResolvedValue(true);

    await mountDialog(
      <BienvenidaDialog
        isOpen
        onClose={onClose}
        workspaceName="Mi espacio"
        contentEnabled
        onCreateAgency={onCreateAgency}
        onCreateBrand={onCreateBrand}
        onCreateFirstPiece={onCreateFirstPiece}
        onCreateFirstTodo={onCreateFirstTodo}
      />,
    );

    expect(document.body.textContent).toContain("Paso 1 de 3");
    expect(document.body.textContent).toContain("Omitir por ahora");
    expect(document.body.querySelector("progress")).not.toBeNull();

    // Elegir «Tu agencia» y escribir nombre.
    const agenciaRadio = Array.from(document.body.querySelectorAll<HTMLInputElement>('input[type="radio"]')).find((i) => i.value === "agencia")!;
    await act(async () => { agenciaRadio.click(); });
    await flush();

    const agencyInput = document.body.querySelector<HTMLInputElement>('[role="dialog"] input[type="text"], [role="dialog"] input:not([type])')!;
    await act(async () => { setNativeInputValue(agencyInput, "Estudio Norte"); });
    await act(async () => { document.body.querySelector<HTMLFormElement>("#onboarding-step-1")!.requestSubmit(); });
    await flush();

    expect(onCreateAgency).toHaveBeenCalledWith("Estudio Norte");
    expect(document.body.textContent).toContain("Paso 2 de 3");

    // Paso 2: crear primera marca.
    const brandInput = document.body.querySelector<HTMLInputElement>('[role="dialog"] input[type="text"], [role="dialog"] input:not([type])')!;
    await act(async () => { setNativeInputValue(brandInput, "Café Aurora"); });
    await act(async () => { document.body.querySelector<HTMLFormElement>("#onboarding-step-2")!.requestSubmit(); });
    await flush();

    expect(onCreateBrand).toHaveBeenCalledWith({ nombre: "Café Aurora", color: "azul", compartida: true });
    expect(document.body.textContent).toContain("Paso 3 de 3");

    // Paso 3: crear primera pieza ligada a la marca recién creada.
    const pieceInput = document.body.querySelector<HTMLInputElement>('[role="dialog"] input[type="text"], [role="dialog"] input:not([type])')!;
    await act(async () => { setNativeInputValue(pieceInput, "Carrusel de bienvenida"); });
    await act(async () => { document.body.querySelector<HTMLFormElement>("#onboarding-step-final")!.requestSubmit(); });
    await flush();

    expect(onCreateFirstPiece).toHaveBeenCalledWith({ titulo: "Carrusel de bienvenida", canal: "instagram", marcaId: "brand-1" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("permite omitir desde el paso 1 y en variante invitacion muestra el rol real sin ofrecer crear agencia", async () => {
    const onClose = vi.fn();
    await mountDialog(
      <BienvenidaDialog
        isOpen
        onClose={onClose}
        workspaceName="Mi espacio"
        contentEnabled={false}
        onCreateFirstTodo={vi.fn()}
      />,
    );
    expect(document.body.textContent).toContain("Paso 1 de 2");
    const omitir = Array.from(document.body.querySelectorAll("button")).find((b) => b.textContent === "Omitir por ahora")!;
    await act(async () => { omitir.click(); });
    expect(onClose).toHaveBeenCalledTimes(1);

    await act(async () => root?.unmount());
    container?.remove();

    const onCloseInvite = vi.fn();
    await mountDialog(
      <BienvenidaDialog
        isOpen
        onClose={onCloseInvite}
        variant="invitacion"
        workspaceName="Estudio Norte"
        workspaceRole="editor"
        onCreateAgency={vi.fn()}
      />,
    );
    expect(document.body.textContent).toContain("¡Te uniste a Estudio Norte!");
    expect(document.body.textContent).toContain("Editor");
    expect(document.body.textContent).not.toContain("Tu agencia");
    expect(document.body.textContent).not.toContain("Nombre de tu agencia");
    const entrar = Array.from(document.body.querySelectorAll("button")).find((b) => b.textContent === "Entrar al espacio")!;
    await act(async () => { entrar.click(); });
    expect(onCloseInvite).toHaveBeenCalledTimes(1);
  });
});
