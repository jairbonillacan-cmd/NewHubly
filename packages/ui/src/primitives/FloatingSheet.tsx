"use client";

import type { ReactNode } from "react";
import { Icon } from "../espacio/icons";
import { IconSquircle, PillButton } from "./PillButton";

export interface FloatingSheetProps {
  /** Identificador del título para `aria-labelledby`. */
  titleId?: string | undefined;
  title: ReactNode;
  subtitle?: ReactNode | undefined;
  /** Etiqueta accesible del botón de regreso/cierre superior izquierdo. */
  closeLabel: string;
  /** Texto visible opcional junto al icono de cierre (p. ej. «Todas las marcas»). */
  closeText?: string | undefined;
  closeIcon?: "cerrar" | "chevron" | undefined;
  onClose: () => void;
  /** Acciones secundarias alineadas arriba a la derecha. */
  actions?: ReactNode | undefined;
  /** Contenido opcional a la izquierda del título (p. ej. monograma de marca). */
  leading?: ReactNode | undefined;
  dataAttr?: Record<string, string> | undefined;
  className?: string | undefined;
  children: ReactNode;
}

/**
 * Hoja elevada squircle estilo Stepbro (`project-lobby` / `task-details`):
 * entra con revelado suave + muelle (`.hubly-sheet-enter`), botón circular arriba a la izquierda
 * y superficie limpia sin cajas redundantes.
 */
export function FloatingSheet({
  titleId,
  title,
  subtitle,
  closeLabel,
  closeText,
  closeIcon = "cerrar",
  onClose,
  actions,
  leading,
  dataAttr,
  className,
  children,
}: FloatingSheetProps) {
  return (
    <div
      {...dataAttr}
      className={`hubly-sheet-enter flex grow flex-col gap-5 rounded-(--radius-modal) border border-(--border-pane) bg-(--surface-raised) p-5 shadow-(--shadow-floating) lg:p-6 ${className ?? ""}`.trim()}
    >
      <header className="flex flex-wrap items-center gap-3">
        {closeText ? (
          <PillButton tone="subtle" size="sm" ariaLabel={closeLabel} onClick={onClose}>
            <Icon name={closeIcon} className={`size-4 ${closeIcon === "chevron" ? "rotate-180" : ""}`} />
            <span>{closeText}</span>
          </PillButton>
        ) : (
          <IconSquircle
            tone="subtle"
            size="sm"
            label={closeLabel}
            onClick={onClose}
            className="rounded-(--radius-pill)"
          >
            <Icon name={closeIcon} className={`size-4 ${closeIcon === "chevron" ? "rotate-180" : ""}`} />
          </IconSquircle>
        )}

        <div className="flex min-w-0 grow items-center gap-3">
          {leading}
          <div className="flex min-w-0 grow flex-col">
            <h2 id={titleId} className="m-0 truncate text-xl font-medium tracking-(--tracking-tight) text-(--text-primary)">
              {title}
            </h2>
            {subtitle && (
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-(--text-muted)">
                {subtitle}
              </div>
            )}
          </div>
        </div>

        {actions && (
          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            {actions}
          </div>
        )}
      </header>

      {children}
    </div>
  );
}
