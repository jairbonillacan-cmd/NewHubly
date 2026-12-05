"use client";

import React from "react";

export interface ChatAttachmentItem {
  id: string;
  fileName: string;
  mimeType: string;
  byteSize: number;
  width?: number | null | undefined;
  height?: number | null | undefined;
  url?: string | null | undefined;
  downloadUrl?: string | null | undefined;
}

export function formatAttachmentBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** URLs firmadas de los adjuntos de varios mensajes en una sola petición (#259). */
export async function fetchChatAttachmentsByMessage(options: {
  workspaceId: string;
  conversationId: string;
  messageIds: readonly string[];
  fetchImpl?: typeof fetch | undefined;
}): Promise<Record<string, ChatAttachmentItem[]>> {
  const { workspaceId, conversationId, messageIds, fetchImpl = fetch } = options;
  const query = new URLSearchParams({ workspaceId, conversationId, messageIds: messageIds.join(",") });
  const response = await fetchImpl(`/api/chat/attachments?${query.toString()}`, { cache: "no-store" });
  const body = (await response.json().catch(() => null)) as { attachmentsByMessage?: Record<string, ChatAttachmentItem[]>; error?: string } | null;
  if (!response.ok || !body?.attachmentsByMessage) throw new Error(body?.error ?? "No se pudieron cargar los archivos adjuntos.");
  return body.attachmentsByMessage;
}

export function ChatAttachmentSkeleton({
  items,
}: {
  items?: readonly Pick<ChatAttachmentItem, "id" | "fileName" | "mimeType" | "width" | "height">[] | undefined;
}) {
  if (!items?.length) return null;
  return (
    <div role="group" aria-label="Cargando archivos adjuntos" className="mt-2 flex flex-col gap-2">
      {items.map((item) => {
        const isImage = item.mimeType.startsWith("image/");
        return isImage ? (
          <div key={item.id} data-attachment-skeleton="image"
            className="max-w-sm rounded-xl border border-(--border-subtle) bg-(--surface-subtle) p-2">
            <div className="h-44 w-full rounded-lg bg-(--surface-canvas)" aria-hidden="true" />
            <p className="mt-1.5 truncate text-xs text-(--text-muted)">Cargando adjuntos…</p>
          </div>
        ) : (
          <div key={item.id} data-attachment-skeleton="pdf"
            className="flex min-h-14 max-w-sm items-center justify-between gap-2 rounded-xl border border-(--border-subtle) bg-(--surface-subtle) px-3 py-2 text-xs text-(--text-muted)">
            <span className="truncate font-medium text-(--text-secondary)">{item.fileName}</span>
            <span className="shrink-0">Cargando adjuntos…</span>
          </div>
        );
      })}
    </div>
  );
}

export function ChatAttachmentList({ attachments }: { attachments?: readonly ChatAttachmentItem[] | undefined }) {
  if (!attachments?.length) return null;
  return (
    <div role="group" aria-label="Archivos adjuntos del mensaje" className="mt-2 flex flex-col gap-2">
      {attachments.map((item) => {
        const isImage = item.mimeType.startsWith("image/");
        const w = item.width && item.width > 0 ? item.width : 320;
        const h = item.height && item.height > 0 ? item.height : 200;
        const href = item.downloadUrl ?? item.url ?? "";
        if (isImage) {
          return (
            <figure key={item.id} data-attachment-kind="image" data-reserved-width={w} data-reserved-height={h}
              className="max-w-sm overflow-hidden rounded-xl border border-(--border-subtle) bg-(--surface-subtle) p-2">
              {item.url && (
                <div className="overflow-hidden rounded-lg bg-(--surface-canvas)">
                  <img src={item.url} alt={item.fileName} width={w} height={h} loading="lazy"
                    className="block max-h-60 w-full object-contain" />
                </div>
              )}
              <figcaption className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-xs text-(--text-secondary)">
                <span className="truncate font-medium text-(--text-primary)">{item.fileName}</span>
                <div className="flex items-center gap-2">
                  <span>{formatAttachmentBytes(item.byteSize)}</span>
                  {href && (
                    <a href={href} download={item.fileName} aria-label={`Descargar ${item.fileName}`}
                      className="inline-flex min-h-11 items-center rounded-lg px-2 font-semibold text-(--accent-primary) underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-(--focus-ring-color)">
                      Descargar
                    </a>
                  )}
                </div>
              </figcaption>
            </figure>
          );
        }
        return (
          <div key={item.id} data-attachment-kind="pdf"
            className="flex max-w-sm flex-wrap items-center justify-between gap-2 rounded-xl border border-(--border-subtle) bg-(--surface-subtle) px-3 py-1.5 text-xs">
            <div className="flex min-w-0 items-center gap-2">
              <span className="shrink-0 rounded-md bg-(--accent-primary-subtle) px-1.5 py-0.5 font-semibold text-(--accent-primary)">PDF</span>
              <span className="truncate font-medium text-(--text-primary)">{item.fileName}</span>
              <span className="shrink-0 text-(--text-muted)">{formatAttachmentBytes(item.byteSize)}</span>
            </div>
            {href && (
              <a href={href} download={item.fileName} aria-label={`Descargar ${item.fileName}`}
                className="inline-flex min-h-11 items-center rounded-lg px-2 font-semibold text-(--accent-primary) underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-(--focus-ring-color)">
                Descargar PDF
              </a>
            )}
          </div>
        );
      })}
    </div>
  );
}
