"use client";

import { Popover } from "@heroui/react";
import { useState, type ReactNode } from "react";
import { useHublyTheme } from "../landing/ThemeToggle";
import type { Shortcut } from "./dockConfig";
import { Icon } from "./icons";
import type { LayoutId } from "./preferencias";
import { PRESENCE, ROLE_LABEL, type EspacioPresence, type EspacioWorkspace } from "./types";

export interface OpcionesMenuProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: ReactNode;
  placement?: "top start" | "top end" | "right bottom";
  workspaces: readonly EspacioWorkspace[];
  activeWorkspace: EspacioWorkspace;
  userEmail?: string | null | undefined;
  userName?: string | null | undefined;
  timezone?: string | null | undefined;
  presence?: EspacioPresence | undefined;
  onChangePresence?: ((status: EspacioPresence) => void) | undefined;
  layout: LayoutId;
  shortcuts: readonly Shortcut[];
  onSelectWorkspace: (id: string) => void;
  onCreateAgency: () => void;
  onOpenTeam: () => void;
  onOpenPalette: () => void;
  onOpenApariencia: () => void;
  onToggleLienzo: () => void;
  onEditProfile?: (() => void) | undefined;
  onExport: (format: "json" | "md") => void;
  onSignOut: () => void;
}

/**
 * Menú Opciones en vidrio escarchado invertido (estilo Planealo):
 * concentra espacios, búsqueda, apariencia, tema rápido, lienzo opcional, atajos, perfil, exportación y sesión.
 */
