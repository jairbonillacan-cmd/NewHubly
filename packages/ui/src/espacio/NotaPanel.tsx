"use client";

import { Button, Popover, ToggleButton } from "@heroui/react";
import { useEffect, useRef, useState } from "react";
import { GlassPanel } from "./GlassPanel";
import { Icon } from "./icons";
import type { EspacioNote, EspacioTodo, EspacioVisibility, NoteSaveState } from "./types";

const AUTOSAVE_DELAY_MS = 700;

/** Planificador de autoguardado con debounce y flush explícito para no perder ediciones al desmontar o cambiar de nota. */
export function createNoteAutosaveScheduler(
  onSave: (id: string, title: string, content: string) => void,
  delayMs = AUTOSAVE_DELAY_MS,
) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: { id: string; title: string; content: string } | null = null;
  let saveHandler = onSave;

  const flush = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    const current = pending;
    if (!current) return;
    pending = null;
    saveHandler(current.id, current.title, current.content);
  };

  return {
    setHandler(next: (id: string, title: string, content: string) => void) {
      saveHandler = next;
    },
    schedule(id: string, title: string, content: string) {
      if (timer) clearTimeout(timer);
      pending = { id, title, content };
      timer = setTimeout(flush, delayMs);
    },
    flush,
  };
}

export interface NotaPanelProps {
  note: EspacioNote | null;
  /** Lista completa de notas para el selector minimalista integrado en modo «planealo». */
  allNotes?: readonly EspacioNote[] | undefined;
  onSelectNote?: ((id: string) => void) | undefined;
  hasMoreNotes?: boolean | undefined;
  loadingMoreNotes?: boolean | undefined;
  onLoadMoreNotes?: (() => void) | undefined;
  linkedTodos: EspacioTodo[];
  saveState: NoteSaveState;
  onSave: (id: string, title: string, content: string) => void;
  onTogglePin: (id: string) => void;
  onToggleArchive: (id: string) => void;
  onCreateTodoFromNote: (id: string) => void;
  onCreateNote: () => void;
  onChangeVisibility?: ((id: string, visibility: EspacioVisibility) => void) | undefined;
  onClose?: (() => void) | undefined;
  /** Dentro de la vista Notas del Hub: la lista y «Nueva nota» ya están fuera, así que el editor no los repite. */
  dentroDeNotas?: boolean | undefined;
  variante?: "glass" | "matte" | "planealo" | undefined;
  className?: string | undefined;
}

const SAVE_LABEL: Record<NoteSaveState, string> = { saved: "Guardado", saving: "Guardando…", error: "No se guardó" };

