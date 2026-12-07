// @vitest-environment happy-dom
import { DEFAULT_USER_PREFERENCES } from "@hubly/contracts";
import { BienvenidaDialog } from "@hubly/ui";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { WorkspaceScreen } from "../src/components/WorkspaceScreen";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLElement | null = null;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

function setNativeInputValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

function clickSubmitButton() {
  const btn = document.body.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')!;
  expect(btn).not.toBeNull();
  btn.click();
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
  window.history.replaceState({}, "", "/hub");
});

describe("BienvenidaDialog interactivo: Onboarding 60 s, Esc, viewer y limpieza de URL (PRD Módulo 2.4)", () => {
  it("recorre los 3 pasos pulsando los botones submit reales (Tu agencia -> primera marca -> primera pieza)", async () => {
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
    await act(async () => { clickSubmitButton(); });
    await flush();

    expect(onCreateAgency).toHaveBeenCalledWith("Estudio Norte");
    expect(document.body.textContent).toContain("Paso 2 de 3");

    // Paso 2: crear primera marca pulsando el botón submit.
    const brandInput = document.body.querySelector<HTMLInputElement>('[role="dialog"] input[type="text"], [role="dialog"] input:not([type])')!;
    await act(async () => { setNativeInputValue(brandInput, "Café Aurora"); });
    await act(async () => { clickSubmitButton(); });
    await flush();

    expect(onCreateBrand).toHaveBeenCalledWith({ nombre: "Café Aurora", color: "azul", compartida: true });
    expect(document.body.textContent).toContain("Paso 3 de 3");

    // Paso 3: crear primera pieza ligada a la marca pulsando el botón submit.
    const pieceInput = document.body.querySelector<HTMLInputElement>('[role="dialog"] input[type="text"], [role="dialog"] input:not([type])')!;
    await act(async () => { setNativeInputValue(pieceInput, "Carrusel de bienvenida"); });
    await act(async () => { clickSubmitButton(); });
    await flush();

    expect(onCreateFirstPiece).toHaveBeenCalledWith({ titulo: "Carrusel de bienvenida", canal: "instagram", marcaId: "brand-1" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("permite cerrar con tecla Esc y en variante invitacion adapta el texto al rol viewer sin prometer compartir", async () => {
    const onCloseEsc = vi.fn();
    await mountDialog(
      <BienvenidaDialog
        isOpen
        onClose={onCloseEsc}
        workspaceName="Mi espacio"
        contentEnabled={false}
        onCreateFirstTodo={vi.fn()}
      />,
    );
    expect(document.body.textContent).toContain("Paso 1 de 2");
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    await act(async () => {
      dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    await flush();
    expect(onCloseEsc).toHaveBeenCalledTimes(1);

    await act(async () => root?.unmount());
    container?.remove();

    const onCloseViewer = vi.fn();
    await mountDialog(
      <BienvenidaDialog
        isOpen
        onClose={onCloseViewer}
        variant="invitacion"
        workspaceName="Estudio Norte"
        workspaceRole="viewer"
        onCreateAgency={vi.fn()}
      />,
    );
    expect(document.body.textContent).toContain("¡Te uniste a Estudio Norte!");
    expect(document.body.textContent).toContain("Lectura");
    expect(document.body.textContent).toContain("solo lectura");
    expect(document.body.textContent).not.toContain("puedes compartirlo");
    expect(document.body.textContent).not.toContain("Nombre de tu agencia");
    const entrar = Array.from(document.body.querySelectorAll("button")).find((b) => b.textContent === "Entrar al espacio")!;
    await act(async () => { entrar.click(); });
    expect(onCloseViewer).toHaveBeenCalledTimes(1);
  });

  it("WorkspaceScreen no abre BienvenidaDialog si onboardingCompletedAt ya existe y limpia ?bienvenida=1 de la URL", async () => {
    window.history.replaceState({}, "", "/hub?bienvenida=1");
    await mountDialog(
      <WorkspaceScreen
        initialStatus="ready"
        todayDate="2026-12-07"
        currentUserId="u1"
        showWelcome
        initialActiveWorkspace={{ id: "ws1", name: "Mi espacio", slug: "mi-espacio", kind: "personal", role: "owner" }}
        initialPreferences={{ ...DEFAULT_USER_PREFERENCES, onboardingCompletedAt: "2026-12-07T18:00:00.000Z" }}
      />,
    );
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(window.location.search).toBe("");
  });
});
