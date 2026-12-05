import type { ChatConversation, ChatMessage, ChatParticipant } from "@hubly/contracts";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { EMOJI_CATEGORIES, EmojiPicker, EquipoDialog, filterEmojis } from "@hubly/ui";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ChatView, type ChatViewProps } from "../src/components/chat/ChatView";
import {
  LONG_PRESS_MS, MessageItem, QUICK_REACTIONS, applyOptimisticReaction, createLongPressController,
  executeOptimisticReaction, formatReactorNames, jumpToQuotedMessage, type ChatMessageView, type ChatReactionSummary,
} from "../src/components/chat/MessageItem";
import { daySeparatorLabel, shouldGroupMessages } from "../src/components/chat/MessageList";
import { FOCUSABLE, ThreadPanel, isVisibleForFocus, trapTab } from "../src/components/chat/ThreadPanel";
import { fetchChatAttachmentsByMessage } from "../src/components/chat/ChatAttachmentView";
import { sendWithoutBodyNotice, setConversationUploadProgress } from "../src/components/chat/ChatScreen";
import { agencyExportHref } from "../src/components/chat/transport";

const channel: ChatConversation = {
  id: "general", kind: "channel", slug: "general", peerId: null, archived: false,
  writable: true, unread: true, changeCursor: 2,
};
const entry: ChatMessage = {
  id: "1", conversationId: channel.id, authorId: "actor", body: "<script>Privado</script>",
  number: 1, change: 1, sentAt: "2026-11-05T15:00:00.000Z", editedAt: null, deletedAt: null,
};
const props: ChatViewProps = {
  workspaceName: "Agencia de prueba", userId: "actor", canManage: true, canSend: true, unreadOnly: false,
  conversations: [channel], people: [], currentId: channel.id, messages: [entry], loading: false,
  hasOlder: true, loadingOlder: false, draft: "Mensaje de prueba", sending: false, failedSend: false,
  error: null, notice: null, now: new Date("2026-11-05T15:02:00.000Z"),
  onFilter: vi.fn(), onSelect: vi.fn(), onOlder: vi.fn(), onVisible: vi.fn(), onCommand: vi.fn(), onDraft: vi.fn(), onSend: vi.fn(),
};