/** Panel «Nota abierta» (#75 + estilo minimalista Planealo): escritura serena sobre superficie mate sin bordes duros. */
export function NotaPanel({
  note,
  allNotes,
  onSelectNote,
  hasMoreNotes,
  loadingMoreNotes,
  onLoadMoreNotes,
  linkedTodos,
  saveState,
  onSave,
  onTogglePin,
  onToggleArchive,
  onCreateTodoFromNote,
  onCreateNote,
  onChangeVisibility,
  onClose,
  dentroDeNotas = false,
  variante = "glass",
  className,
}: NotaPanelProps) {
  const [title, setTitle] = useState(note?.title ?? "");
  const [content, setContent] = useState(note?.content ?? "");
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const scheduler = useRef<ReturnType<typeof createNoteAutosaveScheduler> | null>(null);
  scheduler.current ??= createNoteAutosaveScheduler(onSave);
  scheduler.current.setHandler(onSave);
  const noteId = note?.id ?? null;

  useEffect(() => {
    setTitle(note?.title ?? "");
    setContent(note?.content ?? "");
    return () => { scheduler.current?.flush(); };
  }, [noteId]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPageHide = () => scheduler.current?.flush();
    window.addEventListener("pagehide", onPageHide);
    return () => window.removeEventListener("pagehide", onPageHide);
  }, []);

  const readOnly = Boolean(note?.readOnly);
  const schedule = (nextTitle: string, nextContent: string) => {
    if (!noteId || readOnly) return;
    scheduler.current?.schedule(noteId, nextTitle, nextContent);
  };

  if (variante === "planealo") {
    const liveNotes = (allNotes ?? []).filter((n) => !n.isArchived);
    const pinnedNotes = liveNotes.filter((n) => n.isPinned);
    const recentNotes = liveNotes.filter((n) => !n.isPinned);

    return (
      <section
        id="panel-nota"
        aria-label="Notas"
        data-panel-variante="planealo"
        className={`flex min-h-0 flex-col gap-2.5 ${className ?? ""}`}
      >
        <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 px-1">
          <div className="flex min-w-0 items-center gap-1.5">
            {onSelectNote && liveNotes.length > 0 ? (
              <Popover isOpen={switcherOpen} onOpenChange={setSwitcherOpen}>
                <Button
                  variant="ghost"
                  aria-label="Cambiar nota abierta"
                  className="hubly-pressable h-9 max-w-60 gap-2 rounded-(--radius-pill) border border-(--border-pane) bg-transparent px-3.5 text-xs font-medium text-(--text-primary) hover:bg-(--surface-subtle)"
                >
                  <span className="truncate">{note ? (note.title || "Nota sin título") : `Notas · ${liveNotes.length}`}</span>
                  <Icon name="chevrones" className="size-3.5 shrink-0 text-(--text-muted)" />
                </Button>
                <Popover.Content placement="bottom start" className="hubly-pop-surface hubly-popover-scroll w-72 rounded-(--radius-card) p-2 text-(--text-primary) shadow-(--shadow-floating)">
                  <Popover.Dialog aria-label="Tus notas" className="hubly-sin-anillo flex flex-col gap-1 outline-none">
                    {pinnedNotes.length > 0 && (
                      <>
                        <p className="m-0 px-2.5 pt-1 text-xs font-medium text-(--text-muted)">Fijadas</p>
                        {pinnedNotes.map((n) => (
                          <button
                            key={n.id}
                            type="button"
                            onClick={() => { onSelectNote(n.id); setSwitcherOpen(false); }}
                            className={`flex min-h-10 w-full cursor-pointer flex-col items-start rounded-(--radius-control) border-0 px-2.5 py-1.5 text-left text-sm ${n.id === note?.id ? "bg-(--surface-subtle) font-semibold text-(--text-primary)" : "bg-transparent text-(--text-secondary) hover:bg-(--surface-subtle) hover:text-(--text-primary)"}`}
                          >
                            <span className="w-full truncate">{n.title || "Nota sin título"}</span>
                            {n.content && <span className="line-clamp-1 w-full text-xs font-normal text-(--text-muted)">{n.content}</span>}
                          </button>
                        ))}
                      </>
                    )}
                    {recentNotes.length > 0 && (
                      <>
                        <p className="m-0 px-2.5 pt-1.5 text-xs font-medium text-(--text-muted)">Recientes</p>
                        {recentNotes.map((n) => (
                          <button
                            key={n.id}
                            type="button"
                            onClick={() => { onSelectNote(n.id); setSwitcherOpen(false); }}
                            className={`flex min-h-10 w-full cursor-pointer flex-col items-start rounded-(--radius-control) border-0 px-2.5 py-1.5 text-left text-sm ${n.id === note?.id ? "bg-(--surface-subtle) font-semibold text-(--text-primary)" : "bg-transparent text-(--text-secondary) hover:bg-(--surface-subtle) hover:text-(--text-primary)"}`}
                          >
                            <span className="w-full truncate">{n.title || "Nota sin título"}</span>
                            {n.content && <span className="line-clamp-1 w-full text-xs font-normal text-(--text-muted)">{n.content}</span>}
                          </button>
                        ))}
                      </>
                    )}
                    {hasMoreNotes && onLoadMoreNotes && (
                      <Button
                        size="sm"
                        variant="ghost"
                        isDisabled={Boolean(loadingMoreNotes)}
                        onPress={onLoadMoreNotes}
                        className="mt-1 min-h-10 text-xs text-(--accent-primary)"
                      >
                        {loadingMoreNotes ? "Cargando…" : "Cargar más notas"}
                      </Button>
                    )}
                  </Popover.Dialog>
                </Popover.Content>
              </Popover>
            ) : dentroDeNotas ? null : (
              <span className="px-1 text-sm font-medium text-(--text-secondary)">Notas</span>
            )}

            {!dentroDeNotas && (
              <Button
                isIconOnly
                size="sm"
                variant="ghost"
                aria-label="Nueva nota"
                onPress={onCreateNote}
                className="hubly-pressable size-9 min-w-9 rounded-(--radius-pill) text-(--text-secondary) hover:bg-(--surface-subtle) hover:text-(--text-primary)"
              >
                <Icon name="mas" className="size-4" />
              </Button>
            )}
          </div>

          {note && (
            <div className="flex items-center gap-1">
              <span aria-live="polite" className={`mr-1 inline-flex items-center gap-1.5 text-xs ${saveState === "error" ? "text-(--status-danger-text)" : "text-(--text-muted)"}`}>
                {saveState === "error" ? (
                  <Button size="sm" variant="danger-soft" onPress={() => onSave(note.id, title, content)}>
                    Reintentar
                  </Button>
                ) : (
                  <>
                    <span
                      aria-hidden="true"
                      data-nota-guardado={saveState}
                      className={`size-1.5 shrink-0 rounded-full ${saveState === "saving" ? "bg-(--accent-primary)" : "bg-(--status-success-text)"}`}
                    />
                    <span className="hidden sm:inline">{SAVE_LABEL[saveState]}</span>
                  </>
                )}
              </span>

              <Button
                isIconOnly
                size="sm"
                variant="ghost"
                aria-label="Crear pendiente desde esta nota"
                onPress={() => onCreateTodoFromNote(note.id)}
                className="hubly-pressable size-9 min-w-9 rounded-(--radius-pill) text-(--text-secondary) hover:bg-(--surface-subtle) hover:text-(--text-primary)"
              >
                <Icon name="hoy" className="size-4" />
              </Button>
              <ToggleButton
                isIconOnly
                size="sm"
                variant="ghost"
                aria-label={note.isPinned ? "Quitar fijado" : "Fijar nota"}
                isSelected={note.isPinned}
                onChange={() => onTogglePin(note.id)}
                className="hubly-pressable size-9 min-w-9 rounded-(--radius-pill) text-(--text-secondary) data-[selected]:bg-(--surface-subtle) data-[selected]:text-(--text-primary)"
              >
                <Icon name="pin" className="size-4" />
              </ToggleButton>
              {note.canChangeVisibility && onChangeVisibility && (
                <Button
                  isIconOnly
                  size="sm"
                  variant="ghost"
                  aria-label={note.visibility === "workspace" ? "Hacer privada" : "Compartir con la agencia"}
                  onPress={() => onChangeVisibility(note.id, note.visibility === "workspace" ? "private" : "workspace")}
                  className="hubly-pressable size-9 min-w-9 rounded-(--radius-pill) text-(--text-secondary) hover:bg-(--surface-subtle) hover:text-(--text-primary)"
                >
                  <Icon name={note.visibility === "workspace" ? "equipo" : "candado"} className="size-4" />
                </Button>
              )}
              <ToggleButton
                isIconOnly
                size="sm"
                variant="ghost"
                aria-label={note.isArchived ? "Desarchivar nota" : "Archivar nota"}
                isSelected={note.isArchived}
                onChange={() => onToggleArchive(note.id)}
                className="hubly-pressable size-9 min-w-9 rounded-(--radius-pill) text-(--text-secondary) hover:bg-(--surface-subtle) hover:text-(--text-primary)"
              >
                <Icon name="archivar" className="size-4" />
              </ToggleButton>
            </div>
          )}
        </div>

        <div className="hubly-surface-matte flex min-h-72 grow flex-col gap-3 overflow-y-auto px-6 py-5">
          {!note ? (
            <div className="flex grow flex-col items-start justify-center gap-3">
              <p className="m-0 max-w-sm text-base leading-relaxed text-(--text-secondary)">
                Empieza una nota rápida para apuntar ideas de campaña, acuerdos con clientes o pendientes del día.
              </p>
              <Button variant="primary" size="sm" className="hubly-pressable min-h-10 rounded-(--radius-pill) px-4" onPress={onCreateNote}>
                <Icon name="mas" className="size-4" /> Nueva nota
              </Button>
            </div>
          ) : (
            <div key={note.id} className="flex grow flex-col gap-3">
              {note.visibility && (
                <p className="m-0 flex items-center gap-1.5 text-xs text-(--text-muted)">
                  <Icon name={note.visibility === "workspace" ? "equipo" : "candado"} className="size-3.5" />
                  {note.visibility === "workspace" ? "Compartida con la agencia" : "Privada · solo tú"}
                  {readOnly && " · Solo lectura"}
                </p>
              )}
              <label className="sr-only" htmlFor="nota-titulo">Título de la nota</label>
              <input
                id="nota-titulo"
                value={title}
                readOnly={readOnly}
                onChange={(event) => { setTitle(event.target.value); schedule(event.target.value, content); }}
                placeholder="Título"
                className="hubly-editor w-full border-0 bg-transparent p-0 text-lg font-medium text-(--text-primary) outline-none placeholder:text-(--text-muted)"
              />
              <label className="sr-only" htmlFor="nota-contenido">Contenido de la nota</label>
              <textarea
                id="nota-contenido"
                value={content}
                readOnly={readOnly}
                onChange={(event) => { setContent(event.target.value); schedule(title, event.target.value); }}
                placeholder="Empieza a escribir ideas, acuerdos o pendientes…"
                rows={8}
                className="hubly-editor min-h-40 w-full grow resize-none border-0 bg-transparent p-0 text-base leading-relaxed text-(--text-primary) outline-none placeholder:text-(--text-muted)"
              />
              {linkedTodos.length > 0 && (
                <ul aria-label="Pendientes de esta nota" className="m-0 flex list-none flex-wrap gap-1.5 border-t border-(--border-subtle) p-0 pt-3">
                  {linkedTodos.map((todo) => (
                    <li
                      key={todo.id}
                      className={`rounded-(--radius-pill) bg-(--surface-raised) px-2.5 py-1 text-xs ${todo.isDone ? "text-(--text-muted) line-through" : "text-(--text-secondary)"}`}
                    >
                      {todo.title} · {todo.isDone ? "Hecho" : "Pendiente"}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </section>
    );
  }

  if (!note) {
    return (
      <GlassPanel id="panel-nota" title="Nota abierta" icon="nota" onClose={onClose} variante={variante} className={className} retraso={1}>
        <div className="flex flex-col items-start gap-3 px-5 py-6">
          <p className="m-0 text-sm leading-relaxed text-(--text-secondary)">Abre una nota desde «Notas» o crea una nueva para apuntar acuerdos e ideas.</p>
          <Button variant="primary" size="sm" onPress={onCreateNote}>
            <Icon name="mas" /> Nueva nota
          </Button>
        </div>
      </GlassPanel>
    );
  }

  return (
    <GlassPanel
      id="panel-nota"
      title={note.title || "Nota sin título"}
      icon="nota"
      onClose={onClose}
      variante={variante}
      className={className}
      retraso={1}
      actions={
        <span aria-live="polite" className={`inline-flex items-center gap-1.5 text-xs ${saveState === "error" ? "text-(--status-danger-text)" : "text-(--text-muted)"}`}>
          {saveState === "error" ? (
            <Button size="sm" variant="danger-soft" onPress={() => onSave(note.id, title, content)}>
              {SAVE_LABEL.error} · Reintentar
            </Button>
          ) : (
            <>
              <span
                aria-hidden="true"
                data-nota-guardado={saveState}
                className={`size-1.5 shrink-0 rounded-full ${saveState === "saving" ? "bg-(--accent-primary)" : "bg-(--status-success-text)"}`}
              />
              <span>{SAVE_LABEL[saveState]}</span>
            </>
          )}
        </span>
      }
    >
      <div key={note.id} className="hubly-pop flex h-full flex-col gap-3 px-5 py-4">
        {note.visibility && (
          <p className="m-0 flex items-center gap-1.5 text-xs text-(--text-muted)">
            <Icon name={note.visibility === "workspace" ? "equipo" : "candado"} className="size-3.5" />
            {note.visibility === "workspace" ? "Compartida con la agencia" : "Privada: solo tú la ves"}
            {readOnly && " · Solo lectura"}
          </p>
        )}
        <label className="sr-only" htmlFor="nota-titulo">Título de la nota</label>
        <input
          id="nota-titulo"
          value={title}
          readOnly={readOnly}
          onChange={(event) => { setTitle(event.target.value); schedule(event.target.value, content); }}
          placeholder="Título"
          className="hubly-editor w-full border-0 bg-transparent p-0 text-lg font-semibold text-(--text-primary) outline-none placeholder:text-(--text-muted)"
        />
        <label className="sr-only" htmlFor="nota-contenido">Contenido de la nota</label>
        <textarea
          id="nota-contenido"
          value={content}
          readOnly={readOnly}
          onChange={(event) => { setContent(event.target.value); schedule(title, event.target.value); }}
          placeholder="Escribe aquí…"
          rows={6}
          className="hubly-editor min-h-32 w-full grow resize-none border-0 bg-transparent p-0 text-sm leading-relaxed text-(--text-secondary) outline-none placeholder:text-(--text-muted)"
        />
        {linkedTodos.length > 0 && (
          <ul aria-label="Pendientes de esta nota" className="m-0 flex list-none flex-col gap-1 border-t border-(--glass-line) p-0 pt-3">
            {linkedTodos.map((todo) => (
              <li key={todo.id} className={`text-xs ${todo.isDone ? "text-(--text-muted) line-through" : "text-(--text-secondary)"}`}>
                {todo.title} · {todo.isDone ? "Hecho" : "Pendiente"}
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap gap-2">
          {note.canChangeVisibility && onChangeVisibility && (
            <Button size="sm" variant="outline" onPress={() => onChangeVisibility(note.id, note.visibility === "workspace" ? "private" : "workspace")}>
              <Icon name={note.visibility === "workspace" ? "candado" : "compartir"} className="size-3.5" /> {note.visibility === "workspace" ? "Hacer privada" : "Compartir con la agencia"}
            </Button>
          )}
          <Button size="sm" variant="secondary" onPress={() => onCreateTodoFromNote(note.id)}>
            Crear pendiente desde esta nota
          </Button>
          <ToggleButton size="sm" variant="ghost" isSelected={note.isPinned} onChange={() => onTogglePin(note.id)} className="data-[selected]:bg-(--accent-primary-subtle) data-[selected]:text-(--accent-primary)">
            <Icon name="pin" className="size-3.5" /> {note.isPinned ? "Fijada" : "Fijar"}
          </ToggleButton>
          <ToggleButton size="sm" variant="ghost" isSelected={note.isArchived} onChange={() => onToggleArchive(note.id)}>
            <Icon name="archivar" className="size-3.5" /> {note.isArchived ? "Desarchivar" : "Archivar"}
          </ToggleButton>
        </div>
      </div>
    </GlassPanel>
  );
}
