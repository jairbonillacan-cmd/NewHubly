import "server-only";
import {
  BRAND_MEDIA_IMAGE_MAX_BYTES,
  BRAND_MEDIA_VIDEO_MAX_BYTES,
  maxBytesForBrandMediaMime,
  type BrandMediaMimeType,
} from "@hubly/application";
import {
  ChatAttachmentError,
  extractImageDimensions,
  sanitizeAttachmentFileName,
  stripGif,
} from "./chat-attachments";
import { sanitizeWallpaperImage, sniffWallpaperType, WallpaperImageError } from "./wallpaper-image";

export class BrandMediaSanitizerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BrandMediaSanitizerError";
  }
}

export interface SanitizedBrandMedia {
  bytes: Uint8Array;
  mimeType: BrandMediaMimeType;
  fileName: string;
  byteSize: number;
  width: number | null;
  height: number | null;
}

const ALLOWED_MP4_BRANDS = new Set(["isom", "iso2", "mp41", "mp42", "avc1", "M4V "]);
const MAX_MP4_TOP_LEVEL_BOXES = 10_000;

const ascii = (text: string) => Array.from(text, (c) => c.charCodeAt(0));
const startsWith = (b: Uint8Array, sig: readonly number[], off = 0) =>
  b.length >= off + sig.length && sig.every((v, i) => b[off + i] === v);
const readFourCC = (bytes: Uint8Array, offset: number): string =>
  String.fromCharCode(bytes[offset]!, bytes[offset + 1]!, bytes[offset + 2]!, bytes[offset + 3]!);
const isPrintableFourCC = (bytes: Uint8Array, offset: number): boolean => {
  for (let i = 0; i < 4; i += 1) {
    const code = bytes[offset + i]!;
    if (code < 0x20 || code > 0x7e) return false;
  }
  return true;
};

const invalidMedia = (msg = "El archivo no es una imagen (JPEG, PNG, WebP, GIF) ni un video MP4 válido.") =>
  new BrandMediaSanitizerError(msg);

/**
 * Detecta el tipo MIME real a partir de los primeros bytes de cabecera (basta leer `0..23` bytes).
 * Usado tanto al sanear subidas como al verificar la cabecera antes de servir en streaming (incluso con `Range` > 0).
 */
