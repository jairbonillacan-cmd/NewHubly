import "server-only";
import type { StoragePort } from "@hubly/application";
import {
  InMemoryStorageAdapter,
  R2StorageAdapter,
  type R2BucketBinding,
  type R2PresignConfig,
} from "@hubly/integrations";
import { mergeRuntimeEnv, type RuntimeEnv } from "./runtime-env";
import { resolveCloudflareEnv } from "./d1-runtime";

export interface ResolvedStorageRuntime {
  port: StoragePort;
  supportsDirectPresignedUpload: boolean;
}

export interface StorageTestOptions {
  directPresignedUpload?: boolean;
}

let testStorageOverride: StoragePort | null = null;
let testDirectPresignedUpload = false;
let defaultMemoryStorage: InMemoryStorageAdapter | null = null;

function isR2BucketBinding(value: unknown): value is R2BucketBinding {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.put === "function"
    && typeof candidate.get === "function"
    && typeof candidate.head === "function"
    && typeof candidate.delete === "function"
  );
}

function resolveR2PresignConfig(env: RuntimeEnv): R2PresignConfig | undefined {
  const bucketName = env.R2_BUCKET_NAME?.trim();
  const accessKeyId = env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.R2_SECRET_ACCESS_KEY?.trim();
  const endpointUrl = env.R2_ENDPOINT_URL?.trim();
  const accountId = env.R2_ACCOUNT_ID?.trim();
  const region = env.R2_REGION?.trim();
  if (!bucketName || !accessKeyId || !secretAccessKey || (!endpointUrl && !accountId)) {
    return undefined;
  }
  const allowInsecureLocalEndpoint = env.NODE_ENV === "development" || env.NODE_ENV === "test";
  return {
    bucketName,
    accessKeyId,
    secretAccessKey,
    ...(endpointUrl ? { endpointUrl } : { accountId: accountId! }),
    ...(region ? { region } : {}),
    allowInsecureLocalEndpoint,
  };
}

export function setStoragePortForTests(port: StoragePort | null, options?: StorageTestOptions): void {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("Solo permitido en entorno de pruebas");
  }
  testStorageOverride = port;
  testDirectPresignedUpload = port !== null && options?.directPresignedUpload === true;
  if (port === null) {
    defaultMemoryStorage = null;
  }
}

export function createInMemoryStorageAdapterForTests(): InMemoryStorageAdapter {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("Solo permitido en entorno de pruebas");
  }
  return new InMemoryStorageAdapter();
}

/**
 * Resuelve el adaptador `StoragePort` a partir del entorno activo de Cloudflare Workers (`MEDIA_BUCKET`)
 * y variables de firma S3 opcionales (`R2_*`). En producción sin `MEDIA_BUCKET` falla cerrado.
 */
export async function resolveStorageRuntime(envOverride?: RuntimeEnv): Promise<ResolvedStorageRuntime> {
  const cfEnv = await resolveCloudflareEnv();
  const runtimeEnv = envOverride ?? mergeRuntimeEnv(cfEnv, process.env);

  if (runtimeEnv.NODE_ENV === "test" && testStorageOverride) {
    return {
      port: testStorageOverride,
      supportsDirectPresignedUpload: testDirectPresignedUpload,
    };
  }

  const bucket = cfEnv?.MEDIA_BUCKET;
  if (isR2BucketBinding(bucket)) {
    const presign = resolveR2PresignConfig(runtimeEnv);
    return {
      port: new R2StorageAdapter({
        bucket,
        ...(presign ? { presign } : {}),
      }),
      supportsDirectPresignedUpload: Boolean(presign),
    };
  }

  if (runtimeEnv.NODE_ENV === "test" || runtimeEnv.NODE_ENV === "development") {
    defaultMemoryStorage ??= new InMemoryStorageAdapter();
    return {
      port: defaultMemoryStorage,
      supportsDirectPresignedUpload: false,
    };
  }

  throw new Error("Binding de Cloudflare R2 (MEDIA_BUCKET) no disponible en este entorno");
}

export async function getStoragePort(envOverride?: RuntimeEnv): Promise<StoragePort> {
  return (await resolveStorageRuntime(envOverride)).port;
}

export async function getOptionalStoragePort(envOverride?: RuntimeEnv): Promise<StoragePort | null> {
  try {
    return await getStoragePort(envOverride);
  } catch {
    return null;
  }
}
