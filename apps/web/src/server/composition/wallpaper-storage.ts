import "server-only";
import { isValidStorageUuid, userWallpaperKey } from "@hubly/application";
import { getVerifiedServerSession } from "./auth";
import { getOptionalStoragePort, getStoragePort } from "./storage";
import { sanitizeWallpaperImage, sniffWallpaperType, WallpaperImageError, type WallpaperImageType } from "./wallpaper-image";

// «Tu imagen» en Cloudflare R2 detrás de `StoragePort` (#84, ADR 0008, ADR 0015).
// Siempre asociada al usuario verificado en la sesión; jamás acepta un userId externo en la ruta HTTP.

export const WALLPAPER_MEDIA_PATH = "/api/media/wallpaper";

/** Clave canónica del fondo propio en R2 (`wallpapers/{userId}/fondo`). */
export const wallpaperObjectPath = (userId: string) => userWallpaperKey(userId);

/** Valida, limpia los metadatos y sube la imagen a R2; devuelve la ruta privada con marca de versión. */
export async function uploadUserWallpaper(userId: string, input: Uint8Array): Promise<string> {
  const { bytes, contentType } = sanitizeWallpaperImage(input);
  const normalizedId = userId.trim().toLowerCase();
  if (!isValidStorageUuid(normalizedId)) {
    throw new Error("No se pudo subir tu imagen. Inténtalo de nuevo.");
  }
  const key = userWallpaperKey(normalizedId);
  try {
    const storage = await getStoragePort();
    await storage.put(key, bytes, { contentType, cacheControl: "private, no-store" });
    return `${WALLPAPER_MEDIA_PATH}?v=${Date.now()}`;
  } catch (err) {
    if (err instanceof WallpaperImageError) throw err;
    throw new Error("No se pudo subir tu imagen. Inténtalo de nuevo.");
  }
}

/** URL privada del fondo propio si existe en R2, o null si no hay imagen. */
export async function signUserWallpaper(userId: string): Promise<string | null> {
  const normalizedId = userId.trim().toLowerCase();
  if (!isValidStorageUuid(normalizedId)) return null;
  try {
    const storage = await getOptionalStoragePort();
    if (!storage) return null;
    const head = await storage.head(userWallpaperKey(normalizedId));
    if (!head) return null;
    const version = head.uploadedAt ?? head.etag ?? String(Date.now());
    return `${WALLPAPER_MEDIA_PATH}?v=${encodeURIComponent(version)}`;
  } catch {
    return null;
  }
}

export async function removeUserWallpaper(userId: string): Promise<void> {
  const normalizedId = userId.trim().toLowerCase();
  if (!isValidStorageUuid(normalizedId)) {
    throw new Error("No se pudo quitar tu imagen.");
  }
  try {
    const storage = await getStoragePort();
    await storage.delete(userWallpaperKey(normalizedId));
  } catch {
    throw new Error("No se pudo quitar tu imagen.");
  }
}

/**
 * Carga binaria autenticada para `GET /api/media/wallpaper`.
 * Lee exclusivamente `wallpapers/{session.userId}/fondo`; jamás acepta un `userId` de query o params.
 */
export async function loadVerifiedWallpaperBinary(
  requestHeaders?: Headers,
): Promise<{ bytes: Uint8Array; contentType: WallpaperImageType } | null> {
  const { claims } = await getVerifiedServerSession(requestHeaders);
  const normalizedId = claims.sub.trim().toLowerCase();
  if (!isValidStorageUuid(normalizedId)) return null;
  const storage = await getStoragePort();
  const object = await storage.get(userWallpaperKey(normalizedId));
  if (!object) return null;
  const sniffed = sniffWallpaperType(object.bytes);
  const declaredMime = object.contentType?.split(";")[0]?.trim().toLowerCase() ?? null;
  if (!sniffed || (declaredMime !== null && declaredMime !== sniffed)) return null;
  return { bytes: object.bytes, contentType: sniffed };
}
