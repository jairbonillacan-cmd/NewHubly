"use client";

import { Button } from "@heroui/react";
import { useState } from "react";
import { GlassPanel, IconButton } from "./GlassPanel";
import type { EspacioNote } from "./types";

const RECENT_LIMIT = 6;

export interface NotasPanelProps {
  notes: EspacioNote[];
  openNoteId: string | null;
  onOpen: (id: string) => void;
  onCreateNote: () => void;
  hasMoreNotes?: boolean | undefined;
  loadingMoreNotes?: boolean | undefined;
  onLoadMoreNotes?: (() => void) | undefined;
  onClose?: (() => void) | undefined;
  variante?: "glass" | "matte" | undefined;
  className?: string | undefined;
}

function NoteButton({ note, active, onOpen }: { note: EspacioNote; active: boolean; onOpen: (id: string) => void }) {
  return (
    <li>
      <Button
        variant="ghost"
        fullWidth
        onPress={() => onOpen(note.id)}
        {...(active ? { "aria-label": `${note.title || "Nota sin título"} (abierta)` } : {})}
        className={`hubly-press h-auto flex-col items-start gap-0.5 border-l-2 px-3 py-2 text-left ${active ? "border-(--accent-primary) bg-(--accent-primary-subtle)" : "border-transparent"}`}
      >
        <span className="text-sm font-semibold text-(--text-primary)">{note.title || "Nota sin título"}</span>
        {note.content && <span className="line-clamp-1 w-full text-xs font-normal text-(--text-muted)">{note.content}</span>}
      </Button>
    </li>
  );
}

/** Panel «Notas» (#75): fijadas arriba y recientes debajo; al pulsar una se abre en el panel de nota. */
export function NotasPanel({ notes, openNoteId, onOpen, onCreateNote, hasMoreNotes, loadingMoreNotes, onLoadMoreNotes, onClose, variante = "glass", className }: NotasPanelProps) {
  const [showAllRecent, setShowAllRecent] = useState(false);
  const live = notes.filter((note) => !note.isArchived);
  const pinned = live.filter((note) => note.isPinned);
  const allRecent = live.filter((note) => !note.isPinned);
  const recent = showAllRecent ? allRecent : allRecent.slice(0, RECENT_LIMIT);
  const canRevealMore = !showAllRecent && allRecent.length > RECENT_LIMIT;

  return (
    <GlassPanel
      id="panel-notas"
      title="Notas fijadas"
      icon="pin"
      onClose={onClose}
      variante={variante}
      className={className}
      retraso={2}
      actions={<IconButton icon="mas" label="Nueva nota" onPress={onCreateNote} />}
    >
      <div className="flex flex-col gap-2 p-2">
        {pinned.length === 0 ? (
          <p className="m-0 px-3 py-2 text-xs leading-relaxed text-(--text-muted)">Fija una nota para tenerla siempre a mano en Hoy.</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
            {pinned.map((note) => <NoteButton key={note.id} note={note} active={note.id === openNoteId} onOpen={onOpen} />)}
          </ul>
        )}
        {recent.length > 0 && (
          <>
            <h3 className="m-0 px-3 pt-2 text-xs font-semibold tracking-(--tracking-wider) text-(--text-muted) uppercase">Recientes</h3>
            <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
              {recent.map((note) => <NoteButton key={note.id} note={note} active={note.id === openNoteId} onOpen={onOpen} />)}
            </ul>
          </>
        )}
        {canRevealMore && (
          <Button variant="ghost" size="sm" fullWidth onPress={() => setShowAllRecent(true)} className="text-xs text-(--text-secondary)">
            Ver todas las notas cargadas ({allRecent.length})
          </Button>
        )}
        {hasMoreNotes && onLoadMoreNotes && (
          <Button
            variant="ghost"
            size="sm"
            fullWidth
            isDisabled={Boolean(loadingMoreNotes)}
            onPress={() => {
              setShowAllRecent(true);
              onLoadMoreNotes();
            }}
            className="text-xs text-(--accent-primary)"
          >
            {loadingMoreNotes ? "Cargando más notas…" : "Cargar más notas"}
          </Button>
        )}
      </div>
    </GlassPanel>
  );
}
