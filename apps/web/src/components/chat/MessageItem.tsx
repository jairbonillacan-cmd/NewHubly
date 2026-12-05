"use client";

import type { ChatMessage, ChatParticipant } from "@hubly/contracts";
import { Button, EmojiPicker, Icon, TextArea } from "@hubly/ui";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { ChatAvatar, personName, type ChatViewCommand } from "./MemberList";
import { ChatAttachmentList, ChatAttachmentSkeleton, type ChatAttachmentItem } from "./ChatAttachmentView";

const control = "min-h-11";
const EMPTY_PEOPLE_MAP = new Map<string, ChatParticipant>();
// Hora en la zona del navegador, como el resto de la app; se reutiliza el formateador por zona horaria.
let cachedTimeFormatter: { tz: string; fmt: Intl.DateTimeFormat } | null = null;
function hhmm(iso: string): string {
  const tz = typeof process !== "undefined" ? (process.env.TZ ?? "") : "";
  if (!cachedTimeFormatter || cachedTimeFormatter.tz !== tz) {
    cachedTimeFormatter = {
      tz,
      fmt: new Intl.DateTimeFormat("es-MX", { hour: "2-digit", minute: "2-digit", hour12: false }),
    };
  }
  return cachedTimeFormatter.fmt.format(new Date(iso));
}
const normalizeMentionKey = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

export const QUICK_REACTIONS = ["👍", "❤️", "😂", "🎉", "👀", "🚀"] as const;
export const LONG_PRESS_MS = 400;

export interface ChatReactionSummary {
  emoji: string;
  count?: number | undefined;
  userIds: readonly string[];
}
export interface ChatMessageView extends Omit<ChatMessage, "reactions"> {
  replyToId?: string | null | undefined;
  threadRootId?: string | null | undefined;
  threadReplyCount?: number | undefined;
  threadLastReplyAt?: string | null | undefined;
  reactions?: readonly ChatReactionSummary[] | undefined;
  mentionedUserIds?: readonly string[] | undefined;
  mentionsViewer?: boolean | undefined;
  unreadMention?: boolean | undefined;
}

export interface MessageBodySegment {
  text: string;
  isMention: boolean;
  mentionsViewer: boolean;
  userId?: string | undefined;
}

export function parseMessageMentions(
  body: string,
  people: Map<string, ChatParticipant>,
  viewerId: string,
): MessageBodySegment[] {
  if (!body.includes("@")) return [{ text: body, isMention: false, mentionsViewer: false }];
  const namedEntries = [...people.values()]
    .map((p) => ({ id: p.id, name: p.name?.trim() ?? "" }))
    .filter((p) => p.name.length > 0)
    .sort((a, b) => b.name.length - a.name.length);
  const segments: MessageBodySegment[] = [];
  let cursor = 0;
  while (cursor < body.length) {
    const atIndex = body.indexOf("@", cursor);
    if (atIndex === -1) {
      segments.push({ text: body.slice(cursor), isMention: false, mentionsViewer: false });
      break;
    }
    const prevChar = atIndex > 0 ? body[atIndex - 1]! : " ";
    if (/[\p{L}\p{N}_]/u.test(prevChar)) {
      segments.push({ text: body.slice(cursor, atIndex + 1), isMention: false, mentionsViewer: false });
      cursor = atIndex + 1;
      continue;
    }
    if (atIndex > cursor) segments.push({ text: body.slice(cursor, atIndex), isMention: false, mentionsViewer: false });
    const rest = body.slice(atIndex + 1);
    let matchedUser: { id: string; length: number } | null = null;
    for (const candidate of namedEntries) {
      const slice = rest.slice(0, candidate.name.length);
      const boundary = rest[candidate.name.length] ?? "";
      if (slice.length === candidate.name.length
          && normalizeMentionKey(slice) === normalizeMentionKey(candidate.name)
          && (!boundary || !/[\p{L}\p{N}_]/u.test(boundary))) {
        matchedUser = { id: candidate.id, length: candidate.name.length };
        break;
      }
    }
    if (matchedUser) {
      const text = body.slice(atIndex, atIndex + 1 + matchedUser.length);
      segments.push({ text, isMention: true, mentionsViewer: matchedUser.id === viewerId, userId: matchedUser.id });
      cursor = atIndex + 1 + matchedUser.length;
      continue;
    }
    const tokenMatch = /^([\p{L}\p{N}._-]+)/u.exec(rest);
    if (tokenMatch?.[1]) {
      const token = tokenMatch[1];
      const byFirstName = namedEntries.find((c) => normalizeMentionKey(c.name.split(/\s+/)[0] ?? "") === normalizeMentionKey(token));
      const uid = byFirstName?.id;
      segments.push({
        text: `@${token}`,
        isMention: true,
        mentionsViewer: uid === viewerId || normalizeMentionKey(token) === "tu",
        userId: uid,
      });
      cursor = atIndex + 1 + token.length;
    } else {
      segments.push({ text: "@", isMention: false, mentionsViewer: false });
      cursor = atIndex + 1;
    }
  }
  return segments;
}

