"use client";

import { Button, Tooltip } from "@heroui/react";
import { useState } from "react";
import { Hubi, type HubiPose } from "../components/brand/Hubi";
import { useHublyAccent, useHublyNavStyle, type HublyNavStyle } from "../landing/ThemeToggle";
import { HerramientaIcono, herramientasDisponibles, type Herramienta, type HerramientaId } from "./herramientas";
import { Icon } from "./icons";

export interface CarrilProps {
  expandido: boolean;
  onToggleExpandido: () => void;
  activa: HerramientaId | undefined;
  chat?: { href: string; active: boolean; unreadMentions?: number | undefined } | undefined;
  onSelect: (id: HerramientaId) => void;
  /** Pendientes de Hoy sin hacer (vencidos y de hoy): la ficha de Hoy. */
  hoyPendientes: number;
  /** Se está cambiando de espacio: no se muestran las cuentas del anterior (#215). */
  cargando?: boolean;
  /** Herramientas en piloto habilitadas en el espacio activo (ADR 0011). */
  habilitadas?: ReadonlySet<HerramientaId> | undefined;
  /** Acceso rápido a Apariencia y opciones desde el pie del riel (Diseño v2). */
  onOpenApariencia?: (() => void) | undefined;
}

/** Botón táctil del carril (Diseño v2): círculo mate que muta a squircle al activarse (.hubly-morph-pill). */
const ITEM = "hubly-carril-item hubly-morph-pill hubly-pressable relative min-h-(--rail-item) shrink-0 cursor-pointer border-0 motion-reduce:transform-none";
const FORMA = (expandido: boolean) => (expandido ? "h-(--rail-item) w-full justify-start gap-3 px-3" : "h-(--rail-item) w-(--rail-item) min-w-(--rail-item) justify-center px-0");

function Item({ herramienta, activa, expandido, navStyle, ficha, onSelect }: {
  herramienta: Herramienta;
  activa: boolean;
  expandido: boolean;
  navStyle: HublyNavStyle;
  ficha: string | null;
  onSelect: () => void;
}) {
  const tono = activa
    ? "bg-(--action-primary) text-(--on-action-primary) shadow-(--shadow-soft)"
    : navStyle === "compacta"
      ? "bg-transparent text-(--text-secondary) data-[hovered]:bg-(--surface-subtle) data-[hovered]:text-(--text-primary)"
      : herramienta.disponible
        ? "bg-(--surface-subtle) text-(--text-primary) data-[hovered]:bg-(--surface-interactive)"
        : "bg-transparent text-(--text-secondary) data-[hovered]:bg-(--surface-subtle) data-[hovered]:text-(--text-primary)";
  const etiqueta = herramienta.disponible ? herramienta.nombre : `${herramienta.nombre}, próximamente`;
  const boton = (
    <Button variant="ghost" aria-label={etiqueta} {...(activa ? { "aria-current": "page" as const } : {})} onPress={onSelect}
      className={`${ITEM} ${tono} ${FORMA(expandido)}`}>
      <span className="relative">
        <HerramientaIcono id={herramienta.id} activo={activa} className="size-(--hud-icono)" />
        {herramienta.disponible && !expandido && ficha && (
          <span aria-hidden="true" className={`absolute -top-1.5 -right-2.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-xs leading-none font-bold ${activa ? "bg-(--on-action-primary) text-(--action-primary)" : "bg-(--action-primary) text-(--on-action-primary)"}`}>{ficha}</span>
        )}
      </span>
      {expandido && <span className="hubly-carril-texto grow text-left text-sm font-semibold">{herramienta.nombre}</span>}
      {expandido && ficha && (
        <span className={`hubly-carril-texto rounded-full px-2 py-0.5 text-xs font-semibold ${activa ? "bg-(--icon-fill-active) text-(--on-action-primary)" : herramienta.disponible ? "bg-(--surface-raised) text-(--text-primary)" : "bg-(--glass-hover) text-(--text-secondary)"}`}>{ficha}</span>
      )}
    </Button>
  );
  if (expandido) return boton;
  return (
    <Tooltip delay={400}>
      {boton}
      <Tooltip.Content placement="right">{etiqueta}</Tooltip.Content>
    </Tooltip>
  );
}

/**
 * Carril izquierdo v2 (#105 + Diseño v2):
 * - Soporta estilos de navegación «riel» (orbes flotantes círculo → squircle), «clasica» (etiquetas visibles) y «compacta».
 * - Cuando hay herramientas activas del piloto, deja el riel limpio con las herramientas reales y recoge las futuras en «Más».
 * - Incluye botón rápido de Apariencia en el pie del riel.
 */
