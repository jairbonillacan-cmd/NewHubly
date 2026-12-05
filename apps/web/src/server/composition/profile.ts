import "server-only";
import type { PresenceStatus } from "@hubly/contracts";
import { createSupabaseServerClient } from "./auth";
import { sanitizeWallpaperImage } from "./wallpaper-image";

// Perfil de la persona (issue 135): nombre visible en los metadatos de Auth y foto en un bucket privado, una carpeta
// por persona, igual que «Tu imagen» (ADR 0008). Siempre con la sesión de la persona: RLS decide; nunca service_role.

export const AVATAR_BUCKET = "user-avatars";
export const AVATAR_SIGNED_URL_SECONDS = 60 * 60;
export const DISPLAY_NAME_MAX = 60;

/** Un solo archivo por persona, en su carpeta: subir otra foto la reemplaza. */
export const avatarObjectPath = (userId: string) => `${userId}/foto`;

export interface UserProfile { name: string | null; avatarUrl: string | null; presence: PresenceStatus }

/** URL firmada de la foto; si no hay foto, la firma falla y queda en null. El nombre llega con la sesión.
 *  El perfil es accesorio: si no se puede leer, Hoy carga igual con la inicial del correo. */
export async function loadUserProfile(userId: string, displayName: string | null): Promise<UserProfile> {
  const [avatarUrl, presence] = await Promise.all([signUserAvatar(userId).catch(() => null), loadUserPresence(userId)]);
  return { name: displayName, avatarUrl, presence };
}

/** Estado elegido por la persona (issue 143); sin fila guardada, o si no se puede leer, cuenta como «en línea». */
export async function loadUserPresence(userId: string): Promise<PresenceStatus> {
  try {
    const { data } = await (await createSupabaseServerClient()).from("user_presence").select("status").eq("user_id", userId).maybeSingle();
    const status = (data as { status?: unknown } | null)?.status;
    return status === "away" || status === "dnd" ? status : "online";
  } catch {
    return "online";
  }
}

export async function saveUserPresence(userId: string, status: PresenceStatus): Promise<PresenceStatus> {
  const { error } = await (await createSupabaseServerClient()).from("user_presence")
    .upsert({ user_id: userId, status, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
  if (error) throw new Error("No se pudo cambiar tu estado.");
  return status;
}

/** Limpia caracteres de control/bidi/invisibles y espacios repetidos, corta al máximo y rechaza vacíos. */
export function normalizeDisplayName(input: string): string | null {
  const sanitized = input
    .replace(/\s+/g, " ")
    .replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, DISPLAY_NAME_MAX);
  return sanitized || null;
}

export async function saveUserDisplayName(input: string): Promise<string> {
  const name = normalizeDisplayName(input);
  if (!name) throw new Error("Escribe tu nombre.");
  const { error } = await (await createSupabaseServerClient()).auth.updateUser({ data: { display_name: name } });
  if (error) throw new Error("No se pudo guardar tu nombre. Inténtalo de nuevo.");
  return name;
}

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
