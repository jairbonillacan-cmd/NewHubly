import "server-only";
import {
  canRoleWrite,
  ContentAccessError,
  ContentRequestError,
  createBrandMediaService,
  isValidStorageUuid,
  maxBytesForBrandMediaMime,
  parseHttpByteRange,
  QUARANTINE_KEY_PREFIX,
  StoragePreconditionError,
  type BrandMediaAsset,
  type BrandMediaFilter,
  type BrandMediaMimeType,
  type BrandMediaWorkspaceUsage,
  type StorageReadableStream,
} from "@hubly/application";
import { brandMediaTagsSchema, safeIdentifierSchema } from "@hubly/contracts";
import { D1BrandMediaRepository, D1WorkspaceRepository, TenantDb } from "@hubly/db";
import { getVerifiedServerClaims, getVerifiedServerSession } from "./auth";
import { BrandMediaSanitizerError, sanitizeBrandMedia, sniffBrandMediaHeader } from "./brand-media-sanitizer";
import { sanitizeAttachmentFileName } from "./chat-attachments";
import { isContentEnabledInRuntime } from "./content";
import { getD1Database } from "./d1-runtime";
import { getStoragePort, resolveStorageRuntime } from "./storage";

export const BRAND_MEDIA_ENDPOINT = "/api/media/brands";

export interface BrandMediaAssetWithUrls extends BrandMediaAsset {
  url: string;
  downloadUrl: string;
}

export interface ReservedBrandMediaUpload {
  id: string;
  brandId: string | null;
  visibility: "private" | "workspace";
  fileName: string;
  mimeType: BrandMediaMimeType;
  byteSize: number;
  signedUrl: string;
  expiresAt: string;
}

export type VerifiedBrandMediaStreamResult =
  | {
      kind: "full";
      body: StorageReadableStream;
      totalSize: number;
      mimeType: BrandMediaMimeType;
      fileName: string;
    }
  | {
      kind: "partial";
      body: StorageReadableStream;
      offset: number;
      end: number;
      length: number;
      totalSize: number;
      mimeType: BrandMediaMimeType;
      fileName: string;
    }
  | {
      kind: "unsatisfiable";
      totalSize: number;
    };

export function buildBrandMediaUrls(workspaceId: string, assetId: string): { url: string; downloadUrl: string } {
  const ws = encodeURIComponent(workspaceId.trim().toLowerCase());
  const id = encodeURIComponent(assetId.trim().toLowerCase());
  const base = `${BRAND_MEDIA_ENDPOINT}/${id}?workspaceId=${ws}`;
  return { url: base, downloadUrl: `${base}&download=1` };
}

function buildBrandMediaQuarantineUploadUrl(workspaceId: string, reservationId: string): string {
  const params = new URLSearchParams({
    workspaceId: workspaceId.trim().toLowerCase(),
    reservationId: reservationId.trim().toLowerCase(),
  });
  return `${BRAND_MEDIA_ENDPOINT}?${params.toString()}`;
}

/** Proyecta únicamente campos públicos de `BrandMediaAsset` para evitar exponer `objectPath` en JSON (revisión PR #385). */
export function attachBrandMediaUrls(asset: BrandMediaAsset): BrandMediaAssetWithUrls {
  const {
    id, workspaceId, brandId, createdBy, visibility, fileName, mimeType,
    byteSize, width, height, tags, usageCount, archivedAt, createdAt, updatedAt,
  } = asset;
  return {
    id, workspaceId, brandId, createdBy, visibility, fileName, mimeType,
    byteSize, width, height, tags, usageCount, archivedAt, createdAt, updatedAt,
    ...buildBrandMediaUrls(workspaceId, id),
  };
}

export async function getBrandMediaService(
  workspaceId: string,
  { readOnly = false, requestHeaders }: { readOnly?: boolean; requestHeaders?: Headers | undefined } = {},
) {
  const session = readOnly
    ? { ...(await getVerifiedServerClaims(requestHeaders)), email: null, emailVerified: true }
    : await getVerifiedServerSession(requestHeaders);

  const parsedId = safeIdentifierSchema.safeParse(workspaceId);
  if (!parsedId.success) throw new ContentAccessError("NOT_FOUND");
  const normalizedId = parsedId.data;

  if (!(await isContentEnabledInRuntime(normalizedId))) {
    throw new ContentAccessError("PILOT_DISABLED");
  }

  const tenant = new TenantDb(await getD1Database(), {
    userId: session.claims.sub,
    email: session.email,
    emailVerified: Boolean(session.emailVerified),
  });
  const workspace = (await new D1WorkspaceRepository(tenant).listUserWorkspaces()).find(
    (item) => item.id.toLowerCase() === normalizedId.toLowerCase(),
  );
  if (!workspace) throw new ContentAccessError("NOT_FOUND");

  const repo = new D1BrandMediaRepository(tenant);
  const service = createBrandMediaService(
    {
      workspaceId: workspace.id,
      userId: tenant.userId,
      workspaceKind: workspace.kind,
      role: workspace.role,
      enabled: true,
    },
    repo,
  );
  return { service, repo, workspace };
}

