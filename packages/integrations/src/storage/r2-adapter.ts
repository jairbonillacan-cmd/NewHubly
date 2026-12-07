import "server-only";
import {
  StoragePreconditionError,
  StorageValidationError,
  assertValidStorageByteRange,
  assertValidStorageKey,
  type PresignedDownloadInput,
  type PresignedUploadInput,
  type PresignedUrlResult,
  type StorageByteRange,
  type StorageObjectBody,
  type StorageObjectHead,
  type StorageObjectStream,
  type StoragePort,
  type StoragePutOptions,
} from "@hubly/application";
import {
  DEFAULT_R2_REGION,
  R2_DELETE_BATCH_LIMIT,
  deduplicateValidatedKeys,
  redactSecrets,
  resolveR2Endpoint,
  signR2PresignedUrl,
  toStorageObjectHead,
  validateBucketName,
  validateCredential,
  validatePutInputs,
  validateRegion,
} from "./presign";
import type {
  R2BucketBinding,
  R2PutOptionsLike,
  R2StorageAdapterOptions,
} from "./types";

export class R2StorageAdapter implements StoragePort {
  readonly #bucket: R2BucketBinding;
  readonly #accessKeyId: string | null;
  readonly #secretAccessKey: string | null;
  readonly #bucketName: string | null;
  readonly #endpoint: URL | null;
  readonly #region: string;
  readonly #allowInsecureLocalEndpoint: boolean;
  readonly #now: () => Date;

