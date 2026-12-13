"use client";

import { Button, Checkbox, Chip, Disclosure, Kbd } from "@heroui/react";
import type { ReactNode } from "react";
import { CANAL_INFO, ESTADO_BADGE_CLASS, ESTADO_PIEZA_LABEL, MARCA_COLOR_BG } from "../calendario/types";
import { Hubi } from "../components/brand/Hubi";
import { GlassPanel, IconButton } from "./GlassPanel";
import { Icon } from "./icons";
import {
  PRIORITY_LABEL, TODO_GROUP_LABEL, longDateLabel, relativeDateLabel, todoGroup,
  type EspacioAprobacionAviso, type EspacioContenidoResumen, type EspacioMarcaBadge, type EspacioNote, type EspacioTodo, type EspacioVisibility, type HoyFilter, type TodoGroupId,
} from "./types";

const GROUP_ORDER: TodoGroupId[] = ["vencidos", "hoy", "proximos", "sin_fecha"];
const GROUP_COLOR: Record<TodoGroupId, string> = {
  vencidos: "text-(--status-danger-text)",
  hoy: "text-(--text-secondary)",
  proximos: "text-(--text-muted)",
  sin_fecha: "text-(--text-muted)",
};
const PRIORITY_COLOR = { high: "warning", medium: "default", low: "default" } as const;

export interface HoyPanelProps {
  todos: EspacioTodo[];
  notes: EspacioNote[];
  todayDate: string;
  filter: HoyFilter;
  /** Pendientes marcados en esta visita: se quedan en su grupo, tachados, para poder deshacer. */
  recentlyDone: ReadonlySet<string>;
  /** Pendientes recién creados: entran con animación. */
  freshIds: ReadonlySet<string>;
  /** Chip compacto «N piezas esta semana» del calendario editorial en el piloto (issue 196). */
  calendarioChip?: { etiqueta: string; cantidad: number | null; onAbrir: () => void } | undefined;
  /** Bloque editorial «Piezas para hoy y en revisión» (ADR 0017); se oculta si no hay elementos o piloto desactivado. */
  contenidoResumen?: EspacioContenidoResumen | undefined;
  /** Respuestas de clientes que piden acción (ADR 0018): cambios pedidos y enlaces vencidos sin respuesta; se oculta si está vacío. */
  avisosAprobacion?: readonly EspacioAprobacionAviso[] | undefined;
  onAbrirPieza?: ((pieceId: string) => void) | undefined;
  /** Marcas visibles del espacio para pintar el distintivo en pendientes vinculados sin filtrar nombres ajenos. */
  marcasPorId?: ReadonlyMap<string, EspacioMarcaBadge> | undefined;
  onToggle: (id: string) => void;
  onChangeVisibility?: ((id: string, visibility: EspacioVisibility) => void) | undefined;
  onClearFilter: () => void;
  onClose?: (() => void) | undefined;
  /** En modo «planealo»: controles minimalistas en la cabecera y captura rápida en línea sin dock inferior. */
  workspaceBadge?: string | undefined;
  focusMode?: boolean | undefined;
  onToggleFocus?: (() => void) | undefined;
  onQuickAdd?: (() => void) | undefined;
  captureSlot?: ReactNode | undefined;
  variante?: "glass" | "matte" | "planealo" | undefined;
  /** Dentro del tablero del Hub: título «Pendientes» como h2, sin fecha (la muestra el tablero) y sin scroll propio. */
  enTablero?: boolean | undefined;
  className?: string | undefined;
}

const AVISO_BADGE: Record<EspacioAprobacionAviso["tipo"], { label: string; className: string }> = {
  cambios: { label: "Pidió cambios", className: "bg-(--status-warning-bg) text-(--status-warning-text)" },
  vencido: { label: "Enlace vencido", className: "bg-(--status-danger-bg) text-(--status-danger-text)" },
};

