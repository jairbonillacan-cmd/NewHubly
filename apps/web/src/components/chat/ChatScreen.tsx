"use client";

import type { ChatCommandResult, ChatConversation, ChatMessage, ChatParticipant, ChatReactionSummary } from "@hubly/contracts";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChatView, type BrowserNotificationPermission, type ChatViewCommand } from "./ChatView";
import { readBrowserNotificationPermission } from "./ConversationHeader";
import { conversationName, personName } from "./MemberList";
import { messageMentionsViewer } from "./MessageItem";
import { type ComposerAttachmentDraft, uploadComposerAttachments } from "./Composer";
import { type ChatAttachmentItem, fetchChatAttachmentsByMessage } from "./ChatAttachmentView";
import { CHAT_POLL_MS, conversationsEqual, incomingChatNotice, incomingMainMessages, mergeChatMessages, startChatPolling } from "./sync";
import { formatDocumentTitleWithMentions, syncDocumentTitleMentions } from "./title-mentions";
import { ChatRequestError, chatTransport, resolveChatPollIntervalMs } from "./transport";

export { formatDocumentTitleWithMentions, syncDocumentTitleMentions };

export interface ChatScreenProps {
  workspaceId: string;
  workspaceName: string;
  userId: string;
  role: ChatParticipant["role"];
  initiallyUnread?: boolean;
  initialUnreadMentions?: number;
  onUnreadMentionsChange?: (count: number) => void;
  /** Quién escribe en la conversación abierta (sin la propia persona). Se conecta al compositor al integrar su PR. */
  onTypingUsersChange?: (userIds: readonly string[]) => void;
}

export function discountUnreadMentions(params: {
  unreadMentionIds: ReadonlySet<string>;
  extraUnreadMentions: number;
  readMessageIds: readonly string[];
}): { unreadMentionIds: ReadonlySet<string>; extraUnreadMentions: number } {
  if (params.readMessageIds.length === 0) {
    return {
      unreadMentionIds: params.unreadMentionIds,
      extraUnreadMentions: params.extraUnreadMentions,
    };
  }
  let changed = false;
  let extraDiscount = 0;
  const next = new Set(params.unreadMentionIds);
  for (const id of params.readMessageIds) {
    if (next.delete(id)) {
      changed = true;
    } else {
      extraDiscount += 1;
    }
  }
  return {
    unreadMentionIds: changed ? next : params.unreadMentionIds,
    extraUnreadMentions: Math.max(0, params.extraUnreadMentions - extraDiscount),
  };
}

export function notifyHiddenTabMention(params: {
  authorName: string;
  conversationTitle: string;
  body: string;
  visibilityState?: DocumentVisibilityState | undefined;
  permission?: BrowserNotificationPermission | undefined;
  explicitlyEnabled?: boolean | undefined;
  createNotification?: ((title: string, options: { body: string; tag?: string }) => unknown) | undefined;
  messageId?: string | undefined;
}): boolean {
  if (params.visibilityState !== "hidden") return false;
  if (params.permission !== "granted") return false;
  if (params.explicitlyEnabled === false) return false;
  const title = `${params.authorName} te mencionó en ${params.conversationTitle}`;
  const options: { body: string; tag?: string } = {
    body: params.body,
    ...(params.messageId ? { tag: `hubly-mention-${params.messageId}` } : {}),
  };
  if (params.createNotification) {
    params.createNotification(title, options);
    return true;
  }
  if (typeof window !== "undefined" && "Notification" in window && typeof window.Notification === "function") {
    new window.Notification(title, options);
    return true;
  }
  return false;
}

/** Borrador por conversación; `mentions` son los ids elegidos en el desplegable de @menciones. */
interface Draft { text: string; key?: string; sending: boolean; failed: boolean; mentions?: string[] }
const emptyDraft: Draft = { text: "", sending: false, failed: false };
const noMentions: string[] = [];

/** Menciones que viajan con el envío: personas del directorio cuyo «@Nombre» sigue en el texto. */
export function mentionsToSend(mentions: readonly string[], people: readonly ChatParticipant[], body: string): string[] {
  return mentions.filter((personId) => {
    const person = people.find((entry) => entry.id === personId);
    return person !== undefined && body.includes(`@${personName(person.id, person)}`);
  });
}

/** Borrador tras un envío: vacío si salió bien; si falló, conserva texto, clave de reintento y menciones. */
export function draftAfterSend(text: string, key: string, mentions: readonly string[], ok: boolean): Draft {
  return ok ? emptyDraft : { text, key, sending: false, failed: true, mentions: [...mentions] };
}

