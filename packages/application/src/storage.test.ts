import { describe, expect, it } from "vitest";
import {
  DEFAULT_DOWNLOAD_PRESIGN_EXPIRES_SECONDS,
  DEFAULT_UPLOAD_PRESIGN_EXPIRES_SECONDS,
  STORAGE_KEY_MAX_BYTES,
  StoragePreconditionError,
  StorageValidationError,
  assertValidContentLength,
  assertValidContentType,
  assertValidCustomMetadata,
  assertValidPresignExpiresIn,
  assertValidStorageHeaderValue,
  assertValidStorageKey,
  buildSafeContentDisposition,
  chatAttachmentFinalKey,
  chatAttachmentQuarantineKey,
  isQuarantineKey,
  isValidStorageKey,
  isValidStorageUuid,
  userAvatarKey,
  userWallpaperKey,
} from "./index.js";

const WS_ID = "550e8400-e29b-41d4-a716-446655440000";
const CONV_ID = "660e8400-e29b-41d4-a716-446655440111";
const ATT_ID = "770e8400-e29b-41d4-a716-446655440222";
const USER_ID = "880e8400-e29b-41d4-a716-446655440333";

describe("Application: StoragePort, claves canónicas y validaciones puras", () => {
  it("valida claves de almacenamiento en tiempo lineal O(n) y rechaza traversal, barras y controles", () => {
    const validKeys = [
      chatAttachmentQuarantineKey(WS_ID, CONV_ID, ATT_ID),
      chatAttachmentFinalKey(WS_ID, CONV_ID, ATT_ID),
      userAvatarKey(USER_ID),
      userWallpaperKey(USER_ID),
      "carpeta_1/sub-2/archivo.v1.png",
      "a".repeat(STORAGE_KEY_MAX_BYTES),
    ];
    for (const key of validKeys) {
      expect(isValidStorageKey(key)).toBe(true);
      expect(assertValidStorageKey(key)).toBe(key);
    }

    const invalidKeys = [
      "",
      "/",
      "/inicio/archivo",
      "fin/archivo/",
      "a//b",
      ".",
      "..",
      "a/./b",
      "a/../b",
      "../escape",
      "a\\b",
      "quarantine/a b/c",
      "quarantine/a?x=1",
      "quarantine/a#frag",
      "quarantine/café",
      "quarantine/a\u0000b",
      "quarantine/a\r\nb",
      "quarantine/a\u001fb",
      "quarantine/a\u007fb",
      "quarantine/a\u0080b",
      "quarantine/a\u0085b",
      "quarantine/a\u009fb",
      "a".repeat(STORAGE_KEY_MAX_BYTES + 1),
      `${"a/".repeat(5000)}..`,
    ];

    const start = Date.now();
    for (const bad of invalidKeys) {
      expect(isValidStorageKey(bad)).toBe(false);
      expect(() => assertValidStorageKey(bad)).toThrow(StorageValidationError);
    }
    expect(Date.now() - start).toBeLessThan(200);
  });

  it("construye claves canónicas compatibles con R2 Lifecycle y 0002_chat_d1.sql y valida UUIDs", () => {
    const upperWs = WS_ID.toUpperCase();
    const qKey = chatAttachmentQuarantineKey(upperWs, CONV_ID, ATT_ID);
    const fKey = chatAttachmentFinalKey(upperWs, CONV_ID, ATT_ID);
    const aKey = userAvatarKey(USER_ID.toUpperCase());
    const wKey = userWallpaperKey(USER_ID);

    expect(qKey).toBe(`quarantine/${WS_ID}/${CONV_ID}/${ATT_ID}`);
    expect(fKey).toBe(`${WS_ID}/${CONV_ID}/${ATT_ID}`);
    expect(aKey).toBe(`avatars/${USER_ID}/foto`);
    expect(wKey).toBe(`wallpapers/${USER_ID}/fondo`);

    expect(isQuarantineKey(qKey)).toBe(true);
    expect(isQuarantineKey(fKey)).toBe(false);
    expect(isQuarantineKey(aKey)).toBe(false);
    expect(isQuarantineKey("quarantine/")).toBe(false);
    expect(isQuarantineKey("quarantine/../escape")).toBe(false);
    expect(isQuarantineKey("quarantine-otro/a")).toBe(false);

    expect(isValidStorageUuid(WS_ID)).toBe(true);
    for (const badUuid of ["", "no-uuid", ` ${WS_ID}`, `${WS_ID} `, "../550e8400-e29b-41d4-a716-446655440000", "550e8400-e29b-41d4-a716-44665544000g"]) {
      expect(isValidStorageUuid(badUuid)).toBe(false);
      expect(() => chatAttachmentQuarantineKey(badUuid, CONV_ID, ATT_ID)).toThrow(StorageValidationError);
      expect(() => chatAttachmentFinalKey(WS_ID, badUuid, ATT_ID)).toThrow(StorageValidationError);
      expect(() => userAvatarKey(badUuid)).toThrow(StorageValidationError);
      expect(() => userWallpaperKey(badUuid)).toThrow(StorageValidationError);
    }
  });

  it("valida expiresInSeconds, contentLength, contentType, cabeceras y customMetadata", () => {
    expect(assertValidPresignExpiresIn(undefined, DEFAULT_UPLOAD_PRESIGN_EXPIRES_SECONDS)).toBe(600);
    expect(assertValidPresignExpiresIn(undefined, DEFAULT_DOWNLOAD_PRESIGN_EXPIRES_SECONDS)).toBe(3600);
    expect(assertValidPresignExpiresIn(1, 600)).toBe(1);
    expect(assertValidPresignExpiresIn(3600, 600)).toBe(3600);
    for (const badExp of [0, -1, 3601, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => assertValidPresignExpiresIn(badExp, 600)).toThrow(StorageValidationError);
    }

    expect(assertValidContentLength(1)).toBe(1);
    expect(assertValidContentLength(10 * 1024 * 1024)).toBe(10 * 1024 * 1024);
    for (const badLen of [0, -10, 12.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => assertValidContentLength(badLen)).toThrow(StorageValidationError);
    }

    expect(assertValidContentType("image/png")).toBe("image/png");
    expect(assertValidContentType("IMAGE/JPEG")).toBe("image/jpeg");
    expect(assertValidContentType("application/pdf")).toBe("application/pdf");
    expect(assertValidContentType("text/plain; CHARSET=utf-8")).toBe("text/plain; charset=utf-8");
    for (const badMime of [
      "",
      "   ",
      "image",
      "image/",
      "/png",
      "image/png/extra",
      "image/png\r\nX-Evil: 1",
      "image/png\u0000",
      "image/png\u0085",
      "image/png; malformed",
      "image/png; charset=",
      "image/p ng",
    ]) {
      expect(() => assertValidContentType(badMime)).toThrow(StorageValidationError);
    }

    const validCacheControl = assertValidStorageHeaderValue("  private, max-age=3600  ", "cacheControl");
    expect(validCacheControl).toBe("private, max-age=3600");
    const validContentType = assertValidContentType("image/png");
    const validDisposition = buildSafeContentDisposition(`Propuesta "2026" café.pdf`);
    const HeadersCtor = (
      globalThis as unknown as {
        Headers: new (init: Record<string, string>) => { get(name: string): string | null };
      }
    ).Headers;
    expect(typeof HeadersCtor).toBe("function");
    const headers = new HeadersCtor({
      "Cache-Control": validCacheControl,
      "Content-Type": validContentType,
      "Content-Disposition": validDisposition,
    });
    expect(headers.get("cache-control")).toBe("private, max-age=3600");
    expect(headers.get("content-type")).toBe("image/png");
    expect(headers.get("content-disposition")).toBe(validDisposition);

    for (const badHeader of [
      "",
      "   ",
      "private\r\nX-Inject: 1",
      "\tprivate",
      "private, max-age=60, \u2014",
      "private, \u2028evil",
      "\u2028private",
      "private, \u2029evil",
      "private, \u00A0evil",
      "private, café",
      "private 🚀",
      "private\u007f",
      "private\u0085",
      "a".repeat(1025),
    ]) {
      expect(() => assertValidStorageHeaderValue(badHeader, "cacheControl")).toThrow(StorageValidationError);
    }

    expect(assertValidCustomMetadata({ workspace_id: WS_ID, source: "chat" })).toEqual({
      workspace_id: WS_ID,
      source: "chat",
    });
    expect(() => assertValidCustomMetadata({ "bad key": "1" })).toThrow(StorageValidationError);
    expect(() => assertValidCustomMetadata({ ok: "line1\r\nline2" })).toThrow(StorageValidationError);
    const protoPayload = Object.defineProperty({}, "__proto__", { value: "x", enumerable: true }) as Record<string, string>;
    expect(() => assertValidCustomMetadata(protoPayload)).toThrow(StorageValidationError);

    const err = new StoragePreconditionError("k/1");
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("StoragePreconditionError");
    expect(err.key).toBe("k/1");
  });

  it("construye Content-Disposition seguro (RFC 5987 + fallback ASCII) y rechaza controles/CRLF", () => {
    expect(buildSafeContentDisposition("reporte.pdf")).toBe(
      `attachment; filename="reporte.pdf"; filename*=UTF-8''reporte.pdf`,
    );
    expect(buildSafeContentDisposition("foto.png", true)).toBe(
      `inline; filename="foto.png"; filename*=UTF-8''foto.png`,
    );

    const complex = buildSafeContentDisposition(`Factura "Q4"; café (2026)!* '\\a/b.pdf`);
    expect(complex).toMatch(/^attachment; filename="[^"\\;]+"; filename\*=UTF-8''/);
    expect(complex).toContain(`filename="Factura _Q4__ caf_ (2026)!_ '_a_b.pdf"`);
    expect(complex).toContain(`filename*=UTF-8''Factura%20%22Q4%22%3B%20caf%C3%A9%20%282026%29%21%2A%20%27_a_b.pdf`);

    for (const badName of [
      "",
      "   ",
      ".",
      "..",
      "archivo.pdf\r\nX-Injected: 1",
      "archivo\n.pdf",
      "archivo\u0000.pdf",
      "archivo\u001f.pdf",
      "archivo\u007f.pdf",
      "archivo\u0085.pdf",
      "archivo\u009f.pdf",
      "a".repeat(256),
      "roto\uD800.pdf",
    ]) {
      expect(() => buildSafeContentDisposition(badName)).toThrow(StorageValidationError);
    }
  });
});