function TodoRow({ todo, note, marca, todayDate, fresh, planealo, onToggle, onChangeVisibility }: {
  todo: EspacioTodo;
  note?: EspacioNote | undefined;
  marca?: EspacioMarcaBadge | undefined;
  todayDate: string;
  fresh: boolean;
  planealo: boolean;
  onToggle: (id: string) => void;
  onChangeVisibility?: HoyPanelProps["onChangeVisibility"];
}) {
  const overdue = !todo.isDone && Boolean(todo.dueDate && todo.dueDate < todayDate);
  const meta = note ? `Nota de origen: ${note.title || "sin título"}` : todo.detail || null;
  const dateLabel = relativeDateLabel(todo.dueDate, todayDate);

  if (planealo) {
    return (
      <li
        id={`pendiente-${todo.id}`}
        className={`${fresh ? "hubly-pop" : ""} flex scroll-mt-4 items-center rounded-(--radius-card) border border-(--border-pane) bg-(--surface-raised) pr-1.5 transition-colors hover:border-(--border-default)`}
      >
        <Checkbox isSelected={todo.isDone} onChange={() => onToggle(todo.id)} className="min-w-0 grow">
          <Checkbox.Content className="flex w-full min-w-0 cursor-pointer flex-row items-start gap-3 px-4 py-3 text-left">
            <Checkbox.Control className="mt-0.5 size-4.5 shrink-0 rounded-md">
              <Checkbox.Indicator />
            </Checkbox.Control>
            <span className="flex min-w-0 grow flex-col gap-1.5">
              <span className={`text-sm font-medium transition-[color,opacity] duration-(--motion-fast) ease-(--motion-ease) ${todo.isDone ? "opacity-60 text-(--text-muted) line-through" : "text-(--text-primary)"}`}>
                {todo.title}
              </span>
              <span className="flex flex-wrap items-center gap-1.5 text-xs">
                {marca && (
                  <span className="inline-flex min-w-0 items-center gap-1 rounded-(--radius-pill) bg-(--surface-subtle) px-2 py-0.5 text-(--text-secondary)">
                    <span aria-hidden="true" className={`size-2 shrink-0 rounded-full border border-(--glass-line-strong) ${MARCA_COLOR_BG[marca.color]}`} />
                    <span className="truncate">{marca.nombre}</span>
                  </span>
                )}
                {dateLabel && (
                  <span className={`rounded-(--radius-pill) px-2 py-0.5 font-medium tabular-nums ${overdue ? "bg-(--status-danger-bg) text-(--status-danger-text)" : "bg-(--surface-subtle) text-(--text-secondary)"}`}>
                    {dateLabel}
                  </span>
                )}
                {todo.priority === "high" && (
                  <span className="rounded-(--radius-pill) bg-(--status-warning-bg) px-2 py-0.5 font-medium text-(--status-warning-text)">
                    {PRIORITY_LABEL.high}
                  </span>
                )}
                {todo.visibility === "workspace" && (
                  <span className="rounded-(--radius-pill) bg-(--surface-subtle) px-2 py-0.5 text-(--text-secondary)">Agencia</span>
                )}
                {meta && <span className="truncate text-(--text-muted)">{meta}</span>}
              </span>
            </span>
          </Checkbox.Content>
        </Checkbox>
        {todo.canChangeVisibility && onChangeVisibility && (
          <IconButton
            icon={todo.visibility === "workspace" ? "candado" : "compartir"}
            label={todo.visibility === "workspace" ? `Hacer privado: ${todo.title}` : `Compartir con la agencia: ${todo.title}`}
            onPress={() => onChangeVisibility(todo.id, todo.visibility === "workspace" ? "private" : "workspace")}
          />
        )}
      </li>
    );
  }

  return (
    <li id={`pendiente-${todo.id}`} className={`${fresh ? "hubly-pop" : ""} flex scroll-mt-4 items-center rounded-lg pr-1 transition-colors hover:bg-(--hover-acento)`}>
      <Checkbox isSelected={todo.isDone} onChange={() => onToggle(todo.id)} className="min-w-0 grow">
        <Checkbox.Content className="flex w-full min-w-0 cursor-pointer flex-row items-center gap-3 px-4 py-2.5 text-left">
          <Checkbox.Control className="size-4.5 shrink-0 rounded-md">
            <Checkbox.Indicator />
          </Checkbox.Control>
          <span className="flex min-w-0 grow flex-col gap-0.5">
            <span className={`text-sm font-medium transition-[color,opacity] duration-(--motion-fast) ease-(--motion-ease) ${todo.isDone ? "opacity-65 text-(--text-muted) line-through" : "text-(--text-primary)"}`}>{todo.title}</span>
            {meta && <span className="truncate text-xs text-(--text-muted)">{meta}</span>}
            {(marca || todo.visibility === "workspace") && (
              <span className="flex flex-wrap items-center gap-2 text-xs">
                {marca && (
                  <span className="inline-flex min-w-0 items-center gap-1 text-(--text-secondary)">
                    <span aria-hidden="true" className={`size-2 shrink-0 rounded-full border border-(--glass-line-strong) ${MARCA_COLOR_BG[marca.color]}`} />
                    <span className="truncate">{marca.nombre}</span>
                  </span>
                )}
                {todo.visibility === "workspace" && <span className="text-(--accent-primary)">Compartido con la agencia</span>}
              </span>
            )}
          </span>
          {todo.priority !== "low" && (
            <Chip color={PRIORITY_COLOR[todo.priority]} variant="soft" size="sm" className="hidden shrink-0 sm:inline-flex">{PRIORITY_LABEL[todo.priority]}</Chip>
          )}
          <span className={`w-14 shrink-0 text-right text-xs font-medium ${overdue ? "text-(--status-danger-text)" : "text-(--text-muted)"}`}>
            {dateLabel}
          </span>
        </Checkbox.Content>
      </Checkbox>
      {todo.canChangeVisibility && onChangeVisibility && (
        <IconButton
          icon={todo.visibility === "workspace" ? "candado" : "compartir"}
          label={todo.visibility === "workspace" ? `Hacer privado: ${todo.title}` : `Compartir con la agencia: ${todo.title}`}
          onPress={() => onChangeVisibility(todo.id, todo.visibility === "workspace" ? "private" : "workspace")}
        />
      )}
    </li>
  );
}

