import type { ReactNode } from "react";

export type MetaChipTone = "neutral" | "raised" | "solid" | "warning" | "danger" | "success";

export interface MetaChipProps {
  tone?: MetaChipTone | undefined;
  /** Punto de color de marca opcional antes del texto. */
  dotClassName?: string | undefined;
  icon?: ReactNode | undefined;
  className?: string | undefined;
  children: ReactNode;
}

const TONE_CLASS: Record<MetaChipTone, string> = {
  neutral: "bg-(--surface-subtle) text-(--text-secondary)",
  raised: "bg-(--surface-raised) text-(--text-secondary)",
  solid: "bg-(--action-primary) text-(--on-action-primary)",
  warning: "bg-(--status-warning-bg) text-(--status-warning-text)",
  danger: "bg-(--status-danger-bg) text-(--status-danger-text)",
  success: "bg-(--status-success-bg) text-(--status-success-text)",
};

/**
 * Etiqueta atómica de metadatos en píldora (canal, fecha, estado, marca o contador):
 * ligera, legible y con dígitos tabulares.
 */
export function MetaChip({ tone = "neutral", dotClassName, icon, className, children }: MetaChipProps) {
  return (
    <span
      className={`inline-flex max-w-full items-center gap-1.5 rounded-(--radius-pill) px-2.5 py-0.5 text-xs font-medium tabular-nums ${TONE_CLASS[tone]} ${className ?? ""}`.trim()}
    >
      {dotClassName && (
        <span aria-hidden="true" className={`size-2 shrink-0 rounded-full border border-(--glass-line-strong) ${dotClassName}`} />
      )}
      {icon}
      <span className="truncate">{children}</span>
    </span>
  );
}