export function messageMentionsViewer(
  entry: ChatMessageView | string,
  people: Map<string, ChatParticipant>,
  viewerId: string,
): boolean {
  if (!viewerId) return false;
  if (typeof entry === "string") {
    return parseMessageMentions(entry, people, viewerId).some((seg) => seg.isMention && seg.mentionsViewer);
  }
  if (entry.body === null) return false;
  if (entry.mentionsViewer || entry.unreadMention || entry.mentionedUserIds?.includes(viewerId)) return true;
  return parseMessageMentions(entry.body, people, viewerId).some((seg) => seg.isMention && seg.mentionsViewer);
}

export function formatMessageTime(sentAt: string, now?: Date): string {
  const timeStr = hhmm(sentAt);
  if (!now) return timeStr;
  const diffMs = now.getTime() - Date.parse(sentAt);
  if (diffMs >= 0 && diffMs < 60_000) return `Ahora · ${timeStr}`;
  const diffMin = Math.floor(diffMs / 60_000);
  return diffMin >= 1 && diffMin < 60 ? `hace ${diffMin} min · ${timeStr}` : timeStr;
}

export function applyOptimisticReaction(current: readonly ChatReactionSummary[], emoji: string, userId: string): ChatReactionSummary[] {
  const existing = current.find((item) => item.emoji === emoji);
  if (!existing) return [...current.map((item) => ({ emoji: item.emoji, userIds: [...item.userIds] })), { emoji, userIds: [userId] }];
  const hasUser = existing.userIds.includes(userId);
  return current.flatMap((item) => {
    if (item.emoji !== emoji) return [{ emoji: item.emoji, userIds: [...item.userIds] }];
    const nextUsers = hasUser ? item.userIds.filter((id) => id !== userId) : [...item.userIds, userId];
    return nextUsers.length > 0 ? [{ emoji: item.emoji, userIds: nextUsers }] : [];
  });
}

export async function executeOptimisticReaction(params: {
  current: readonly ChatReactionSummary[]; emoji: string; userId: string;
  applyState: (next: readonly ChatReactionSummary[], error: string | null) => void;
  persist: (emoji: string) => Promise<boolean | void> | boolean | void;
}): Promise<{ ok: boolean; reactions: readonly ChatReactionSummary[]; error: string | null }> {
  const snapshot = params.current.map((item) => ({ emoji: item.emoji, userIds: [...item.userIds] }));
  const optimistic = applyOptimisticReaction(snapshot, params.emoji, params.userId);
  params.applyState(optimistic, null);
  try {
    if ((await params.persist(params.emoji)) === false) throw new Error("rejected");
    return { ok: true, reactions: optimistic, error: null };
  } catch {
    const message = "No se pudo guardar la reacción.";
    params.applyState(snapshot, message);
    return { ok: false, reactions: snapshot, error: message };
  }
}

