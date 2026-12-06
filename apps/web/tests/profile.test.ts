import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { presenceStatusSchema } from "@hubly/contracts";
import { signUpWithPasswordAction } from "../src/actions/auth";
import { GET as authGet, POST as authPost } from "../src/app/api/auth/[...all]/route";
import {
  AVATAR_MEDIA_BASE_PATH,
  DISPLAY_NAME_MAX,
  avatarObjectPath,
  cookieHeaderFromSetCookies,
  createInMemoryEmailAdapterForTests,
  createInMemoryStorageAdapterForTests,
  getVerifiedServerSession,
  loadUserPresence,
  normalizeDisplayName,
  removeUserAvatar,
  saveUserDisplayName,
  saveUserPresence,
  setBetterAuthForTests,
  setD1DatabaseForTests,
  setEmailPortForTests,
  setStoragePortForTests,
  signUserAvatar,
  uploadUserAvatar,
} from "../src/server/composition";
import { createTestD1Database, type TestD1Handle } from "./helpers/test-d1";

function extractFirstUrl(text: string): string {
  const match = /https?:\/\/[^\s"'<>]+/.exec(text);
  if (!match?.[0]) throw new Error(`No se encontró URL en el correo:\n${text}`);
  return match[0];
}

const exifJpeg = () => {
  const seg = (marker: number, text: string) => [0xff, marker, 0, text.length + 2, ...Array.from(text, (c) => c.charCodeAt(0))];
  return Uint8Array.from([0xff, 0xd8, ...seg(0xe0, "JFIF\0"), ...seg(0xe1, "Exif\0\0GPSLatitude"), ...seg(0xda, "\x01\x01\0\0\x3f\0"), 0x11, 0x22, 0xff, 0xd9]);
};

describe("Perfil (issue 135), presencia en D1 (issue 327) y avatar privado en R2 (issue 330)", () => {
  let d1: TestD1Handle | null = null;

  afterEach(() => {
    setBetterAuthForTests(null);
    setEmailPortForTests(null);
    setD1DatabaseForTests(null);
    setStoragePortForTests(null);
    d1?.close();
    d1 = null;
  });

  it("usa la clave canónica de R2 avatars/{userId}/foto y la ruta privada /api/media/avatars", () => {
    const uid = "11111111-1111-4111-8111-111111111111";
    expect(AVATAR_MEDIA_BASE_PATH).toBe("/api/media/avatars");
    expect(avatarObjectPath(uid)).toBe(`avatars/${uid}/foto`);
  });

  it("limpia el nombre: sin controles ni bidi, sin espacios de sobra, con tope y sin aceptar vacíos", () => {
    expect(normalizeDisplayName("  Ana   López ")).toBe("Ana López");
    expect(normalizeDisplayName("Ana\n\tLópez")).toBe("Ana López");
    expect(normalizeDisplayName("\u202eAna\u0007\u2066 López\u0000")).toBe("Ana López");
    expect(normalizeDisplayName("\u061c\u200b\ufeff")).toBeNull();
    expect(normalizeDisplayName("\u202e\u0000\u0007")).toBeNull();
    expect(normalizeDisplayName("   ")).toBeNull();
    expect(normalizeDisplayName("x".repeat(80))).toHaveLength(DISPLAY_NAME_MAX);
  });

  it("el estado solo acepta en línea, ausente o no molestar (issue 143)", () => {
    for (const status of ["online", "away", "dnd"]) expect(presenceStatusSchema.safeParse(status).success).toBe(true);
    expect(presenceStatusSchema.safeParse("invisible").success).toBe(false);
  });

  it("persiste display_name, presencia y avatar (R2 + avatar_updated_at en D1), degradando seguro sin binding", async () => {
    // Sin binding D1: lectura degrada a "online", escritura falla con mensaje en español.
    expect(await loadUserPresence("u-sin-d1")).toBe("online");
    await expect(saveUserPresence("u-sin-d1", "away")).rejects.toThrow("No se pudo cambiar tu estado.");

    d1 = createTestD1Database();
    const emailAdapter = createInMemoryEmailAdapterForTests();
    const storage = createInMemoryStorageAdapterForTests();
    setD1DatabaseForTests(d1.binding);
    setEmailPortForTests(emailAdapter);
    setStoragePortForTests(storage);

    await signUpWithPasswordAction({ email: "perfil@agencia.es", password: "password123" });
    const verifyRes = await authGet(new Request(extractFirstUrl(emailAdapter.sent[0]!.text)));
    const sessionHeaders = new Headers({ cookie: cookieHeaderFromSetCookies(verifyRes.headers) });
    const sessionBefore = await getVerifiedServerSession(sessionHeaders);
    expect(sessionBefore.displayName).toBeNull();

    // Rechaza nombre vacío / solo controles.
    await expect(saveUserDisplayName("   \u200b  ", sessionHeaders)).rejects.toThrow("Escribe tu nombre.");
    // Sin sesión válida rechaza actualizar display_name.
    await expect(saveUserDisplayName("Ana López", new Headers())).rejects.toThrow("No se pudo guardar tu nombre.");

    // Actualiza display_name en D1 y se refleja en getVerifiedServerSession.
    const savedName = await saveUserDisplayName("  \u202eAna   López\u0000  ", sessionHeaders);
    expect(savedName).toBe("Ana López");
    const sessionAfter = await getVerifiedServerSession(sessionHeaders);
    expect(sessionAfter.displayName).toBe("Ana López");
    const dbUserRow = d1.sqlite.prepare("SELECT display_name FROM user WHERE id = ?").get(sessionBefore.claims.sub) as { display_name: string } | undefined;
    expect(dbUserRow?.display_name).toBe("Ana López");

    // Incluso una petición HTTP directa a /api/auth/update-user sanea bidi/controles y respeta DISPLAY_NAME_MAX.
    const directUpdate = await authPost(new Request("http://127.0.0.1:3100/api/auth/update-user", {
      method: "POST",
      headers: {
        cookie: cookieHeaderFromSetCookies(verifyRes.headers),
        origin: "http://127.0.0.1:3100",
        "content-type": "application/json",
      },
      body: JSON.stringify({ displayName: `\u202e${"A".repeat(75)}\u0007` }),
    }));
    expect(directUpdate.status).toBe(200);
    const directRow = d1.sqlite.prepare("SELECT display_name FROM user WHERE id = ?").get(sessionBefore.claims.sub) as { display_name: string } | undefined;
    expect(directRow?.display_name).toBe("A".repeat(DISPLAY_NAME_MAX));

    // Presencia en D1 vía TenantDb + D1UserPresenceRepository.
    expect(await loadUserPresence(sessionBefore.claims.sub)).toBe("online");
    expect(await saveUserPresence(sessionBefore.claims.sub, "away")).toBe("away");
    expect(await loadUserPresence(sessionBefore.claims.sub)).toBe("away");
    expect(await saveUserPresence(sessionBefore.claims.sub, "dnd")).toBe("dnd");
    expect(await loadUserPresence(sessionBefore.claims.sub)).toBe("dnd");
    expect(await saveUserPresence(sessionBefore.claims.sub, "online")).toBe("online");
    expect(await loadUserPresence(sessionBefore.claims.sub)).toBe("online");

    // Avatar en StoragePort (R2) + user.has_avatar / avatar_updated_at en D1.
    const uid = sessionBefore.claims.sub;
    expect(await signUserAvatar(uid)).toBeNull();
    const uploadedUrl = await uploadUserAvatar(uid, exifJpeg());
    expect(uploadedUrl).toMatch(new RegExp(`^/api/media/avatars/${uid}\\?v=`));
    const storedObj = await storage.get(avatarObjectPath(uid));
    expect(storedObj?.contentType).toBe("image/jpeg");
    expect(Buffer.from(storedObj!.bytes).toString("latin1")).not.toContain("GPS");

    const avatarRow = d1.sqlite.prepare("SELECT has_avatar, avatar_updated_at FROM user WHERE id = ?").get(uid) as { has_avatar: number; avatar_updated_at: string | null };
    expect(avatarRow.has_avatar).toBe(1);
    expect(avatarRow.avatar_updated_at).toBeTruthy();
    expect(await signUserAvatar(uid)).toBe(`/api/media/avatars/${uid}?v=${encodeURIComponent(avatarRow.avatar_updated_at!)}`);

    await removeUserAvatar(uid);
    expect(await storage.head(avatarObjectPath(uid))).toBeNull();
    expect(await signUserAvatar(uid)).toBeNull();
    const clearedRow = d1.sqlite.prepare("SELECT has_avatar, avatar_updated_at FROM user WHERE id = ?").get(uid) as { has_avatar: number; avatar_updated_at: string | null };
    expect(clearedRow).toEqual({ has_avatar: 0, avatar_updated_at: null });
  });
});
