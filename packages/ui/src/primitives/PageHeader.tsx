import type { ReactNode } from "react";

export interface PageHeaderProps {
  /** Identificador del título para enlazar con `aria-labelledby` en la sección. */
  titleId?: string | undefined;
  title: ReactNode;
  /** Nivel semántico del encabezado (`h1` o `h2`). */
  as?: "h1" | "h2" | undefined;
  /** Anuncio discreto de cambios dinámicos (p. ej. mes en el calendario). */
  titleLive?: "polite" | undefined;
  /** Subtítulo opcional y discreto (una sola línea de contexto). */
  subtitle?: ReactNode | undefined;
  /** Indicador silencioso de actualización (`Actualizando…`). */
  status?: ReactNode | undefined;
  /** Acciones alineadas a la derecha (píldoras, conmutadores, botón +). */
  actions?: ReactNode | undefined;
  className?: string | undefined;
}

/**
 * Cabecera atómica minimalista (sin caja envolvente): vive directamente sobre `--surface-canvas`,
 * con título limpio a la izquierda y controles monocromáticos a la derecha.
 */
export function PageHeader({
  titleId,
  title,
  as = "h2",
  titleLive,
  subtitle,
  status,
  actions,
  className,
}: PageHeaderProps) {
  const HeadingTag = as;
  return (
    <header className={`flex flex-wrap items-center gap-3 ${className ?? ""}`}>
      <div className="flex min-w-0 grow flex-col gap-0.5">
        <div className="flex min-w-0 flex-wrap items-baseline gap-2.5">
          <HeadingTag
            id={titleId}
            aria-live={titleLive}
            className="m-0 truncate text-xl font-medium tracking-(--tracking-tight) text-(--text-primary)"
          >
            {title}
          </HeadingTag>
          {status}
        </div>
        {subtitle && (
          <p className="m-0 text-xs text-(--text-muted)">
            {subtitle}
          </p>
        )}
      </div>
      {actions && (
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {actions}
        </div>
      )}
    </header>
  );
}