export function formatReactorNames(userIds: readonly string[], viewerId: string, people: Map<string, ChatParticipant>): string {
  const names = userIds.map((id) => (id === viewerId ? "Tú" : personName(id, people.get(id))));
  if (names.length <= 1) return names[0] ?? "";
  return names.length === 2 ? `${names[0]} y ${names[1]}` : `${names.slice(0, -1).join(", ")} y ${names.at(-1)}`;
}

export function createLongPressController(onTrigger: () => void, delayMs = LONG_PRESS_MS) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return {
    start() { if (timer !== null) clearTimeout(timer); timer = setTimeout(() => { timer = null; onTrigger(); }, delayMs); },
    cancel() { if (timer !== null) { clearTimeout(timer); timer = null; } },
  };
}

export function jumpToQuotedMessage(
  targetId: string, doc?: { getElementById: (id: string) => HTMLElement | null } | null, prefersReducedMotion = false,
): boolean {
  const rootDoc = doc ?? (typeof document !== "undefined" ? document : null);
  const element = rootDoc?.getElementById(`chat-msg-${targetId}`) ?? null;
  if (!element) return false;
  element.scrollIntoView?.({ behavior: prefersReducedMotion ? "auto" : "smooth", block: "center" });
  element.focus?.({ preventScroll: true });
  return true;
}

export interface MessageItemProps {
  entry: ChatMessageView; name: string; person?: ChatParticipant | undefined;
  people?: Map<string, ChatParticipant> | undefined; viewerId?: string | undefined;
  isOwn?: boolean; writable?: boolean; canEdit: boolean; grouped?: boolean; isNew?: boolean;
  highlighted?: boolean; now?: Date | undefined; quotedMessage?: ChatMessageView | null | undefined;
  quotedAuthorName?: string | undefined; reactions?: readonly ChatReactionSummary[] | undefined;
  /** Adjuntos con URL firmada; los metadatos sin firmar llegan en `entry.attachments` (#259). */
  signedAttachments?: readonly ChatAttachmentItem[] | undefined;
  reactionError?: string | null | undefined; initialActionsOpen?: boolean; initialPickerOpen?: boolean;
  /** Barra de acciones controlada por la lista: una abierta a la vez y cierre por clic fuera (#264). */
  actionsOpen?: boolean | undefined;
  onActionsOpenChange?: ((open: boolean) => void) | undefined;
  onCommand: (input: ChatViewCommand) => Promise<boolean>;
  onReply?: ((message: ChatMessageView) => void) | undefined;
  onOpenThread?: ((message: ChatMessageView) => void) | undefined;
  onJumpToMessage?: ((messageId: string) => void) | undefined;
  onToggleReaction?: ((messageId: string, emoji: string) => Promise<boolean | void> | boolean | void) | undefined;
}

