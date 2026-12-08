"use client";

import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { HUBLY_ACCENTS, type HublyAccent } from "../landing/ThemeToggle";

export interface PaletteOrbOption {
  readonly id: HublyAccent;
  readonly nombre: string;
}

export interface PaletteOrbPickerProps {
  value: HublyAccent;
  onChange: (next: HublyAccent) => void;
  options?: readonly PaletteOrbOption[];
  /** Incluye el acento libre personalizado como última muestra. */
  includeCustom?: boolean;
  label?: string;
  size?: "sm" | "md";
  /** Elemento opcional que fluye en la misma fila visual (p. ej. selector de color personalizado), fuera del radiogroup. */
  trailing?: ReactNode;
  className?: string;
}

const DEFAULT_ORBS: readonly PaletteOrbOption[] = HUBLY_ACCENTS.filter((item) => item.id !== "personalizado");

/**
 * Selector táctil de paletas de acento (Diseño v2): orbes que se transforman de círculo a squircle al seleccionarse
 * mediante CSS puro (.hubly-orb) y navegación completa con teclado (radiogroup WCAG 2.2 AA).
 */
export function PaletteOrbPicker({
  value,
  onChange,
  options,
  includeCustom = false,
  label = "Paleta de acento",
  size = "md",
  trailing,
  className = "",
}: PaletteOrbPickerProps) {
  const items = options ?? (includeCustom ? HUBLY_ACCENTS : DEFAULT_ORBS);
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const activeIndex = Math.max(0, items.findIndex((item) => item.id === value));

  const moveFocus = (nextIndex: number) => {
    const safe = ((nextIndex % items.length) + items.length) % items.length;
    const target = items[safe];
    if (!target) return;
    onChange(target.id);
    refs.current[safe]?.focus();
  };

  const handleKeyDown = (index: number, event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      event.preventDefault();
      moveFocus(index + 1);
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      moveFocus(index - 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      moveFocus(0);
    } else if (event.key === "End") {
      event.preventDefault();
      moveFocus(items.length - 1);
    }
  };

  const orbBox = size === "sm" ? "h-8 w-8" : "h-9 w-9";

  return (
    <div className={`flex flex-wrap items-center gap-(--space-1) ${className}`.trim()}>
      <div role="radiogroup" aria-label={label} className="contents">
        {items.map((option, index) => {
          const selected = option.id === value;
          const tabIndex = selected || (items.every((item) => item.id !== value) && index === 0) ? 0 : -1;
          return (
            <button
              key={option.id}
              ref={(node) => { refs.current[index] = node; }}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={option.nombre}
              title={option.nombre}
              tabIndex={tabIndex}
              data-acento={option.id}
              data-selected={selected ? "true" : undefined}
              onClick={() => onChange(option.id)}
              onKeyDown={(event) => handleKeyDown(index, event)}
              className="group relative inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-(--radius-pill) focus-visible:outline-none"
            >
              <span
                aria-hidden="true"
                data-acento={option.id}
                data-selected={selected ? "true" : undefined}
                className={`hubly-orb ${orbBox} inline-flex items-center justify-center group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-(--focus-ring-color)`}
              >
                {selected ? (
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="text-(--accent-on-claro) drop-shadow-xs"
                  >
                    <path d="M5 13l4 4L19 7" />
                  </svg>
                ) : null}
              </span>
            </button>
          );
        })}
        <span className="sr-only" aria-live="polite">
          {items[activeIndex]?.nombre ?? ""}
        </span>
      </div>
      {trailing}
    </div>
  );
}
