import "server-only";
import { isValidStorageUuid, userAvatarKey } from "@hubly/application";
import type { PresenceStatus } from "@hubly/contracts";
import { D1UserPresenceRepository, TenantDb } from "@hubly/db";
import { getBetterAuth, getVerifiedServerSession, resolveServerRequestHeaders } from "./auth";
import { getD1Database, getOptionalD1Database } from "./d1-runtime";
import { DISPLAY_NAME_MAX, normalizeDisplayName } from "./email-link";
import { getOptionalStoragePort, getStoragePort } from "./storage";
import { sanitizeWallpaperImage, sniffWallpaperType, WallpaperImageError, type WallpaperImageType } from "./wallpaper-image";

export { DISPLAY_NAME_MAX, normalizeDisplayName };

// Perfil de la persona (issue 135, ADR 0015): `display_name`, `user_presence` y `avatar_updated_at` persisten en D1
// (Better Auth + TenantDb) y la foto privada en R2 (`StoragePort`) bajo `avatars/{userId}/foto`.

export const AVATAR_MEDIA_BASE_PATH = "/api/media/avatars";

/** Clave canónica del avatar privado por persona en R2 (`avatars/{userId}/foto`). */
export const avatarObjectPath = (userId: string) => userAvatarKey(userId);

export interface UserProfile { name: string | null; avatarUrl: string | null; presence: PresenceStatus }

export interface VerifiedMediaBinary {
  bytes: Uint8Array;
  contentType: WallpaperImageType;
}

function buildAvatarMediaUrl(userId: string, version?: string | null): string {
  const base = `${AVATAR_MEDIA_BASE_PATH}/${encodeURIComponent(userId.trim().toLowerCase())}`;
  const v = version?.trim();
  return v ? `${base}?v=${encodeURIComponent(v)}` : base;
}

/** URL privada de la foto; si no hay foto, queda en null. El nombre llega con la sesión.
 *  El perfil es accesorio: si no se puede leer, Hoy carga igual con la inicial del correo. */
export async function loadUserProfile(userId: string, displayName: string | null): Promise<UserProfile> {
  const [avatarUrl, presence] = await Promise.all([signUserAvatar(userId).catch(() => null), loadUserPresence(userId)]);
  return { name: displayName, avatarUrl, presence };
}

/** Estado elegido por la persona (issue 143) en D1 vía TenantDb; sin fila guardada, o si no se puede leer, cuenta como «en línea». */
export async function loadUserPresence(userId: string): Promise<PresenceStatus> {
  try {
    const binding = await getOptionalD1Database();
    if (!binding) return "online";
    const tenant = new TenantDb(binding, { userId });
    const status = await new D1UserPresenceRepository(tenant).get(userId);
    return status === "away" || status === "dnd" ? status : "online";
  } catch {
    return "online";
  }
}

/** Guarda el estado de presencia del usuario verificado en D1 a través de `TenantDb` + `D1UserPresenceRepository`. */
export async function saveUserPresence(userId: string, status: PresenceStatus): Promise<PresenceStatus> {
  if (status !== "online" && status !== "away" && status !== "dnd") {
    throw new Error("Estado inválido.");
  }
  try {
    const binding = await getD1Database();
    const tenant = new TenantDb(binding, { userId });
    return await new D1UserPresenceRepository(tenant).upsert(status);
  } catch {
    throw new Error("No se pudo cambiar tu estado.");
  }
}

/** Actualiza `user.display_name` en D1 a través de Better Auth `updateUser` usando la sesión verificada. */
export async function saveUserDisplayName(input: string, requestHeaders?: Headers): Promise<string> {
  const name = normalizeDisplayName(input);
  if (!name) throw new Error("Escribe tu nombre.");
  try {
    const auth = await getBetterAuth();
    const hdrs = await resolveServerRequestHeaders(requestHeaders);
    const result = await auth.api.updateUser({
      headers: hdrs,
      body: { displayName: name },
    });
    if (!result?.status) {
      throw new Error("No se pudo guardar tu nombre. Inténtalo de nuevo.");
    }
    return name;
  } catch (err) {
    if (err instanceof Error && err.message === "Escribe tu nombre.") throw err;
    throw new Error("No se pudo guardar tu nombre. Inténtalo de nuevo.");
  }
}

/** Valida, limpia los metadatos, sube la foto a R2 y registra `avatar_updated_at` en D1 vía `TenantDb`. */
export async function uploadUserAvatar(userId: string, input: Uint8Array): Promise<string> {
  const { bytes, contentType } = sanitizeWallpaperImage(input);
  const normalizedId = userId.trim().toLowerCase();
  if (!isValidStorageUuid(normalizedId)) {
    throw new Error("No se pudo subir tu foto. Inténtalo de nuevo.");
  }
  const key = userAvatarKey(normalizedId);
  try {
    const [storage, binding] = await Promise.all([getStoragePort(), getD1Database()]);
    const stored = await storage.put(key, bytes, { contentType, cacheControl: "private, max-age=300" });
    const updatedAt = stored.uploadedAt ?? new Date().toISOString();
    const tenant = new TenantDb(binding, { userId: normalizedId });
    await new D1UserPresenceRepository(tenant).setAvatarUpdatedAt(updatedAt);
    return buildAvatarMediaUrl(normalizedId, updatedAt);
  } catch (err) {
    if (err instanceof WallpaperImageError) throw err;
    throw new Error("No se pudo subir tu foto. Inténtalo de nuevo.");
  }
}

