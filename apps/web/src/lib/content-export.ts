import type { ContentExportQueryInput } from "@hubly/contracts";

/** Ruta autenticada para exportar el calendario editorial en JSON, Markdown o ICS (ADR 0011). */
export const CONTENT_EXPORT_API_PATH = "/api/contenido";

export interface ContentExportUrlInput extends ContentExportQueryInput {
  workspaceId: string;
}

/** Construye la URL de descarga de `/api/contenido` omitiendo filtros vacíos. */
export function buildContentExportUrl(input: ContentExportUrlInput): string {
  const params = new URLSearchParams();
  params.set("workspaceId", input.workspaceId.trim());
  if (input.format) params.set("format", input.format);
  if (input.from) params.set("from", input.from);
  if (input.to) params.set("to", input.to);
  if (input.brandId) params.set("brandId", input.brandId);
  if (input.channel) params.set("channel", input.channel);
  if (input.status) params.set("status", input.status);
  if (input.assigneeId) params.set("assigneeId", input.assigneeId);
  if (input.campaign?.trim()) params.set("campaign", input.campaign.trim());
  if (input.includeArchived !== undefined) params.set("includeArchived", input.includeArchived ? "true" : "false");
  if (input.limit !== undefined) params.set("limit", String(input.limit));
  if (input.offset !== undefined) params.set("offset", String(input.offset));
  return `${CONTENT_EXPORT_API_PATH}?${params.toString()}`;
}
