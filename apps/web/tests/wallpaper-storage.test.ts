import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { GET as getWallpaperRoute } from "../src/app/api/media/wallpaper/route";
import {
  WALLPAPER_MEDIA_PATH,
  WallpaperImageError,
  createInMemoryStorageAdapterForTests,
  removeUserWallpaper,
  resolveStorageRuntime,
  setCloudflareEnvForTests,
  setSessionResolverForTests,
  setStoragePortForTests,
  signUserWallpaper,
  uploadUserWallpaper,
  wallpaperObjectPath,
} from "../src/server/composition";

const anaId = "11111111-1111-4111-8111-111111111111";
const betoId = "22222222-2222-4222-8222-222222222222";

const exifJpeg = () => {
  const seg = (marker: number, text: string) => [0xff, marker, 0, text.length + 2, ...Array.from(text, (c) => c.charCodeAt(0))];
  return Uint8Array.from([0xff, 0xd8, ...seg(0xe0, "JFIF\0"), ...seg(0xe1, "Exif\0\0GPSLatitude"), ...seg(0xda, "\x01\x01\0\0\x3f\0"), 0x11, 0x22, 0xff, 0xd9]);
};

describe("«Tu imagen» en Cloudflare R2 (StoragePort) y ruta privada /api/media/wallpaper (#84, ADR 0008, ADR 0015)", () => {
  afterEach(() => {
    setSessionResolverForTests(null);
    setStoragePortForTests(null);
    setCloudflareEnvForTests(null);
  });

  it("limpia los metadatos antes de subir, usa la clave canónica wallpapers/{userId}/fondo y devuelve /api/media/wallpaper?v=...", async () => {
    const storage = createInMemoryStorageAdapterForTests();
    setStoragePortForTests(storage);

    expect(await signUserWallpaper(anaId)).toBeNull();
    const url = await uploadUserWallpaper(anaId, exifJpeg());
    expect(url).toMatch(/^\/api\/media\/wallpaper\?v=\d+$/);

    const key = wallpaperObjectPath(anaId);
    expect(key).toBe(`wallpapers/${anaId}/fondo`);
    const stored = await storage.get(key);
    expect(stored?.contentType).toBe("image/jpeg");
    expect(Buffer.from(stored!.bytes).toString("latin1")).not.toContain("GPS");

    const signed = await signUserWallpaper(anaId);
    expect(signed).toMatch(new RegExp(`^${WALLPAPER_MEDIA_PATH}\\?v=`));

    await removeUserWallpaper(anaId);
    expect(await storage.head(key)).toBeNull();
    expect(await signUserWallpaper(anaId)).toBeNull();
  });

  it("no sube nada si el archivo no es una imagen válida o pesa demasiado", async () => {
    const storage = createInMemoryStorageAdapterForTests();
    setStoragePortForTests(storage);

    await expect(uploadUserWallpaper(anaId, new TextEncoder().encode("<svg onload='alert(1)'/>"))).rejects.toThrow(WallpaperImageError);
    const big = new Uint8Array(5 * 1024 * 1024 + 1);
    big.set(exifJpeg());
    await expect(uploadUserWallpaper(anaId, big)).rejects.toThrow(/5 MB/);
    expect(storage.keys()).toEqual([]);
  });

  it("GET /api/media/wallpaper exige sesión (401), ignora userId de query y sirve solo el fondo propio con cabeceras seguras", async () => {
    const storage = createInMemoryStorageAdapterForTests();
    setStoragePortForTests(storage);
    await uploadUserWallpaper(anaId, exifJpeg());

    // 1. Sin sesión → 401
    setSessionResolverForTests(() => null);
    const unauth = await getWallpaperRoute(new Request("http://localhost:3100/api/media/wallpaper"));
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("x-content-type-options")).toBe("nosniff");
    expect(unauth.headers.get("cache-control")).toBe("private, no-store");

    // 2. Beto (sin fondo propio) intenta pasar ?userId=anaId → 404 (jamás lee el fondo de Ana!)
    setSessionResolverForTests(() => ({ claims: { sub: betoId, role: "authenticated" }, email: "beto@hubly.mx", displayName: null }));
    expect((await getWallpaperRoute(new Request(`http://localhost:3100/api/media/wallpaper?userId=${anaId}`))).status).toBe(404);

    // 3. Ana solicita su propio fondo → 200 con cabeceras estrictas
    setSessionResolverForTests(() => ({ claims: { sub: anaId, role: "authenticated" }, email: "ana@hubly.mx", displayName: null }));
    const ok = await getWallpaperRoute(new Request("http://localhost:3100/api/media/wallpaper"));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("image/jpeg");
    expect(ok.headers.get("x-content-type-options")).toBe("nosniff");
    expect(ok.headers.get("cache-control")).toBe("private, no-store");
    expect(ok.headers.get("content-disposition")).toBe("inline");
    expect(ok.headers.get("content-security-policy")).toBe("sandbox");
    expect(Buffer.from(await ok.arrayBuffer()).toString("latin1")).not.toContain("GPS");

    // 4. Defensa en profundidad: si un objeto en R2 contiene HTML/SVG se rechaza con 404.
    await storage.put(wallpaperObjectPath(anaId), new TextEncoder().encode("<html><script>alert(1)</script></html>"), { contentType: "text/html" });
    expect((await getWallpaperRoute(new Request("http://localhost:3100/api/media/wallpaper"))).status).toBe(404);
  });

  it("resolveStorageRuntime detecta binding MEDIA_BUCKET (con y sin firma S3) y falla cerrado en producción sin binding", async () => {
    const objects = new Map<string, Uint8Array>();
    const fakeBucket = {
      head: vi.fn(async () => null),
      get: vi.fn(async () => null),
      put: vi.fn(async (key: string, value: Uint8Array) => {
        objects.set(key, value);
        return { key, size: value.byteLength, httpMetadata: { contentType: "image/jpeg" } };
      }),
      delete: vi.fn(async () => {}),
    };

    // Sin credenciales S3: binding puro (supportsDirectPresignedUpload = false)
    setCloudflareEnvForTests({ MEDIA_BUCKET: fakeBucket });
    const bindingOnly = await resolveStorageRuntime({ NODE_ENV: "production" });
    expect(bindingOnly.supportsDirectPresignedUpload).toBe(false);

    // Con credenciales S3 R2: habilita URLs prefirmadas SigV4 directas
    setCloudflareEnvForTests({
      MEDIA_BUCKET: fakeBucket,
      R2_ACCOUNT_ID: "acct123456",
      R2_BUCKET_NAME: "hubly-media-privada",
      R2_ACCESS_KEY_ID: "key-id-test",
      R2_SECRET_ACCESS_KEY: "secret-key-test",
    });
    const withPresign = await resolveStorageRuntime();
    expect(withPresign.supportsDirectPresignedUpload).toBe(true);
    const presigned = await withPresign.port.createPresignedUploadUrl({
      key: `quarantine/${anaId}/${betoId}/${anaId}`,
      contentType: "image/png",
      contentLength: 100,
    });
    expect(presigned.url).toContain("https://acct123456.r2.cloudflarestorage.com/hubly-media-privada/quarantine/");
    expect(presigned.url).toContain("X-Amz-Signature=");

    // En producción sin MEDIA_BUCKET: falla cerrado
    setCloudflareEnvForTests(null);
    await expect(resolveStorageRuntime({ NODE_ENV: "production" })).rejects.toThrow("Binding de Cloudflare R2 (MEDIA_BUCKET) no disponible");
  });
});