export function Carril({ expandido, onToggleExpandido, activa, onSelect, hoyPendientes, chat, cargando = false, habilitadas, onOpenApariencia }: CarrilProps) {
  const [navStyle, setNavStyle] = useHublyNavStyle();
  const [accent] = useHublyAccent();
  const [verProximas, setVerProximas] = useState(false);
  const expandidoEfectivo = navStyle === "clasica" ? true : expandido;
  const handleToggleExpandido = () => {
    if (navStyle === "clasica") {
      setNavStyle("riel");
      if (expandido) onToggleExpandido();
      return;
    }
    onToggleExpandido();
  };
  const [hoy, ...herramientas] = herramientasDisponibles(habilitadas);
  const disponibles = herramientas.filter((tool) => tool.disponible);
  const proximas = herramientas.filter((tool) => !tool.disponible);
  const ocultarProximasPorDefecto = disponibles.length > 0;
  const hayProximaActiva = proximas.some((tool) => tool.id === activa);
  const mostrarProximas = !ocultarProximasPorDefecto || verProximas || hayProximaActiva;
  const principales = ocultarProximasPorDefecto ? disponibles : herramientas;

  const ficha = (herramienta: Herramienta) => herramienta.id === "hoy" ? (hoyPendientes > 0 && !cargando ? String(hoyPendientes) : null) : herramienta.disponible ? null : "Pronto";

  return (
    <div className="group/carril relative flex max-h-full flex-col">
      <nav aria-label="Herramientas" data-delay="1" data-nav-style={navStyle}
        className={`hubly-glass hubly-ui-enter hubly-carril flex min-h-0 flex-col gap-1 overflow-x-hidden overflow-y-auto rounded-(--radius-card) p-(--frame-rail-pad) whitespace-nowrap ${expandidoEfectivo ? "w-(--frame-rail-w-open)" : "w-(--frame-rail-w) items-center"}`}>
        <Item herramienta={hoy!} activa={activa === "hoy"} expandido={expandidoEfectivo} navStyle={navStyle} ficha={ficha(hoy!)} onSelect={() => onSelect("hoy")} />
        {chat && (() => {
          const mentions = chat.unreadMentions ?? 0;
          const mentionText = mentions === 1 ? "1 mención sin leer" : `${mentions} menciones sin leer`;
          return <a href={chat.href} aria-current={chat.active ? "page" : undefined} aria-label={mentions > 0 ? `Chat, ${mentionText}` : "Chat"}
            className={`${ITEM} flex items-center ${FORMA(expandidoEfectivo)} ${chat.active ? "bg-(--action-primary) text-(--on-action-primary) shadow-(--shadow-soft)" : navStyle === "compacta" ? "bg-transparent text-(--text-secondary) hover:bg-(--surface-subtle) hover:text-(--text-primary)" : "bg-(--surface-subtle) text-(--text-primary) hover:bg-(--surface-interactive)"}`}>
            <span className="relative">
              <Icon name="chat" active={chat.active} className="size-(--hud-icono)" />
              {!expandidoEfectivo && mentions > 0 && (
                <span aria-hidden="true" data-carril-mentions={mentions}
                  className={`absolute -top-1.5 -right-2.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-xs leading-none font-bold ${chat.active ? "bg-(--on-action-primary) text-(--action-primary)" : "bg-(--action-primary) text-(--on-action-primary)"}`}>
                  {mentions}
                </span>
              )}
            </span>
            {expandidoEfectivo && <span className="hubly-carril-texto grow text-sm font-semibold">Chat</span>}
            {expandidoEfectivo && mentions > 0 && (
              <>
                {" "}
                <span data-carril-mentions={mentions} aria-label={mentionText}
                  className={`hubly-carril-texto rounded-full px-2 py-0.5 text-xs font-semibold ${chat.active ? "bg-(--icon-fill-active) text-(--on-action-primary)" : "bg-(--surface-raised) text-(--text-primary)"}`}>
                  {mentions}
                </span>
              </>
            )}
          </a>;
        })()}
        <span aria-hidden="true" className="mx-2 my-1 h-px bg-(--border-subtle)" />
        {expandidoEfectivo && <p className="hubly-carril-texto m-0 px-3 pb-1 text-xs font-semibold tracking-wide text-(--text-muted) uppercase">Herramientas</p>}
        <ul aria-label="Herramientas" className="m-0 flex list-none flex-col gap-1 p-0">
          {principales.map((herramienta) => (
            <li key={herramienta.id} className="flex justify-center">
              <Item herramienta={herramienta} activa={activa === herramienta.id} expandido={expandidoEfectivo} navStyle={navStyle} ficha={ficha(herramienta)} onSelect={() => onSelect(herramienta.id)} />
            </li>
          ))}
        </ul>

        {ocultarProximasPorDefecto && proximas.length > 0 && (
          <div className="mt-1 flex w-full flex-col gap-1">
            <Button
              variant="ghost"
              aria-expanded={mostrarProximas}
              aria-label={mostrarProximas ? "Ocultar herramientas próximas" : "Ver herramientas próximas"}
              onPress={() => setVerProximas((open) => !open)}
              className={`${ITEM} bg-transparent text-(--text-muted) data-[hovered]:bg-(--surface-subtle) data-[hovered]:text-(--text-primary) ${FORMA(expandidoEfectivo)}`}
            >
              <Icon name="mas" className="size-4" />
              {expandidoEfectivo && <span className="hubly-carril-texto min-w-0 grow truncate text-left text-xs font-medium">Próximamente</span>}
            </Button>
            {mostrarProximas && (
              <ul aria-label="Próximamente" className="m-0 flex list-none flex-col gap-1 p-0">
                {proximas.map((herramienta) => (
                  <li key={herramienta.id} className="flex justify-center">
                    <Item herramienta={herramienta} activa={activa === herramienta.id} expandido={expandidoEfectivo} navStyle={navStyle} ficha={ficha(herramienta)} onSelect={() => onSelect(herramienta.id)} />
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {!ocultarProximasPorDefecto && (
          <Button variant="ghost" isDisabled data-carril-final="true" aria-label="Agregar una herramienta, muy pronto"
            className={`${ITEM} mt-0.5 border border-dashed border-(--glass-line-strong) bg-transparent text-(--text-secondary) ${FORMA(expandidoEfectivo)}`}>
            <Icon name="mas" className="size-5" />
            {expandidoEfectivo && <span className="hubly-carril-texto min-w-0 grow truncate text-left text-sm">Agregar</span>}
            {expandidoEfectivo && <span className="hubly-carril-texto shrink-0 text-xs">Pronto</span>}
          </Button>
        )}

        <span className="grow" />

        {onOpenApariencia && (
          <div className="mt-1 flex w-full flex-col gap-1 border-t border-(--border-subtle) pt-1.5">
            {expandidoEfectivo ? (
              <Button
                variant="ghost"
                data-carril-final={ocultarProximasPorDefecto ? "true" : undefined}
                aria-label="Apariencia y diseño"
                onPress={onOpenApariencia}
                className={`${ITEM} bg-(--surface-subtle) text-(--text-primary) data-[hovered]:bg-(--surface-interactive) ${FORMA(true)}`}
              >
                <span aria-hidden="true" data-acento={accent} className="hubly-orb size-5 shrink-0" />
                <span className="hubly-carril-texto min-w-0 grow truncate text-left text-sm font-semibold">Apariencia</span>
              </Button>
            ) : (
              <Tooltip delay={400}>
                <Button
                  variant="ghost"
                  data-carril-final={ocultarProximasPorDefecto ? "true" : undefined}
                  aria-label="Apariencia y diseño"
                  onPress={onOpenApariencia}
                  className={`${ITEM} bg-(--surface-subtle) text-(--text-primary) data-[hovered]:bg-(--surface-interactive) ${FORMA(false)}`}
                >
                  <span aria-hidden="true" data-acento={accent} className="hubly-orb size-5 shrink-0" />
                </Button>
                <Tooltip.Content placement="right">Apariencia y diseño</Tooltip.Content>
              </Tooltip>
            )}
          </div>
        )}
      </nav>
      {/* Botón redondo sobre el borde derecho del carril (issues 142 y 150): mismo cristal y borde; sale solo lo que mide el hueco. */}
      <Button variant="ghost" aria-expanded={expandidoEfectivo} aria-label={expandidoEfectivo ? "Contraer el carril" : "Expandir el carril"} onPress={handleToggleExpandido}
        className="hubly-carril-asa hubly-zona-tactil absolute hubly-press z-10 flex size-6 min-w-6 items-center justify-center rounded-full p-0 text-(--text-secondary) data-[hovered]:text-(--text-primary)">
        <Icon name="chevron" className={`size-3.5 transition-transform duration-(--motion-fast) ease-(--motion-ease) motion-reduce:transition-none ${expandidoEfectivo ? "rotate-180" : ""}`} />
      </Button>
    </div>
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
    <section aria-labelledby="proximamente-titulo" className="hubly-surface-matte hubly-ui-enter flex min-h-96 grow flex-col items-center justify-center gap-4 border border-(--border-pane) px-6 py-12 text-center shadow-(--shadow-soft)">
      {pose ? <Hubi pose={pose} tamano={144} decorativo className="hubly-float" /> : <HerramientaIcono id={herramienta.id} className="size-18 text-(--text-secondary)" />}
      <p className="m-0 text-xs font-semibold tracking-wide text-(--accent-primary) uppercase">Próximamente</p>
      <h2 id="proximamente-titulo" className="m-0 text-2xl font-bold">{herramienta.nombre}</h2>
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