export const MessageItem = React.memo(function MessageItem({
  entry, name, person, people, viewerId, isOwn = false, writable = true, canEdit,
  grouped = false, isNew = false, highlighted = false, now, quotedMessage, quotedAuthorName,
  reactions, signedAttachments, reactionError, initialActionsOpen = false, initialPickerOpen = false,
  actionsOpen: actionsOpenProp, onActionsOpenChange,
  onCommand, onReply, onOpenThread, onJumpToMessage, onToggleReaction,
}: MessageItemProps) {
  const effectiveViewerId = viewerId ?? (isOwn ? entry.authorId : "");
  const peopleMap = people ?? EMPTY_PEOPLE_MAP;
  const [mode, setMode] = useState<"edit" | "remove" | null>(null);
  const [busy, setBusy] = useState(false);
  const [uncontrolledActionsOpen, setUncontrolledActionsOpen] = useState(initialActionsOpen);
  const actionsOpen = actionsOpenProp ?? uncontrolledActionsOpen;
  const setActionsOpen = (open: boolean) => {
    if (onActionsOpenChange) onActionsOpenChange(open);
    else setUncontrolledActionsOpen(open);
  };
  const [pickerOpen, setPickerOpen] = useState(initialPickerOpen);
  const showPicker = pickerOpen && (actionsOpenProp === undefined || actionsOpen);
  const [pressing, setPressing] = useState(false);
  const pointerType = useRef<"touch" | "pen" | "mouse" | "">("");
  const [localReactions, setLocalReactions] = useState<readonly ChatReactionSummary[]>(reactions ?? entry.reactions ?? []);
  const [localError, setLocalError] = useState<{ emoji: string; message: string } | null>(
    reactionError ? { emoji: QUICK_REACTIONS[0], message: reactionError } : null,
  );
  const editInput = useRef<HTMLTextAreaElement>(null);
  const confirmRemove = useRef<HTMLButtonElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const actionsButton = useRef<HTMLButtonElement>(null);
  const item = useRef<HTMLLIElement>(null);
  const returnFocus = useRef(false);
  const removedHere = useRef(false);
  const longPressAction = useRef<() => void>(() => {});
  longPressAction.current = () => setActionsOpen(true);
  const longPress = useRef(createLongPressController(() => { longPressAction.current(); }));

  useEffect(() => { setLocalReactions(reactions ?? entry.reactions ?? []); }, [reactions, entry.reactions]);
  useEffect(() => { if (actionsOpenProp === false) setPickerOpen(false); }, [actionsOpenProp]);
  useEffect(() => () => longPress.current.cancel(), []);
  useEffect(() => {
    if (entry.body === null && removedHere.current) {
      removedHere.current = false;
      if (document.activeElement === document.body) item.current?.focus({ preventScroll: true });
    }
  }, [entry.body]);
  useEffect(() => {
    if (mode === "edit") editInput.current?.focus();
    if (mode === "remove") confirmRemove.current?.focus();
    if (mode === null && returnFocus.current) editButton.current?.focus();
    returnFocus.current = mode !== null;
  }, [mode]);

  async function save(command: ChatViewCommand) {
    if (busy) return;
    setBusy(true);
    try { if (await onCommand(command)) setMode(null); }
    finally { setBusy(false); }
  }

  async function triggerReaction(emoji: string) {
    if (!writable || !effectiveViewerId) return;
    await executeOptimisticReaction({
      current: localReactions, emoji, userId: effectiveViewerId,
      applyState: (next, err) => { setLocalReactions(next); setLocalError(err ? { emoji, message: err } : null); },
      persist: (chosen) => (onToggleReaction ? onToggleReaction(entry.id, chosen) : true),
    });
  }

  const replyCount = entry.threadReplyCount ?? 0;
  const quotedAuthor = quotedAuthorName
    ?? (quotedMessage ? (quotedMessage.authorId === effectiveViewerId ? "Tú" : personName(quotedMessage.authorId, peopleMap.get(quotedMessage.authorId))) : "Mensaje original");
  const quotedBody = quotedMessage === undefined ? "Mensaje original" : quotedMessage === null || quotedMessage.body === null ? "Mensaje eliminado" : quotedMessage.body;
  const displayedError = localError?.message ?? reactionError ?? null;
  const bodySegments = useMemo(
    () => (entry.body !== null ? parseMessageMentions(entry.body, peopleMap, effectiveViewerId) : []),
    [entry.body, peopleMap, effectiveViewerId],
  );
  const mentionsMe = useMemo(() => {
    if (!effectiveViewerId || entry.body === null) return false;
    if (entry.mentionsViewer || entry.unreadMention || entry.mentionedUserIds?.includes(effectiveViewerId)) return true;
    return bodySegments.some((seg) => seg.isMention && seg.mentionsViewer);
  }, [effectiveViewerId, entry.body, entry.mentionsViewer, entry.unreadMention, entry.mentionedUserIds, bodySegments]);

  return <li ref={item} id={`chat-msg-${entry.id}`} data-message-id={entry.id} tabIndex={-1}
    data-grouped={grouped ? "true" : undefined} data-highlighted={highlighted ? "true" : undefined}
    data-mentions-viewer={mentionsMe ? "true" : undefined}
    onPointerDown={(event) => {
      pointerType.current = event.pointerType;
      const inEditable = event.target instanceof Element && Boolean(event.target.closest("input, textarea, select, [contenteditable]"));
      if (mode === null && entry.body !== null && !inEditable && (event.pointerType === "touch" || event.pointerType === "pen")) {
        longPress.current.start();
        setPressing(true);
      }
    }}
    onPointerUp={() => { longPress.current.cancel(); setPressing(false); }}
    onPointerCancel={() => { longPress.current.cancel(); setPressing(false); }}
    onPointerLeave={() => { longPress.current.cancel(); setPressing(false); }}
    // En táctil la pulsación larga abre nuestra barra: sin el menú nativo del sistema (salvo en campos de texto o retirados, #264).
    onContextMenu={(event) => {
      const inEditable = event.target instanceof Element && Boolean(event.target.closest("input, textarea, select, [contenteditable]"));
      if (mode === null && entry.body !== null && !inEditable && (pointerType.current === "touch" || pointerType.current === "pen")) {
        event.preventDefault();
      }
    }}
    onKeyDown={(event) => {
      if (event.key !== "Escape" || !(showPicker || actionsOpen)) return;
      // Al cerrar la barra con Escape, el foco vuelve a «Más acciones del mensaje» en vez de perderse en el body.
      event.preventDefault(); event.stopPropagation();
      setPickerOpen(false); setActionsOpen(false);
      actionsButton.current?.focus();
    }}
    className={`group relative flex gap-3 rounded-xl px-2 outline-none transition-colors duration-(--motion-fast) ease-(--motion-ease) focus-visible:ring-2 focus-visible:ring-(--focus-ring-color) motion-reduce:transition-none ${grouped ? "min-h-10 py-1.5" : "py-2.5"} ${highlighted ? "bg-(--accent-primary-subtle) ring-1 ring-(--accent-primary)" : mentionsMe ? "bg-(--accent-primary-subtle) shadow-[inset_2px_0_0_var(--accent-primary)]" : ""} ${isNew ? "hubly-chat-msg-enter" : ""} ${pressing ? "select-none" : ""}`}>
    {grouped ? <span className="flex w-8 shrink-0 items-baseline justify-center pt-0.5">
      <time dateTime={entry.sentAt} className="text-xs text-(--text-muted)" suppressHydrationWarning>{hhmm(entry.sentAt)}</time>
    </span> : <ChatAvatar person={person} fallbackName={isOwn ? "Tú" : undefined} />}
    <div className="min-w-0 grow pr-9">
      {!grouped && <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="text-sm font-semibold">{name}</span>
        <time dateTime={entry.sentAt} className="text-xs text-(--text-muted)" suppressHydrationWarning>{formatMessageTime(entry.sentAt, now)}</time>
        {entry.editedAt && entry.body !== null && <span className="text-xs text-(--text-muted)">Editado</span>}
      </div>}
      {grouped && entry.editedAt && entry.body !== null && <span className="text-xs text-(--text-muted)">Editado</span>}
      {entry.replyToId && <button type="button" onClick={() => onJumpToMessage?.(entry.replyToId!)} aria-label={`Ir al mensaje citado de ${quotedAuthor}`}
        className="my-1 flex max-w-full cursor-pointer items-center gap-2 rounded-lg border-l-2 border-(--accent-primary) bg-(--surface-sunken) px-2.5 py-1 text-left text-xs text-(--text-secondary) hover:bg-(--glass-hover) focus-visible:outline-2 focus-visible:outline-(--focus-ring-color)">
        <span className="shrink-0 font-semibold text-(--text-primary)">{quotedAuthor}</span>
        <span className="truncate">{quotedBody}</span>
      </button>}
      {mode === "edit" && entry.body !== null ? <form className="mt-2 space-y-2" onSubmit={(event) => {
        event.preventDefault();
        const body = String(new FormData(event.currentTarget).get("body") ?? "");
        void save({ kind: "edit", conversationId: entry.conversationId, messageId: entry.id, body });
      }}>
        <TextArea ref={editInput} aria-label="Editar mensaje" name="body" fullWidth defaultValue={entry.body} required maxLength={4000}
          onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setMode(null); } }} />
        <Button type="submit" variant="primary" size="sm" className={control} isPending={busy}>Guardar</Button>
        <Button variant="ghost" size="sm" className={control} onPress={() => setMode(null)}>Cancelar</Button>
      </form> : <p className={`text-sm wrap-anywhere whitespace-pre-wrap ${entry.body === null ? "text-(--text-muted) italic" : ""}`}>
        {entry.body === null ? "Mensaje eliminado" : bodySegments.map((seg, idx) => seg.isMention ? (
          <mark key={idx} data-mention={seg.mentionsViewer ? "viewer" : "member"}
            className={`rounded px-1 font-semibold ${seg.mentionsViewer ? "border border-(--accent-primary) bg-(--accent-primary-subtle) text-(--accent-primary)" : "bg-(--accent-primary-subtle) text-(--accent-primary)"}`}>
            {seg.text}
          </mark>
        ) : seg.text)}
      </p>}
      {entry.body !== null && (
        signedAttachments?.length
          ? <ChatAttachmentList attachments={signedAttachments} />
          : signedAttachments === undefined && entry.attachments?.length
            ? <ChatAttachmentSkeleton items={entry.attachments} />
            : null
      )}
      {localReactions.length > 0 && entry.body !== null && <div role="group" aria-label={`Reacciones del mensaje de ${name}`} className="mt-1.5 flex flex-wrap items-center gap-1.5">
        {localReactions.map(({ emoji, userIds }) => {
          const reactedByMe = userIds.includes(effectiveViewerId);
          const who = formatReactorNames(userIds, effectiveViewerId, peopleMap);
          return <button key={emoji} type="button" disabled={!writable} aria-pressed={reactedByMe}
            aria-label={`${emoji} ${userIds.length}, reaccionaron: ${who}`} title={`${emoji} · ${who}`} onClick={() => void triggerReaction(emoji)}
            className={`inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors duration-(--motion-fast) ease-(--motion-ease) motion-reduce:transition-none ${reactedByMe ? "border-(--accent-primary) bg-(--accent-primary-subtle) text-(--accent-primary)" : "border-(--border-subtle) bg-(--surface-raised) text-(--text-secondary) hover:bg-(--glass-hover)"}`}>
            <span aria-hidden="true">{emoji}</span><span>{userIds.length}</span><span className="sr-only">Reaccionaron: {who}</span>
          </button>;
        })}
      </div>}
      {displayedError && <div role="alert" className="mt-1.5 flex flex-wrap items-center gap-2 rounded-xl bg-(--status-danger-bg) px-2.5 py-1 text-xs text-(--status-danger-text)">
        <span>{displayedError}</span>
        <Button size="sm" variant="ghost" className="min-h-8 text-xs" onPress={() => void triggerReaction(localError?.emoji ?? QUICK_REACTIONS[0])}>Reintentar reacción</Button>
      </div>}
      {replyCount > 0 && entry.body !== null && <div className="mt-1.5 flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" className="min-h-8 text-xs" onPress={() => onOpenThread?.(entry)}>
          {`${replyCount} ${replyCount === 1 ? "respuesta" : "respuestas"} · Ver hilo`}
        </Button>
        {entry.threadLastReplyAt && <time dateTime={entry.threadLastReplyAt} className="text-xs text-(--text-muted)" suppressHydrationWarning>Última a las {hhmm(entry.threadLastReplyAt)}</time>}
      </div>}
      {/* Una sola entrada por mensaje (teclado, toque o ratón): abre la barra completa bajo el mensaje.
          En escritorio el botón solo se ve al pasar el ratón o con el foco dentro; no ocupa espacio. */}
      {entry.body !== null && mode === null && <Button ref={actionsButton} isIconOnly size="sm" variant="ghost"
        aria-label={`Más acciones del mensaje de ${name}`} aria-expanded={actionsOpen || showPicker}
        onPress={() => { const open = actionsOpen || showPicker; setPickerOpen(false); setActionsOpen(!open); }}
        className={`absolute top-0.5 right-1 min-h-10 min-w-10 ${actionsOpen || showPicker ? "" : "lg:opacity-0 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100"}`}>
        <Icon name="chevron"
          className={`transition-transform duration-(--motion-fast) ease-(--motion-ease) motion-reduce:transition-none ${actionsOpen || showPicker ? "rotate-180" : ""}`} />
      </Button>}
      {entry.body !== null && mode === null && <div role="toolbar" aria-label={`Acciones del mensaje de ${name}`}
        data-actions-open={actionsOpen || showPicker ? "true" : undefined}
        className={`flex-wrap items-center gap-1 ${actionsOpen || showPicker ? "mt-1 flex" : "hidden"}`}>
        {writable && QUICK_REACTIONS.map((emoji) => {
          const reacted = localReactions.some((r) => r.emoji === emoji && r.userIds.includes(effectiveViewerId));
          return <button key={emoji} type="button" aria-label={`Reaccionar con ${emoji}`} aria-pressed={reacted} onClick={() => void triggerReaction(emoji)}
            className="flex min-h-8 min-w-8 cursor-pointer items-center justify-center rounded-lg border border-(--border-subtle) bg-(--surface-raised) px-1.5 text-sm hover:bg-(--glass-hover) focus-visible:outline-2 focus-visible:outline-(--focus-ring-color)">
            <span aria-hidden="true">{emoji}</span>
          </button>;
        })}
        {writable && <Button variant="ghost" size="sm" className={control} aria-label="Más emojis" aria-expanded={showPicker} onPress={() => setPickerOpen((prev) => !prev)}>Más emojis</Button>}
        {writable && <Button variant="ghost" size="sm" className={control} onPress={() => onReply?.(entry)}>Responder</Button>}
        <Button variant="ghost" size="sm" className={control} onPress={() => onOpenThread?.(entry)}>Abrir hilo</Button>
        {canEdit && <>
          <Button ref={editButton} variant="ghost" size="sm" className={control} onPress={() => setMode("edit")}><Icon name="lapiz" /> Editar</Button>
          <Button variant="ghost" size="sm" className={control} onPress={() => setMode("remove")}>Retirar</Button>
        </>}
      </div>}
      {showPicker && entry.body !== null && mode === null && <div className="mt-1">
        <EmojiPicker onSelect={(emoji) => { setPickerOpen(false); actionsButton.current?.focus(); void triggerReaction(emoji); }}
          onClose={() => { setPickerOpen(false); actionsButton.current?.focus(); }} />
      </div>}
      {canEdit && entry.body !== null && mode === "remove" && <div className="flex flex-wrap gap-2">
        <Button ref={confirmRemove} variant="danger-soft" size="sm" className={control} isPending={busy}
          onPress={() => { removedHere.current = true; void save({ kind: "remove", conversationId: entry.conversationId, messageId: entry.id }); }}>Confirmar retiro</Button>
        <Button variant="ghost" size="sm" className={control} onPress={() => setMode(null)}>Cancelar</Button>
      </div>}
    </div>
  </li>;
});