/** Devuelve la URL privada del avatar propio si existe en R2; null si no existe. */
export async function signUserAvatar(userId: string): Promise<string | null> {
  const normalizedId = userId.trim().toLowerCase();
  if (!isValidStorageUuid(normalizedId)) return null;
  try {
    const storage = await getOptionalStoragePort();
    if (!storage) return null;
    const head = await storage.head(userAvatarKey(normalizedId));
    if (!head) return null;
    let version: string | null = head.uploadedAt ?? head.etag ?? null;
    const binding = await getOptionalD1Database();
    if (binding) {
      const tenant = new TenantDb(binding, { userId: normalizedId });
      const dbUpdatedAt = await new D1UserPresenceRepository(tenant).getAvatarUpdatedAt(normalizedId).catch(() => null);
      if (dbUpdatedAt) version = dbUpdatedAt;
    }
    return buildAvatarMediaUrl(normalizedId, version);
  } catch {
    return null;
  }
}

/** Resuelve la URL privada del avatar de un compañero tras verificar sesión y agencia compartida vía `TenantDb`. */
export async function signCoworkerAvatar(userId: string, requestHeaders?: Headers): Promise<string | null> {
  const normalizedId = userId.trim().toLowerCase();
  if (!isValidStorageUuid(normalizedId)) return null;
  try {
    const { claims } = await getVerifiedServerSession(requestHeaders);
    const [binding, storage] = await Promise.all([getOptionalD1Database(), getOptionalStoragePort()]);
    if (!binding || !storage) return null;
    const presenceRepo = new D1UserPresenceRepository(new TenantDb(binding, { userId: claims.sub }));
    const allowed = await presenceRepo.sharesAgencyWith(normalizedId);
    if (!allowed) return null;
    const [avatarUpdatedAt, head] = await Promise.all([
      presenceRepo.getAvatarUpdatedAt(normalizedId),
      storage.head(userAvatarKey(normalizedId)),
    ]);
    if (!head) return null;
    return buildAvatarMediaUrl(normalizedId, avatarUpdatedAt ?? head.uploadedAt ?? head.etag ?? null);
  } catch {
    return null;
  }
}

/** Resuelve en lote las URLs privadas de avatares de miembros autorizados (agencia compartida) omitiendo quienes no tienen foto. */
export async function signCoworkerAvatars(
  entries: ReadonlyArray<{ id: string; hasAvatar?: boolean }>,
  requestHeaders?: Headers,
): Promise<Map<string, string | null>> {
  const result = new Map<string, string | null>();
  const candidates: Array<{ originalId: string; normalizedId: string }> = [];
  for (const entry of entries) {
    if (result.has(entry.id)) continue;
    const normalizedId = entry.id.trim().toLowerCase();
    result.set(entry.id, null);
    if (entry.hasAvatar !== false && isValidStorageUuid(normalizedId)) {
      candidates.push({ originalId: entry.id, normalizedId });
    }
  }
  if (!candidates.length) return result;
  try {
    const { claims } = await getVerifiedServerSession(requestHeaders);
    const [binding, storage] = await Promise.all([getOptionalD1Database(), getOptionalStoragePort()]);
    if (!binding || !storage) return result;
    const presenceRepo = new D1UserPresenceRepository(new TenantDb(binding, { userId: claims.sub }));
    const authorizedMeta = await presenceRepo.getAuthorizedAvatarMeta(candidates.map((c) => c.normalizedId));
    await Promise.all(
      candidates.map(async ({ originalId, normalizedId }) => {
        const meta = authorizedMeta.get(normalizedId);
        if (!meta) return;
        try {
          const head = await storage.head(userAvatarKey(normalizedId));
          if (!head) return;
          result.set(originalId, buildAvatarMediaUrl(normalizedId, meta.avatarUpdatedAt ?? head.uploadedAt ?? head.etag ?? null));
        } catch {
          result.set(originalId, null);
        }
      }),
    );
  } catch {
    // Si la sesión, D1 o Storage fallan, el directorio sigue funcionando con iniciales.
  }
  return result;
}

export async function removeUserAvatar(userId: string): Promise<void> {
  const normalizedId = userId.trim().toLowerCase();
  if (!isValidStorageUuid(normalizedId)) {
    throw new Error("No se pudo quitar tu foto.");
  }
  try {
    const [storage, binding] = await Promise.all([getStoragePort(), getD1Database()]);
    await storage.delete(userAvatarKey(normalizedId));
    const tenant = new TenantDb(binding, { userId: normalizedId });
    await new D1UserPresenceRepository(tenant).setAvatarUpdatedAt(null);
  } catch {
    throw new Error("No se pudo quitar tu foto.");
  }
}

/**
 * Carga binaria autenticada para `GET /api/media/avatars/[userId]`.
 * Exige sesión verificada (lanza `SessionExpiredError`), valida UUID y autoriza solo al dueño o compañero de agencia en D1.
 */
export async function loadVerifiedAvatarBinary(
  targetUserId: string,
  requestHeaders?: Headers,
): Promise<VerifiedMediaBinary | null> {
  const { claims } = await getVerifiedServerSession(requestHeaders);
  const normalizedId = targetUserId.trim().toLowerCase();
  if (!isValidStorageUuid(normalizedId)) return null;
  const [binding, storage] = await Promise.all([getD1Database(), getStoragePort()]);
  const tenant = new TenantDb(binding, { userId: claims.sub });
  const allowed = await new D1UserPresenceRepository(tenant).sharesAgencyWith(normalizedId);
  if (!allowed) return null;
  const object = await storage.get(userAvatarKey(normalizedId));
  if (!object) return null;
  const sniffed = sniffWallpaperType(object.bytes);
  const declaredMime = object.contentType?.split(";")[0]?.trim().toLowerCase() ?? null;
  if (!sniffed || (declaredMime !== null && declaredMime !== sniffed)) return null;
  return { bytes: object.bytes, contentType: sniffed };
}
