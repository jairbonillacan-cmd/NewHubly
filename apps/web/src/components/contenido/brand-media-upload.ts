import {
  BRAND_MEDIA_MIME_TYPES,
  maxBytesForBrandMediaMime,
  type BrandMediaMimeType,
} from "@hubly/application";
import type { BrandMediaAssetWithUrls } from "../../server/composition/brand-media";

export interface UploadBrandMediaParams {
  workspaceId: string;
  brandId: string | null;
  visibility: "private" | "workspace";
  file: File;
  tags: string[];
}

export type UploadBrandMediaResult =
  | { ok: true; asset: BrandMediaAssetWithUrls }
  | { ok: false; message: string };

const ALLOWED_MIMES = new Set<string>(BRAND_MEDIA_MIME_TYPES);

async function readErrorMessage(response: Response, fallback: string): Promise<string> {
  const payload = await response.json().catch(() => null) as { error?: unknown } | null;
  return typeof payload?.error === "string" && payload.error.trim() ? payload.error : fallback;
}

/**
 * Flujo en 2 fases de biblioteca de medios (ADR 0017 §3):
 * 1) `POST /api/media/brands` (`op: "reserve"`) reserva cuota en D1 y devuelve `signedUrl`.
 * 2) `PUT <signedUrl>` sube los bytes a cuarentena en R2 (binding same-origin o URL prefirmada).
 * 3) `POST /api/media/brands` (`op: "commit"`) sanea/valida la firma binaria y promueve el archivo.
 */
export async function uploadBrandMediaFile(params: UploadBrandMediaParams): Promise<UploadBrandMediaResult> {
  const { workspaceId, brandId, visibility, file, tags } = params;
  if (!ALLOWED_MIMES.has(file.type)) {
    return { ok: false, message: "Formato no permitido. Usa JPEG, PNG, WebP, GIF o video MP4." };
  }
  const maxBytes = maxBytesForBrandMediaMime(file.type as BrandMediaMimeType);
  if (file.size <= 0) {
    return { ok: false, message: "El archivo está vacío." };
  }
  if (file.size > maxBytes) {
    const mb = Math.round(maxBytes / (1024 * 1024));
    return { ok: false, message: `El archivo supera el límite permitido (${mb} MB).` };
  }

  let reserveRes: Response;
  try {
    reserveRes = await fetch("/api/media/brands", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        op: "reserve",
        workspaceId,
        brandId,
        visibility,
        fileName: file.name,
        mimeType: file.type,
        byteSize: file.size,
      }),
    });
  } catch {
    return { ok: false, message: "No se pudo conectar para iniciar la subida. Inténtalo de nuevo." };
  }

  if (!reserveRes.ok) {
    return { ok: false, message: await readErrorMessage(reserveRes, "No se pudo reservar espacio para el archivo.") };
  }

  const reserveJson = await reserveRes.json().catch(() => null) as {
    reservation?: { id?: unknown; signedUrl?: unknown };
  } | null;
  const reservationId = typeof reserveJson?.reservation?.id === "string" ? reserveJson.reservation.id : null;
  const signedUrl = typeof reserveJson?.reservation?.signedUrl === "string" ? reserveJson.reservation.signedUrl : null;
  if (!reservationId || !signedUrl) {
    return { ok: false, message: "La respuesta de subida está incompleta. Inténtalo de nuevo." };
  }

  let uploadRes: Response;
  try {
    uploadRes = await fetch(signedUrl, {
      method: "PUT",
      credentials: "same-origin",
      headers: { "Content-Type": file.type },
      body: file,
    });
  } catch {
    return { ok: false, message: "Se interrumpió la transferencia del archivo. Inténtalo de nuevo." };
  }

  if (!uploadRes.ok) {
    return { ok: false, message: await readErrorMessage(uploadRes, "No se pudieron subir los bytes del archivo.") };
  }

  let commitRes: Response;
  try {
    commitRes = await fetch("/api/media/brands", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        op: "commit",
        workspaceId,
        reservationId,
        tags,
      }),
    });
  } catch {
    return { ok: false, message: "No se pudo confirmar la subida del archivo. Inténtalo de nuevo." };
  }

  if (!commitRes.ok) {
    return { ok: false, message: await readErrorMessage(commitRes, "No se pudo validar el archivo subido.") };
  }

  const commitJson = await commitRes.json().catch(() => null) as { asset?: BrandMediaAssetWithUrls } | null;
  if (!commitJson?.asset) {
    return { ok: false, message: "No se recibió el archivo confirmado del servidor." };
  }
  return { ok: true, asset: commitJson.asset };
}