/** El envío exige texto: los adjuntos no viajan solos (el contrato y la función de BD requieren cuerpo). */
export function sendWithoutBodyNotice(attachmentCount: number): string | null {
  return attachmentCount > 0 ? "Escribe un mensaje para enviar los archivos adjuntos." : null;
}

/** Estado de progreso de subida aislado por conversación: cambiar de conversación no bloquea a otra (#259). */
export function setConversationUploadProgress(
  map: Readonly<Record<string, number>>, conversationId: string, progress: number | null,
): Record<string, number> {
  if (progress === null) {
    if (!(conversationId in map)) return { ...map };
    const next = { ...map };
    delete next[conversationId];
    return next;
  }
  return { ...map, [conversationId]: progress };
}
const displayError = (error: unknown) => error instanceof ChatRequestError ? error.message : "Se interrumpió la conexión con el chat.";
/** Las URLs firmadas de los adjuntos viven 1 h; se renuevan a los 45 min con la conversación abierta. */
const ATTACHMENT_URLS_REFRESH_MS = 45 * 60_000;
const hasStatus = (error: unknown, status: number) => error instanceof ChatRequestError && error.status === status;

export function ChatScreen({
  workspaceId, workspaceName, userId, role, initiallyUnread = false,
  initialUnreadMentions = 0, onUnreadMentionsChange, onTypingUsersChange,
}: ChatScreenProps) {
  const api = useMemo(() => chatTransport(workspaceId), [workspaceId]);
  const [unreadOnly, setUnreadOnly] = useState(initiallyUnread);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [conversations, setConversations] = useState<ChatConversation[]>([]);
  const [people, setPeople] = useState<ChatParticipant[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [before, setBefore] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [accessLost, setAccessLost] = useState(false);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [directoryError, setDirectoryError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [listReady, setListReady] = useState(false);
  const [unreadMentionIds, setUnreadMentionIds] = useState<ReadonlySet<string>>(() => new Set());
  const [extraUnreadMentions, setExtraUnreadMentions] = useState<number>(() => Math.max(0, initialUnreadMentions));
  const [notificationPermission, setNotificationPermission] = useState<BrowserNotificationPermission>(
    () => readBrowserNotificationPermission(),
  );
  const notificationsExplicitlyEnabled = useRef(false);
  const notifiedMentionIds = useRef(new Set<string>());
  const peopleRef = useRef<ChatParticipant[]>([]);
  const messagesRef = useRef<ChatMessage[]>([]);
  // Adjuntos ya pedidos (o en camino) y edad del último lote firmado, para no pedir en cada sondeo.
  const attachmentRequests = useRef(new Set<string>());
  const attachmentsFetchedAt = useRef(0);
  const attachmentRetryAt = useRef(0);
  const uploadingConversations = useRef(new Set<string>());
  const announced = useRef(0);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const readRetryAt = useRef(new Map<string, number>());
  const active = useRef<string | null>(null);
  const bootstrapped = useRef(false);
  const directoryAt = useRef(0);
  const directoryController = useRef<AbortController | null>(null);
  const refresh = useRef<() => void>(() => {});
  const selection = useRef<AbortController | null>(null);
  const older = useRef<AbortController | null>(null);
  const readThrough = useRef(new Map<string, number>());
  const sending = useRef(new Set<string>());
  const mutations = useRef(new Set<AbortController>());
  // Social (ADR 0012): reacciones por mensaje, menciones del servidor, hilo abierto, cita y «escribiendo».
  const [reactionsByMessage, setReactionsByMessage] = useState<Record<string, ChatReactionSummary[]>>({});
  const [serverMentionIds, setServerMentionIds] = useState<ReadonlySet<string>>(() => new Set());
  const [threadRootId, setThreadRootId] = useState<string | null>(null);
  const [replyingToId, setReplyingToId] = useState<string | null>(null);
  // Pendiente de conectar al compositor (PR del compositor): quién escribe y el aviso con enfriamiento.
  const [typingUserIds, setTypingUserIds] = useState<readonly string[]>([]);
  // Adjuntos (#259): borradores, progreso, errores y reintentos aislados por conversación, y URLs firmadas por mensaje.
  const [attachmentDrafts, setAttachmentDrafts] = useState<Record<string, ComposerAttachmentDraft[]>>({});
  const [signedAttachments, setSignedAttachments] = useState<Record<string, ChatAttachmentItem[]>>({});
  const [uploadProgressByConversation, setUploadProgressByConversation] = useState<Record<string, number>>({});
  const [attachmentErrorByConversation, setAttachmentErrorByConversation] = useState<Record<string, string | null>>({});
  const [failedUploadByConversation, setFailedUploadByConversation] = useState<Record<string, { messageId: string; drafts: ComposerAttachmentDraft[] } | null>>({});
  const locallyReadMentionIds = useRef(new Set<string>());
  const typingSentAt = useRef(0);
  const draft = currentId ? drafts[currentId] ?? emptyDraft : emptyDraft;
  const mentionIds = useMemo(
    () => serverMentionIds.size ? new Set([...serverMentionIds, ...unreadMentionIds]) : unreadMentionIds,
    [serverMentionIds, unreadMentionIds],
  );
  const unreadMentionsCount = extraUnreadMentions + mentionIds.size;

  useEffect(() => {
    peopleRef.current = people;
  }, [people]);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    return syncDocumentTitleMentions(document, unreadMentionsCount);
  }, [unreadMentionsCount]);

  const onUnreadMentionsChangeRef = useRef(onUnreadMentionsChange);
  onUnreadMentionsChangeRef.current = onUnreadMentionsChange;
  const onTypingUsersChangeRef = useRef(onTypingUsersChange);
  onTypingUsersChangeRef.current = onTypingUsersChange;

  useEffect(() => {
    onUnreadMentionsChangeRef.current?.(unreadMentionsCount);
  }, [unreadMentionsCount]);

  useEffect(() => {
    onTypingUsersChangeRef.current?.(typingUserIds);
  }, [typingUserIds]);

  const requestNotificationPermission = useCallback(async () => {
    if (
      typeof window === "undefined"
      || !("Notification" in window)
      || typeof window.Notification?.requestPermission !== "function"
    ) {
      setNotificationPermission("unsupported");
      return "unsupported" as const;
    }
    const result = await window.Notification.requestPermission();
    setNotificationPermission(result);
    if (result === "granted") {
      notificationsExplicitlyEnabled.current = true;
    }
    return result;
  }, []);

  useEffect(() => () => {
    clearTimeout(noticeTimer.current);
    older.current?.abort();
    directoryController.current?.abort();
    for (const controller of mutations.current) controller.abort();
  }, []);

  const select = useCallback((id: string | null) => {
    if (active.current === id) return;
    selection.current?.abort();
    older.current?.abort();
    older.current = null;
    active.current = id;
    setCurrentId(id);
    setMessages([]);
    setBefore(null);
    setLoadingOlder(false);
    setLoading(id !== null);
    setActionError(null);
    setNotice(null);
    setReactionsByMessage({});
    setThreadRootId(null);
    setReplyingToId(null);
    setTypingUserIds([]);
    announced.current = 0;
    setSignedAttachments({});
    attachmentRequests.current.clear();
    attachmentsFetchedAt.current = 0;
    attachmentRetryAt.current = 0;
  }, []);

  const handleFatalAccess = useCallback((error: unknown) => {
    setAccessLost(true);
    setConversations([]);
    setPeople([]);
    setDrafts({});
    setAttachmentDrafts({});
    setSignedAttachments({});
    uploadingConversations.current.clear();
    setUploadProgressByConversation({});
    setAttachmentErrorByConversation({});
    setFailedUploadByConversation({});
    readThrough.current.clear();
    select(null);
    if (hasStatus(error, 401)) window.location.assign("/login");
  }, [select]);

  const loadDirectory = useCallback(async (externalSignal?: AbortSignal) => {
    directoryController.current?.abort();
    const controller = new AbortController();
    directoryController.current = controller;
    if (externalSignal) {
      if (externalSignal.aborted) return;
      externalSignal.addEventListener("abort", () => controller.abort(), { once: true });
    }
    try {
      const directory = await api.directory(controller.signal);
      if (controller.signal.aborted) return;
      setPeople(directory);
      setDirectoryError(null);
      directoryAt.current = Date.now();
    } catch (error) {
      if (controller.signal.aborted) return;
      if (hasStatus(error, 401) || hasStatus(error, 404)) {
        setConnectionError(displayError(error));
        handleFatalAccess(error);
        return;
      }
      setDirectoryError(
        error instanceof ChatRequestError ? error.message : "No se pudo cargar el directorio del equipo.",
      );
    }
  }, [api, handleFatalAccess]);

  /** Pide en un solo lote las URLs firmadas de los adjuntos de los mensajes que aún no se han pedido (#259). */
  const ensureSignedAttachments = useCallback(async (conversationId: string, candidates: readonly ChatMessage[]) => {
    const pending = candidates.filter((entry) => entry.attachments?.length && !attachmentRequests.current.has(entry.id)).slice(0, 50);
    if (pending.length === 0 || Date.now() < attachmentRetryAt.current) return;
    for (const entry of pending) attachmentRequests.current.add(entry.id);
    try {
      const byMessage = await fetchChatAttachmentsByMessage({
        workspaceId, conversationId, messageIds: pending.map((entry) => entry.id),
      });
      if (active.current !== conversationId) return;
      // Cada mensaje pedido queda resuelto (aunque sea []): evita «Cargando adjuntos…» infinito si algún objeto ya fue purgado.
      const resolved: Record<string, ChatAttachmentItem[]> = {};
      for (const entry of pending) resolved[entry.id] = byMessage[entry.id] ?? [];
      setSignedAttachments((previous) => ({ ...previous, ...resolved }));
      attachmentsFetchedAt.current = Date.now();
      attachmentRetryAt.current = 0;
    } catch {
      // Sin cortar el sondeo del chat: se reintenta en un ciclo posterior.
      for (const entry of pending) attachmentRequests.current.delete(entry.id);
      if (active.current === conversationId) attachmentRetryAt.current = Date.now() + CHAT_POLL_MS * 3;
    }
  }, [workspaceId]);

  const revokeConversation = useCallback((id: string, reason: string) => {
    setDrafts((previous) => Object.fromEntries(Object.entries(previous).filter(([key]) => key !== id)));
    setAttachmentDrafts((previous) => Object.fromEntries(Object.entries(previous).filter(([key]) => key !== id)));
    uploadingConversations.current.delete(id);
    setUploadProgressByConversation((previous) => setConversationUploadProgress(previous, id, null));
    setAttachmentErrorByConversation((previous) => Object.fromEntries(Object.entries(previous).filter(([key]) => key !== id)));
    setFailedUploadByConversation((previous) => Object.fromEntries(Object.entries(previous).filter(([key]) => key !== id)));
    readThrough.current.delete(id);
    select(null);
    setActionError(reason);
  }, [select]);

  useEffect(() => {
    if (accessLost) return;
    const controller = new AbortController();
    selection.current = controller;
    const { signal } = controller;
    let cursor = 0;
    let latestNumber = 0;
    let loaded = !currentId;

    // Se solicita el directorio al montar en paralelo con la carga inicial.
    if (directoryAt.current === 0 && !document.hidden) {
      void loadDirectory(signal);
    }

    async function update() {
      try {
        if (!bootstrapped.current) {
          await api.bootstrap(signal);
          if (signal.aborted) return false;
          bootstrapped.current = true;
        }
        if (currentId && !loaded) {
          const page = await api.history(currentId, null, signal).catch((error: unknown) => {
            if (!hasStatus(error, 404)) throw error;
            return null;
          });
          if (signal.aborted) return false;
          if (!page) {
            revokeConversation(currentId, "La conversación ya no está disponible.");
            return false;
          }
          cursor = page.conversation.changeCursor;
          latestNumber = page.messages.at(-1)?.number ?? 0;
          setMessages(page.messages);
          setBefore(page.before);
          loaded = true;
          void ensureSignedAttachments(currentId, page.messages);
        }
        const update = await api.sync(currentId, cursor, signal);
        if (signal.aborted) return false;
        setConversations((previous) => (conversationsEqual(previous, update.conversations) ? previous : update.conversations));
        setListReady(true);
        if (currentId && !update.conversationAvailable) {
          revokeConversation(currentId, "La conversación ya no está disponible.");
          return false;
        }
        cursor = update.after;
        if (update.unreadMentions) {
          // El servidor manda; se ocultan las que ya se marcaron aquí hasta que el servidor deje de enviarlas.
          const reported = new Set(update.unreadMentions.map((entry) => entry.messageId));
          for (const id of locallyReadMentionIds.current) if (!reported.has(id)) locallyReadMentionIds.current.delete(id);
          for (const id of locallyReadMentionIds.current) reported.delete(id);
          setServerMentionIds(reported);
          setExtraUnreadMentions(0);
        }
        const typing = update.typingUserIds ?? [];
        setTypingUserIds((previous) => previous.join() === typing.join() ? previous : typing);
        const reactions = update.reactions;
        if (reactions && Object.keys(reactions).length) setReactionsByMessage((previous) => ({ ...previous, ...reactions }));
        if (update.changes.length) {
          const previousLatest = latestNumber;
          setMessages((previous) => mergeChatMessages(previous, update.changes));
          if (currentId) void ensureSignedAttachments(currentId, update.changes);
          const incomingItems = incomingMainMessages(update.changes, previousLatest, userId);
          const incoming = incomingItems.length;
          latestNumber = Math.max(latestNumber, ...update.changes.map((item) => item.number));
          if (incoming) {
            announced.current += incoming;
            clearTimeout(noticeTimer.current);
            setNotice(incomingChatNotice(announced.current));
            const peopleMap = new Map(peopleRef.current.map((person) => [person.id, person]));
            const mentionItems = incomingItems.filter((item) => messageMentionsViewer(item, peopleMap, userId));
            if (mentionItems.length > 0) {
              setUnreadMentionIds((previous) => {
                const next = new Set(previous);
                for (const item of mentionItems) next.add(item.id);
                return next;
              });
              for (const item of mentionItems) {
                if (notifiedMentionIds.current.has(item.id)) continue;
                const conv = update.conversations.find((entry) => entry.id === item.conversationId);
                const convTitle = conv ? conversationName(conv, peopleMap) : workspaceName;
                const authorName = personName(item.authorId, peopleMap.get(item.authorId));
                if (
                  notifyHiddenTabMention({
                    authorName,
                    conversationTitle: convTitle,
                    body: item.body ?? "",
                    visibilityState: typeof document !== "undefined" ? document.visibilityState : "visible",
                    permission: readBrowserNotificationPermission(),
                    explicitlyEnabled: notificationsExplicitlyEnabled.current,
                    messageId: item.id,
                  })
                ) {
                  notifiedMentionIds.current.add(item.id);
                }
              }
            }
          }
        }
        setLoading(false);
        setConnectionError(null);
        // Las URLs firmadas caducan a la hora; con la conversación abierta se renuevan antes.
        // Además se reintentan lotes fallidos o pendientes (>50 mensajes) en los ciclos de sondeo.
        if (attachmentsFetchedAt.current > 0 && Date.now() - attachmentsFetchedAt.current > ATTACHMENT_URLS_REFRESH_MS
          && messagesRef.current.some((entry) => entry.attachments?.length)) {
          attachmentsFetchedAt.current = Date.now();
          attachmentRequests.current.clear();
        }
        if (currentId && messagesRef.current.some((entry) => entry.attachments?.length && !attachmentRequests.current.has(entry.id))) {
          void ensureSignedAttachments(currentId, messagesRef.current);
        }
        if (Date.now() - directoryAt.current >= 30_000 && !document.hidden) {
          void loadDirectory(signal);
        }
        return update.hasMore;
      } catch (error) {
        if (signal.aborted) return false;
        setListReady(true);
        setConnectionError(displayError(error));
        if (hasStatus(error, 401) || hasStatus(error, 404)) {
          poll.stop();
          handleFatalAccess(error);
        }
        return false;
      }
    }
    const poll = startChatPolling(update, window, document, () => resolveChatPollIntervalMs({
      hasOpenConversation: currentId !== null, visibilityState: document.visibilityState,
    }));
    refresh.current = poll.refresh;
    return () => {
      controller.abort();
      poll.stop();
    };
  }, [accessLost, api, currentId, ensureSignedAttachments, handleFatalAccess, loadDirectory, revokeConversation, select, userId, workspaceName]);

  const runCommand = useCallback(async (input: ChatViewCommand): Promise<ChatCommandResult | null> => {
    const controller = new AbortController();
    mutations.current.add(controller);
    setActionError(null);
    try {
      const result = await api.command({ ...input, workspaceId }, controller.signal);
      if (input.kind === "createChannel" || input.kind === "openDirect") select(result.conversationId);
      if (input.kind === "send" && result.message && active.current === result.conversationId) {
        const message = result.message;
        setMessages((previous) => mergeChatMessages(previous, [message]));
      }
      refresh.current();
      return result;
    } catch (error) {
      if (!controller.signal.aborted) {
        setActionError(displayError(error));
        if (hasStatus(error, 401) || hasStatus(error, 404)) refresh.current();
      }
      return null;
    } finally {
      mutations.current.delete(controller);
    }
  }, [api, select, workspaceId]);

  const submit = useCallback(async (input: ChatViewCommand): Promise<boolean> => {
    return (await runCommand(input)) !== null;
  }, [runCommand]);

  /** Sube los adjuntos del compositor contra el mensaje ya enviado y guarda sus URLs firmadas (#259). */
  async function uploadMessageAttachments(conversationId: string, messageId: string, drafts: readonly ComposerAttachmentDraft[]) {
    uploadingConversations.current.add(conversationId);
    setUploadProgressByConversation((previous) => setConversationUploadProgress(previous, conversationId, 0));
    setAttachmentErrorByConversation((previous) => ({ ...previous, [conversationId]: null }));
    try {
      const signed = await uploadComposerAttachments({
        workspaceId, conversationId, messageId, attachments: drafts, onProgress: (pct) => {
          setUploadProgressByConversation((previous) => setConversationUploadProgress(previous, conversationId, pct));
        },
      });
      const sentIds = new Set(drafts.map((item) => item.id));
      setAttachmentDrafts((previous) => ({
        ...previous, [conversationId]: (previous[conversationId] ?? []).filter((item) => !sentIds.has(item.id)),
      }));
      setFailedUploadByConversation((previous) => ({ ...previous, [conversationId]: null }));
      if (active.current === conversationId) {
        setSignedAttachments((previous) => ({ ...previous, ...(signed.length > 0 ? { [messageId]: signed } : {}) }));
        refresh.current();
      }
    } catch (error) {
      // El mensaje ya viajó: se explica con claridad y los borradores se conservan por conversación para reintentar.
      const detail = error instanceof Error && error.message ? error.message : "No se pudieron subir los archivos adjuntos.";
      setAttachmentErrorByConversation((previous) => ({ ...previous, [conversationId]: `El mensaje se envió, pero ocurrió un error con los adjuntos: ${detail}` }));
      setFailedUploadByConversation((previous) => ({ ...previous, [conversationId]: { messageId, drafts: [...drafts] } }));
    } finally {
      uploadingConversations.current.delete(conversationId);
      setUploadProgressByConversation((previous) => setConversationUploadProgress(previous, conversationId, null));
    }
  }

  /** Reintenta la subida fallida de la conversación activa; solo los adjuntos que siguen en el compositor. */
  function retryAttachmentUpload() {
    const conversationId = currentId;
    const failed = conversationId ? failedUploadByConversation[conversationId] ?? null : null;
    if (!conversationId || !failed || uploadingConversations.current.has(conversationId)) return;
    const currentIds = new Set((attachmentDrafts[conversationId] ?? []).map((item) => item.id));
    const drafts = failed.drafts.filter((item) => currentIds.has(item.id));
    if (drafts.length === 0) {
      setFailedUploadByConversation((previous) => ({ ...previous, [conversationId]: null }));
      setAttachmentErrorByConversation((previous) => ({ ...previous, [conversationId]: null }));
      return;
    }
    void uploadMessageAttachments(conversationId, failed.messageId, drafts);
  }

  async function send() {
    const id = currentId;
    const body = draft.text.trim();
    const pendingAttachments = id ? attachmentDrafts[id] ?? [] : [];
    if (!id || active.current !== id || sending.current.has(id) || uploadingConversations.current.has(id)) return;
    if (!body) {
      const notice = sendWithoutBodyNotice(pendingAttachments.length);
      if (notice) setAttachmentErrorByConversation((previous) => ({ ...previous, [id]: notice }));
      return;
    }
    setAttachmentErrorByConversation((previous) => ({ ...previous, [id]: null }));
    const key = draft.key ?? crypto.randomUUID();
    const replyToId = replyingToId && messages.some((entry) => entry.id === replyingToId) ? replyingToId : null;
    sending.current.add(id);
    const mentions = draft.mentions ?? [];
    setDrafts((previous) => ({ ...previous, [id]: { text: draft.text, key, sending: true, failed: false, mentions } }));
    const mentioned = mentionsToSend(mentions, people, body);
    const result = await runCommand({
      kind: "send", conversationId: id, retryKey: key, body,
      ...(replyToId ? { replyToId } : {}), ...(mentioned.length ? { mentionedUserIds: mentioned } : {}),
    });
    sending.current.delete(id);
    const ok = result !== null;
    if (ok && replyToId) setReplyingToId((previous) => previous === replyToId ? null : previous);
    setDrafts((previous) => previous[id]?.key !== key ? previous : {
      ...previous, [id]: draftAfterSend(draft.text, key, mentions, ok),
    });
    if (ok && pendingAttachments.length > 0 && result?.message) {
      await uploadMessageAttachments(id, result.message.id, pendingAttachments);
    }
  }

  async function sendThreadReply(rootMessageId: string, body: string): Promise<boolean> {
    const id = active.current;
    const text = body.trim();
    if (!id || !text) return false;
    return await submit({ kind: "send", conversationId: id, retryKey: crypto.randomUUID(), body: text, threadRootId: rootMessageId });
  }

  const toggleReaction = useCallback(async (messageId: string, emoji: string): Promise<boolean> => {
    const id = active.current;
    if (!id) return false;
    try {
      await api.command({ kind: "toggleReaction", workspaceId, conversationId: id, messageId, emoji }, selection.current?.signal);
      refresh.current();
      return true;
    } catch (error) {
      if (hasStatus(error, 401) || hasStatus(error, 404)) refresh.current();
      return false;
    }
  }, [api, workspaceId]);

  /** Aviso de «escribiendo» con enfriamiento de 3 s (el servidor también lo limita). */
  function sendTyping() {
    const id = active.current;
    if (!id || role === "viewer" || Date.now() - typingSentAt.current < 3000) return;
    typingSentAt.current = Date.now();
    void api.command({ kind: "typing", workspaceId, conversationId: id }, selection.current?.signal).catch(() => {});
  }

  async function loadOlder() {
    const id = currentId;
    if (!id || active.current !== id || before === null || older.current) return;
    const controller = new AbortController();
    older.current = controller;
    setLoadingOlder(true);
    try {
      const page = await api.history(id, before, controller.signal);
      if (controller.signal.aborted) return;
      setMessages((previous) => mergeChatMessages(previous, page.messages));
      setBefore(page.before);
      void ensureSignedAttachments(id, page.messages);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (hasStatus(error, 404)) revokeConversation(id, displayError(error));
      else setActionError(displayError(error));
    } finally {
      if (older.current === controller) {
        older.current = null;
        setLoadingOlder(false);
      }
    }
  }

  function markVisible(conversationId: string, number: number) {
    const id = active.current;
    if (!id || id !== conversationId || (readThrough.current.get(id) ?? 0) >= number) return;
    if (Date.now() < (readRetryAt.current.get(id) ?? 0)) return;
    if (announced.current) {
      announced.current = 0;
      clearTimeout(noticeTimer.current);
      noticeTimer.current = setTimeout(() => setNotice(null), 5000);
    }
    readThrough.current.set(id, number);
    const signal = selection.current?.signal;
    void api.command({ kind: "read", workspaceId, conversationId: id, through: number }, signal)
      .then(() => { if (!signal?.aborted) refresh.current(); }, (error: unknown) => {
        if (readThrough.current.get(id) === number) readThrough.current.delete(id);
        readRetryAt.current.set(id, Date.now() + CHAT_POLL_MS);
        if (hasStatus(error, 401) || hasStatus(error, 404)) refresh.current();
      });
  }

  function handleMarkMentionsRead(conversationId: string, upToNumber: number, messageIds: string[]) {
    if (messageIds.length === 0) return;
    const extraDiscount = messageIds.filter((id) => !mentionIds.has(id)).length;
    for (const id of messageIds) locallyReadMentionIds.current.add(id);
    setServerMentionIds((previous) => {
      const next = new Set(previous);
      for (const id of messageIds) next.delete(id);
      return next.size === previous.size ? previous : next;
    });
    setUnreadMentionIds((previous) => {
      let changed = false;
      const next = new Set(previous);
      for (const id of messageIds) {
        if (next.delete(id)) changed = true;
      }
      return changed ? next : previous;
    });
    if (extraDiscount > 0) {
      setExtraUnreadMentions((previous) => Math.max(0, previous - extraDiscount));
    }
    markVisible(conversationId, upToNumber);
    const signal = selection.current?.signal;
    void api.command({ kind: "markMentionsRead", workspaceId, conversationId, upToNumber }, signal).then(
      () => { if (!signal?.aborted) refresh.current(); },
      () => { for (const id of messageIds) locallyReadMentionIds.current.delete(id); },
    );
  }

  // Al abrir un hilo se cargan sus respuestas; las nuevas llegan por la sincronización de la conversación.
  useEffect(() => {
    if (!currentId || !threadRootId) return;
    const controller = new AbortController();
    api.history(currentId, null, controller.signal, threadRootId).then((page) => {
      if (!controller.signal.aborted) {
        setMessages((previous) => mergeChatMessages(previous, page.messages));
        void ensureSignedAttachments(currentId, page.messages);
      }
    }, (error: unknown) => {
      if (!controller.signal.aborted) setActionError(displayError(error));
    });
    return () => controller.abort();
  }, [api, currentId, ensureSignedAttachments, threadRootId]);

  const mainMessages = useMemo(
    () => messages.filter((entry) => !entry.threadRootId && (before === null || entry.number >= before)),
    [messages, before],
  );
  const threadMessages = useMemo(
    () => (threadRootId ? messages.filter((entry) => entry.threadRootId === threadRootId) : []),
    [messages, threadRootId],
  );
  const handleReplyToMessage = useCallback((message: { id: string } | null) => {
    setReplyingToId(message?.id ?? null);
  }, []);
  const handleOpenThread = useCallback((message: { id: string } | null) => {
    setThreadRootId(message?.id ?? null);
  }, []);

  if (accessLost) return <section className="hubly-surface-matte rounded-(--radius-surface) border border-(--border-pane) p-6 shadow-(--shadow-soft)" aria-labelledby="chat-access">
    <h1 id="chat-access" className="text-lg font-medium tracking-(--tracking-tight)">Chat</h1>
    <p role="alert" className="mt-2 text-sm text-(--text-secondary)">{connectionError ?? "Chat o conversación no disponible."}</p>
    <a href="/hub" className="hubly-pressable mt-3 inline-flex min-h-11 items-center rounded-(--radius-pill) bg-(--action-primary) px-4 text-sm font-medium text-(--on-action-primary)">Volver al Hub</a>
  </section>;

  const currentUploadProgress = currentId ? (uploadProgressByConversation[currentId] ?? null) : null;
  const currentAttachmentError = currentId ? (attachmentErrorByConversation[currentId] ?? null) : null;
  const currentFailedUpload = currentId ? (failedUploadByConversation[currentId] ?? null) : null;

  return <ChatView workspaceName={workspaceName} userId={userId} canManage={role === "owner" || role === "admin"}
    canSend={role !== "viewer"} unreadOnly={unreadOnly} conversations={conversations} people={people} currentId={currentId}
    listLoading={!listReady} messages={mainMessages} loading={loading} hasOlder={before !== null} loadingOlder={loadingOlder}
    draft={draft.text} sending={draft.sending || currentUploadProgress !== null} failedSend={draft.failed} error={actionError ?? connectionError}
    directoryError={directoryError} onRetryDirectory={() => void loadDirectory()} notice={notice}
    unreadMentionsCount={unreadMentionsCount} unreadMentionMessageIds={mentionIds}
    reactionsByMessage={reactionsByMessage} attachmentsByMessage={signedAttachments}
    activeThreadRootId={threadRootId} threadMessages={threadMessages}
    replyingToMessageId={replyingToId}
    onReplyToMessage={handleReplyToMessage}
    onOpenThread={handleOpenThread}
    onSendThreadReply={sendThreadReply} onToggleReaction={toggleReaction}
    notificationPermission={notificationPermission}
    onRequestNotificationPermission={requestNotificationPermission}
    onMarkMentionsRead={handleMarkMentionsRead}
    onFilter={setUnreadOnly} onSelect={select} onOlder={() => void loadOlder()}
    onVisible={markVisible} onCommand={submit}
    typingUserIds={typingUserIds} onTyping={sendTyping} attachmentsEnabled
    attachments={currentId ? attachmentDrafts[currentId] ?? [] : []}
    onAttachmentsChange={(next) => {
      if (!currentId) return;
      setAttachmentDrafts((previous) => ({ ...previous, [currentId]: next }));
      if (currentFailedUpload) {
        const remainingIds = new Set(next.map((item) => item.id));
        if (!currentFailedUpload.drafts.some((item) => remainingIds.has(item.id))) {
          setFailedUploadByConversation((previous) => ({ ...previous, [currentId]: null }));
          setAttachmentErrorByConversation((previous) => ({ ...previous, [currentId]: null }));
        }
      } else if (next.length === 0) {
        setAttachmentErrorByConversation((previous) => ({ ...previous, [currentId]: null }));
      }
    }}
    uploadProgress={currentUploadProgress} attachmentError={currentAttachmentError}
    onRetryAttachmentUpload={currentFailedUpload ? retryAttachmentUpload : undefined}
    mentionedUserIds={draft.mentions ?? noMentions}
    onMentionsChange={(ids) => {
      if (currentId) setDrafts((previous) => ({ ...previous, [currentId]: { ...(previous[currentId] ?? emptyDraft), mentions: ids } }));
    }}
    onDraft={(text) => {
      if (!currentId) return;
      if (text.trim() && !currentFailedUpload) {
        setAttachmentErrorByConversation((previous) => previous[currentId] ? { ...previous, [currentId]: null } : previous);
      }
      setDrafts((previous) => {
        const old = previous[currentId];
        const keep = old?.key !== undefined && old.text.trim() === text.trim();
        const mentions = old?.mentions ?? [];
        return { ...previous, [currentId]: keep && old.key ? { text, key: old.key, sending: false, failed: old.failed, mentions } : { text, sending: false, failed: false, mentions } };
      });
    }} onSend={() => void send()} />;
}
