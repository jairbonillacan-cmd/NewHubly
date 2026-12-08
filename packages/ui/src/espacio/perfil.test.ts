import { Dropdown, Popover } from "@heroui/react";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_PREFERENCIAS, EspacioHoy, OpcionesMenu, type EspacioHoyProps } from "../index";

const noop = () => {};
const base: EspacioHoyProps = {
  todayDate: "2026-11-05", todos: [], notes: [], noteSaveStates: {},
  analyzeCapture: (text: string) => ({ title: text, dueDate: null, dueKeyword: null, priority: null, noteQuery: null }),
  onCapture: async () => true, onToggleTodo: noop, onCreateNote: async () => null, onSaveNote: noop,
  onTogglePin: noop, onToggleArchive: noop, onExport: noop, onSignOut: noop,
};
const librePrefs = { ...DEFAULT_PREFERENCIAS, distribucion: "libre" as const };

describe("Menú del perfil y Opciones", () => {
  it("en modo Lienzo libre reúne foto, nombre, correo, datos y cerrar sesión, sin repetir tema ni atajos", () => {
    using popover = vi.spyOn(Dropdown, "Popover").mockImplementation(({ children }) => createElement(Fragment, null, children));
    const html = renderToStaticMarkup(createElement(EspacioHoy, { ...base, initialPreferences: librePrefs, userEmail: "ana.perez@agencia.es", timezone: "America/Mexico_City" }));
    for (const text of [
      "Menú de tu perfil", "Ana Perez", "ana.perez@agencia.es", "Cambiar foto", "Muy pronto", "Editar perfil",
      "Zona horaria: America/Mexico City",
      "Exportar mis datos (JSON)", "Exportar mis datos (Markdown)", "Cerrar sesión",
    ]) expect(html).toContain(text);
    expect(html).not.toContain("Tema del sistema");
    expect(popover).toHaveBeenCalled();
    expect(html).toMatch(/aria-label="Menú de tu perfil"[^>]*role="menu"/);
    expect(html).toMatch(/<button[^>]*aria-label="Cambiar foto, muy pronto"[^>]*data-disabled="true"/);
    expect(html).toMatch(/<div[^>]*aria-disabled="true"[^>]*aria-label="Editar perfil, muy pronto"/);
  });

  it("en modo Lienzo libre con perfil conectado deja cambiar la foto y editar el perfil, y muestra el nombre guardado", () => {
    using popover = vi.spyOn(Dropdown, "Popover").mockImplementation(({ children }) => createElement(Fragment, null, children));
    const ok = async () => ({ ok: true as const, value: "" });
    const profile = { name: "Ana López", avatarUrl: "https://example.test/foto.png", onUploadAvatar: ok, onRemoveAvatar: async () => ({ ok: true as const, value: null }), onSaveName: ok };
    const html = renderToStaticMarkup(createElement(EspacioHoy, { ...base, initialPreferences: librePrefs, userEmail: "ana.perez@agencia.es", profile }));
    expect(popover).toHaveBeenCalled();
    expect(html).toContain("Ana López");
    expect(html).toContain('src="https://example.test/foto.png"');
    expect(html).not.toContain("Muy pronto");
    expect(html).toMatch(/<button[^>]*aria-label="Cambiar foto"/);
    expect(html).not.toMatch(/aria-label="Editar perfil, muy pronto"/);
  });

  it("en modo minimalista OpcionesMenu concentra cuenta, zona horaria, apariencia, tema, perfil, exportación y cerrar sesión", () => {
    using popover = vi.spyOn(Popover, "Content").mockImplementation(({ children }) => createElement(Fragment, null, children));
    const html = renderToStaticMarkup(createElement(OpcionesMenu, {
      isOpen: true,
      onOpenChange: noop,
      trigger: createElement("button", { type: "button", "aria-label": "Opciones" }, "Opciones"),
      workspaces: [{ id: "p-1", name: "Espacio personal", kind: "personal", role: "owner" }],
      activeWorkspace: { id: "p-1", name: "Espacio personal", kind: "personal", role: "owner" },
      userEmail: "ana.perez@agencia.es",
      userName: "Ana López",
      timezone: "America/Mexico_City",
      layout: "lado",
      shortcuts: [{ key: "Ctrl K", label: "Buscar o ejecutar", run: noop }],
      onSelectWorkspace: noop,
      onCreateAgency: noop,
      onOpenTeam: noop,
      onOpenPalette: noop,
      onOpenApariencia: noop,
      onToggleLienzo: noop,
      onEditProfile: noop,
      onExport: noop,
      onSignOut: noop,
    }));
    expect(popover).toHaveBeenCalled();
    for (const text of [
      "Ana López",
      "ana.perez@agencia.es",
      "Zona horaria: America/Mexico City",
      "Apariencia",
      "Cambiar a oscuro",
      "Lienzo libre",
      "Editar perfil",
      "Exportar mis datos",
      "Cerrar sesión",
    ]) expect(html).toContain(text);
  });
});
