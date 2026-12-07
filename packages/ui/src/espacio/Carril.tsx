"use client";

import { Button, Tooltip } from "@heroui/react";
import { Hubi, type HubiPose } from "../components/brand/Hubi";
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
}

/** Compacto: botón cuadrado del alto del token, centrado. Completo: ocupa el ancho del carril. */
const ITEM = "hubly-carril-item relative min-h-(--rail-item) shrink-0 cursor-pointer rounded-xl border-0 active:scale-97 motion-reduce:transform-none";
const FORMA = (expandido: boolean) => (expandido ? "h-(--rail-item) w-full justify-start gap-3 px-3" : "h-(--rail-item) w-(--rail-item) min-w-(--rail-item) justify-center px-0");

function Item({ herramienta, activa, expandido, ficha, onSelect }: { herramienta: Herramienta; activa: boolean; expandido: boolean; ficha: string | null; onSelect: () => void }) {
  const tono = activa
    ? "bg-(--accent-primary) text-(--text-on-accent)"
    : herramienta.disponible ? "bg-transparent text-(--text-primary) data-[hovered]:bg-(--hover-acento) data-[hovered]:text-(--accent-primary)" : "bg-transparent text-(--text-secondary) data-[hovered]:bg-(--hover-acento) data-[hovered]:text-(--accent-primary)";
  const etiqueta = herramienta.disponible ? herramienta.nombre : `${herramienta.nombre}, próximamente`;
  const boton = (
    <Button variant="ghost" aria-label={etiqueta} {...(activa ? { "aria-current": "page" as const } : {})} onPress={onSelect}
      className={`${ITEM} ${tono} ${FORMA(expandido)}`}>
      <span className="relative">
        <HerramientaIcono id={herramienta.id} activo={activa} className="size-(--hud-icono)" />
        {herramienta.disponible && !expandido && ficha && (
          <span aria-hidden="true" className={`absolute -top-1.5 -right-2.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-xs leading-none font-bold ${activa ? "bg-(--text-on-accent) text-(--accent-primary)" : "bg-(--accent-primary) text-(--text-on-accent)"}`}>{ficha}</span>
        )}
      </span>
      {expandido && <span className="hubly-carril-texto grow text-left text-sm font-semibold">{herramienta.nombre}</span>}
      {expandido && ficha && (
        <span className={`hubly-carril-texto rounded-full px-2 py-0.5 text-xs font-semibold ${activa ? "bg-(--icon-fill-active)" : herramienta.disponible ? "bg-(--accent-primary-subtle) text-(--accent-primary)" : "bg-(--glass-hover) text-(--text-secondary)"}`}>{ficha}</span>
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

/** Carril izquierdo (#105, sección 3): Hoy primero y el grupo «Herramientas»; compacto o completo, con el ancho de `--frame-rail-w` y `--frame-rail-w-open`. */
export function Carril({ expandido, onToggleExpandido, activa, onSelect, hoyPendientes, chat, cargando = false, habilitadas }: CarrilProps) {
  const [hoy, ...herramientas] = herramientasDisponibles(habilitadas);
  const ficha = (herramienta: Herramienta) => herramienta.id === "hoy" ? (hoyPendientes > 0 && !cargando ? String(hoyPendientes) : null) : herramienta.disponible ? null : "Pronto";
  return (
    <div className="group/carril relative flex max-h-full flex-col">
    <nav aria-label="Herramientas" data-delay="1"
      className={`hubly-glass hubly-ui-enter hubly-carril flex min-h-0 flex-col gap-0.5 overflow-x-hidden overflow-y-auto rounded-(--glass-radius-access-bar) p-(--frame-rail-pad) whitespace-nowrap ${expandido ? "w-(--frame-rail-w-open)" : "w-(--frame-rail-w) items-center"}`}>
      <Item herramienta={hoy!} activa={activa === "hoy"} expandido={expandido} ficha={ficha(hoy!)} onSelect={() => onSelect("hoy")} />
      {chat && (() => {
        const mentions = chat.unreadMentions ?? 0;
        const mentionText = mentions === 1 ? "1 mención sin leer" : `${mentions} menciones sin leer`;
        return <a href={chat.href} aria-current={chat.active ? "page" : undefined} aria-label={mentions > 0 ? `Chat, ${mentionText}` : "Chat"}
          className={`${ITEM} flex items-center ${FORMA(expandido)} ${chat.active ? "bg-(--accent-primary) text-(--text-on-accent)" : "hover:bg-(--hover-acento)"}`}>
          <span className="relative">
            <Icon name="chat" active={chat.active} className="size-(--hud-icono)" />
            {!expandido && mentions > 0 && (
              <span aria-hidden="true" data-carril-mentions={mentions}
                className={`absolute -top-1.5 -right-2.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-xs leading-none font-bold ${chat.active ? "bg-(--text-on-accent) text-(--accent-primary)" : "bg-(--accent-primary) text-(--text-on-accent)"}`}>
                {mentions}
              </span>
            )}
          </span>
          {expandido && <span className="hubly-carril-texto grow text-sm font-semibold">Chat</span>}
          {expandido && mentions > 0 && (
            <>
              {" "}
              <span data-carril-mentions={mentions} aria-label={mentionText}
                className={`hubly-carril-texto rounded-full px-2 py-0.5 text-xs font-semibold ${chat.active ? "bg-(--icon-fill-active)" : "bg-(--accent-primary-subtle) text-(--accent-primary)"}`}>
                {mentions}
              </span>
            </>
          )}
        </a>;
      })()}
      <span aria-hidden="true" className="mx-2 my-1 h-px bg-(--glass-line-strong)" />
      {expandido && <p className="hubly-carril-texto m-0 px-3 pb-1 text-xs font-semibold tracking-wide text-(--text-secondary) uppercase">Herramientas</p>}
      <ul aria-label="Herramientas" className="m-0 flex list-none flex-col gap-0.5 p-0">
        {herramientas.map((herramienta) => (
          <li key={herramienta.id} className="flex justify-center">
            <Item herramienta={herramienta} activa={activa === herramienta.id} expandido={expandido} ficha={ficha(herramienta)} onSelect={() => onSelect(herramienta.id)} />
          </li>
        ))}
      </ul>
      <Button variant="ghost" isDisabled data-carril-final="true" aria-label="Agregar una herramienta, muy pronto"
        className={`${ITEM} mt-0.5 border border-dashed border-(--glass-line-strong) bg-transparent text-(--text-secondary) ${FORMA(expandido)}`}>
        <Icon name="mas" className="size-5" />
        {expandido && <span className="hubly-carril-texto min-w-0 grow truncate text-left text-sm">Agregar</span>}
        {expandido && <span className="hubly-carril-texto shrink-0 text-xs">Pronto</span>}
      </Button>
      <span className="grow" />
    </nav>
      {/* Botón redondo sobre el borde derecho del carril (issues 142 y 150): mismo cristal y borde; sale solo lo que mide el hueco. */}
      <Button variant="ghost" aria-expanded={expandido} aria-label={expandido ? "Contraer el carril" : "Expandir el carril"} onPress={onToggleExpandido}
        className="hubly-carril-asa hubly-zona-tactil absolute hubly-press z-10 flex size-6 min-w-6 items-center justify-center rounded-full p-0 text-(--text-secondary) data-[hovered]:text-(--text-primary)">
        <Icon name="chevron" className={`size-3.5 transition-transform duration-(--motion-fast) ease-(--motion-ease) motion-reduce:transition-none ${expandido ? "rotate-180" : ""}`} />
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
    <section aria-labelledby="proximamente-titulo" className="hubly-glass hubly-ui-enter flex min-h-96 grow flex-col items-center justify-center gap-4 rounded-2xl px-6 py-12 text-center">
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
