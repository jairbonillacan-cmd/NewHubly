"use client";

import { useRef, type KeyboardEvent, type ReactNode } from "react";

export interface SegmentedPillOption<T extends string = string> {
  readonly id: T;
  readonly label: string;
  readonly count?: number;
  readonly icon?: ReactNode;
  readonly disabled?: boolean;
}

export interface SegmentedPillTabsProps<T extends string = string> {
  options: readonly SegmentedPillOption<T>[];
  value: T;
  onChange: (next: T) => void;
  label: string;
  /** «radiogroup» para selectores de vista o filtro; «tablist» cuando controla paneles con aria-controls. */
  mode?: "radiogroup" | "tablist";
  /** Prefijo para generar id y aria-controls cuando mode="tablist". */
  idPrefix?: string;
  size?: "sm" | "md";
  /** Usa contraste invertido dentro de superficies .hubly-glass-inverted. */
  inverted?: boolean;
  className?: string;
}

/**
 * Selector segmentado en píldora (Diseño v2): pista mate suave (--surface-subtle) y opción activa elevada
 * (--surface-raised) con respuesta táctil (.hubly-pressable) y navegación completa por teclado (WCAG 2.2 AA).
 */
export function SegmentedPillTabs<T extends string = string>({
  options,
  value,
  onChange,
  label,
  mode = "radiogroup",
  idPrefix,
  size = "md",
  inverted = false,
  className = "",
}: SegmentedPillTabsProps<T>) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const isTablist = mode === "tablist";

  const enabledIndices = options
    .map((opt, idx) => (opt.disabled ? -1 : idx))
    .filter((idx) => idx >= 0);

  const selectByIndex = (index: number) => {
    const option = options[index];
    if (!option || option.disabled) return;
    onChange(option.id);
    refs.current[index]?.focus();
  };

  const handleKeyDown = (index: number, event: KeyboardEvent<HTMLButtonElement>) => {
    if (enabledIndices.length === 0) return;
    const pos = enabledIndices.indexOf(index);
    if (pos < 0) return;

    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      event.preventDefault();
      selectByIndex(enabledIndices[(pos + 1) % enabledIndices.length]!);
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      selectByIndex(enabledIndices[(pos - 1 + enabledIndices.length) % enabledIndices.length]!);
    } else if (event.key === "Home") {
      event.preventDefault();
      selectByIndex(enabledIndices[0]!);
    } else if (event.key === "End") {
      event.preventDefault();
      selectByIndex(enabledIndices[enabledIndices.length - 1]!);
    }
  };

  const trackTone = inverted
    ? "bg-(--glass-inverted-border) p-(--space-1)"
    : "bg-(--surface-subtle) p-(--space-1)";
  const sizeClass = size === "sm"
    ? "min-h-9 px-(--space-3) py-(--space-1) text-(length:--text-xs)"
    : "min-h-10 px-(--space-4) py-(--space-2) text-(length:--text-sm)";

  const firstEnabledId = enabledIndices.length > 0 ? options[enabledIndices[0]!]?.id : undefined;

  return (
    <div
      role={isTablist ? "tablist" : "radiogroup"}
      aria-label={label}
      className={`inline-flex max-w-full flex-wrap items-center gap-(--space-1) rounded-(--radius-pill) ${trackTone} ${className}`.trim()}
    >
      {options.map((option, index) => {
        const selected = option.id === value;
        const tabIndex = selected || (!options.some((item) => item.id === value && !item.disabled) && option.id === firstEnabledId) ? 0 : -1;
        const activeTone = inverted
          ? "bg-(--surface-raised) text-(--text-primary) shadow-(--shadow-soft)"
          : "bg-(--surface-raised) text-(--text-primary) shadow-(--shadow-soft)";
        const idleTone = inverted
          ? "text-(--glass-inverted-text) hover:bg-(--glass-inverted-border)"
          : "text-(--text-muted) hover:text-(--text-primary)";

        return (
          <button
            key={option.id}
            ref={(node) => { refs.current[index] = node; }}
            type="button"
            id={isTablist && idPrefix ? `${idPrefix}-tab-${option.id}` : undefined}
            role={isTablist ? "tab" : "radio"}
            aria-selected={isTablist ? selected : undefined}
            aria-checked={!isTablist ? selected : undefined}
            aria-controls={isTablist && idPrefix ? `${idPrefix}-panel-${option.id}` : undefined}
            disabled={option.disabled}
            tabIndex={option.disabled ? -1 : tabIndex}
            data-active={selected ? "true" : undefined}
            onClick={() => { if (!option.disabled) onChange(option.id); }}
            onKeyDown={(event) => handleKeyDown(index, event)}
            className={`hubly-pressable inline-flex cursor-pointer items-center justify-center gap-(--space-2) rounded-(--radius-pill) font-medium disabled:cursor-not-allowed disabled:opacity-50 ${sizeClass} ${selected ? activeTone : idleTone}`}
          >
            {option.icon ? <span aria-hidden="true" className="inline-flex shrink-0 items-center">{option.icon}</span> : null}
            <span className="truncate">{option.label}</span>
            {typeof option.count === "number" ? (
              <span
                className={`inline-flex min-w-5 items-center justify-center rounded-(--radius-pill) px-(--space-1) text-(length:--text-xs) tabular-nums ${
                  selected ? "bg-(--surface-subtle) text-(--text-primary)" : "bg-(--surface-interactive) text-(--text-secondary)"
                }`}
              >
                {option.count}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
