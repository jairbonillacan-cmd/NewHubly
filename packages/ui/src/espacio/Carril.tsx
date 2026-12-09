"use client";

import { Button, Tooltip } from "@heroui/react";
import { useState, type ReactNode } from "react";
import { Hubi, type HubiPose } from "../components/brand/Hubi";
import { HubiFace } from "../components/brand/HublyLogo";
import { useHublyNavStyle, type HublyNavStyle } from "../landing/ThemeToggle";
import { HerramientaIcono, herramientasDisponibles, type Herramienta, type HerramientaId } from "./herramientas";
import { Icon } from "./icons";

export interface CarrilProps {
  /** Conservado por compatibilidad con el modo Lienzo libre y pruebas heredadas. */
  expandido?: boolean;
  onToggleExpandido?: (() => void) | undefined;
  activa: HerramientaId | undefined;
  chat?: { href: string; active: boolean; unreadMentions?: number | undefined } | undefined;
  onSelect: (id: HerramientaId) => void;
  /** Pendientes de Hoy sin hacer (vencidos y de hoy): la ficha de Hoy. */
  hoyPendientes: number;
  /** Se está cambiando de espacio: no se muestran las cuentas del anterior (#215). */
  cargando?: boolean;
  /** Herramientas en piloto habilitadas en el espacio activo (ADR 0011). */
  habilitadas?: ReadonlySet<HerramientaId> | undefined;
  /** Orbe superior de marca/espacio (estilo Planealo). Sin él, enlaza al Hub. */
  brandSlot?: ReactNode | undefined;
  /** Acceso rápido a Buscar (Ctrl+K) en el pie del riel. */
  onOpenSearch?: (() => void) | undefined;
  /** Menú Opciones completo en el pie del riel (vidrio escarchado invertido). */
  optionsSlot?: ReactNode | undefined;
  /** Respaldo directo a Apariencia si no se pasa `optionsSlot`. */
  onOpenApariencia?: (() => void) | undefined;
}

function OrbNavItem({ herramienta, activa, navStyle, ficha, onSelect }: {
  herramienta: Herramienta;
  activa: boolean;
  navStyle: HublyNavStyle;
  ficha: string | null;
  onSelect: () => void;
}) {
  const etiqueta = herramienta.disponible ? herramienta.nombre : `${herramienta.nombre}, próximamente`;
  const iconSize = navStyle === "compacta" ? "size-4.5" : "size-5";

  if (navStyle === "clasica") {
    return (
      <button
        type="button"
        aria-label={etiqueta}
        aria-current={activa ? "page" : undefined}
        onClick={onSelect}
        className="hubly-editorial-link motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-(--focus-ring-color)"
      >
        <span className="truncate">{herramienta.nombre}</span>
        {herramienta.disponible && ficha && (
          <span className="rounded-(--radius-pill) bg-(--surface-subtle) px-2 py-0.5 text-xs font-medium text-(--text-secondary) tabular-nums">
            {ficha}
          </span>
        )}
      </button>
    );
  }

  const boton = (
    <Button
      variant="ghost"
      aria-label={etiqueta}
      {...(activa ? { "aria-current": "page" as const } : {})}
      onPress={onSelect}
      className="hubly-orb-btn hubly-carril-item motion-reduce:transition-none"
    >
      <span className="relative inline-flex items-center justify-center">
        <HerramientaIcono id={herramienta.id} activo={activa} className={iconSize} />
        {herramienta.disponible && ficha && (
          <span
            aria-hidden="true"
            className="absolute -top-2 -right-2.5 flex h-4 min-w-4 items-center justify-center rounded-(--radius-pill) bg-(--action-primary) px-1 text-xs leading-none font-semibold text-(--on-action-primary) tabular-nums"
          >
            {ficha}
          </span>
        )}
      </span>
    </Button>
  );

  return (
    <Tooltip delay={300}>
      {boton}
      <Tooltip.Content placement="right">{etiqueta}</Tooltip.Content>
    </Tooltip>
  );
}

