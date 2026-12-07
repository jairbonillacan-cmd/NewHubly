import type { CalendarioCanal, CalendarioColorMarca, CalendarioEstadoPieza } from "../calendario/types";

export const CONTENIDO_BODY_MAX = 65_000;
export const CONTENIDO_COMMENT_MAX = 4_000;
export const CONTENIDO_MAX_MEDIA = 10;
export const CONTENIDO_MAX_TAGS = 8;

/** Guías blandas de longitud de copy por canal (ADR 0017 §2); nunca bloquean guardar hasta 65 000 caracteres. */
export const CONTENIDO_COPY_LIMITS: Record<CalendarioCanal, number> = {
  instagram: 2_200,
  facebook: 63_206,
  tiktok: 2_200,
  linkedin: 3_000,
  x: 280,
  youtube: 5_000,
  blog: CONTENIDO_BODY_MAX,
  email: CONTENIDO_BODY_MAX,
  otro: CONTENIDO_BODY_MAX,
};

export interface ContenidoMarcaOption {
  id: string;
  nombre: string;
  color: CalendarioColorMarca;
  compartida: boolean;
  archivada: boolean;
}

export interface ContenidoPersonaOption {
  id: string;
  nombre: string;
}

export interface ContenidoPiezaItem {
  id: string;
  titulo: string;
  body: string;
  brief: string;
  marcaId: string | null;
  marcaNombre: string | null;
  marcaColor: CalendarioColorMarca | null;
  canal: CalendarioCanal;
  estado: CalendarioEstadoPieza;
  fecha: string;
  hora: string | null;
  campana: string;
  responsableId: string | null;
  responsableNombre: string | null;
  visibilidad: "private" | "workspace";
  version: number;
  puedeEditar: boolean;
  puedeEliminar: boolean;
  puedeCambiarVisibilidad: boolean;
}

export interface ContenidoMedioItem {
  id: string;
  brandId: string | null;
  brandNombre: string | null;
  brandColor: CalendarioColorMarca | null;
  fileName: string;
  mimeType: string;
  byteSize: number;
  width: number | null;
  height: number | null;
  tags: readonly string[];
  visibility: "private" | "workspace";
  archived: boolean;
  usageCount: number;
  url: string;
  downloadUrl: string;
  esMio: boolean;
  puedeEditar: boolean;
  puedeEliminar: boolean;
  createdAt: string;
}

export interface ContenidoComentarioItem {
  id: string;
  authorId: string;
  authorNombre: string;
  body: string;
  createdAt: string;
  puedeEliminar: boolean;
}

export interface ContenidoUsoMedios {
  usedBytes: number;
  maxBytes: number;
  assetCount: number;
  maxCount: number;
}

export interface ContenidoExportUrls {
  json: string;
  md: string;
  ics: string;
}

export interface ContenidoEdicionPayload {
  title: string;
  body: string;
  brief: string;
  campaign: string;
  channel: CalendarioCanal;
  brandId: string | null;
  assigneeId: string | null;
  visibility: "private" | "workspace";
  plannedDate: string;
  plannedTime: string | null;
}

export interface ContenidoSubidaMedioInput {
  file: File;
  brandId: string | null;
  visibility: "private" | "workspace";
  tags: string[];
}

export type ContenidoUsoFiltro = "all" | "used" | "unused";

/** Formatea tamaños de archivo en B, KB o MB de forma compacta y estable. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

/** Separa nombre y extensión para truncar en una sola línea conservando siempre la extensión visible. */
export function splitFileName(fileName: string): { base: string; ext: string } {
  const dot = fileName.lastIndexOf(".");
  if (dot <= 0 || dot >= fileName.length - 1 || fileName.length - dot > 8) {
    return { base: fileName, ext: "" };
  }
  return { base: fileName.slice(0, dot), ext: fileName.slice(dot) };
}

/** Normaliza etiquetas separadas por coma: recorta, elimina vacías y deduplica (máximo 8). */
export function parseMediaTags(raw: string): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of raw.split(",")) {
    const clean = part.trim().slice(0, 40);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(clean);
    if (tags.length >= CONTENIDO_MAX_TAGS) break;
  }
  return tags;
}

/** Indica si una pieza cumple la condición de contenido (copy o >= 1 medio) para aprobar o publicar (ADR 0017 §2). */
export function piezaListaParaAprobar(body: string, mediaCount: number): boolean {
  return body.trim().length > 0 || mediaCount > 0;
}
