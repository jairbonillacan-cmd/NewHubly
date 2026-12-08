// Helpers puros de detección binaria y saneado de nombres de archivo (sin dependencias de sesión ni auth).
import type { BrandMediaMimeType } from "@hubly/application";
import { sniffWallpaperType } from "./wallpaper-image";

export const ALLOWED_MP4_BRANDS = new Set(["isom", "iso2", "mp41", "mp42", "avc1", "M4V "]);

const ascii = (text: string) => Array.from(text, (c) => c.charCodeAt(0));
const startsWith = (b: Uint8Array, sig: readonly number[], off = 0) =>
  b.length >= off + sig.length && sig.every((v, i) => b[off + i] === v);
const readFourCC = (bytes: Uint8Array, offset: number): string =>
  String.fromCharCode(bytes[offset]!, bytes[offset + 1]!, bytes[offset + 2]!, bytes[offset + 3]!);

/**
 * Detecta el tipo MIME real a partir de los primeros bytes de cabecera (basta leer `0..23` bytes).
 * Usado tanto al sanear subidas como al verificar la cabecera antes de servir en streaming (incluso con `Range` > 0).
 */
export function sniffBrandMediaHeader(bytes: Uint8Array): BrandMediaMimeType | null {
  const image = sniffWallpaperType(bytes);
  if (image) return image;
  if (startsWith(bytes, ascii("GIF87a")) || startsWith(bytes, ascii("GIF89a"))) return "image/gif";
  if (bytes.length >= 16 && startsWith(bytes, ascii("ftyp"), 4)) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const size32 = view.getUint32(0, false);
    if (size32 === 1) {
      if (bytes.length < 24) return null;
      const hi = view.getUint32(8, false);
      const lo = view.getUint32(12, false);
      if (hi !== 0 || lo < 24) return null;
      return ALLOWED_MP4_BRANDS.has(readFourCC(bytes, 16)) ? "video/mp4" : null;
    }
    if (size32 >= 16) {
      return ALLOWED_MP4_BRANDS.has(readFourCC(bytes, 8)) ? "video/mp4" : null;
    }
  }
  return null;
}

export function sanitizeMediaFileName(raw: string): string {
  const cleaned = (raw.toWellFormed().split(/[/\\]/).pop() ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f"<>|?*:\\]/g, "_")
    .trim()
    .slice(0, 120)
    .trim()
    .toWellFormed();
  return cleaned.length > 0 && cleaned !== "." && cleaned !== ".." ? cleaned : "adjunto";
}