  constructor(options: R2StorageAdapterOptions) {
    const bucket = options?.bucket;
    if (
      !bucket ||
      typeof bucket.put !== "function" ||
      typeof bucket.get !== "function" ||
      typeof bucket.head !== "function" ||
      typeof bucket.delete !== "function"
    ) {
      throw new StorageValidationError("Falta el binding de Cloudflare R2 válido");
    }
    this.#bucket = bucket;
    this.#now = options.now ?? (() => new Date());

    if (options.presign !== undefined) {
      this.#bucketName = validateBucketName(options.presign.bucketName);
      this.#accessKeyId = validateCredential(options.presign.accessKeyId, "accessKeyId");
      this.#secretAccessKey = validateCredential(options.presign.secretAccessKey, "secretAccessKey");
      this.#region = validateRegion(options.presign.region);
      this.#allowInsecureLocalEndpoint = options.presign.allowInsecureLocalEndpoint === true;
      this.#endpoint = resolveR2Endpoint({
        ...(options.presign.accountId !== undefined ? { accountId: options.presign.accountId } : {}),
        ...(options.presign.endpointUrl !== undefined ? { endpointUrl: options.presign.endpointUrl } : {}),
        allowInsecureLocalEndpoint: this.#allowInsecureLocalEndpoint,
      });
    } else {
      this.#bucketName = null;
      this.#accessKeyId = null;
      this.#secretAccessKey = null;
      this.#region = DEFAULT_R2_REGION;
      this.#allowInsecureLocalEndpoint = false;
      this.#endpoint = null;
    }
  }

  #rethrowRedacted(action: string, error: unknown): never {
    if (error instanceof StorageValidationError || error instanceof StoragePreconditionError) {
      throw error;
    }
    const raw = error instanceof Error ? error.message : "error inesperado";
    const safe = redactSecrets(raw, [this.#accessKeyId, this.#secretAccessKey]);
    throw new Error(`Error de almacenamiento R2 al ${action}: ${safe}`);
  }

  #requirePresignCredentials(): {
    bucketName: string;
    accessKeyId: string;
    secretAccessKey: string;
    endpointUrl: string;
  } {
    if (!this.#bucketName || !this.#accessKeyId || !this.#secretAccessKey || !this.#endpoint) {
      throw new Error("Faltan las credenciales de firma R2 para generar URLs prefirmadas");
    }
    return {
      bucketName: this.#bucketName,
      accessKeyId: this.#accessKeyId,
      secretAccessKey: this.#secretAccessKey,
      endpointUrl: this.#endpoint.toString(),
    };
  }

  async put(key: string, body: Uint8Array, options: StoragePutOptions): Promise<StorageObjectHead> {
    const valid = validatePutInputs(key, body, options);
    const putOptions: R2PutOptionsLike = {
      httpMetadata: valid.httpMetadata,
      ...(valid.customMetadata !== undefined ? { customMetadata: valid.customMetadata } : {}),
      ...(options.onlyIfNotExists ? { onlyIf: { etagDoesNotMatch: "*" } } : {}),
    };
    try {
      const stored = await this.#bucket.put(valid.key, body, putOptions);
      if (stored === null) {
        if (options.onlyIfNotExists) {
          throw new StoragePreconditionError(valid.key);
        }
        throw new Error("R2 no devolvió metadatos tras guardar el objeto");
      }
      return toStorageObjectHead(stored);
    } catch (error) {
      this.#rethrowRedacted("guardar objeto", error);
    }
  }

  async get(key: string): Promise<StorageObjectBody | null> {
    const validKey = assertValidStorageKey(key);
    try {
      const obj = await this.#bucket.get(validKey);
      if (obj === null) return null;
      const bytes = new Uint8Array(await obj.arrayBuffer());
      return { ...toStorageObjectHead(obj), bytes };
    } catch (error) {
      this.#rethrowRedacted("leer objeto", error);
    }
  }

  async getStream(key: string, range?: StorageByteRange): Promise<StorageObjectStream | null> {
    const validKey = assertValidStorageKey(key);
    const validRange = range !== undefined ? assertValidStorageByteRange(range) : undefined;
    try {
      const obj = validRange !== undefined
        ? await this.#bucket.get(validKey, { range: validRange })
        : await this.#bucket.get(validKey);
      if (obj === null) return null;
      const head = toStorageObjectHead(obj);
      const effectiveRange = validRange !== undefined
        ? {
            offset: validRange.offset,
            length: Math.max(
              0,
              Math.min(validRange.length ?? (head.size - validRange.offset), head.size - validRange.offset),
            ),
          }
        : undefined;
      let stream: ReadableStream<Uint8Array>;
      if (obj.body) {
        stream = obj.body;
      } else {
        const bytes = new Uint8Array(await obj.arrayBuffer());
        stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(bytes);
            controller.close();
          },
        });
      }
      return {
        ...head,
        body: stream,
        ...(effectiveRange !== undefined ? { range: effectiveRange } : {}),
      };
    } catch (error) {
      this.#rethrowRedacted("leer objeto en flujo", error);
    }
  }

  async head(key: string): Promise<StorageObjectHead | null> {
    const validKey = assertValidStorageKey(key);
    try {
      const obj = await this.#bucket.head(validKey);
      return obj === null ? null : toStorageObjectHead(obj);
    } catch (error) {
      this.#rethrowRedacted("consultar metadatos", error);
    }
  }

  async delete(key: string): Promise<void> {
    const validKey = assertValidStorageKey(key);
    try {
      await this.#bucket.delete(validKey);
    } catch (error) {
      this.#rethrowRedacted("borrar objeto", error);
    }
  }

  async deleteMany(keys: readonly string[]): Promise<{ deleted: string[]; failed: string[] }> {
    const unique = deduplicateValidatedKeys(keys);
    const deleted: string[] = [];
    const failed: string[] = [];
    for (let i = 0; i < unique.length; i += R2_DELETE_BATCH_LIMIT) {
      const batch = unique.slice(i, i + R2_DELETE_BATCH_LIMIT);
      try {
        await this.#bucket.delete(batch);
        deleted.push(...batch);
      } catch {
        failed.push(...batch);
      }
    }
    return { deleted, failed };
  }

  async createPresignedUploadUrl(input: PresignedUploadInput): Promise<PresignedUrlResult> {
    const creds = this.#requirePresignCredentials();
    return signR2PresignedUrl({
      method: "PUT",
      bucketName: creds.bucketName,
      accessKeyId: creds.accessKeyId,
      secretAccessKey: creds.secretAccessKey,
      endpointUrl: creds.endpointUrl,
      region: this.#region,
      allowInsecureLocalEndpoint: this.#allowInsecureLocalEndpoint,
      key: input.key,
      contentType: input.contentType,
      contentLength: input.contentLength,
      ...(input.expiresInSeconds !== undefined ? { expiresInSeconds: input.expiresInSeconds } : {}),
      now: this.#now(),
    });
  }

  async createPresignedDownloadUrl(input: PresignedDownloadInput): Promise<PresignedUrlResult> {
    const creds = this.#requirePresignCredentials();
    return signR2PresignedUrl({
      method: "GET",
      bucketName: creds.bucketName,
      accessKeyId: creds.accessKeyId,
      secretAccessKey: creds.secretAccessKey,
      endpointUrl: creds.endpointUrl,
      region: this.#region,
      allowInsecureLocalEndpoint: this.#allowInsecureLocalEndpoint,
      key: input.key,
      ...(input.expiresInSeconds !== undefined ? { expiresInSeconds: input.expiresInSeconds } : {}),
      ...(input.downloadFileName !== undefined ? { downloadFileName: input.downloadFileName } : {}),
      ...(input.inline !== undefined ? { inline: input.inline } : {}),
      ...(input.responseContentType !== undefined ? { responseContentType: input.responseContentType } : {}),
      now: this.#now(),
    });
  }
}