/**
 * Riel lateral minimalista estilo Planealo:
 * - «riel» (defecto) y «compacta»: orbes circulares flotantes directamente sobre el lienzo (sin caja envolvente),
 *   que mutan a squircle (12 px) en el elemento activo.
 * - «clasica»: lista tipográfica editorial limpia sin caja.
 * - Pie del riel con orbe de búsqueda (Ctrl+K) y botón de Opciones (vidrio escarchado invertido).
 */
export function Carril({
  activa,
  onSelect,
  hoyPendientes,
  chat,
  cargando = false,
  habilitadas,
  brandSlot,
  onOpenSearch,
  optionsSlot,
  onOpenApariencia,
}: CarrilProps) {
  const [navStyle] = useHublyNavStyle();
  const [verProximas, setVerProximas] = useState(false);
  const esEditorial = navStyle === "clasica";

  const [hoy, ...herramientas] = herramientasDisponibles(habilitadas);
  const disponibles = herramientas.filter((tool) => tool.disponible);
  const proximas = herramientas.filter((tool) => !tool.disponible);
  const ocultarProximasPorDefecto = disponibles.length > 0;
  const hayProximaActiva = proximas.some((tool) => tool.id === activa);
  const mostrarProximas = !ocultarProximasPorDefecto || verProximas || hayProximaActiva;
  const principales = ocultarProximasPorDefecto ? disponibles : herramientas;

  const ficha = (herramienta: Herramienta) =>
    herramienta.id === "hoy"
      ? (hoyPendientes > 0 && !cargando ? String(hoyPendientes) : null)
      : herramienta.disponible ? null : "Pronto";

  const railWidth = esEditorial
    ? "w-(--rail-w-editorial) items-start px-5 py-5"
    : navStyle === "compacta"
      ? "w-(--rail-w-compact) items-center py-3.5 pr-1.5 pl-3"
      : "w-(--rail-w-orb) items-center py-4 pr-2 pl-4";

  return (
    <aside
      data-nav-style={navStyle}
      aria-label="Navegación principal"
      className={`hubly-carril flex h-full shrink-0 flex-col bg-transparent ${railWidth}`}
    >
      <div className={`flex w-full flex-col ${esEditorial ? "items-start gap-8" : "items-center gap-2"}`}>
        {esEditorial ? (
          <div className="flex w-full items-center justify-between gap-2">
            {brandSlot ?? (
              <a
                href="/hub"
                aria-label="Ir a tu Hub"
                className="hubly-pressable inline-flex size-9 items-center justify-center rounded-(--radius-control) text-(--text-primary) hover:bg-(--surface-subtle)"
              >
                <HubiFace className="size-6" />
              </a>
            )}
            {onOpenSearch && (
              <button
                type="button"
                aria-label="Buscar o ejecutar (Ctrl K)"
                onClick={onOpenSearch}
                className="hubly-pressable inline-flex size-9 cursor-pointer items-center justify-center rounded-(--radius-control) border-0 bg-transparent text-(--text-muted) hover:bg-(--surface-subtle) hover:text-(--text-primary)"
              >
                <Icon name="buscar" className="size-4" />
              </button>
            )}
          </div>
        ) : (
          <div className="mb-1 flex items-center justify-center">
            {brandSlot ?? (
              <Tooltip delay={300}>
                <a href="/hub" aria-label="Ir a tu Hub" className="hubly-orb-btn motion-reduce:transition-none">
                  <HubiFace className={navStyle === "compacta" ? "size-5" : "size-6"} />
                </a>
                <Tooltip.Content placement="right">Hubly</Tooltip.Content>
              </Tooltip>
            )}
          </div>
        )}

        <nav
          aria-label="Herramientas"
          {...(cargando ? { "data-cambiando": "", inert: true } : {})}
          className={`flex w-full flex-col ${esEditorial ? "items-start gap-1" : "items-center gap-1.5"}`}
        >
          <OrbNavItem
            herramienta={hoy!}
            activa={activa === "hoy"}
            navStyle={navStyle}
            ficha={ficha(hoy!)}
            onSelect={() => onSelect("hoy")}
          />

          <ul aria-label="Herramientas" className={`m-0 flex w-full list-none flex-col p-0 ${esEditorial ? "items-start gap-1" : "items-center gap-1.5"}`}>
            {principales.map((herramienta) => (
              <li key={herramienta.id} className={esEditorial ? "w-full" : "flex justify-center"}>
                <OrbNavItem
                  herramienta={herramienta}
                  activa={activa === herramienta.id}
                  navStyle={navStyle}
                  ficha={ficha(herramienta)}
                  onSelect={() => onSelect(herramienta.id)}
                />
              </li>
            ))}
          </ul>

          {chat && (() => {
            const mentions = chat.unreadMentions ?? 0;
            const mentionText = mentions === 1 ? "1 mención sin leer" : `${mentions} menciones sin leer`;
            const label = mentions > 0 ? `Chat, ${mentionText}` : "Chat";
            if (esEditorial) {
              return (
                <a
                  href={chat.href}
                  aria-current={chat.active ? "page" : undefined}
                  aria-label={label}
                  className="hubly-editorial-link motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-(--focus-ring-color)"
                >
                  <span>Chat</span>
                  {mentions > 0 && (
                    <span data-carril-mentions={mentions} className="rounded-(--radius-pill) bg-(--action-primary) px-2 py-0.5 text-xs font-medium text-(--on-action-primary) tabular-nums">
                      {mentions}
                    </span>
                  )}
                </a>
              );
            }
            return (
              <Tooltip delay={300}>
                <a
                  href={chat.href}
                  aria-current={chat.active ? "page" : undefined}
                  aria-label={label}
                  className="hubly-orb-btn hubly-carril-item motion-reduce:transition-none"
                >
                  <span className="relative inline-flex items-center justify-center">
                    <Icon name="chat" active={chat.active} className={navStyle === "compacta" ? "size-4.5" : "size-5"} />
                    {mentions > 0 && (
                      <span
                        aria-hidden="true"
                        data-carril-mentions={mentions}
                        className="absolute -top-2 -right-2.5 flex h-4 min-w-4 items-center justify-center rounded-(--radius-pill) bg-(--action-primary) px-1 text-xs leading-none font-semibold text-(--on-action-primary) tabular-nums"
                      >
                        {mentions}
                      </span>
                    )}
                  </span>
                </a>
                <Tooltip.Content placement="right">{label}</Tooltip.Content>
              </Tooltip>
            );
          })()}

          {ocultarProximasPorDefecto && proximas.length > 0 && (
            <div className={`mt-1 flex w-full flex-col ${esEditorial ? "items-start gap-1" : "items-center gap-1.5"}`}>
              <Tooltip delay={300}>
                <Button
                  variant="ghost"
                  aria-expanded={mostrarProximas}
                  aria-label={mostrarProximas ? "Ocultar herramientas próximas" : "Ver herramientas próximas"}
                  onPress={() => setVerProximas((open) => !open)}
                  className={esEditorial
                    ? "hubly-pressable min-h-9 justify-start px-0 text-xs font-medium text-(--text-muted) hover:text-(--text-primary)"
                    : "hubly-orb-utility motion-reduce:transition-none"}
                >
                  <Icon name="mas" className="size-4" />
                  {esEditorial && <span>Próximamente</span>}
                </Button>
                <Tooltip.Content placement="right">Próximamente</Tooltip.Content>
              </Tooltip>
              {mostrarProximas && (
                <ul aria-label="Próximamente" className={`m-0 flex w-full list-none flex-col p-0 ${esEditorial ? "items-start gap-1" : "items-center gap-1.5"}`}>
                  {proximas.map((herramienta) => (
                    <li key={herramienta.id} className={esEditorial ? "w-full" : "flex justify-center"}>
                      <OrbNavItem
                        herramienta={herramienta}
                        activa={activa === herramienta.id}
                        navStyle={navStyle}
                        ficha={ficha(herramienta)}
                        onSelect={() => onSelect(herramienta.id)}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </nav>
      </div>

      <div className={`mt-auto flex w-full flex-col pt-4 ${esEditorial ? "items-start gap-2" : "items-center gap-2"}`}>
        {!esEditorial && onOpenSearch && (
          <Tooltip delay={300}>
            <Button
              variant="ghost"
              aria-label="Buscar o ejecutar (Ctrl K)"
              onPress={onOpenSearch}
              className="hubly-orb-utility motion-reduce:transition-none"
            >
              <Icon name="buscar" className="size-4" />
            </Button>
            <Tooltip.Content placement="right">Buscar · Ctrl K</Tooltip.Content>
          </Tooltip>
        )}

        <div data-carril-final="true" className={esEditorial ? "w-full" : "flex justify-center"}>
          {optionsSlot ?? (onOpenApariencia ? (
            <Tooltip delay={300}>
              <Button
                variant="ghost"
                aria-label="Opciones y apariencia"
                onPress={onOpenApariencia}
                className={esEditorial
                  ? "hubly-pressable min-h-10 justify-start gap-2 px-0 text-sm font-medium text-(--text-muted) hover:text-(--text-primary)"
                  : "hubly-orb-btn motion-reduce:transition-none"}
              >
                <Icon name="grip" className="size-5" />
                {esEditorial && <span>Opciones</span>}
              </Button>
              <Tooltip.Content placement="right">Opciones</Tooltip.Content>
            </Tooltip>
          ) : null)}
        </div>
      </div>
    </aside>
  );
}

// Pose de Hubi para cada herramienta que llega (#125); sin pose, se muestra su icono.
const POSE_PROXIMAMENTE: Partial<Record<HerramientaId, Exclude<HubiPose, "sentado" | "laptop">>> = {
  contenido: "contenido", clientes: "comunidad", reportes: "metricas",
};

/** Página de una herramienta que todavía no existe: Hubi o su icono, su nombre y lo que hará. Sin datos inventados. */
export function Proximamente({ herramienta }: { herramienta: Herramienta }) {
  const pose = POSE_PROXIMAMENTE[herramienta.id];
  return (
    <section aria-labelledby="proximamente-titulo" className="hubly-surface-matte hubly-ui-enter flex min-h-96 grow flex-col items-center justify-center gap-4 px-6 py-12 text-center">
      {pose ? <Hubi pose={pose} tamano={144} decorativo className="hubly-float" /> : <HerramientaIcono id={herramienta.id} className="size-18 text-(--text-secondary)" />}
      <p className="m-0 text-xs font-medium text-(--text-muted)">Próximamente</p>
      <h2 id="proximamente-titulo" className="m-0 text-2xl font-medium tracking-(--tracking-tight)">{herramienta.nombre}</h2>
      <p className="m-0 max-w-md text-sm leading-relaxed text-(--text-secondary)">{herramienta.descripcion}</p>
      <p className="m-0 max-w-md text-xs text-(--text-muted)">Hubly construye las herramientas una a una, alrededor de Hoy. Esta llega en una próxima entrega.</p>
    </section>
  );
}

/** Pendientes con fecha en la semana de hoy (lunes a domingo): hechos y totales. */
export function resumenSemana(todos: { dueDate: string | null; isDone: boolean }[], todayDate: string): { hechos: number; total: number } {
  const hoy = new Date(`${todayDate}T00:00:00Z`);
  const lunes = new Date(hoy);
  lunes.setUTCDate(hoy.getUTCDate() - ((hoy.getUTCDay() + 6) % 7));
  const domingo = new Date(lunes);
  domingo.setUTCDate(lunes.getUTCDate() + 6);
  const [desde, hasta] = [lunes, domingo].map((fecha) => fecha.toISOString().slice(0, 10));
  const semana = todos.filter((todo) => todo.dueDate !== null && todo.dueDate >= desde! && todo.dueDate <= hasta!);
  return { hechos: semana.filter((todo) => todo.isDone).length, total: semana.length };
}