describe("Interfaz del chat", () => {
  it("identifica historial, controles, estado de reintento, nota de exportación del owner y escapa el contenido", () => {
    const html = renderToStaticMarkup(<ChatView {...props} failedSend />);
    for (const label of [
      "Historial de la conversación", "Nuevo canal", "Nuevo directo", "Ver mensajes anteriores",
      "Reintentar envío", "Insertar emoji", "Sin leer",
      "El propietario de la agencia puede exportar los canales desde los ajustes de equipo.",
    ]) expect(html).toContain(label);
    expect(html).not.toContain("Descargar mis mensajes en Markdown");
    expect(html).not.toContain("Descargar mis mensajes en JSON");
    expect(html).toContain("&lt;script&gt;Privado&lt;/script&gt;");
    expect(html).not.toContain("<script>Privado</script>");
    expect(html).not.toContain("Administrar canal");
  });

  it("muestra el retiro sin texto y oculta acciones de escritura al visor", () => {
    const html = renderToStaticMarkup(<ChatView {...props} canManage={false} canSend={false}
      conversations={[{ ...channel, writable: false }]} messages={[{ ...entry, body: null }]} />);
    expect(html).toContain("Mensaje eliminado");
    expect(html).toContain("Conversación de solo lectura.");
    expect(html).not.toContain("Nuevo directo");
    expect(html).not.toContain("<textarea");
  });

  it("mantiene el compositor enfocable mientras envía y no mezcla clases de hover en los botones", () => {
    const html = renderToStaticMarkup(<ChatView {...props} sending />);
    const composer = html.match(/<textarea[^>]*placeholder="Escribe un mensaje…"[^>]*>/)?.[0] ?? "";
    expect(composer).toMatch(/\sreadonly=/i);
    expect(composer).not.toMatch(/\sdisabled/);
    expect(html).toContain("Enviando…");
    expect(html).not.toContain("hover:bg-(--surface-interactive)");
  });

  it("muestra la carga de la lista en lugar de un vacío falso", () => {
    const html = renderToStaticMarkup(<ChatView {...props} conversations={[]} currentId={null} listLoading />);
    expect(html).toContain("Cargando conversaciones…");
    expect(html).not.toContain("Aún no hay conversaciones.");
  });

  it("nunca muestra «Miembro XXXX» cuando falta el nombre, usa inicial neutra «?» e invita a configurar el nombre propio", () => {
    const people: ChatParticipant[] = [
      { id: "actor", name: null, role: "owner", status: "online" },
      { id: "peer-9876", name: "", role: "editor", status: "dnd" },
    ];
    const peerMsg: ChatMessage = {
      ...entry, id: "2", authorId: "peer-9876", body: "Hola equipo", number: 2, change: 2,
    };
    const html = renderToStaticMarkup(<ChatView {...props} people={people} messages={[peerMsg]} />);
    expect(html).not.toContain("Miembro ");
    expect(html).toContain("Compañero sin nombre");
    expect(html).toContain(">?<");
    expect(html).toContain("Aún no tienes un nombre configurado.");
    expect(html).toContain("2 miembros");
    expect(html).toContain("1 en línea");
    expect(html).toContain("bg-(--presence-dnd)");
  });

  it("muestra aviso y botón de reintento cuando falla la carga del directorio", () => {
    const onRetry = vi.fn();
    const html = renderToStaticMarkup(
      <ChatView {...props} directoryError="No se pudo cargar el directorio del equipo." onRetryDirectory={onRetry} />,
    );
    expect(html).toContain("No se pudo cargar el directorio del equipo.");
    expect(html).toContain("Reintentar directorio");
  });

  it("agrupa mensajes consecutivos del mismo autor en 5 minutos, inserta separadores de día y anima solo los nuevos", () => {
    const m1: ChatMessage = { ...entry, id: "m1", authorId: "peer-1", body: " Ayer temprano ", number: 1, sentAt: "2026-11-04T10:00:00.000Z" };
    const m2: ChatMessage = { ...entry, id: "m2", authorId: "peer-1", body: "Primero de hoy", number: 2, sentAt: "2026-11-05T15:00:00.000Z" };
    const m3: ChatMessage = { ...entry, id: "m3", authorId: "peer-1", body: "Seguido en dos minutos", number: 3, sentAt: "2026-11-05T15:02:00.000Z" };
    const m4: ChatMessage = { ...entry, id: "m4", authorId: "peer-1", body: "Diez minutos después", number: 4, sentAt: "2026-11-05T15:12:00.000Z" };

    expect(shouldGroupMessages(m1, m2)).toBe(false);
    expect(shouldGroupMessages(m2, m3)).toBe(true);
    expect(shouldGroupMessages(m3, m4)).toBe(false);
    expect(daySeparatorLabel("2026-11-05T15:00:00.000Z", new Date("2026-11-05T18:00:00.000Z"))).toBe("Hoy");
    expect(daySeparatorLabel("2026-11-04T15:00:00.000Z", new Date("2026-11-05T18:00:00.000Z"))).toBe("Ayer");

    const html = renderToStaticMarkup(
      <ChatView
        {...props}
        people={[{ id: "peer-1", name: "Ana López", role: "editor", status: "online" }]}
        messages={[m1, m2, m3, m4]}
        freshMessageIds={new Set(["m4"])}
        now={new Date("2026-11-05T15:12:30.000Z")}
      />,
    );
    expect(html).toContain('role="separator" aria-label="Ayer"');
    expect(html).toContain('role="separator" aria-label="Hoy"');
    expect(html).not.toMatch(/<li[^>]*role="separator"/i);
    expect(html).toContain('data-grouped="true"');
    expect(html).toContain('dateTime="2026-11-05T15:00:00.000Z"');
    expect(html).toContain("Ahora · 15:12");
    const items = html.match(/<li[^>]*tabindex="-1"[^>]*>/gi) ?? [];
    expect(items).toHaveLength(4);
    expect(items[0]).not.toContain("hubly-chat-msg-enter");
    expect(items[1]).not.toContain("hubly-chat-msg-enter");
    expect(items[2]).not.toContain("hubly-chat-msg-enter");
    expect(items[3]).toContain("hubly-chat-msg-enter");
  });

  it("ofrece un selector de emojis propio por categorías y búsqueda en español sin dependencias externas", () => {
    for (const cat of EMOJI_CATEGORIES) {
      for (const item of cat.items) {
        expect(new TextEncoder().encode(item.emoji).byteLength).toBeLessThanOrEqual(16);
      }
    }
    expect(filterEmojis("corazon").flatMap((c) => c.items.map((i) => i.emoji))).toContain("❤️");
    expect(filterEmojis("fuego").flatMap((c) => c.items.map((i) => i.emoji))).toContain("🔥");
    expect(filterEmojis("inexistente-xyz")).toHaveLength(0);

    const html = renderToStaticMarkup(<EmojiPicker onSelect={vi.fn()} />);
    for (const label of ["Selector de emojis", "Buscar emoji", "Frecuentes", "Gestos", "Emociones", "Trabajo", "Símbolos", "Pulgar arriba"]) {
      expect(html).toContain(label);
    }
    expect(html).toMatch(/<div role="grid" aria-label="Frecuentes"><div role="row"/);
    const emptyHtml = renderToStaticMarkup(<EmojiPicker initialQuery="inexistente-xyz" onSelect={vi.fn()} />);
    expect(emptyHtml).toContain("No hay emojis que coincidan con tu búsqueda.");
    expect(emptyHtml).not.toContain('role="grid"');
  });

  it("muestra en EquipoDialog la exportación del chat de la agencia solo al owner y un aviso a los demás miembros", () => {
    const baseDialogProps = {
      mode: "equipo" as const, onClose: vi.fn(),
      members: [{ userId: "actor", role: "owner" as const, isCurrentUser: true }],
      invitations: [], inviteLink: null, onCreateAgency: vi.fn(), onInvite: vi.fn(), onCopyInvite: vi.fn(),
      onRevokeInvite: vi.fn(), onChangeRole: vi.fn(), onRemoveMember: vi.fn(), onLeave: vi.fn(), onExportOwn: vi.fn(),
      chatExportHref: (format: "json" | "md") => agencyExportHref("ag-1", format),
    };

    const ownerHtml = renderToStaticMarkup(
      <EquipoDialog {...baseDialogProps} workspace={{ id: "ag-1", name: "Agencia Pulso", kind: "agency", role: "owner" }} />,
    );
    expect(ownerHtml).toContain("Exportar chat en JSON");
    expect(ownerHtml).toContain("Exportar chat en Markdown");
    expect(ownerHtml).toContain("/api/chat?op=export&amp;workspaceId=ag-1&amp;format=json");
    expect(ownerHtml).toContain("/api/chat?op=export&amp;workspaceId=ag-1&amp;format=md");
    expect(ownerHtml).toContain("nunca los directos entre otras personas");

    const memberHtml = renderToStaticMarkup(
      <EquipoDialog {...baseDialogProps} workspace={{ id: "ag-1", name: "Agencia Pulso", kind: "agency", role: "editor" }} />,
    );
    expect(memberHtml).not.toContain("Exportar chat en JSON");
    expect(memberHtml).not.toContain("Exportar chat en Markdown");
    expect(memberHtml).toContain("El propietario de la agencia puede exportar los canales desde estos ajustes de equipo.");
  });

  it("muestra barra de acciones con las 6 reacciones rápidas, EmojiPicker, quién reaccionó y pulsación larga en móvil", () => {
    vi.useFakeTimers();
    try {
      const triggered = vi.fn();
      const lp = createLongPressController(triggered);
      lp.start();
      vi.advanceTimersByTime(LONG_PRESS_MS - 50);
      expect(triggered).not.toHaveBeenCalled();
      lp.cancel();
      vi.advanceTimersByTime(100);
      expect(triggered).not.toHaveBeenCalled();
      lp.start();
      vi.advanceTimersByTime(LONG_PRESS_MS);
      expect(triggered).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }

    const directory = new Map<string, ChatParticipant>([
      ["peer-1", { id: "peer-1", name: "Ana López", role: "editor", status: "online" }],
      ["peer-2", { id: "peer-2", name: "Carlos Ruiz", role: "admin", status: "away" }],
    ]);
    expect(formatReactorNames(["peer-1", "actor"], "actor", directory)).toBe("Ana López y Tú");
    expect(formatReactorNames(["peer-1", "peer-2", "actor"], "actor", directory)).toBe("Ana López, Carlos Ruiz y Tú");

    const reactions: ChatReactionSummary[] = [
      { emoji: "👍", userIds: ["peer-1", "actor"] },
      { emoji: "🚀", userIds: ["peer-2"] },
    ];
    const itemHtml = renderToStaticMarkup(
      <ul>
        <MessageItem entry={{ ...entry, body: "Propuesta lista", reactions }} name="Tú" people={directory}
          viewerId="actor" isOwn writable canEdit initialActionsOpen initialPickerOpen onCommand={vi.fn()} />
      </ul>,
    );
    expect(itemHtml).toContain('role="toolbar" aria-label="Acciones del mensaje de Tú"');
    expect(itemHtml).toContain('data-actions-open="true"');
    for (const emoji of QUICK_REACTIONS) expect(itemHtml).toContain(`aria-label="Reaccionar con ${emoji}"`);
    for (const text of ["Más emojis", "Responder", "Abrir hilo", "Editar", "Retirar", "Selector de emojis"]) {
      expect(itemHtml).toContain(text);
    }
    expect(itemHtml).toContain('aria-label="👍 2, reaccionaron: Ana López y Tú"');
    expect(itemHtml).toContain('aria-label="🚀 1, reaccionaron: Carlos Ruiz"');
  });

  it("aplica reacciones de forma optimista en el primer fotograma y revierte automáticamente si falla el servidor", async () => {
    const initial: ChatReactionSummary[] = [{ emoji: "👍", userIds: ["peer-1"] }];
    expect(applyOptimisticReaction(initial, "👍", "actor")).toEqual([{ emoji: "👍", userIds: ["peer-1", "actor"] }]);
    expect(applyOptimisticReaction([{ emoji: "👍", userIds: ["actor"] }], "👍", "actor")).toEqual([]);

    const frames: { reactions: readonly ChatReactionSummary[]; error: string | null }[] = [];
    let resolveServer!: (ok: boolean) => void;
    const pendingPromise = executeOptimisticReaction({
      current: initial, emoji: "❤️", userId: "actor",
      applyState: (reactions, error) => frames.push({ reactions, error }),
      persist: () => new Promise<boolean>((resolve) => { resolveServer = resolve; }),
    });

    expect(frames).toEqual([{
      reactions: [{ emoji: "👍", userIds: ["peer-1"] }, { emoji: "❤️", userIds: ["actor"] }],
      error: null,
    }]);
    resolveServer(true);
    await expect(pendingPromise).resolves.toMatchObject({ ok: true, error: null });

    const rollbackFrames: { reactions: readonly ChatReactionSummary[]; error: string | null }[] = [];
    const failedResult = await executeOptimisticReaction({
      current: initial, emoji: "🎉", userId: "actor",
      applyState: (reactions, error) => rollbackFrames.push({ reactions, error }),
      persist: () => Promise.reject(new Error("Fallo de red")),
    });
    expect(failedResult.ok).toBe(false);
    expect(rollbackFrames[0]?.reactions).toEqual([{ emoji: "👍", userIds: ["peer-1"] }, { emoji: "🎉", userIds: ["actor"] }]);
    expect(rollbackFrames[1]).toEqual({ reactions: initial, error: "No se pudo guardar la reacción." });

    const errorHtml = renderToStaticMarkup(
      <ChatView {...props} reactionErrorsByMessage={{ [entry.id]: "No se pudo guardar la reacción." }} />,
    );
    expect(errorHtml).toContain("No se pudo guardar la reacción.");
    expect(errorHtml).toContain("Reintentar reacción");
  });

  it("muestra cita de respuesta con salto al mensaje original y abre, responde y cierra ThreadPanel", () => {
    const rootMsg: ChatMessageView = {
      ...entry, id: "root-1", authorId: "peer-1", body: "Definamos el calendario de entrega", number: 1,
      threadReplyCount: 2, threadLastReplyAt: "2026-11-05T15:10:00.000Z",
    };
    const replyInline: ChatMessageView = {
      ...entry, id: "msg-2", authorId: "actor", body: "De acuerdo con la propuesta", number: 2,
      sentAt: "2026-11-05T15:04:00.000Z", replyToId: "root-1",
    };
    const threadReply1: ChatMessageView = {
      ...entry, id: "th-1", authorId: "actor", body: "Subo el cronograma aquí en el hilo", number: 3,
      sentAt: "2026-11-05T15:08:00.000Z", threadRootId: "root-1",
    };

    const scrollIntoView = vi.fn();
    const focus = vi.fn();
    const fakeDoc = {
      getElementById: vi.fn((id: string) => id === "chat-msg-root-1" ? ({ scrollIntoView, focus } as unknown as HTMLElement) : null),
    };
    expect(jumpToQuotedMessage("root-1", fakeDoc, false)).toBe(true);
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "center" });
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(jumpToQuotedMessage("root-1", fakeDoc, true)).toBe(true);
    expect(scrollIntoView).toHaveBeenLastCalledWith({ behavior: "auto", block: "center" });

    const viewHtml = renderToStaticMarkup(
      <ChatView {...props} people={[{ id: "peer-1", name: "Ana López", role: "editor", status: "online" }]}
        messages={[rootMsg, replyInline]} threadMessages={[threadReply1]} activeThreadRootId="root-1"
        replyingToMessageId="root-1" highlightedMessageId="root-1" />,
    );
    for (const expected of [
      'aria-label="Ir al mensaje citado de Ana López"', "2 respuestas · Ver hilo", "Última a las 15:10",
      'data-highlighted="true"', "Respondiendo a Ana López:", "Cancelar respuesta",
      "Mensaje principal del hilo", "Subo el cronograma aquí en el hilo", "Responder en el hilo",
      "Enviar al hilo", "Cerrar hilo",
    ]) expect(viewHtml).toContain(expected);

    const panelHtml = renderToStaticMarkup(
      <ThreadPanel rootMessage={rootMsg} replies={[]} userId="actor" writable={false} onClose={vi.fn()}
        people={new Map([["peer-1", { id: "peer-1", name: "Ana López", role: "editor", status: "online" }]])} />,
    );
    expect(panelHtml).toContain("Todavía no hay respuestas en este hilo.");
    expect(panelHtml).not.toContain("Responder en el hilo");
  });
});