export function sniffBrandMediaHeader(bytes: Uint8Array): BrandMediaMimeType | null {
  const image = sniffWallpaperType(bytes);
  if (image) return image;
  if (startsWith(bytes, ascii("GIF87a")) || startsWith(bytes, ascii("GIF89a"))) return "image/gif";
  if (bytes.length >= 12 && startsWith(bytes, ascii("ftyp"), 4)) {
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

/**
 * Valida la estructura ISO BMFF completa de un contenedor `video/mp4` sin dependencias externas (ADR 0017 §1):
 * - Recorre todos los boxes raíz soportando tamaño de 32 bits, extendido de 64 bits (`size = 1`) y hasta EOF (`size = 0`).
 * - Exige primer box `ftyp` con marca principal permitida (`isom`/`iso2`/`mp41`/`mp42`/`avc1`/`M4V `).
 * - Exige presencia de boxes `moov` y `mdat` con contenido y suma exacta igual a `bytes.length` (sin truncamiento ni cola basura).
 */
export function validateMp4Container(
  bytes: Uint8Array,
  maxBytes = BRAND_MEDIA_VIDEO_MAX_BYTES,
): { bytes: Uint8Array; mimeType: "video/mp4"; byteSize: number; width: null; height: null } {
  if (bytes.length < 24) throw invalidMedia("El video MP4 está incompleto o corrupto.");
  if (bytes.length > maxBytes) {
    throw new BrandMediaSanitizerError(`El video MP4 supera el límite de ${Math.round(maxBytes / (1024 * 1024))} MB.`);
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  let boxCount = 0;
  let hasMoov = false;
  let hasMdat = false;

  while (offset < bytes.length) {
    if (boxCount >= MAX_MP4_TOP_LEVEL_BOXES) throw invalidMedia("El video MP4 tiene demasiados bloques.");
    if (offset + 8 > bytes.length) throw invalidMedia("El video MP4 está truncado o tiene bytes sobrantes.");

    const size32 = view.getUint32(offset, false);
    if (!isPrintableFourCC(bytes, offset + 4)) throw invalidMedia("El contenedor MP4 contiene un bloque inválido.");
    const type = readFourCC(bytes, offset + 4);

    let headerLen = 8;
    let boxSize = size32;
    if (size32 === 1) {
      if (offset + 16 > bytes.length) throw invalidMedia("El bloque extendido de 64 bits del MP4 está truncado.");
      const hi = view.getUint32(offset + 8, false);
      const lo = view.getUint32(offset + 12, false);
      if (hi !== 0 || lo < 16) throw invalidMedia("El bloque extendido de 64 bits del MP4 tiene un tamaño inválido.");
      headerLen = 16;
      boxSize = lo;
    } else if (size32 === 0) {
      boxSize = bytes.length - offset;
    } else if (size32 < 8) {
      throw invalidMedia("El contenedor MP4 declara un tamaño de bloque inválido.");
    }

    if (boxSize < headerLen || offset + boxSize > bytes.length) {
      throw invalidMedia("El video MP4 está truncado o sus longitudes no coinciden.");
    }

    if (boxCount === 0) {
      if (type !== "ftyp" || boxSize < headerLen + 8) {
        throw invalidMedia("El video MP4 no inicia con una cabecera ftyp válida.");
      }
      const majorBrand = readFourCC(bytes, offset + headerLen);
      if (!ALLOWED_MP4_BRANDS.has(majorBrand)) {
        throw invalidMedia("El formato de contenedor MP4 no es compatible.");
      }
      if ((boxSize - headerLen - 8) % 4 !== 0) {
        throw invalidMedia("La cabecera ftyp del video MP4 está mal formada.");
      }
    } else if (type === "moov" && boxSize > headerLen) {
      hasMoov = true;
    } else if (type === "mdat" && boxSize > headerLen) {
      hasMdat = true;
    }

    offset += boxSize;
    boxCount += 1;
  }

  if (offset !== bytes.length || !hasMoov || !hasMdat) {
    throw invalidMedia("El video MP4 carece de estructura reproducible válida (moov/mdat).");
  }

  return { bytes, mimeType: "video/mp4", byteSize: bytes.length, width: null, height: null };
}

/**
 * Valida y sanea en binario cualquier medio de marca permitido sin dependencias externas:
 * - JPEG, PNG y WebP: elimina EXIF/GPS/XMP/IPTC/comentarios reutilizando `sanitizeWallpaperImage`.
 * - GIF: elimina comentarios/bloques extra reutilizando `stripGif`.
 * - MP4: valida estructura ISO BMFF completa (sin reescribir átomos internos).
 */
export function sanitizeBrandMedia(input: Uint8Array, rawName = "medio"): SanitizedBrandMedia {
  if (input.length === 0) throw invalidMedia();
  const mimeType = sniffBrandMediaHeader(input);
  if (!mimeType) throw invalidMedia();

  const maxBytes = maxBytesForBrandMediaMime(mimeType);
  if (input.length > maxBytes) {
    throw new BrandMediaSanitizerError(
      `El archivo supera el límite de ${Math.round(maxBytes / (1024 * 1024))} MB para este tipo.`,
    );
  }

  const fileName = sanitizeAttachmentFileName(rawName);
  if (mimeType === "image/jpeg" || mimeType === "image/png" || mimeType === "image/webp") {
    try {
      const { bytes } = sanitizeWallpaperImage(input, BRAND_MEDIA_IMAGE_MAX_BYTES);
      return { bytes, mimeType, fileName, byteSize: bytes.length, ...extractImageDimensions(bytes, mimeType) };
    } catch (error) {
      if (error instanceof WallpaperImageError || error instanceof ChatAttachmentError) {
        throw new BrandMediaSanitizerError(error.message);
      }
      throw error;
    }
  }
  if (mimeType === "image/gif") {
    try {
      const { bytes, width, height } = stripGif(input);
      return { bytes, mimeType, fileName, byteSize: bytes.length, width, height };
    } catch (error) {
      if (error instanceof ChatAttachmentError) {
        throw new BrandMediaSanitizerError(error.message);
      }
      throw error;
    }
  }
  const mp4 = validateMp4Container(input, BRAND_MEDIA_VIDEO_MAX_BYTES);
  return { ...mp4, fileName };
}
