"use client";

import { Button } from "@heroui/react";
import { useState, type ReactNode } from "react";
import { Icon } from "./icons";
import type { EspacioNote } from "./types";

// Notas como vista propia del Hub (/hub/notas): lista con búsqueda a la izquierda y el editor a la derecha.
// En el teléfono la lista se esconde y el editor usa su propio selector de notas.

export interface NotasVistaProps {
  notes: readonly EspacioNote[];
  openNoteId: string | null;
  onOpen: (id: string) => void;
  onCreateNote: () => void;
  onVolver: () => void;
  hasMoreNotes?: boolean | undefined;
  loadingMoreNotes?: boolean | undefined;
  onLoadMoreNotes?: (() => void) | undefined;
  /** El editor de la nota abierta (NotaPanel) ya armado por el espacio. */
  editor: ReactNode;
}

/** Busca en título y contenido sin distinguir mayúsculas ni acentos. */
export function filtrarNotas(notes: readonly EspacioNote[], consulta: string): EspacioNote[] {
  const normalizar = (texto: string) => texto.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
  const q = normalizar(consulta.trim());
  if (!q) return [...notes];
  return notes.filter((nota) => normalizar(`${nota.title}\n${nota.content}`).includes(q));
}

function FilaNota({ nota, activa, onOpen }: { nota: EspacioNote; activa: boolean; onOpen: (id: string) => void }) {
  return (
    <li>
      <button
        type="button"
        aria-current={activa ? "true" : undefined}
        onClick={() => onOpen(nota.id)}
        className={`hubly-pressable flex min-h-11 w-full min-w-0 cursor-pointer flex-col gap-0.5 rounded-(--radius-control) px-3 py-2 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--focus-ring-color) ${activa ? "bg-(--surface-interactive)" : "hover:bg-(--surface-subtle)"}`}
      >
        <span className="flex w-full min-w-0 items-center gap-1.5">
          <span className="min-w-0 grow truncate text-sm font-medium text-(--text-primary)">{nota.title || "Nota sin título"}</span>
          {nota.isPinned && <Icon name="pin" className="size-3.5 shrink-0 text-(--action-primary)" />}
          {nota.isPinned && <span className="sr-only">(fijada)</span>}
        </span>
        {nota.content && <span className="line-clamp-2 w-full text-xs text-(--text-muted)">{nota.content}</span>}
      </button>
    </li>
  );
}

function Grupo({ titulo, notas, openNoteId, onOpen }: { titulo: string; notas: readonly EspacioNote[]; openNoteId: string | null; onOpen: (id: string) => void }) {
  if (notas.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <h3 className="m-0 px-3 pt-2 text-xs font-medium text-(--text-muted)">{titulo} · {notas.length}</h3>
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
        {notas.map((nota) => <FilaNota key={nota.id} nota={nota} activa={nota.id === openNoteId} onOpen={onOpen} />)}
      </ul>
    </div>
  );
}

/** Vista «Notas» del Hub: todas tus notas, buscables, con la abierta en el editor. */
export function NotasVista({ notes, openNoteId, onOpen, onCreateNote, onVolver, hasMoreNotes, loadingMoreNotes, onLoadMoreNotes, editor }: NotasVistaProps) {
  const [consulta, setConsulta] = useState("");
  const [verArchivadas, setVerArchivadas] = useState(false);
  const encontradas = filtrarNotas(notes, consulta);
  const vivas = encontradas.filter((nota) => !nota.isArchived);
  const fijadas = vivas.filter((nota) => nota.isPinned);
  const resto = vivas.filter((nota) => !nota.isPinned);
  const archivadas = encontradas.filter((nota) => nota.isArchived);
  const buscando = consulta.trim().length > 0;

  return (
    <div data-hub-vista="notas" className="flex min-h-0 grow flex-col gap-4 p-4 lg:h-full lg:p-6 lg:pl-2">
      <header className="hubly-ui-enter flex items-center gap-2">
        <Button
          isIconOnly size="sm" variant="ghost" aria-label="Volver al Hub" onPress={onVolver}
          className="hubly-pressable size-9 min-w-9 rounded-(--radius-control) bg-(--surface-subtle) text-(--text-secondary) hover:text-(--text-primary)"
        >
          <Icon name="chevron" className="size-4 rotate-180" />
        </Button>
        <div className="flex min-w-0 grow items-baseline gap-2">
          <h1 className="m-0 text-xl font-semibold tracking-(--tracking-tight) text-(--text-primary)">Notas</h1>
          <span className="text-xs text-(--text-muted)">en tu Hub</span>
        </div>
        <Button size="sm" variant="primary" className="hubly-pressable h-9 rounded-(--radius-pill) px-3.5" onPress={onCreateNote}>
          <Icon name="mas" className="size-4" />
          Nueva nota
        </Button>
      </header>

      <div className="flex min-h-0 grow flex-col gap-4 lg:flex-row lg:gap-5">
        <aside aria-label="Tus notas" className="hubly-card-squircle hubly-ui-enter hidden min-h-0 w-full shrink-0 flex-col border border-(--border-pane) lg:flex lg:w-80">
          <div className="p-2">
            <label className="flex h-10 items-center gap-2 rounded-(--radius-control) bg-(--surface-subtle) px-3 text-(--text-muted) focus-within:outline-2 focus-within:outline-(--focus-ring-color)">
              <Icon name="buscar" className="size-4 shrink-0" />
              <span className="sr-only">Buscar en tus notas</span>
              <input
                type="search"
                value={consulta}
                onChange={(event) => setConsulta(event.target.value)}
                placeholder="Buscar en tus notas"
                className="min-w-0 grow border-0 bg-transparent text-sm text-(--text-primary) outline-none placeholder:text-(--text-muted) focus-visible:outline-none"
              />
            </label>
          </div>
          <div className="flex min-h-0 grow flex-col gap-2 overflow-y-auto px-2 pb-2">
            <Grupo titulo="Fijadas" notas={fijadas} openNoteId={openNoteId} onOpen={onOpen} />
            <Grupo titulo={buscando ? "Resultados" : "Todas"} notas={resto} openNoteId={openNoteId} onOpen={onOpen} />
            {vivas.length === 0 && (
              <p className="m-0 px-3 py-4 text-sm text-(--text-secondary)">
                {buscando ? "Ninguna nota coincide con tu búsqueda." : "Todavía no tienes notas. Crea la primera con «Nueva nota»."}
              </p>
            )}
            {archivadas.length > 0 && (
              verArchivadas
                ? <Grupo titulo="Archivadas" notas={archivadas} openNoteId={openNoteId} onOpen={onOpen} />
                : (
                  <Button size="sm" variant="ghost" fullWidth className="justify-start text-xs text-(--text-secondary)" onPress={() => setVerArchivadas(true)}>
                    Ver archivadas ({archivadas.length})
                  </Button>
                )
            )}
            {hasMoreNotes && onLoadMoreNotes && (
              <Button size="sm" variant="ghost" fullWidth isDisabled={Boolean(loadingMoreNotes)} onPress={onLoadMoreNotes} className="text-xs text-(--action-primary)">
                {loadingMoreNotes ? "Cargando más notas…" : "Cargar más notas"}
              </Button>
            )}
          </div>
        </aside>

        <div data-delay="1" className="hubly-ui-enter flex min-h-96 min-w-0 grow flex-col lg:min-h-0">
          {editor}
        </div>
      </div>
    </div>
  );
}