describe("Revisión de Prisma del PR 261", () => {
  const directory = new Map<string, ChatParticipant>([
    ["peer-1", { id: "peer-1", name: "Ana López", role: "editor", status: "online" }],
    ["peer-2", { id: "peer-2", name: "Carlos Ruiz", role: "admin", status: "away" }],
  ]);
  it("la barra de acciones no se pinta visible por defecto: una sola entrada «Acciones» y la barra oculta", () => {
    const html = renderToStaticMarkup(
      <ul>
        <MessageItem entry={{ ...entry, body: "Propuesta lista" }} name="Tú" people={directory}
          viewerId="actor" isOwn writable canEdit onCommand={vi.fn()} />
      </ul>,
    );
    expect(html).toContain('aria-label="Más acciones del mensaje de Tú" aria-expanded="false"');
    const toolbar = html.match(/<div role="toolbar"[^>]*>/)?.[0] ?? "";
    // Cerrada no se pinta (ni flota sobre el texto): solo se abre en línea, bajo el mensaje.
    expect(toolbar).toMatch(/class="[^"]*\bhidden\b/);
    expect(toolbar).not.toMatch(/absolute|group-hover/);
    expect(toolbar).not.toContain("data-actions-open");
  });

  it("horas y separadores de día en la zona del navegador, no en UTC", () => {
    const previous = process.env.TZ;
    process.env.TZ = "America/Mexico_City";
    try {
      // 03:00 UTC del 7 son las 21:00 del 6 en Ciudad de México.
      expect(daySeparatorLabel("2026-11-07T03:00:00.000Z", new Date("2026-11-07T05:00:00.000Z"))).toBe("Hoy");
      expect(daySeparatorLabel("2026-11-06T03:00:00.000Z", new Date("2026-11-07T05:00:00.000Z"))).toBe("Ayer");
      const html = renderToStaticMarkup(
        <ul><MessageItem entry={{ ...entry, body: "Hola", sentAt: "2026-11-07T16:00:00.000Z" }} name="Ana" people={directory}
          viewerId="actor" canEdit={false} onCommand={vi.fn()} /></ul>,
      );
      expect(html).toContain(">10:00<");
    } finally {
      process.env.TZ = previous;
    }
  });

  it("«Nuevo directo» comparte la fila compacta con «Nuevo canal»", () => {
    const html = renderToStaticMarkup(<ChatView {...props} people={[...directory.values()]} />);
    // «Nuevo directo» va justo después de «Nuevo canal», dentro de la misma fila (sin cerrar el <div> entre ambos).
    expect(html).toContain('<div data-chat-list-actions="" class="flex flex-wrap items-start gap-x-2');
    expect(html).toMatch(/<\/details><details class="text-sm"><summary[^>]*>Nuevo directo<\/summary>/);
    expect(html).not.toMatch(/<\/details><\/div><details class="text-sm"><summary[^>]*>Nuevo directo/);
    // Sin permisos de gestión, la fila tampoco queda vacía: contiene el directo.
    const member = renderToStaticMarkup(<ChatView {...props} canManage={false} people={[...directory.values()]} />);
    expect(member).toMatch(/<div data-chat-list-actions="" class="[^"]*"><details class="text-sm"><summary[^>]*>Nuevo directo/);
  });
});