export function OpcionesMenu({
  isOpen,
  onOpenChange,
  trigger,
  placement = "top start",
  workspaces,
  activeWorkspace,
  userEmail,
  userName,
  timezone,
  presence = "online",
  onChangePresence,
  layout,
  shortcuts,
  onSelectWorkspace,
  onCreateAgency,
  onOpenTeam,
  onOpenPalette,
  onOpenApariencia,
  onToggleLienzo,
  onEditProfile,
  onExport,
  onSignOut,
}: OpcionesMenuProps) {
  const [theme, setTheme] = useHublyTheme();
  const [verEspacios, setVerEspacios] = useState(false);
  const [verEstado, setVerEstado] = useState(false);
  const [verAtajos, setVerAtajos] = useState(false);
  const [verExportar, setVerExportar] = useState(false);

  const cerrar = () => {
    setVerEspacios(false);
    setVerEstado(false);
    setVerAtajos(false);
    setVerExportar(false);
    onOpenChange(false);
  };

  const activeLabel = activeWorkspace.kind === "agency" ? activeWorkspace.name : "Espacio personal";
  const isDark = theme === "dark";

  return (
    <Popover isOpen={isOpen} onOpenChange={(open) => { if (!open) cerrar(); else onOpenChange(true); }}>
      {trigger}
      <Popover.Content
        placement={placement}
        className="hubly-pop-surface hubly-glass-inverted hubly-popover-scroll w-72 max-w-full rounded-(--radius-modal) p-4"
      >
        <Popover.Dialog aria-label="Opciones" className="hubly-sin-anillo flex flex-col gap-1.5 outline-none">
          <header className="flex flex-col gap-0.5 px-3 pt-1 pb-2.5">
            <Popover.Heading className="m-0 text-2xl font-medium tracking-(--tracking-tight) text-(--glass-inverted-text)">
              Opciones
            </Popover.Heading>
            {(userName || userEmail) && (
              <p className="m-0 truncate text-xs opacity-75">
                {userName ? `${userName}${userEmail ? ` · ${userEmail}` : ""}` : userEmail}
              </p>
            )}
            {timezone && (
              <p className="m-0 truncate text-xs opacity-60">
                Zona horaria: {timezone.replaceAll("_", " ")}
              </p>
            )}
          </header>

          <div className="hubly-morph-stagger flex flex-col gap-0.5">
            <button
              type="button"
              aria-expanded={verEspacios}
              onClick={() => setVerEspacios((prev) => !prev)}
              className="hubly-options-item"
            >
              <Icon name={activeWorkspace.kind === "agency" ? "equipo" : "usuario"} className="size-4 shrink-0" />
              <span className="min-w-0 grow truncate">{activeLabel}</span>
              <Icon name="chevron" className={`size-3.5 shrink-0 opacity-75 transition-transform duration-(--motion-fast) ease-(--motion-ease) motion-reduce:transition-none ${verEspacios ? "rotate-90" : ""}`} />
            </button>

            {verEspacios && (
              <div className="my-1 flex flex-col gap-0.5 rounded-(--radius-card) border border-(--glass-inverted-border) p-1.5">
                {workspaces.map((ws) => {
                  const nombre = ws.kind === "personal" ? "Espacio personal" : ws.name;
                  const activo = ws.id === activeWorkspace.id;
                  return (
                    <button
                      key={ws.id}
                      type="button"
                      onClick={() => { cerrar(); onSelectWorkspace(ws.id); }}
                      className="hubly-options-item text-xs"
                    >
                      <Icon name={ws.kind === "agency" ? "equipo" : "usuario"} className="size-3.5 shrink-0" />
                      <span className="min-w-0 grow truncate">{nombre}</span>
                      {ws.kind === "agency" && <span className="shrink-0 opacity-70">{ROLE_LABEL[ws.role]}</span>}
                      {activo && <Icon name="check" className="size-3.5 shrink-0" />}
                    </button>
                  );
                })}
                {activeWorkspace.kind === "agency" && (
                  <button
                    type="button"
                    onClick={() => { cerrar(); onOpenTeam(); }}
                    className="hubly-options-item text-xs"
                  >
                    <Icon name="equipo" className="size-3.5 shrink-0" />
                    <span className="min-w-0 grow truncate">Equipo e invitaciones</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => { cerrar(); onCreateAgency(); }}
                  className="hubly-options-item text-xs"
                >
                  <Icon name="mas" className="size-3.5 shrink-0" />
                  <span className="min-w-0 grow truncate">Crear agencia</span>
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={() => { cerrar(); onOpenPalette(); }}
              className="hubly-options-item"
            >
              <Icon name="buscar" className="size-4 shrink-0" />
              <span className="min-w-0 grow truncate">Buscar</span>
              <span className="shrink-0 rounded-(--radius-pill) border border-(--glass-inverted-border) px-2 py-0.5 font-mono text-xs opacity-80">
                Ctrl K
              </span>
            </button>

            <button
              type="button"
              onClick={() => { cerrar(); onOpenApariencia(); }}
              className="hubly-options-item"
            >
              <Icon name="imagen" className="size-4 shrink-0" />
              <span className="min-w-0 grow truncate">Apariencia</span>
            </button>

            <button
              type="button"
              onClick={() => setTheme(isDark ? "light" : "dark")}
              className="hubly-options-item"
            >
              <Icon name={isDark ? "sol" : "luna"} className="size-4 shrink-0" />
              <span className="min-w-0 grow truncate">{isDark ? "Cambiar a claro" : "Cambiar a oscuro"}</span>
              <span className="shrink-0 rounded-(--radius-pill) border border-(--glass-inverted-border) px-2 py-0.5 text-xs opacity-80">
                {isDark ? "Oscuro" : "Claro"}
              </span>
            </button>

            <button
              type="button"
              onClick={() => { cerrar(); onToggleLienzo(); }}
              className="hubly-options-item"
            >
              <Icon name={layout === "libre" ? "lado" : "libre"} className="size-4 shrink-0" />
              <span className="min-w-0 grow truncate">
                {layout === "libre" ? "Vista minimalista" : "Lienzo libre"}
              </span>
            </button>

            <button
              type="button"
              aria-expanded={verAtajos}
              onClick={() => setVerAtajos((prev) => !prev)}
              className="hubly-options-item"
            >
              <Icon name="teclado" className="size-4 shrink-0" />
              <span className="min-w-0 grow truncate">Atajos de teclado</span>
            </button>

            {verAtajos && (
              <ul aria-label="Atajos de teclado" className="m-0 my-1 flex list-none flex-col gap-1.5 rounded-(--radius-card) border border-(--glass-inverted-border) px-3 py-2.5 text-xs">
                {shortcuts.map((shortcut) => (
                  <li key={shortcut.key} className="flex items-center justify-between gap-2">
                    <span className="opacity-80">{shortcut.label}</span>
                    <kbd className="rounded-(--radius-control) border border-(--glass-inverted-border) px-1.5 py-0.5 font-mono text-xs">{shortcut.key}</kbd>
                  </li>
                ))}
              </ul>
            )}

            {onChangePresence && (
              <>
                <button
                  type="button"
                  aria-expanded={verEstado}
                  onClick={() => setVerEstado((prev) => !prev)}
                  className="hubly-options-item"
                >
                  <Icon name="usuario" className="size-4 shrink-0" />
                  <span className="min-w-0 grow truncate">Estado</span>
                  <span className="shrink-0 rounded-(--radius-pill) border border-(--glass-inverted-border) px-2 py-0.5 text-xs opacity-80">
                    {PRESENCE[presence].label}
                  </span>
                </button>
                {verEstado && (
                  <div className="my-1 flex flex-col gap-0.5 rounded-(--radius-card) border border-(--glass-inverted-border) p-1.5">
                    {(Object.keys(PRESENCE) as EspacioPresence[]).map((id) => (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={presence === id}
                        onClick={() => { onChangePresence(id); setVerEstado(false); }}
                        className="hubly-options-item text-xs"
                      >
                        <span className="min-w-0 grow truncate">{PRESENCE[id].label}</span>
                        {presence === id && <Icon name="check" className="size-3.5 shrink-0" />}
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}

            {onEditProfile && (
              <button
                type="button"
                onClick={() => { cerrar(); onEditProfile(); }}
                className="hubly-options-item"
              >
                <Icon name="lapiz" className="size-4 shrink-0" />
                <span className="min-w-0 grow truncate">Editar perfil</span>
              </button>
            )}

            <button
              type="button"
              aria-expanded={verExportar}
              onClick={() => setVerExportar((prev) => !prev)}
              className="hubly-options-item"
            >
              <Icon name="descargar" className="size-4 shrink-0" />
              <span className="min-w-0 grow truncate">Exportar mis datos</span>
            </button>

            {verExportar && (
              <div className="my-1 flex gap-1.5 px-2">
                <button
                  type="button"
                  onClick={() => { cerrar(); onExport("json"); }}
                  className="hubly-options-item justify-center border border-(--glass-inverted-border) text-xs"
                >
                  JSON
                </button>
                <button
                  type="button"
                  onClick={() => { cerrar(); onExport("md"); }}
                  className="hubly-options-item justify-center border border-(--glass-inverted-border) text-xs"
                >
                  Markdown
                </button>
              </div>
            )}

            <hr className="my-1.5 border-0 border-t border-(--glass-inverted-border)" />

            <button
              type="button"
              onClick={() => { cerrar(); onSignOut(); }}
              className="hubly-options-item"
            >
              <Icon name="salir" className="size-4 shrink-0" />
              <span className="min-w-0 grow truncate">Cerrar sesión</span>
            </button>
          </div>
        </Popover.Dialog>
      </Popover.Content>
    </Popover>
  );
}