async function readBoundedBody(request: Request, maxBytes: number): Promise<Uint8Array> {
  if (!request.body) {
    const buf = new Uint8Array(await request.arrayBuffer());
    if (buf.byteLength > maxBytes) throw new ContentRequestError("VALIDATION", "El archivo supera el tamaño reservado.");
    return buf;
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new ContentRequestError("VALIDATION", "El archivo supera el tamaño reservado.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function readAllStreamBytes(stream: StorageReadableStream, maxBytes: number): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      const take = Math.min(value.byteLength, maxBytes - total);
      if (take > 0) {
        chunks.push(take === value.byteLength ? value : value.subarray(0, take));
        total += take;
      }
      if (total >= maxBytes) {
        await reader.cancel().catch(() => undefined);
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export async function listBrandMediaLibrary(params: {
  workspaceId: string;
  filter?: BrandMediaFilter | undefined;
  readOnly?: boolean;
  requestHeaders?: Headers | undefined;
}): Promise<{ assets: BrandMediaAssetWithUrls[]; usage: BrandMediaWorkspaceUsage }> {
  const { service } = await getBrandMediaService(params.workspaceId, {
    readOnly: params.readOnly ?? true,
    requestHeaders: params.requestHeaders,
  });
  const [assets, usage] = await Promise.all([service.listAssets(params.filter), service.getWorkspaceUsage()]);
  return { assets: assets.map(attachBrandMediaUrls), usage };
}

export async function reserveBrandMediaUpload(params: {
  workspaceId: string;
  brandId: string | null;
  visibility?: "private" | "workspace" | undefined;
  fileName: string;
  mimeType: string;
  byteSize: number;
  requestHeaders?: Headers | undefined;
}): Promise<ReservedBrandMediaUpload> {
  const { service, repo, workspace } = await getBrandMediaService(params.workspaceId, {
    readOnly: false,
    requestHeaders: params.requestHeaders,
  });
  if (!canRoleWrite(workspace.role)) {
    throw new ContentAccessError("FORBIDDEN", "No tienes permisos para subir medios en este espacio.");
  }
  const rawName = params.fileName.trim();
  if (!rawName) {
    throw new ContentRequestError("VALIDATION", "El nombre de archivo es obligatorio.");
  }
  const { port: storage, supportsDirectPresignedUpload } = await resolveStorageRuntime();

  // Purga no bloqueante solo de claves en cuarentena (`quarantine/...`) vencidas tras verificar permiso de escritura.
  try {
    const expiredPaths = (await repo.listExpiredReservationPaths(workspace.id)).filter((key) =>
      key.startsWith(QUARANTINE_KEY_PREFIX),
    );
    if (expiredPaths.length > 0) await storage.deleteMany(expiredPaths);
  } catch { /* No bloquea la reserva; Lifecycle Rule de 24 h actúa como red de seguridad. */ }

  const cleanFileName = sanitizeAttachmentFileName(rawName);
  const reservation = await service.reserveUpload({
    brandId: params.brandId,
    ...(params.visibility !== undefined ? { visibility: params.visibility } : {}),
    fileName: cleanFileName,
    mimeType: params.mimeType,
    byteSize: params.byteSize,
  });

  try {
    const signedUrl = supportsDirectPresignedUpload
      ? (await storage.createPresignedUploadUrl({
          key: reservation.quarantinePath,
          contentType: reservation.mimeType,
          contentLength: reservation.byteSize,
        })).url
      : buildBrandMediaQuarantineUploadUrl(workspace.id, reservation.id);
    return {
      id: reservation.id,
      brandId: reservation.brandId,
      visibility: reservation.visibility,
      fileName: reservation.fileName,
      mimeType: reservation.mimeType,
      byteSize: reservation.byteSize,
      signedUrl,
      expiresAt: reservation.expiresAt,
    };
  } catch {
    await repo.deleteReservation(workspace.id, reservation.id).catch(() => undefined);
    throw new ContentAccessError("NOT_FOUND");
  }
}

export async function uploadBrandMediaToQuarantine(request: Request): Promise<{ id: string }> {
  const params = new URL(request.url).searchParams;
  const workspaceId = params.get("workspaceId") ?? "";
  const reservationId = params.get("reservationId") ?? "";
  if (!isValidStorageUuid(workspaceId) || !isValidStorageUuid(reservationId)) {
    throw new ContentRequestError("VALIDATION", "Identificadores de reserva inválidos.");
  }

  const requestHeaders = request.headers.has("cookie") ? request.headers : undefined;
  const { repo, workspace } = await getBrandMediaService(workspaceId, { readOnly: false, requestHeaders });
  const reservation = await repo.findActiveReservation(workspace.id, reservationId);
  if (!reservation) throw new ContentAccessError("NOT_FOUND", "La reserva de subida no existe o caducó.");

  const reqContentType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!reqContentType || reqContentType !== reservation.mimeType) {
    throw new ContentRequestError("VALIDATION", "El tipo de contenido no coincide con la reserva.");
  }

  const maxMimeBytes = maxBytesForBrandMediaMime(reservation.mimeType);
  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const trimmedLen = contentLengthHeader.trim();
    if (!/^\d+$/.test(trimmedLen)) {
      throw new ContentRequestError("VALIDATION", "Tamaño de archivo inválido.");
    }
    const declaredSize = Number(trimmedLen);
    if (!Number.isSafeInteger(declaredSize) || declaredSize <= 0 || declaredSize > maxMimeBytes || declaredSize !== reservation.byteSize) {
      throw new ContentRequestError("VALIDATION", "El tamaño del archivo no coincide con la reserva.");
    }
  }

  const maxAllowed = Math.min(reservation.byteSize, maxMimeBytes);
  const bytes = await readBoundedBody(request, maxAllowed);
  if (bytes.byteLength <= 0 || bytes.byteLength > maxMimeBytes || bytes.byteLength !== reservation.byteSize) {
    throw new ContentRequestError("VALIDATION", "El tamaño del archivo no coincide con la reserva.");
  }

  const storage = await getStoragePort();
  await storage.put(reservation.quarantinePath, bytes, {
    contentType: reservation.mimeType,
    cacheControl: "private, no-store",
  });
  return { id: reservation.id };
}

export async function commitBrandMediaUpload(params: {
  workspaceId: string;
  reservationId: string;
  tags?: string[] | undefined;
  requestHeaders?: Headers | undefined;
}): Promise<BrandMediaAssetWithUrls> {
  if (!isValidStorageUuid(params.workspaceId) || !isValidStorageUuid(params.reservationId)) {
    throw new ContentRequestError("VALIDATION", "Identificadores de reserva inválidos.");
  }

  const parsedTags = brandMediaTagsSchema.safeParse(params.tags ?? []);
  if (!parsedTags.success) {
    throw new ContentRequestError("VALIDATION", parsedTags.error.issues[0]?.message ?? "Las etiquetas del medio no son válidas.");
  }

  const { service, repo, workspace } = await getBrandMediaService(params.workspaceId, {
    readOnly: false,
    requestHeaders: params.requestHeaders,
  });
  const reservation = await repo.findActiveReservation(workspace.id, params.reservationId);
  if (!reservation) throw new ContentAccessError("NOT_FOUND", "La reserva de subida no existe o caducó.");

  const storage = await getStoragePort();
  let uploadedFinal = false;

  try {
    // Valida tamaño exacto vía `head` antes de cargar el binario en RAM del Worker (128 MiB).
    const maxMimeBytes = maxBytesForBrandMediaMime(reservation.mimeType);
    const head = await storage.head(reservation.quarantinePath);
    if (!head) {
      throw new ContentRequestError("VALIDATION", "No se encontró el archivo subido en cuarentena.");
    }
    if (head.size <= 0 || head.size > maxMimeBytes || head.size !== reservation.byteSize) {
      throw new ContentRequestError("VALIDATION", "El tamaño del archivo en cuarentena no coincide con la reserva.");
    }

    const quarantined = await storage.get(reservation.quarantinePath);
    if (!quarantined) {
      throw new ContentRequestError("VALIDATION", "No se encontró el archivo subido en cuarentena.");
    }
    let clean;
    try {
      clean = sanitizeBrandMedia(quarantined.bytes, reservation.fileName);
    } catch (error) {
      if (error instanceof BrandMediaSanitizerError) {
        throw new ContentRequestError("VALIDATION", error.message);
      }
      throw error;
    }
    if (clean.mimeType !== reservation.mimeType || clean.byteSize > reservation.byteSize) {
      throw new ContentRequestError("VALIDATION", "El archivo real no coincide con el tipo o tamaño reservado.");
    }

    try {
      await storage.put(reservation.finalPath, clean.bytes, {
        contentType: clean.mimeType,
        cacheControl: "private, no-store",
        onlyIfNotExists: true,
      });
    } catch (putError) {
      if (putError instanceof StoragePreconditionError) {
        // Carrera concurrente de doble `commit`: jamás tocar reserva ni objetos de la solicitud ganadora (revisión PR #385).
        throw putError;
      }
      throw putError;
    }
    uploadedFinal = true;

    const committed = await service.commitUpload({
      reservationId: reservation.id,
      fileName: clean.fileName,
      mimeType: clean.mimeType,
      byteSize: Math.trunc(clean.byteSize),
      width: clean.width,
      height: clean.height,
      tags: parsedTags.data,
    });

    // Purga no bloqueante de cuarentena tras confirmar en D1.
    await storage.delete(reservation.quarantinePath).catch((err: unknown) => {
      console.error("[brand-media] no se pudo limpiar cuarentena en R2", { name: (err as Error | null)?.name });
    });

    return attachBrandMediaUrls(committed);
  } catch (error) {
    if (error instanceof StoragePreconditionError) {
      throw new ContentRequestError("CONFLICT", "Esta subida ya se está confirmando o ya fue procesada.");
    }
    const cleanupKeys = [reservation.quarantinePath, ...(uploadedFinal ? [reservation.finalPath] : [])];
    await storage.deleteMany(cleanupKeys).catch(() => undefined);
    await repo.deleteReservation(workspace.id, reservation.id).catch(() => undefined);
    throw error;
  }
}

/**
 * Orden seguro D1 -> R2 (ADR 0017 §3): confirma primero el borrado atómico en D1 (validando rol, autoría y triggers
 * `brand_media_asset_protected`). Solo tras confirmar D1 se elimina el binario en R2; si R2 falla de forma
 * transitoria se registra saneado sin romper la respuesta ni dejar referencias rotas en D1.
 */
export async function deleteBrandMediaAsset(params: {
  workspaceId: string;
  assetId: string;
  requestHeaders?: Headers | undefined;
}): Promise<{ deleted: true }> {
  const { service } = await getBrandMediaService(params.workspaceId, {
    readOnly: false,
    requestHeaders: params.requestHeaders,
  });
  const deleted = await service.deleteAsset({ assetId: params.assetId });
  try {
    const storage = await getStoragePort();
    await storage.delete(deleted.objectPath);
  } catch (error) {
    console.error("[brand-media] fallo transitorio al borrar objeto en R2 tras commit D1", {
      name: (error as Error | null)?.name,
    });
  }
  return { deleted: true };
}

/**
 * Streaming autenticado de medios privados con verificación de firma binaria en cabecera `0..23` (incluso en
 * solicitudes `Range` con `offset > 0`) y soporte HTTP `206 Partial Content` / `416` (ADR 0017 §3).
 */
export async function streamVerifiedBrandMediaBinary(params: {
  workspaceId: string;
  assetId: string;
  rangeHeader: string | null;
  requestHeaders?: Headers | undefined;
}): Promise<VerifiedBrandMediaStreamResult> {
  if (!isValidStorageUuid(params.workspaceId) || !isValidStorageUuid(params.assetId)) {
    throw new ContentAccessError("NOT_FOUND");
  }
  const { service } = await getBrandMediaService(params.workspaceId, {
    readOnly: false,
    requestHeaders: params.requestHeaders,
  });
  const asset = await service.getAccessibleAsset(params.assetId);

  const storage = await getStoragePort();
  // Leemos siempre los primeros 24 bytes de cabecera para validar firma real antes de abrir el stream de respuesta.
  const headerProbe = await storage.getStream(asset.objectPath, { offset: 0, length: 24 });
  if (!headerProbe || headerProbe.size <= 0) {
    throw new ContentAccessError("NOT_FOUND");
  }
  const headerBytes = await readAllStreamBytes(headerProbe.body, 24);
  const sniffed = sniffBrandMediaHeader(headerBytes);
  if (!sniffed || sniffed !== asset.mimeType) {
    throw new ContentAccessError("NOT_FOUND");
  }

  const totalSize = headerProbe.size;
  const parsedRange = parseHttpByteRange(params.rangeHeader, totalSize);
  if (parsedRange.kind === "unsatisfiable") {
    return { kind: "unsatisfiable", totalSize };
  }
  if (parsedRange.kind === "valid") {
    const partial = await storage.getStream(asset.objectPath, {
      offset: parsedRange.offset,
      length: parsedRange.length,
    });
    if (!partial) throw new ContentAccessError("NOT_FOUND");
    return {
      kind: "partial",
      body: partial.body,
      offset: parsedRange.offset,
      end: parsedRange.end,
      length: parsedRange.length,
      totalSize,
      mimeType: asset.mimeType,
      fileName: asset.fileName,
    };
  }

  const full = await storage.getStream(asset.objectPath);
  if (!full) throw new ContentAccessError("NOT_FOUND");
  return {
    kind: "full",
    body: full.body,
    totalSize: full.size,
    mimeType: asset.mimeType,
    fileName: asset.fileName,
  };
}