describe("Hilo como capa modal en pantallas estrechas", () => {
  function fakeContainer(count: number, activeIndex: number | null) {
    const focused: string[] = [];
    const items = Array.from({ length: count }, (_, i) => ({ id: `c${i}`, hasAttribute: () => false, focus: () => focused.push(`c${i}`) }));
    const active = activeIndex === null ? { id: "fuera" } : items[activeIndex];
    const container = {
      querySelectorAll: () => items,
      ownerDocument: { activeElement: active },
      contains: (node: unknown) => items.includes(node as (typeof items)[number]),
    } as unknown as HTMLElement;
    return { container, focused };
  }

  it("Tab desde el último control vuelve al primero y Mayús+Tab desde el primero va al último", () => {
    const fromLast = fakeContainer(3, 2);
    const forward = { shiftKey: false, preventDefault: vi.fn() };
    trapTab(forward, fromLast.container);
    expect(forward.preventDefault).toHaveBeenCalled();
    expect(fromLast.focused).toEqual(["c0"]);

    const fromFirst = fakeContainer(3, 0);
    const backward = { shiftKey: true, preventDefault: vi.fn() };
    trapTab(backward, fromFirst.container);
    expect(fromFirst.focused).toEqual(["c2"]);
  });

  it("con el foco en el título o el panel (fuera de la lista pero dentro del hilo), Mayús+Tab va al último y Tab al primero", () => {
    const focused: string[] = [];
    const items = [0, 1, 2].map((i) => ({ hasAttribute: () => false, focus: () => focused.push(`c${i}`) }));
    const title = { id: "titulo" };
    const container = {
      querySelectorAll: () => items,
      ownerDocument: { activeElement: title },
      contains: () => true,
    } as unknown as HTMLElement;
    const back = { shiftKey: true, preventDefault: vi.fn() };
    trapTab(back, container);
    expect(back.preventDefault).toHaveBeenCalled();
    const forward = { shiftKey: false, preventDefault: vi.fn() };
    trapTab(forward, container);
    expect(forward.preventDefault).toHaveBeenCalled();
    expect(focused).toEqual(["c2", "c0"]);
  });

  it("si el foco está fuera del hilo, Tab lo devuelve dentro; en medio no interviene", () => {
    const outside = fakeContainer(2, null);
    trapTab({ shiftKey: false, preventDefault: vi.fn() }, outside.container);
    expect(outside.focused).toEqual(["c0"]);

    const middle = fakeContainer(3, 1);
    const event = { shiftKey: false, preventDefault: vi.fn() };
    trapTab(event, middle.container);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(middle.focused).toEqual([]);
  });
});