export function HoyPanel({
  todos, notes, todayDate, filter, recentlyDone, freshIds, calendarioChip, contenidoResumen, avisosAprobacion,
  onAbrirPieza, marcasPorId, onToggle, onChangeVisibility, onClearFilter, onClose,
  workspaceBadge, focusMode, onToggleFocus, onQuickAdd, captureSlot,
  variante = "glass", enTablero = false, className,
}: HoyPanelProps) {
  const notesById = new Map(notes.map((note) => [note.id, note]));
  const hayPiezasEditorial = Boolean(
    !filter
    && contenidoResumen
    && (contenidoResumen.paraHoyOAtrasadas.length > 0 || contenidoResumen.enRevision.length > 0),
  );
  const active = todos.filter((todo) => !todo.isDone || recentlyDone.has(todo.id));
  const done = todos.filter((todo) => todo.isDone && !recentlyDone.has(todo.id));
  const visibleGroups = GROUP_ORDER.filter((group) => !filter || (filter === "vencidos" ? group === "vencidos" : group === "hoy"));
  const grouped = visibleGroups
    .map((group) => ({ group, items: active.filter((todo) => todoGroup(todo, todayDate) === group) }))
    .filter((entry) => entry.items.length > 0);
  const nothingToday = !active.some((todo) => !todo.isDone && todo.dueDate !== null && todo.dueDate <= todayDate);
  const finishedToday = nothingToday && todos.some((todo) => todo.isDone && todo.dueDate === todayDate);
  const esPlanealo = variante === "planealo";

  const body = (
    <div className={esPlanealo ? "flex flex-col gap-4" : ""}>
      {!filter && avisosAprobacion && avisosAprobacion.length > 0 && (
        <section aria-labelledby="hoy-aprobacion-titulo" className={esPlanealo ? "flex flex-col gap-2" : "border-b border-(--border-subtle) px-4 pt-3 pb-2.5"}>
          <h3 id="hoy-aprobacion-titulo" className={`m-0 text-xs font-medium text-(--text-muted) ${esPlanealo ? "px-1" : "pb-2 tracking-(--tracking-wider) uppercase"}`}>
            Respuestas de clientes · {avisosAprobacion.length}
          </h3>
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {avisosAprobacion.map((aviso, idx) => (
              <li key={aviso.id} data-stagger={idx > 0 ? String(Math.min(idx, 5)) : undefined} className="hubly-card-enter">
                <button
                  type="button"
                  onClick={() => onAbrirPieza?.(aviso.pieceId)}
                  className="hubly-card-raised hubly-pressable flex min-h-11 w-full min-w-0 cursor-pointer flex-col gap-1 px-4 py-3 text-left text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--focus-ring-color)"
                >
                  <span className="flex w-full min-w-0 items-center gap-2">
                    {aviso.marcaColor && (
                      <span aria-hidden="true" className={`size-2 shrink-0 rounded-full border border-(--glass-line-strong) ${MARCA_COLOR_BG[aviso.marcaColor]}`} />
                    )}
                    <span className="min-w-0 grow truncate font-medium text-(--text-primary)">{aviso.titulo}</span>
                    <span className="shrink-0 text-xs font-medium text-(--text-muted)">{CANAL_INFO[aviso.canal].abbr}</span>
                    <span className={`shrink-0 rounded-(--radius-pill) px-2 py-0.5 text-xs font-medium ${AVISO_BADGE[aviso.tipo].className}`}>
                      {AVISO_BADGE[aviso.tipo].label}
                    </span>
                  </span>
                  <span className="w-full truncate text-xs text-(--text-secondary)">{aviso.detalle}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {hayPiezasEditorial && contenidoResumen && (
        <section aria-labelledby="hoy-piezas-titulo" className={esPlanealo ? "flex flex-col gap-2" : "border-b border-(--border-subtle) px-4 pt-3 pb-2.5"}>
          <h3 id="hoy-piezas-titulo" className={`m-0 text-xs font-medium text-(--text-muted) ${esPlanealo ? "px-1" : "pb-2 tracking-(--tracking-wider) uppercase"}`}>
            Piezas para hoy y en revisión
          </h3>
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {[...contenidoResumen.paraHoyOAtrasadas, ...contenidoResumen.enRevision].map((pieza, idx) => (
              <li key={pieza.id} data-stagger={idx > 0 ? String(Math.min(idx, 5)) : undefined} className="hubly-card-enter">
                <button
                  type="button"
                  onClick={() => onAbrirPieza?.(pieza.id)}
                  className="hubly-card-raised hubly-pressable flex min-h-11 w-full min-w-0 cursor-pointer items-center gap-2 px-4 py-3 text-left text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--focus-ring-color)"
                >
                  {pieza.marcaColor && (
                    <span aria-hidden="true" className={`size-2 shrink-0 rounded-full border border-(--glass-line-strong) ${MARCA_COLOR_BG[pieza.marcaColor]}`} />
                  )}
                  <span className="min-w-0 grow truncate font-medium text-(--text-primary)">{pieza.titulo}</span>
                  <span className="shrink-0 rounded-(--radius-pill) bg-(--surface-subtle) px-2 py-0.5 text-xs font-medium text-(--text-secondary)">
                    {CANAL_INFO[pieza.canal].abbr}
                  </span>
                  {pieza.atrasada ? (
                    <span className="shrink-0 rounded-(--radius-pill) bg-(--status-danger-bg) px-2 py-0.5 text-xs font-medium text-(--status-danger-text)">Atrasada</span>
                  ) : (
                    <span className={`shrink-0 rounded-(--radius-pill) px-2 py-0.5 text-xs font-medium ${ESTADO_BADGE_CLASS[pieza.estado]}`}>
                      {ESTADO_PIEZA_LABEL[pieza.estado]}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {nothingToday && !filter && (
        <div className={`hubly-pop flex items-center gap-4 ${esPlanealo ? "rounded-(--radius-card) bg-(--surface-subtle) px-4 py-4" : "px-4 pt-4 pb-2"}`}>
          <Hubi pose={finishedToday ? "celebrar" : "ideas"} tamano={56} decorativo className="hubly-float shrink-0" />
          <p className="m-0 text-sm leading-relaxed text-(--text-secondary)">
            {finishedToday
              ? "Terminaste todo lo de hoy."
              : <>No tienes pendientes para hoy. Agrega uno con el botón + o pulsa <Kbd><Kbd.Content>C</Kbd.Content></Kbd>.</>}
          </p>
        </div>
      )}

      {grouped.map(({ group, items }) => (
        <div key={group} className={esPlanealo ? "flex flex-col gap-1.5" : "pb-1"}>
          <h3 className={`m-0 text-xs font-medium ${esPlanealo ? "px-1 text-(--text-muted)" : `px-4 pt-3 pb-1 font-semibold tracking-(--tracking-wider) uppercase ${GROUP_COLOR[group]}`}`}>
            {TODO_GROUP_LABEL[group]} · {items.filter((todo) => !todo.isDone).length}
          </h3>
          <ul className={`m-0 list-none p-0 ${esPlanealo ? "flex flex-col gap-2" : "px-1"}`}>
            {items.map((todo) => (
              <TodoRow
                key={todo.id}
                todo={todo}
                note={todo.noteId ? notesById.get(todo.noteId) : undefined}
                marca={todo.brandId ? marcasPorId?.get(todo.brandId) : undefined}
                todayDate={todayDate}
                fresh={freshIds.has(todo.id)}
                planealo={esPlanealo}
                onToggle={onToggle}
                onChangeVisibility={onChangeVisibility}
              />
            ))}
          </ul>
        </div>
      ))}

      {filter && grouped.length === 0 && (
        <p className="m-0 px-2 py-6 text-sm text-(--text-secondary)">{filter === "vencidos" ? "No tienes nada vencido." : "No tienes pendientes para hoy."}</p>
      )}

      {!filter && done.length > 0 && (
        <Disclosure className={esPlanealo ? "pt-1" : "border-t border-(--glass-line) px-1 pb-2"}>
          <Disclosure.Heading>
            <Disclosure.Trigger className="flex w-full cursor-pointer items-center justify-between rounded-(--radius-control) border-0 bg-transparent px-2 py-2.5 text-xs font-medium text-(--text-muted) transition-colors duration-(--motion-fast) ease-(--motion-ease) hover:bg-(--surface-subtle)">
              Hechos · {done.length}
              <Disclosure.Indicator />
            </Disclosure.Trigger>
          </Disclosure.Heading>
          <Disclosure.Content>
            <ul className={`m-0 list-none p-0 ${esPlanealo ? "mt-1.5 flex flex-col gap-2" : ""}`}>
              {done.map((todo) => (
                <TodoRow
                  key={todo.id}
                  todo={todo}
                  note={todo.noteId ? notesById.get(todo.noteId) : undefined}
                  marca={todo.brandId ? marcasPorId?.get(todo.brandId) : undefined}
                  todayDate={todayDate}
                  fresh={false}
                  planealo={esPlanealo}
                  onToggle={onToggle}
                  onChangeVisibility={onChangeVisibility}
                />
              ))}
            </ul>
          </Disclosure.Content>
        </Disclosure>
      )}
    </div>
  );

  if (esPlanealo) {
    return (
      <section
        id="panel-hoy"
        aria-labelledby="panel-hoy-titulo"
        data-panel-variante="planealo"
        className={`flex min-h-0 flex-col gap-3 ${className ?? ""}`}
      >
        <header className="flex min-h-11 flex-wrap items-center gap-2 px-0.5">
          <div className="flex min-w-0 grow items-baseline gap-2.5">
            {enTablero ? (
              <h2 id="panel-hoy-titulo" className="m-0 text-sm font-medium text-(--text-primary)">
                {filter === "vencidos" ? "Pendientes · vencidos" : filter === "hoy" ? "Pendientes · para hoy" : "Pendientes"}
              </h2>
            ) : (
              <>
                <h1 id="panel-hoy-titulo" className="m-0 text-xl font-medium tracking-(--tracking-tight) text-(--text-primary)">
                  {filter === "vencidos" ? "Hoy · vencidos" : filter === "hoy" ? "Hoy · para hoy" : "Hoy"}
                </h1>
                <span className="truncate text-xs text-(--text-muted)">
                  {longDateLabel(todayDate)}
                </span>
              </>
            )}
            {workspaceBadge && (
              <span className="truncate rounded-(--radius-pill) bg-(--surface-subtle) px-2.5 py-0.5 text-xs font-medium text-(--text-secondary)">
                {workspaceBadge}
              </span>
            )}
          </div>
          <div className="ml-auto flex items-center gap-1.5">
            {calendarioChip && (
              <button
                type="button"
                data-hoy-calendario-semana={calendarioChip.cantidad === null ? "sin-dato" : String(calendarioChip.cantidad)}
                onClick={calendarioChip.onAbrir}
                className="hubly-pressable inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-(--radius-pill) border-0 bg-(--surface-subtle) px-3 text-xs font-medium text-(--text-secondary) hover:bg-(--surface-interactive) hover:text-(--text-primary) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--focus-ring-color)"
              >
                <span>{calendarioChip.etiqueta}</span>
              </button>
            )}
            {filter && (
              <Button size="sm" variant="tertiary" className="h-9 rounded-(--radius-pill)" onPress={onClearFilter}>
                Quitar filtro ×
              </Button>
            )}
            {onToggleFocus && (
              <Button
                isIconOnly
                size="sm"
                variant="ghost"
                aria-label={focusMode ? "Salir del modo enfoque" : "Modo enfoque"}
                aria-pressed={Boolean(focusMode)}
                onPress={onToggleFocus}
                className={`hubly-pressable size-9 min-w-9 rounded-(--radius-control) ${focusMode ? "bg-(--surface-active-orb) text-(--action-primary)" : "bg-(--surface-subtle) text-(--text-secondary) hover:bg-(--surface-interactive) hover:text-(--text-primary)"}`}
              >
                <Icon name="enfoque" className="size-4" />
              </Button>
            )}
            {onQuickAdd && (
              <Button
                isIconOnly
                size="sm"
                variant="primary"
                aria-label="Nuevo pendiente (C)"
                onPress={onQuickAdd}
                className="hubly-pressable size-10 min-w-10 rounded-(--radius-control)"
              >
                <Icon name="mas" className="size-4" />
              </Button>
            )}
          </div>
        </header>

        {captureSlot}

        <div className={enTablero ? "min-h-0 grow" : "min-h-0 grow overflow-y-auto pr-0.5 pb-6"}>
          {body}
        </div>
      </section>
    );
  }

  return (
    <GlassPanel
      id="panel-hoy"
      title={filter === "vencidos" ? "Hoy · solo vencidos" : filter === "hoy" ? "Hoy · solo para hoy" : "Hoy"}
      icon="hoy"
      onClose={onClose}
      variante={variante}
      className={className}
      actions={
        (calendarioChip || filter) && (
          <div className="flex flex-wrap items-center gap-1.5">
            {calendarioChip && (
              <button
                type="button"
                data-hoy-calendario-semana={calendarioChip.cantidad === null ? "sin-dato" : String(calendarioChip.cantidad)}
                onClick={calendarioChip.onAbrir}
                className="hubly-press hubly-zona-tactil relative inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-(--accent-primary-subtle) px-2.5 py-1 text-xs font-semibold text-(--accent-primary) hover:bg-(--hover-acento) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--focus-ring-color)"
              >
                <span>{calendarioChip.etiqueta}</span>
              </button>
            )}
            {filter && (
              <Button size="sm" variant="tertiary" onPress={onClearFilter} className="hubly-pop">
                Quitar filtro ×
              </Button>
            )}
          </div>
        )
      }
    >
      {body}
    </GlassPanel>
  );
}
