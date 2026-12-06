import "server-only";
import type { PresenceStatus } from "@hubly/contracts";
import { D1UserPresenceRepository, TenantDb } from "@hubly/db";
import { createSupabaseServerClient, getBetterAuth, resolveServerRequestHeaders } from "./auth";
import { getD1Database, getOptionalD1Database } from "./d1-runtime";
import { DISPLAY_NAME_MAX, normalizeDisplayName } from "./email-link";
import { sanitizeWallpaperImage } from "./wallpaper-image";

export { DISPLAY_NAME_MAX, normalizeDisplayName };

// Perfil de la persona (issue 135, ADR 0015): `display_name` y `user_presence` persisten en D1
// (Better Auth + TenantDb). La foto de avatar conserva temporalmente Storage legacy hasta PR 8 (R2).

export const AVATAR_BUCKET = "user-avatars";
export const AVATAR_SIGNED_URL_SECONDS = 60 * 60;

/** Un solo archivo por persona, en su carpeta: subir otra foto la reemplaza. */
export const avatarObjectPath = (userId: string) => `${userId}/foto`;

export interface UserProfile { name: string | null; avatarUrl: string | null; presence: PresenceStatus }

/** URL firmada de la foto; si no hay foto, la firma falla y queda en null. El nombre llega con la sesión.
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

// Legacy temporal solo para Storage; los métodos de avatar migran a R2 en PR 8.

/** Valida, limpia los metadatos y sube la foto; devuelve una URL firmada de una hora. */
export async function uploadUserAvatar(userId: string, input: Uint8Array): Promise<string> {
  const { bytes, contentType } = sanitizeWallpaperImage(input);
  const bucket = (await createSupabaseServerClient()).storage.from(AVATAR_BUCKET);
  const { error } = await bucket.upload(avatarObjectPath(userId), bytes, { contentType, upsert: true, cacheControl: "3600" });
  if (error) throw new Error("No se pudo subir tu foto. Inténtalo de nuevo.");
  const signed = await signUserAvatar(userId);
  if (!signed) throw new Error("La foto se subió, pero no se pudo mostrar. Recarga la página.");
  return signed;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function signUserAvatar(userId: string): Promise<string | null> {
  const bucket = (await createSupabaseServerClient()).storage.from(AVATAR_BUCKET);
  const { data, error } = await bucket.createSignedUrl(avatarObjectPath(userId), AVATAR_SIGNED_URL_SECONDS);
  return error || !data?.signedUrl ? null : data.signedUrl;
}

/** Firma la URL temporal (1 h) del avatar de un compañero usando siempre la sesión verificada (RLS decide; nunca service_role). */
export async function signCoworkerAvatar(userId: string): Promise<string | null> {
  const normalized = userId.trim();
  if (!UUID_PATTERN.test(normalized)) return null;
  try {
    return await signUserAvatar(normalized);
  } catch {
    return null;
  }
}

/** Firma en lote los avatares de miembros del directorio omitiendo quienes no tienen foto o tienen ID inválido. */
export async function signCoworkerAvatars(
  entries: ReadonlyArray<{ id: string; hasAvatar?: boolean }>,
): Promise<Map<string, string | null>> {
  const result = new Map<string, string | null>();
  const toSign: string[] = [];
  for (const entry of entries) {
    const id = entry.id.trim();
    if (result.has(entry.id)) continue;
    if (entry.hasAvatar === false || !UUID_PATTERN.test(id)) {
      result.set(entry.id, null);
    } else {
      result.set(entry.id, null);
      toSign.push(entry.id);
    }
  }
  if (!toSign.length) return result;
  try {
    const bucket = (await createSupabaseServerClient()).storage.from(AVATAR_BUCKET);
    const items = toSign.map((id) => ({ id, path: avatarObjectPath(id.trim()) }));
    if (typeof bucket.createSignedUrls === "function") {
      try {
        const { data, error } = await bucket.createSignedUrls(items.map((item) => item.path), AVATAR_SIGNED_URL_SECONDS);
        if (!error && Array.isArray(data)) {
          const byPath = new Map<string, string | null>();
          for (const row of data) {
            if (row.path) byPath.set(row.path, row.error || !row.signedUrl ? null : row.signedUrl);
          }
          for (const item of items) {
            result.set(item.id, byPath.get(item.path) ?? null);
          }
          return result;
        }
      } catch {
        // Si el lote falla con excepción, se recurre a la firma individual en paralelo.
      }
    }
    await Promise.all(
      items.map(async ({ id, path }) => {
        try {
          const { data, error } = await bucket.createSignedUrl(path, AVATAR_SIGNED_URL_SECONDS);
          result.set(id, error || !data?.signedUrl ? null : data.signedUrl);
        } catch {
          result.set(id, null);
        }
      }),
    );
  } catch {
    // Si la sesión o Storage fallan, el directorio sigue funcionando con iniciales.
  }
  return result;
}

export async function removeUserAvatar(userId: string): Promise<void> {
  const bucket = (await createSupabaseServerClient()).storage.from(AVATAR_BUCKET);
  const { error } = await bucket.remove([avatarObjectPath(userId)]);
  if (error) throw new Error("No se pudo quitar tu foto.");
}
