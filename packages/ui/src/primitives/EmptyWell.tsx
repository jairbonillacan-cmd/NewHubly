import type { ReactNode } from "react";

export interface EmptyWellProps {
  /** Ilustración (Hubi) o icono silencioso centrado. */
  visual?: ReactNode | undefined;
  title: ReactNode;
  description?: ReactNode | undefined;
  action?: ReactNode | undefined;
  /** Compacto para columnas Kanban o estados vacíos secundarios. */
  compact?: boolean | undefined;
  role?: "status" | undefined;
  className?: string | undefined;
}

/**
 * Pozo mate sereno para estados vacíos (sin bordes discontinuos ni ruido visual):
 * comunica con calma y ofrece una acción clara cuando corresponde.
 */
export function EmptyWell({ visual, title, description, action, compact = false, role, className }: EmptyWellProps) {
  return (
    <div
      role={role}
      className={`hubly-surface-matte hubly-flow-in flex flex-col items-center justify-center text-center ${
        compact ? "gap-1.5 px-4 py-6" : "grow gap-3 px-6 py-12"
      } ${className ?? ""}`.trim()}
    >
      {visual}
      <p className={`m-0 font-medium ${compact ? "text-xs text-(--text-muted)" : "text-base text-(--text-primary)"}`}>
        {title}
      </p>
      {description && (
        <p className="m-0 max-w-sm text-sm leading-relaxed text-(--text-secondary)">
          {description}
        </p>
      )}
      {action && <div className="mt-1 flex flex-wrap items-center justify-center gap-2">{action}</div>}
    </div>
  );
}
