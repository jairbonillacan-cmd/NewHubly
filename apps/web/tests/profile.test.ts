import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { presenceStatusSchema } from "@hubly/contracts";
import { signUpWithPasswordAction } from "../src/actions/auth";
import { GET as authGet, POST as authPost } from "../src/app/api/auth/[...all]/route";
import {
  AVATAR_BUCKET,
  DISPLAY_NAME_MAX,
  avatarObjectPath,
  cookieHeaderFromSetCookies,
  createInMemoryEmailAdapterForTests,
  getVerifiedServerSession,
  loadUserPresence,
  normalizeDisplayName,
  saveUserDisplayName,
  saveUserPresence,
  setBetterAuthForTests,
  setD1DatabaseForTests,
  setEmailPortForTests,
} from "../src/server/composition";
import { createTestD1Database, type TestD1Handle } from "./helpers/test-d1";

function extractFirstUrl(text: string): string {
  const match = /https?:\/\/[^\s"'<>]+/.exec(text);
  if (!match?.[0]) throw new Error(`No se encontró URL en el correo:\n${text}`);
  return match[0];
}

describe("Perfil (issue 135) y presencia en D1 (issue 327)", () => {
  let d1: TestD1Handle | null = null;

  afterEach(() => {
    setBetterAuthForTests(null);
    setEmailPortForTests(null);
    setD1DatabaseForTests(null);
    d1?.close();
    d1 = null;
  });

  it("guarda la foto en la carpeta de la persona, en su propio bucket", () => {
    expect(AVATAR_BUCKET).toBe("user-avatars");
    expect(avatarObjectPath("u-1")).toBe("u-1/foto");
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

  it("persiste display_name vía Better Auth y user_presence vía TenantDb en D1 real, degradando seguro sin binding", async () => {
    // Sin binding D1: lectura degrada a "online", escritura falla con mensaje en español.
    expect(await loadUserPresence("u-sin-d1")).toBe("online");
    await expect(saveUserPresence("u-sin-d1", "away")).rejects.toThrow("No se pudo cambiar tu estado.");

    d1 = createTestD1Database();
    const emailAdapter = createInMemoryEmailAdapterForTests();
    setD1DatabaseForTests(d1.binding);
    setEmailPortForTests(emailAdapter);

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
  });
});
