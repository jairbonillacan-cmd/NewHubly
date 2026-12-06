import "server-only";
import type { StoragePort } from "@hubly/application";
import { InMemoryStorageAdapter } from "./memory-adapter";
import { R2StorageAdapter } from "./r2-adapter";
import type { StorageAdapterConfig } from "./types";

export { InMemoryStorageAdapter } from "./memory-adapter";
export { encodeRfc3986, signR2PresignedUrl, validateR2EndpointUrl } from "./presign";
export { R2StorageAdapter } from "./r2-adapter";
export type {
  InMemoryStorageAdapterOptions,
  R2BucketBinding,
  R2ConditionalLike,
  R2HttpMetadataLike,
  R2ObjectBodyLike,
  R2ObjectLike,
  R2PresignConfig,
  R2PutOptionsLike,
  R2StorageAdapterOptions,
  SignR2PresignedGetInput,
  SignR2PresignedPutInput,
  SignR2PresignedUrlBaseInput,
  SignR2PresignedUrlInput,
  StorageAdapterConfig,
  VerifiedInMemoryPresignedUrl,
} from "./types";

export function createStorageAdapter(config: StorageAdapterConfig): StoragePort {
  switch (config.provider) {
    case "r2":
      if (!config.r2Bucket) {
        throw new Error("Falta r2Bucket para el proveedor r2");
      }
      return new R2StorageAdapter({
        bucket: config.r2Bucket,
        ...(config.r2Presign !== undefined ? { presign: config.r2Presign } : {}),
        ...(config.now !== undefined ? { now: config.now } : {}),
      });
    case "memory":
      return new InMemoryStorageAdapter({
        ...(config.memoryBaseUrl !== undefined ? { baseUrl: config.memoryBaseUrl } : {}),
        ...(config.memorySigningSecret !== undefined ? { signingSecret: config.memorySigningSecret } : {}),
        ...(config.now !== undefined ? { now: config.now } : {}),
      });
    default: {
      const unknownProvider: never = config.provider;
      throw new Error(`Proveedor de almacenamiento no soportado: ${String(unknownProvider)}`);
    }
  }
}
