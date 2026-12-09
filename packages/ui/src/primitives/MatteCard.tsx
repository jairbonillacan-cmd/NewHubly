import type { ComponentPropsWithoutRef, ReactNode } from "react";

export type MatteCardVariant = "tile" | "raised" | "tray";

export interface MatteCardProps {
  as?: "div" | "article" | "section" | "li" | undefined;
  variant?: MatteCardVariant | undefined;
  /** Habilita elevación y transición suave al interactuar (solo en puntero fino). */
  interactive?: boolean | undefined;
  /** Entrada escalonada con revelado suave (`0..5`, <= 300 ms en total). */
  staggerIndex?: number | undefined;
  className?: string | undefined;
  children: ReactNode;
}

type ExtraAttrs = Omit<ComponentPropsWithoutRef<"div">, "className" | "children">;

const VARIANT_CLASS: Record<MatteCardVariant, { base: string; interactive: string }> = {
  tile: {
    base: "hubly-surface-matte",
    interactive: "hubly-tile-interactive",
  },
  raised: {
    base: "hubly-card-squircle border border-(--border-pane)",
    interactive: "hubly-card-raised",
  },
  tray: {
    base: "hubly-surface-matte",
    interactive: "hubly-surface-matte",
  },
};

/**
 * Superficie atómica con geometría squircle generosa:
 * - `tile`: loseta mate sin borde sobre el lienzo (proyectos/marcas).
 * - `tray`: bandeja mate para agrupar tarjetas (columnas Kanban).
 * - `raised`: tarjeta elevada limpia dentro de una bandeja o sobre el lienzo.
 */
export function MatteCard({
  as = "div",
  variant = "raised",
  interactive = false,
  staggerIndex,
  className,
  children,
  ...rest
}: MatteCardProps & ExtraAttrs) {
  const Tag = as;
  const surfaceClass = interactive ? VARIANT_CLASS[variant].interactive : VARIANT_CLASS[variant].base;
  const clampedStagger = staggerIndex !== undefined ? Math.min(Math.max(staggerIndex, 0), 5) : undefined;
  const enterClass = clampedStagger !== undefined ? "hubly-card-enter" : "";

  return (
    <Tag
      {...(clampedStagger !== undefined && clampedStagger > 0 ? { "data-stagger": String(clampedStagger) } : {})}
      className={`${surfaceClass} ${enterClass} ${className ?? ""}`.trim()}
      {...(rest as Record<string, unknown>)}
    >
      {children}
    </Tag>
  );
}
