"use client";

import type { ReactNode } from "react";

export type AtomicControlTone = "primary" | "subtle" | "ghost";

export interface PillButtonProps {
  tone?: AtomicControlTone | undefined;
  size?: "sm" | "md" | undefined;
  type?: "button" | "submit" | "reset" | undefined;
  disabled?: boolean | undefined;
  ariaLabel?: string | undefined;
  ariaPressed?: boolean | undefined;
  ariaExpanded?: boolean | undefined;
  onClick?: (() => void) | undefined;
  className?: string | undefined;
  children: ReactNode;
}

/**
 * Botón píldora monocromático estilo Stepbro (`style-7`), con respuesta táctil de aplastamiento suave
 * y zona táctil accesible (>= 44 px en `md`, o con `.hubly-zona-tactil` en `sm`).
 */
export function PillButton({
  tone = "subtle",
  size = "md",
  type = "button",
  disabled = false,
  ariaLabel,
  ariaPressed,
  ariaExpanded,
  onClick,
  className,
  children,
}: PillButtonProps) {
  const sizeClass = size === "sm"
    ? "hubly-zona-tactil relative min-h-9 px-3.5 text-xs"
    : "min-h-11 px-4 text-sm";

  return (
    <button
      type={type}
      disabled={disabled}
      data-tone={tone}
      aria-label={ariaLabel}
      aria-pressed={ariaPressed}
      aria-expanded={ariaExpanded}
      onClick={onClick}
      className={`hubly-pill-control focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--focus-ring-color) disabled:cursor-not-allowed disabled:opacity-50 ${sizeClass} ${className ?? ""}`.trim()}
    >
      {children}
    </button>
  );
}

export interface IconSquircleProps {
  tone?: AtomicControlTone | undefined;
  size?: "sm" | "md" | undefined;
  type?: "button" | "submit" | "reset" | undefined;
  disabled?: boolean | undefined;
  label: string;
  ariaPressed?: boolean | undefined;
  ariaExpanded?: boolean | undefined;
  onClick?: (() => void) | undefined;
  className?: string | undefined;
  children: ReactNode;
}

/**
 * Botón icono squircle monocromático (`rounded-(--radius-control)`), usado para el `+` principal
 * y utilidades silenciosas en cabeceras minimalistas.
 */
export function IconSquircle({
  tone = "subtle",
  size = "md",
  type = "button",
  disabled = false,
  label,
  ariaPressed,
  ariaExpanded,
  onClick,
  className,
  children,
}: IconSquircleProps) {
  const sizeClass = size === "sm"
    ? "hubly-zona-tactil size-9 min-w-9"
    : "size-11 min-w-11";

  return (
    <button
      type={type}
      disabled={disabled}
      data-tone={tone}
      aria-label={label}
      aria-pressed={ariaPressed}
      aria-expanded={ariaExpanded}
      onClick={onClick}
      className={`hubly-squircle-btn focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--focus-ring-color) disabled:cursor-not-allowed disabled:opacity-50 ${sizeClass} ${className ?? ""}`.trim()}
    >
      {children}
    </button>
  );
}