describe("Remates de interacción y foco del chat 2.0 (issue 264)", () => {
  it("el botón «Acciones» se distingue de la barra, anuncia su estado y mide objetivo táctil de 40 px", () => {
    const html = renderToStaticMarkup(
      <ul><MessageItem entry={{ ...entry, body: "Propuesta lista" }} name="Ana" viewerId="actor" canEdit onCommand={vi.fn()} /></ul>,
    );
    expect(html).toContain('aria-label="Más acciones del mensaje de Ana" aria-expanded="false"');
    expect(html).toContain('aria-label="Acciones del mensaje de Ana"');
    const button = html.match(/<button[^>]*aria-label="Más acciones del mensaje de Ana"[^>]*>/)?.[0] ?? "";
    expect(button).toMatch(/min-h-10/);
  });

  it("con la barra abierta el chevron gira y la barra se pinta expandida", () => {
    const html = renderToStaticMarkup(
      <ul><MessageItem entry={{ ...entry, body: "Hola" }} name="Ana" viewerId="actor" canEdit onCommand={vi.fn()}
        actionsOpen onActionsOpenChange={() => {}} /></ul>,
    );
    expect(html).toMatch(/rotate-180/);
    expect(html).toContain('data-actions-open="true"');
  });

  it("la pulsación larga táctil no selecciona texto ni abre el menú nativo, sin bloquear selección con ratón ni campos editables", () => {
    const source = readFileSync(resolve(__dirname, "../src/components/chat/MessageItem.tsx"), "utf8");
    expect(source).toMatch(/mode === null && entry\.body !== null && !inEditable && \(event\.pointerType === "touch" \|\| event\.pointerType === "pen"\)/);
    expect(source).toMatch(/\$\{pressing \? "select-none" : ""\}/);
    expect(source).toMatch(/onContextMenu=\{\(event\) => \{[\s\S]*?!inEditable && \(pointerType\.current === "touch" \|\| pointerType\.current === "pen"\)[\s\S]*?event\.preventDefault\(\)/);
    const listSource = readFileSync(resolve(__dirname, "../src/components/chat/MessageList.tsx"), "utf8");
    expect(listSource).toContain('document.addEventListener("click", close, true)');
    expect(listSource).toContain("setOpenActionsId((current) => (current === openActionsId ? null : current))");
  });

  it("cerrar la barra controlada oculta también el selector de emojis para no dejar dos barras abiertas", () => {
    const html = renderToStaticMarkup(
      <ul><MessageItem entry={{ ...entry, body: "Hola" }} name="Ana" viewerId="actor" canEdit onCommand={vi.fn()}
        initialPickerOpen actionsOpen={false} onActionsOpenChange={() => {}} /></ul>,
    );
    expect(html).not.toContain('data-actions-open="true"');
    expect(html).not.toContain('aria-label="Selector de emojis"');
  });

  it("la trampa de foco filtra lo invisible con checkVisibility o hidden/display/visibility en ancestros", () => {
    const plain = { hasAttribute: () => false, hidden: false, focus: vi.fn() } as unknown as HTMLElement;
    expect(isVisibleForFocus(plain)).toBe(true);
    const hidden = {
      hasAttribute: () => false, hidden: false, focus: vi.fn(),
      ownerDocument: { defaultView: { getComputedStyle: () => ({ display: "block", visibility: "hidden" }) } },
    } as unknown as HTMLElement;
    expect(isVisibleForFocus(hidden)).toBe(false);
    const displayNoneParent = {
      hasAttribute: () => false, hidden: false, focus: vi.fn(),
      parentElement: { hidden: false },
      ownerDocument: { defaultView: { getComputedStyle: (node: unknown) => ({ display: node === displayNoneParent ? "block" : "none", visibility: "visible" }) } },
    } as unknown as HTMLElement;
    expect(isVisibleForFocus(displayNoneParent)).toBe(false);
    const attrHidden = { hasAttribute: () => false, hidden: true, focus: vi.fn() } as unknown as HTMLElement;
    expect(isVisibleForFocus(attrHidden)).toBe(false);
    const checked = { hasAttribute: () => false, focus: vi.fn(), checkVisibility: () => false } as unknown as HTMLElement;
    expect(isVisibleForFocus(checked)).toBe(false);
  });

  it("el selector de foco suma summary y contenteditable y excluye tabindex -1 en todas las ramas", () => {
    expect(FOCUSABLE).toContain('summary:not([disabled]):not([tabindex="-1"])');
    expect(FOCUSABLE).toContain('[contenteditable]:not([contenteditable="false"]):not([tabindex="-1"])');
    for (const branch of FOCUSABLE.split(",").map((part) => part.trim())) {
      expect(branch).toContain(':not([tabindex="-1"])');
    }
  });

  it("el hilo a pantalla completa fija el alto del visor real y congela el fondo", () => {
    const source = readFileSync(resolve(__dirname, "../src/components/chat/ThreadPanel.tsx"), "utf8");
    expect(source).toContain("--visual-viewport-height");
    expect(source).toMatch(/document\.body\.style\.overflow = "hidden"/);
    // Al cambiar de hilo sin cerrar el anterior, el foco no vuelve al mensaje equivocado.
    expect(source).toMatch(/panelElement\.contains\(document\.activeElement\)/);
  });
});

describe("Adjuntos visibles en los mensajes (issue 259)", () => {
  const msgWithAttachments: ChatMessage = {
    ...entry, id: "m-att", body: "Los planos del cliente", number: 3, change: 3,
    attachments: [{ id: "att-1", fileName: "planos.png", mimeType: "image/png", byteSize: 2048, width: 320, height: 240 }],
  };
  const signed = [{
    id: "att-1", messageId: "m-att", fileName: "planos.png", mimeType: "image/png", byteSize: 2048,
    width: 320, height: 240, url: "https://storage.test/planos.png", downloadUrl: "https://storage.test/planos.png?download=1",
  }];

  it("muestra el adjunto firmado bajo el mensaje, con descarga", () => {
    const html = renderToStaticMarkup(
      <ChatView {...props} messages={[msgWithAttachments]} attachmentsByMessage={{ "m-att": signed }} />,
    );
    expect(html).toContain('data-attachment-kind="image"');
    expect(html).toContain('src="https://storage.test/planos.png"');
    expect(html).toContain("Descargar planos.png");
  });

  it("con metadatos sin firmar muestra el aviso de carga y no pinta imágenes vacías", () => {
    const html = renderToStaticMarkup(<ChatView {...props} messages={[msgWithAttachments]} />);
    expect(html).toContain("Cargando adjuntos…");
    expect(html).not.toContain("data-attachment-kind");
    expect(html).not.toContain('src=""');
  });

  it("el hilo recibe los adjuntos firmados de la raíz y de las respuestas, y avisa mientras cargan", () => {
    const root = { ...msgWithAttachments, threadReplyCount: 1, threadLastReplyAt: null };
    const reply = { ...msgWithAttachments, id: "m-reply", threadRootId: "m-att", number: 4, change: 4 };
    const html = renderToStaticMarkup(
      <ChatView {...props} messages={[root, reply]} activeThreadRootId="m-att"
        attachmentsByMessage={{ "m-att": signed, "m-reply": signed }} />,
    );
    // Uno en el mensaje principal del hilo y otro en la respuesta, además del historial.
    expect(html.match(/data-attachment-kind="image"/g)?.length ?? 0).toBeGreaterThanOrEqual(2);

    const loadingHtml = renderToStaticMarkup(
      <ChatView {...props} messages={[root, reply]} activeThreadRootId="m-att" />,
    );
    expect(loadingHtml.match(/Cargando adjuntos…/g)?.length ?? 0).toBeGreaterThanOrEqual(3);
  });

  it("pide las URLs firmadas de varios mensajes en una sola petición y traduce el error", async () => {
    const urls: string[] = [];
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      urls.push(url);
      if (url.includes("conversationId=falla")) {
        return { ok: false, json: async () => ({ error: "Chat no disponible." }) };
      }
      return { ok: true, json: async () => ({ attachmentsByMessage: { "m-1": [{ id: "att-1", fileName: "f.png", mimeType: "image/png", byteSize: 10 }] } }) };
    });
    const byMessage = await fetchChatAttachmentsByMessage({
      workspaceId: "ws-1", conversationId: "conv-1", messageIds: ["m-1", "m-2"],
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain("/api/chat/attachments?");
    expect(urls[0]).toContain("messageIds=m-1%2Cm-2");
    expect(byMessage["m-1"]).toHaveLength(1);
    await expect(fetchChatAttachmentsByMessage({
      workspaceId: "ws-1", conversationId: "falla", messageIds: ["m-1"], fetchImpl: fetchMock as unknown as typeof fetch,
    })).rejects.toThrow("Chat no disponible.");
  });

  it("muestra de inmediato los adjuntos recién subidos, detiene el esqueleto si se resolvió vacío y oculta si el mensaje se retiró", () => {
    const justSent: ChatMessage = { ...entry, id: "m-fresh", body: "Recién subido", number: 5, change: 5, attachments: [] };
    const html = renderToStaticMarkup(
      <ChatView {...props} messages={[justSent]} attachmentsByMessage={{ "m-fresh": signed }} />,
    );
    expect(html).toContain('data-attachment-kind="image"');
    expect(html).toContain("Descargar planos.png");
    expect(html).toContain("bg-(--surface-subtle)");
    expect(html).not.toContain("bg-(--surface-sunken)");
    expect(html).toContain("min-h-11");

    // Si la firma terminó con [] (objeto purgado en carrera), no se queda en «Cargando adjuntos…» indefinidamente.
    const emptyResolvedHtml = renderToStaticMarkup(
      <ChatView {...props} messages={[msgWithAttachments]} attachmentsByMessage={{ "m-att": [] }} />,
    );
    expect(emptyResolvedHtml).not.toContain("Cargando adjuntos…");
    expect(emptyResolvedHtml).not.toContain("data-attachment-skeleton");

    const retired: ChatMessage = { ...msgWithAttachments, body: null };
    const retiredHtml = renderToStaticMarkup(
      <ChatView {...props} messages={[retired]} attachmentsByMessage={{ "m-att": signed }} />,
    );
    expect(retiredHtml).not.toContain("data-attachment-kind");
    expect(retiredHtml).not.toContain("Cargando adjuntos…");
  });

  it("el progreso de subida se aísla por conversación para no bloquear otra al cambiar", () => {
    const started = setConversationUploadProgress({}, "conv-a", 0);
    expect(started["conv-a"]).toBe(0);
    expect(started["conv-b"]).toBeUndefined();
    const updated = setConversationUploadProgress(started, "conv-a", 65);
    expect(updated["conv-a"]).toBe(65);
    const cleared = setConversationUploadProgress(updated, "conv-a", null);
    expect(cleared).toEqual({});
  });

  it("sin texto, el aviso explica que los adjuntos necesitan un mensaje", () => {
    expect(sendWithoutBodyNotice(2)).toBe("Escribe un mensaje para enviar los archivos adjuntos.");
    expect(sendWithoutBodyNotice(0)).toBeNull();
  });
});
