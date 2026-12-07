import type { StorageProvider } from "@hubly/application";

/** Tipado estructural 100 % compatible con `R2Bucket` de `@cloudflare/workers-types`. */
export interface R2HttpMetadataLike {
  contentType?: string;
  cacheControl?: string;
  contentDisposition?: string;
}

export interface R2ConditionalLike {
  etagMatches?: string;
  etagDoesNotMatch?: string;
  uploadedBefore?: Date;
  uploadedAfter?: Date;
  secondsGranularity?: boolean;
}

export interface R2PutOptionsLike {
  httpMetadata?: R2HttpMetadataLike;
  customMetadata?: Record<string, string>;
  onlyIf?: R2ConditionalLike;
}

export interface R2ObjectLike {
  readonly key: string;
  readonly size: number;
  readonly etag?: string;
  readonly uploaded?: Date;
  readonly httpMetadata?: R2HttpMetadataLike;
  readonly customMetadata?: Record<string, string>;
}

export interface R2RangeLike {
  offset?: number;
  length?: number;
  suffix?: number;
}

export interface R2GetOptionsLike {
  range?: R2RangeLike;
}

export interface R2ObjectBodyLike extends R2ObjectLike {
  readonly body?: ReadableStream<Uint8Array>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface R2BucketBinding {
  head(key: string): Promise<R2ObjectLike | null>;
  get(key: string, options?: R2GetOptionsLike): Promise<R2ObjectBodyLike | null>;
  put(key: string, value: Uint8Array, options?: R2PutOptionsLike): Promise<R2ObjectLike | null>;
  delete(keys: string | string[]): Promise<void>;
}

export interface R2PresignConfig {
  bucketName: string;
  accessKeyId: string;
  secretAccessKey: string;
  accountId?: string;
  endpointUrl?: string;
  region?: string;
  allowInsecureLocalEndpoint?: boolean;
}

export interface R2StorageAdapterOptions {
  bucket: R2BucketBinding;
  presign?: R2PresignConfig;
  now?: () => Date;
}

export interface SignR2PresignedUrlBaseInput {
  bucketName: string;
  key: string;
  accessKeyId: string;
  secretAccessKey: string;
  accountId?: string;
  endpointUrl?: string;
  region?: string;
  expiresInSeconds?: number;
  now?: Date;
  allowInsecureLocalEndpoint?: boolean;
}

export interface SignR2PresignedPutInput extends SignR2PresignedUrlBaseInput {
  method: "PUT";
  contentType: string;
  contentLength: number;
}

export interface SignR2PresignedGetInput extends SignR2PresignedUrlBaseInput {
  method: "GET";
  downloadFileName?: string;
  inline?: boolean;
  responseContentType?: string;
}

export type SignR2PresignedUrlInput = SignR2PresignedPutInput | SignR2PresignedGetInput;

export interface InMemoryStorageAdapterOptions {
  baseUrl?: string;
  signingSecret?: string;
  now?: () => Date;
}

export interface VerifiedInMemoryPresignedUrl {
  valid: boolean;
  reason?: string;
  key?: string;
  method?: "PUT" | "GET";
  expiresAt?: string;
  contentType?: string;
  contentLength?: number;
  contentDisposition?: string;
  responseContentType?: string;
}

export interface StorageAdapterConfig {
  provider: StorageProvider;
  r2Bucket?: R2BucketBinding;
  r2Presign?: R2PresignConfig;
  memoryBaseUrl?: string;
  memorySigningSecret?: string;
  now?: () => Date;
}
