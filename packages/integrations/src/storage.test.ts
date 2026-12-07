import { createHash, createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  StoragePreconditionError,
  StorageValidationError,
  buildSafeContentDisposition,
  chatAttachmentFinalKey,
  chatAttachmentQuarantineKey,
  userAvatarKey,
  userWallpaperKey,
} from "@hubly/application";

vi.mock("server-only", () => ({}));

import {
  InMemoryStorageAdapter,
  R2StorageAdapter,
  createStorageAdapter,
  encodeRfc3986,
  signR2PresignedUrl,
  validateR2EndpointUrl,
  type R2BucketBinding,
  type R2ObjectBodyLike,
  type R2ObjectLike,
  type R2PutOptionsLike,
} from "./index.js";

const WS_ID = "550e8400-e29b-41d4-a716-446655440000";
const CONV_ID = "660e8400-e29b-41d4-a716-446655440111";
const ATT_ID = "770e8400-e29b-41d4-a716-446655440222";
const USER_ID = "880e8400-e29b-41d4-a716-446655440333";

/** Cálculo independiente AWS SigV4 con node:crypto como oráculo criptográfico. */
function computeReferenceSigV4(params: {
  method: "PUT" | "GET";
  canonicalUri: string;
  canonicalQuery: string;
  canonicalHeaders: string;
  signedHeaders: string;
  amzDate: string;
  dateStamp: string;
  region: string;
  service: string;
  secretAccessKey: string;
}): string {
  const canonicalRequest = [
    params.method,
    params.canonicalUri,
    params.canonicalQuery,
    params.canonicalHeaders,
    params.signedHeaders,
    "UNSIGNED-PAYLOAD",
  ].join("\n");
  const requestHash = createHash("sha256").update(canonicalRequest, "utf8").digest("hex");
  const scope = `${params.dateStamp}/${params.region}/${params.service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", params.amzDate, scope, requestHash].join("\n");
  const kDate = createHmac("sha256", `AWS4${params.secretAccessKey}`).update(params.dateStamp, "utf8").digest();
  const kRegion = createHmac("sha256", kDate).update(params.region, "utf8").digest();
  const kService = createHmac("sha256", kRegion).update(params.service, "utf8").digest();
  const kSigning = createHmac("sha256", kService).update("aws4_request", "utf8").digest();
  return createHmac("sha256", kSigning).update(stringToSign, "utf8").digest("hex");
}

interface FakeR2Stored {
  key: string;
  bytes: Uint8Array;
  etag: string;
  uploaded: Date;
  httpMetadata?: R2PutOptionsLike["httpMetadata"];
  customMetadata?: Record<string, string>;
}

/** Fake R2Bucket fiel al contrato de @cloudflare/workers-types (límite 1000 en delete y onlyIf). */
class FakeR2Bucket implements R2BucketBinding {
  readonly store = new Map<string, FakeR2Stored>();
  readonly deleteCalls: string[][] = [];
  failDeleteBatchAt: number | undefined;
  errorToThrow: Error | undefined;
  private seq = 0;

  async head(key: string): Promise<R2ObjectLike | null> {
    if (this.errorToThrow) throw this.errorToThrow;
    const item = this.store.get(key);
    if (!item) return null;
    return {
      key: item.key,
      size: item.bytes.byteLength,
      etag: item.etag,
      uploaded: item.uploaded,
      ...(item.httpMetadata !== undefined ? { httpMetadata: { ...item.httpMetadata } } : {}),
      ...(item.customMetadata !== undefined ? { customMetadata: { ...item.customMetadata } } : {}),
    };
  }

  async get(key: string, options?: { range?: { offset?: number; length?: number } }): Promise<R2ObjectBodyLike | null> {
    const head = await this.head(key);
    const item = this.store.get(key);
    if (!head || !item) return null;
    const offset = options?.range?.offset ?? 0;
    const end = options?.range?.length !== undefined ? Math.min(offset + options.range.length, item.bytes.byteLength) : item.bytes.byteLength;
    const sliced = item.bytes.slice(Math.min(offset, item.bytes.byteLength), end);
    return {
      ...head,
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          if (sliced.byteLength > 0) controller.enqueue(sliced);
          controller.close();
        },
      }),
      async arrayBuffer() {
        const copy = new Uint8Array(sliced.byteLength);
        copy.set(sliced);
        return copy.buffer;
      },
    };
  }

  async put(key: string, value: Uint8Array, options?: R2PutOptionsLike): Promise<R2ObjectLike | null> {
    if (this.errorToThrow) throw this.errorToThrow;
    if (options?.onlyIf?.etagDoesNotMatch === "*" && this.store.has(key)) {
      return null;
    }
    const copy = new Uint8Array(value.byteLength);
    copy.set(value);
    const entry: FakeR2Stored = {
      key,
      bytes: copy,
      etag: `etag-${++this.seq}`,
      uploaded: new Date("2026-12-05T14:30:00.000Z"),
      ...(options?.httpMetadata !== undefined ? { httpMetadata: { ...options.httpMetadata } } : {}),
      ...(options?.customMetadata !== undefined ? { customMetadata: { ...options.customMetadata } } : {}),
    };
    this.store.set(key, entry);
    return this.head(key);
  }

  async delete(keys: string | string[]): Promise<void> {
    if (this.errorToThrow) throw this.errorToThrow;
    const list = Array.isArray(keys) ? keys : [keys];
    if (list.length > 1000) {
      throw new Error("R2 delete supera el límite de 1000 claves");
    }
    this.deleteCalls.push([...list]);
    if (this.failDeleteBatchAt !== undefined && this.deleteCalls.length === this.failDeleteBatchAt) {
      throw new Error("Fallo simulado de lote R2");
    }
    for (const k of list) {
      this.store.delete(k);
    }
  }
}

describe("Integrations: R2StorageAdapter, firma AWS SigV4 e InMemoryStorageAdapter", () => {
  it("firma URLs PUT y GET con AWS SigV4 determinista coincidente con node:crypto y orden canónico", async () => {
    expect(encodeRfc3986("a-zA-Z0-9._~")).toBe("a-zA-Z0-9._~");
    expect(encodeRfc3986("!'()* /café")).toBe("%21%27%28%29%2A%20%2Fcaf%C3%A9");

    const now = new Date("2026-12-05T14:30:00.000Z");
    const accountId = "11112222333344441111222233334444";
    const bucketName = "hubly-media";
    const testKeyId = "test-id-000000000000";
    const testKeySecret = "test-secret-00000000000000000000";
    const quarantineKey = chatAttachmentQuarantineKey(WS_ID, CONV_ID, ATT_ID);

    const putSigned = await signR2PresignedUrl({
      method: "PUT",
      accountId,
      bucketName,
      key: quarantineKey,
      accessKeyId: testKeyId,
      secretAccessKey: testKeySecret,
      contentType: "image/png",
      contentLength: 4096,
      expiresInSeconds: 600,
      now,
    });

    expect(putSigned.method).toBe("PUT");
    expect(putSigned.expiresAt).toBe("2026-12-05T14:40:00.000Z");
    expect(putSigned.requiredHeaders).toEqual({
      "content-type": "image/png",
      "content-length": "4096",
    });

    const putUrl = new URL(putSigned.url);
    expect(putUrl.origin).toBe(`https://${accountId}.r2.cloudflarestorage.com`);
    expect(putUrl.pathname).toBe(`/${bucketName}/${quarantineKey}`);
    expect(Array.from(putUrl.searchParams.keys())).toEqual([
      "X-Amz-Algorithm",
      "X-Amz-Credential",
      "X-Amz-Date",
      "X-Amz-Expires",
      "X-Amz-SignedHeaders",
      "X-Amz-Signature",
    ]);
    expect(putUrl.searchParams.get("X-Amz-Algorithm")).toBe("AWS4-HMAC-SHA256");
    expect(putUrl.searchParams.get("X-Amz-Credential")).toBe(`${testKeyId}/20261205/auto/s3/aws4_request`);
    expect(putUrl.searchParams.get("X-Amz-Date")).toBe("20261205T143000Z");
    expect(putUrl.searchParams.get("X-Amz-Expires")).toBe("600");
    expect(putUrl.searchParams.get("X-Amz-SignedHeaders")).toBe("content-length;content-type;host");

    const putCanonicalQuery = [
      `X-Amz-Algorithm=AWS4-HMAC-SHA256`,
      `X-Amz-Credential=${encodeRfc3986(`${testKeyId}/20261205/auto/s3/aws4_request`)}`,
      `X-Amz-Date=20261205T143000Z`,
      `X-Amz-Expires=600`,
      `X-Amz-SignedHeaders=${encodeRfc3986("content-length;content-type;host")}`,
    ].join("&");
    const expectedPutSig = computeReferenceSigV4({
      method: "PUT",
      canonicalUri: `/${bucketName}/${quarantineKey}`,
      canonicalQuery: putCanonicalQuery,
      canonicalHeaders: `content-length:4096\ncontent-type:image/png\nhost:${accountId}.r2.cloudflarestorage.com\n`,
      signedHeaders: "content-length;content-type;host",
      amzDate: "20261205T143000Z",
      dateStamp: "20261205",
      region: "auto",
      service: "s3",
      secretAccessKey: testKeySecret,
    });
    expect(putUrl.searchParams.get("X-Amz-Signature")).toBe(expectedPutSig);

    // GET con response-content-disposition y response-content-type firmados en orden canónico
    const finalKey = chatAttachmentFinalKey(WS_ID, CONV_ID, ATT_ID);
    const fileName = `Factura "Q4" café.pdf`;
    const getSigned = await signR2PresignedUrl({
      method: "GET",
      accountId,
      bucketName,
      key: finalKey,
      accessKeyId: testKeyId,
      secretAccessKey: testKeySecret,
      downloadFileName: fileName,
      responseContentType: "application/pdf",
      expiresInSeconds: 1800,
      now,
    });

    expect(getSigned.method).toBe("GET");
    expect(getSigned.expiresAt).toBe("2026-12-05T15:00:00.000Z");
    expect(getSigned.requiredHeaders).toEqual({});

    const getUrl = new URL(getSigned.url);
    expect(Array.from(getUrl.searchParams.keys())).toEqual([
      "X-Amz-Algorithm",
      "X-Amz-Credential",
      "X-Amz-Date",
      "X-Amz-Expires",
      "X-Amz-SignedHeaders",
      "response-content-disposition",
      "response-content-type",
      "X-Amz-Signature",
    ]);
    expect(getUrl.searchParams.get("X-Amz-SignedHeaders")).toBe("host");
    const expectedDisposition = buildSafeContentDisposition(fileName, false);
    expect(getUrl.searchParams.get("response-content-disposition")).toBe(expectedDisposition);
    expect(getUrl.searchParams.get("response-content-type")).toBe("application/pdf");

    const getCanonicalQuery = [
      `X-Amz-Algorithm=AWS4-HMAC-SHA256`,
      `X-Amz-Credential=${encodeRfc3986(`${testKeyId}/20261205/auto/s3/aws4_request`)}`,
      `X-Amz-Date=20261205T143000Z`,
      `X-Amz-Expires=1800`,
      `X-Amz-SignedHeaders=host`,
      `response-content-disposition=${encodeRfc3986(expectedDisposition)}`,
      `response-content-type=${encodeRfc3986("application/pdf")}`,
    ].join("&");
    const expectedGetSig = computeReferenceSigV4({
      method: "GET",
      canonicalUri: `/${bucketName}/${finalKey}`,
      canonicalQuery: getCanonicalQuery,
      canonicalHeaders: `host:${accountId}.r2.cloudflarestorage.com\n`,
      signedHeaders: "host",
      amzDate: "20261205T143000Z",
      dateStamp: "20261205",
      region: "auto",
      service: "s3",
      secretAccessKey: testKeySecret,
    });
    expect(getUrl.searchParams.get("X-Amz-Signature")).toBe(expectedGetSig);

    // Endpoint local con prefijo seguro (/cdn-cgi/local/r2/s3) sin doble codificación
    const localSigned = await signR2PresignedUrl({
      method: "GET",
      endpointUrl: "http://127.0.0.1:8787/cdn-cgi/local/r2/s3",
      allowInsecureLocalEndpoint: true,
      bucketName,
      key: finalKey,
      accessKeyId: testKeyId,
      secretAccessKey: testKeySecret,
      expiresInSeconds: 600,
      now,
    });
    expect(new URL(localSigned.url).pathname).toBe(`/cdn-cgi/local/r2/s3/${bucketName}/${finalKey}`);

    // Rechaza traversal codificado (%2e%2e) y rutas con %20 o espacios en endpointUrl al firmar
    for (const badEndpoint of [
      "https://acct.r2.cloudflarestorage.com/a/%2e%2e/evil-bucket",
      "https://proxy.hubly.mx/r2%20prefix",
      "https://proxy.hubly.mx/r2 prefix",
    ]) {
      await expect(
        signR2PresignedUrl({
          method: "GET",
          endpointUrl: badEndpoint,
          bucketName,
          key: finalKey,
          accessKeyId: testKeyId,
          secretAccessKey: testKeySecret,
          now,
        }),
      ).rejects.toThrow(StorageValidationError);
    }

    // Rechaza fechas no-Date o inválidas con StorageValidationError (nunca TypeError)
    for (const badNow of ["2026-12-06" as unknown as Date, null as unknown as Date, new Date("invalid")]) {
      await expect(
        signR2PresignedUrl({
          method: "GET",
          accountId,
          bucketName,
          key: finalKey,
          accessKeyId: testKeyId,
          secretAccessKey: testKeySecret,
          now: badNow,
        }),
      ).rejects.toThrow(StorageValidationError);
    }

    // Rechaza expiraciones fuera de 1..3600
    for (const badExpires of [0, -1, 3601, 1.5, Number.NaN]) {
      await expect(
        signR2PresignedUrl({
          method: "GET",
          accountId,
          bucketName,
          key: finalKey,
          accessKeyId: testKeyId,
          secretAccessKey: testKeySecret,
          expiresInSeconds: badExpires,
          now,
        }),
      ).rejects.toThrow(StorageValidationError);
    }
  });

  it("valida endpointUrl estrictamente (rechaza HTTP remoto, credenciales embebidas, traversal y controles)", () => {
    expect(validateR2EndpointUrl("https://acct123.r2.cloudflarestorage.com").origin).toBe(
      "https://acct123.r2.cloudflarestorage.com",
    );
    expect(() => validateR2EndpointUrl("http://127.0.0.1:8787")).toThrow(StorageValidationError);
    expect(() => validateR2EndpointUrl("http://localhost:8787")).toThrow(StorageValidationError);
    expect(validateR2EndpointUrl("http://127.0.0.1:8787", true).origin).toBe("http://127.0.0.1:8787");
    expect(validateR2EndpointUrl("http://localhost:8787", true).origin).toBe("http://localhost:8787");
    const localPrefix = validateR2EndpointUrl("http://127.0.0.1:8787/cdn-cgi/local/r2/s3", true);
    expect(localPrefix.origin).toBe("http://127.0.0.1:8787");
    expect(localPrefix.pathname).toBe("/cdn-cgi/local/r2/s3");
    expect(validateR2EndpointUrl("http://127.0.0.1:8787/cdn-cgi/local/r2/s3/", true).pathname).toBe(
      "/cdn-cgi/local/r2/s3/",
    );
    expect(() => validateR2EndpointUrl("http://127.0.0.1:8787/cdn-cgi/local/r2/s3")).toThrow(StorageValidationError);
    expect(() => validateR2EndpointUrl("http://acct123.r2.cloudflarestorage.com", true)).toThrow(
      StorageValidationError,
    );

    for (const badEndpoint of [
      "",
      "http://r2.hubly.mx",
      "https://user:pass@acct.r2.cloudflarestorage.com",
      "https://@acct.r2.cloudflarestorage.com",
      "https://acct.r2.cloudflarestorage.com?x=1",
      "https://acct.r2.cloudflarestorage.com#frag",
      "https://acct.r2.cloudflarestorage.com\\@evil.com",
      "https://acct.r2.cloudflarestorage.com/a/../b",
      "https://acct.r2.cloudflarestorage.com/a/./b",
      "https://acct.r2.cloudflarestorage.com/a/%2e%2e/evil-bucket",
      "https://acct.r2.cloudflarestorage.com/a/%2E%2E/evil-bucket",
      "https://proxy.hubly.mx/r2%20prefix",
      "https://proxy.hubly.mx/r2%2520prefix",
      "https://proxy.hubly.mx/r2 prefix",
      "https://acct.r2.cloudflarestorage.com/a//b",
      "https://acct.r2.cloudflarestorage.com//",
      "https://acct.r2.cloudflarestorage.com\r\n",
      "https://acct.r2.cloudflarestorage.com\u0000",
      "https://acct.r2.cloudflarestorage.com\u0085",
      "https://-bad.r2.cloudflarestorage.com",
      "ftp://acct.r2.cloudflarestorage.com",
    ]) {
      expect(() => validateR2EndpointUrl(badEndpoint, true)).toThrow(StorageValidationError);
    }
  });

  it("protege credenciales R2 en campos privados #accessKeyId/#secretAccessKey, redacta errores y soporta modo solo binding", async () => {
    const bucket = new FakeR2Bucket();
    const testKeyId = "test-r2-id-000000000000";
    const testKeySecret = "test-r2-secret-0000000000000000";
    const adapter = new R2StorageAdapter({
      bucket,
      presign: {
        accountId: "11112222333344441111222233334444",
        bucketName: "hubly-media",
        accessKeyId: testKeyId,
        secretAccessKey: testKeySecret,
      },
    });

    expect(Object.keys(adapter)).toEqual([]);
    expect(Object.getOwnPropertyNames(adapter)).toEqual([]);
    expect(Object.getOwnPropertySymbols(adapter)).toEqual([]);
    expect(Reflect.ownKeys(adapter)).toEqual([]);
    expect(JSON.stringify(adapter)).not.toContain(testKeyId);
    expect(JSON.stringify(adapter)).not.toContain(testKeySecret);

    // Redacción defensiva si el binding arroja un error que contiene secretos
    bucket.errorToThrow = new Error(`Fallo R2 con ${testKeyId} y ${testKeySecret}`);
    try {
      await adapter.head(userAvatarKey(USER_ID));
      expect.unreachable("Debió lanzar error");
    } catch (err) {
      const msg = (err as Error).message;
      expect(msg).toContain("[REDACTED]");
      expect(msg).not.toContain(testKeyId);
      expect(msg).not.toContain(testKeySecret);
    }
    bucket.errorToThrow = undefined;

    // Instancia solo con binding: CRUD nativo funciona; presign falla cerrado en español
    const bindingOnly = new R2StorageAdapter({ bucket });
    const avatarKey = userAvatarKey(USER_ID);
    const saved = await bindingOnly.put(avatarKey, Uint8Array.of(1, 2, 3), { contentType: "image/png" });
    expect(saved.key).toBe(avatarKey);
    expect((await bindingOnly.get(avatarKey))?.bytes).toEqual(Uint8Array.of(1, 2, 3));
    await expect(
      bindingOnly.createPresignedUploadUrl({ key: avatarKey, contentType: "image/png", contentLength: 3 }),
    ).rejects.toThrow(/credenciales de firma R2/i);
    await expect(bindingOnly.createPresignedDownloadUrl({ key: avatarKey })).rejects.toThrow(
      /credenciales de firma R2/i,
    );
  });

  it("R2StorageAdapter ejecuta put, onlyIfNotExists, get, head, delete y deleteMany en lotes de 1000", async () => {
    const bucket = new FakeR2Bucket();
    const adapter = new R2StorageAdapter({
      bucket,
      presign: {
        accountId: "11112222333344441111222233334444",
        bucketName: "hubly-media",
        accessKeyId: "test-crud-id-000000000000",
        secretAccessKey: "test-crud-secret-0000000000000000",
      },
      now: () => new Date("2026-12-05T14:30:00.000Z"),
    });

    const finalKey = chatAttachmentFinalKey(WS_ID, CONV_ID, ATT_ID);
    expect(await adapter.head(finalKey)).toBeNull();
    expect(await adapter.get(finalKey)).toBeNull();

    const head1 = await adapter.put(finalKey, Uint8Array.of(0x89, 0x50, 0x4e, 0x47), {
      contentType: "image/png",
      cacheControl: "private, max-age=3600",
      customMetadata: { workspace_id: WS_ID },
      onlyIfNotExists: true,
    });
    expect(head1).toEqual({
      key: finalKey,
      size: 4,
      contentType: "image/png",
      etag: "etag-1",
      uploadedAt: "2026-12-05T14:30:00.000Z",
      cacheControl: "private, max-age=3600",
      customMetadata: { workspace_id: WS_ID },
    });

    // Segunda escritura con onlyIfNotExists falla con StoragePreconditionError sin sobrescribir
    await expect(
      adapter.put(finalKey, Uint8Array.of(9, 9, 9), { contentType: "image/png", onlyIfNotExists: true }),
    ).rejects.toThrow(StoragePreconditionError);
    expect((await adapter.get(finalKey))?.bytes).toEqual(Uint8Array.of(0x89, 0x50, 0x4e, 0x47));

    // Presign desde R2StorageAdapter
    const dl = await adapter.createPresignedDownloadUrl({ key: finalKey, inline: true });
    expect(dl.method).toBe("GET");
    expect(new URL(dl.url).searchParams.get("response-content-disposition")).toBe("inline");

    await adapter.delete(finalKey);
    expect(await adapter.head(finalKey)).toBeNull();

    // deleteMany falla cerrado antes de borrar nada si una clave es inválida
    await expect(adapter.deleteMany([finalKey, "a/../escape"])).rejects.toThrow(StorageValidationError);
    expect(bucket.deleteCalls).toHaveLength(1); // solo la llamada anterior de delete(finalKey)

    // deleteMany divide > 1000 claves (con duplicados eliminados) en lotes de máximo 1000
    bucket.deleteCalls.length = 0;
    const manyKeys = Array.from({ length: 2505 }, (_, i) => `quarantine/batch/obj-${i}`);
    const withDuplicates = [...manyKeys, manyKeys[0]!, manyKeys[1]!];
    const batchRes = await adapter.deleteMany(withDuplicates);
    expect(batchRes.deleted).toHaveLength(2505);
    expect(batchRes.failed).toEqual([]);
    expect(bucket.deleteCalls.map((c) => c.length)).toEqual([1000, 1000, 505]);

    // Si falla un lote, reporta failed sin perder el conteo de deleted
    bucket.deleteCalls.length = 0;
    bucket.failDeleteBatchAt = 2;
    const partialKeys = Array.from({ length: 1200 }, (_, i) => `quarantine/partial/obj-${i}`);
    const partialRes = await adapter.deleteMany(partialKeys);
    expect(partialRes.deleted).toHaveLength(1000);
    expect(partialRes.failed).toHaveLength(200);
  });

  it("InMemoryStorageAdapter completa el flujo cuarentena -> final -> purga y verifica firmas HMAC/TTL/cabeceras", async () => {
    let currentTime = new Date("2026-12-05T14:30:00.000Z");
    const storage = new InMemoryStorageAdapter({
      baseUrl: "https://storage.hubly.test",
      now: () => currentTime,
    });
    expect(Object.keys(storage)).toEqual([]);
    expect(JSON.stringify(storage)).toBe("{}");

    const qKey = chatAttachmentQuarantineKey(WS_ID, CONV_ID, ATT_ID);
    const fKey = chatAttachmentFinalKey(WS_ID, CONV_ID, ATT_ID);
    const rawBytes = Uint8Array.of(0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37);

    // 1. Reserva de subida en cuarentena
    const upload = await storage.createPresignedUploadUrl({
      key: qKey,
      contentType: "application/pdf",
      contentLength: rawBytes.byteLength,
      expiresInSeconds: 600,
    });
    expect(upload.method).toBe("PUT");
    expect(upload.requiredHeaders).toEqual({
      "content-type": "application/pdf",
      "content-length": "8",
    });

    const okPut = await storage.verifyPresignedUrl(upload.url, "PUT", upload.requiredHeaders, currentTime);
    expect(okPut).toEqual({
      valid: true,
      key: qKey,
      method: "PUT",
      expiresAt: "2026-12-05T14:40:00.000Z",
      contentType: "application/pdf",
      contentLength: 8,
    });

    // Rechaza cabeceras alteradas, método distinto, URL manipulada, duplicación de parámetros y caducidad
    expect((await storage.verifyPresignedUrl(upload.url, "PUT", { "content-type": "image/png", "content-length": "8" })).valid).toBe(false);
    expect((await storage.verifyPresignedUrl(upload.url, "PUT", { "content-type": "application/pdf", "content-length": "999" })).valid).toBe(false);
    expect((await storage.verifyPresignedUrl(upload.url, "PUT")).valid).toBe(false);
    expect((await storage.verifyPresignedUrl(upload.url, "GET", upload.requiredHeaders)).valid).toBe(false);
    expect((await storage.verifyPresignedUrl(`${upload.url}&extra=1`, "PUT", upload.requiredHeaders)).valid).toBe(false);
    expect((await storage.verifyPresignedUrl(`${upload.url}&exp=9999999999`, "PUT", upload.requiredHeaders)).valid).toBe(false);
    expect((await storage.verifyPresignedUrl(`${upload.url}#frag`, "PUT", upload.requiredHeaders)).valid).toBe(false);
    expect((await storage.verifyPresignedUrl(upload.url.replace("sig=", "sig=00"), "PUT", upload.requiredHeaders)).valid).toBe(false);
    expect((await storage.verifyPresignedUrl(upload.url, "PUT", upload.requiredHeaders, new Date("2026-12-05T14:40:00.000Z"))).valid).toBe(false);

    // 2. Subida a cuarentena con copia defensiva
    const mutableInput = new Uint8Array(rawBytes);
    await storage.put(qKey, mutableInput, { contentType: "application/pdf" });
    mutableInput[0] = 0xff;
    const downloadedQ = await storage.get(qKey);
    expect(downloadedQ?.bytes).toEqual(rawBytes);
    if (downloadedQ) downloadedQ.bytes[0] = 0x00;
    expect((await storage.get(qKey))?.bytes).toEqual(rawBytes);

    // 3. Promoción atómica a ruta final (onlyIfNotExists protege carreras concurrentes)
    const [r1, r2] = await Promise.allSettled([
      storage.put(fKey, rawBytes, { contentType: "application/pdf", cacheControl: "private, max-age=3600", onlyIfNotExists: true }),
      storage.put(fKey, rawBytes, { contentType: "application/pdf", cacheControl: "private, max-age=3600", onlyIfNotExists: true }),
    ]);
    expect([r1.status, r2.status].sort()).toEqual(["fulfilled", "rejected"]);
    const rejected = r1.status === "rejected" ? r1 : r2;
    expect(rejected.status === "rejected" && rejected.reason).toBeInstanceOf(StoragePreconditionError);

    // 4. Purga de cuarentena
    const purged = await storage.deleteMany([qKey, qKey]);
    expect(purged).toEqual({ deleted: [qKey], failed: [] });
    expect(await storage.head(qKey)).toBeNull();
    expect(storage.has(fKey)).toBe(true);

    // 5. URL prefirmada de descarga y expiración
    const dl = await storage.createPresignedDownloadUrl({
      key: fKey,
      downloadFileName: `Propuesta "2026" café.pdf`,
      responseContentType: "application/pdf",
      expiresInSeconds: 300,
    });
    const okGet = await storage.verifyPresignedUrl(dl.url, "GET", undefined, currentTime);
    expect(okGet.valid).toBe(true);
    expect(okGet.key).toBe(fKey);
    expect(okGet.contentDisposition).toBe(buildSafeContentDisposition(`Propuesta "2026" café.pdf`, false));
    expect(okGet.responseContentType).toBe("application/pdf");

    // Rechaza credenciales embebidas y traversal codificado (%2e%2e) en verifyPresignedUrl
    const avatarDl = await storage.createPresignedDownloadUrl({
      key: userAvatarKey(USER_ID),
      expiresInSeconds: 300,
    });
    expect((await storage.verifyPresignedUrl(avatarDl.url, "GET", undefined, currentTime)).valid).toBe(true);
    for (const tamperedUrl of [
      avatarDl.url.replace("https://storage.hubly.test/", "https://evil:pass@storage.hubly.test/"),
      avatarDl.url.replace("https://storage.hubly.test/", "https://@storage.hubly.test/"),
      avatarDl.url.replace("/avatars/", "/fake/%2e%2e/avatars/"),
      avatarDl.url.replace("/avatars/", "/fake/%2E%2E/avatars/"),
      avatarDl.url.replace("/avatars/", "/fake/../avatars/"),
      avatarDl.url.replace("/avatars/", "//avatars/"),
      avatarDl.url.replace("/avatars/", "/./avatars/"),
      avatarDl.url.replace("/foto", "/%66oto"),
    ]) {
      expect((await storage.verifyPresignedUrl(tamperedUrl, "GET", undefined, currentTime)).valid).toBe(false);
    }

    // Prefijo de ruta en baseUrl validado exactamente
    const prefixedStorage = new InMemoryStorageAdapter({
      baseUrl: "http://127.0.0.1:8787/cdn-cgi/local/r2/s3",
      now: () => currentTime,
    });
    const prefixedDl = await prefixedStorage.createPresignedDownloadUrl({
      key: userAvatarKey(USER_ID),
      expiresInSeconds: 300,
    });
    expect((await prefixedStorage.verifyPresignedUrl(prefixedDl.url, "GET", undefined, currentTime)).valid).toBe(true);
    expect(
      (
        await prefixedStorage.verifyPresignedUrl(
          prefixedDl.url.replace("/cdn-cgi/local/r2/s3/", "/cdn-cgi/local/r2/fake/%2e%2e/s3/"),
          "GET",
          undefined,
          currentTime,
        )
      ).valid,
    ).toBe(false);
    expect(
      (
        await prefixedStorage.verifyPresignedUrl(
          prefixedDl.url.replace("http://127.0.0.1:8787/", "http://evil:pass@127.0.0.1:8787/"),
          "GET",
          undefined,
          currentTime,
        )
      ).valid,
    ).toBe(false);

    currentTime = new Date("2026-12-05T14:35:00.000Z");
    expect((await storage.verifyPresignedUrl(dl.url, "GET")).valid).toBe(false);

    // Flujo avatares y fondos (reemplazo con upsert por defecto)
    const wpKey = userWallpaperKey(USER_ID);
    await storage.put(wpKey, Uint8Array.of(1, 2), { contentType: "image/webp" });
    await storage.put(wpKey, Uint8Array.of(3, 4, 5), { contentType: "image/webp" });
    expect((await storage.get(wpKey))?.bytes).toEqual(Uint8Array.of(3, 4, 5));
    await storage.delete(wpKey);
    expect(await storage.head(wpKey)).toBeNull();

    // Factory cerrada
    expect(createStorageAdapter({ provider: "memory" })).toBeInstanceOf(InMemoryStorageAdapter);
    expect(createStorageAdapter({ provider: "r2", r2Bucket: new FakeR2Bucket() })).toBeInstanceOf(R2StorageAdapter);
    expect(() => createStorageAdapter({ provider: "r2" })).toThrow(/r2Bucket/i);
    expect(() => createStorageAdapter({ provider: "s3" as unknown as "memory" })).toThrow(/no soportado/i);
  });

  it("soporta getStream completo y parcial (Range) en R2StorageAdapter e InMemoryStorageAdapter (ADR 0017)", async () => {
    const readAll = async (stream: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array | undefined }> } }): Promise<Uint8Array> => {
      const reader = stream.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          total += value.byteLength;
        }
      }
      const out = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) {
        out.set(c, off);
        off += c.byteLength;
      }
      return out;
    };

    const payload = Uint8Array.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const key = `media/${WS_ID}/${ATT_ID}`;

    const mem = new InMemoryStorageAdapter();
    await mem.put(key, payload, { contentType: "video/mp4" });
    const fullMem = await mem.getStream(key);
    expect(fullMem?.size).toBe(10);
    expect(await readAll(fullMem!.body)).toEqual(payload);
    const rangeMem = await mem.getStream(key, { offset: 2, length: 4 });
    expect(rangeMem?.range).toEqual({ offset: 2, length: 4 });
    expect(await readAll(rangeMem!.body)).toEqual(Uint8Array.from([2, 3, 4, 5]));

    const bucket = new FakeR2Bucket();
    const r2 = new R2StorageAdapter({ bucket });
    await r2.put(key, payload, { contentType: "video/mp4" });
    const rangeR2 = await r2.getStream(key, { offset: 6, length: 10 });
    expect(rangeR2?.size).toBe(10);
    expect(rangeR2?.range).toEqual({ offset: 6, length: 4 });
    expect(await readAll(rangeR2!.body)).toEqual(Uint8Array.from([6, 7, 8, 9]));
    await expect(r2.getStream(key, { offset: -1 })).rejects.toThrow(StorageValidationError);
  });
});
