import "server-only";
import type { D1PreparedStatement } from "@cloudflare/workers-types";
import {
  brandMediaFinalKey,
  brandMediaQuarantineKey,
  ContentAccessError,
  ContentRequestError,
  type BrandMediaFilter,
  type BrandMediaRecordWithPath,
  type BrandMediaRepository,
} from "@hubly/application";
import {
  BRAND_MEDIA_IMAGE_MAX_BYTES,
  BRAND_MEDIA_MIME_TYPES,
  BRAND_MEDIA_RESERVATION_TTL_MS,
  BRAND_MEDIA_VIDEO_MAX_BYTES,
  BRAND_MEDIA_WORKSPACE_MAX_BYTES,
  BRAND_MEDIA_WORKSPACE_MAX_COUNT,
  canRoleWrite,
  MAX_BRAND_MEDIA_TAGS,
  type BrandMediaAsset,
  type BrandMediaMimeType,
  type BrandMediaReservation,
  type BrandMediaWorkspaceUsage,
  type ContentPieceMediaLink,
  type ItemVisibility,
  type WorkspaceRole,
} from "@hubly/domain";
import { getTenantExecutor, TenantAccessError, TenantDb } from "../tenant-db";

const nowIso = (ms = Date.now()) => new Date(ms).toISOString();
const nextTimestamp = (previousIso?: string | null): string => {
  const now = Date.now();
  const prev = previousIso ? Date.parse(previousIso) : Number.NaN;
  return new Date(Number.isFinite(prev) && now <= prev ? prev + 1 : now).toISOString();
};

const ALLOWED_MIMES = new Set<string>(BRAND_MEDIA_MIME_TYPES);
const CHUNK_SIZE = 50;
const DEFAULT_BRAND_MEDIA_LIMIT = 60;
const MAX_BRAND_MEDIA_LIMIT = 200;

const clampLimit = (limit: number | undefined): number => {
  if (typeof limit !== "number" || !Number.isFinite(limit)) return DEFAULT_BRAND_MEDIA_LIMIT;
  return Math.min(MAX_BRAND_MEDIA_LIMIT, Math.max(1, Math.trunc(limit)));
};

const clampOffset = (offset: number | undefined): number => {
  if (typeof offset !== "number" || !Number.isFinite(offset)) return 0;
  return Math.max(0, Math.trunc(offset));
};

const maxBytesForMime = (mimeType: BrandMediaMimeType): number =>
  mimeType === "video/mp4" ? BRAND_MEDIA_VIDEO_MAX_BYTES : BRAND_MEDIA_IMAGE_MAX_BYTES;

const parseTagsJson = (raw: string | null | undefined): string[] => {
  if (typeof raw !== "string") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((t): t is string => typeof t === "string" && t.trim().length > 0).slice(0, MAX_BRAND_MEDIA_TAGS);
  } catch {
    return [];
  }
};

const serializeTags = (tags: readonly string[]): string => {
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const tag of tags) {
    const trimmed = tag.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    clean.push(trimmed);
    if (clean.length >= MAX_BRAND_MEDIA_TAGS) break;
  }
  return JSON.stringify(clean);
};

type RawAssetRow = {
  id: string;
  workspaceId: string;
  brandId: string | null;
  createdBy: string;
  visibility: ItemVisibility;
  objectPath: string;
  fileName: string;
  mimeType: BrandMediaMimeType;
  byteSize: number;
  width: number | null;
  height: number | null;
  tagsJson: string;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  usageCount: number;
};

type RawPieceMediaLinkRow = RawAssetRow & {
  pieceId: string;
  position: number;
  linkCreatedAt: string;
};

type RawReservationRow = {
  id: string;
  workspaceId: string;
  brandId: string | null;
  authorId: string;
  visibility: ItemVisibility;
  fileName: string;
  mimeType: BrandMediaMimeType;
  byteSize: number;
  quarantinePath: string;
  finalPath: string;
  expiresAt: string;
  createdAt: string;
};

const ASSET_SELECT_COLS = (alias = "a") => `${alias}.id, ${alias}.workspace_id AS workspaceId, ${alias}.brand_id AS brandId, ${alias}.created_by AS createdBy, ${alias}.visibility, ${alias}.object_path AS objectPath, ${alias}.file_name AS fileName, ${alias}.mime_type AS mimeType, ${alias}.byte_size AS byteSize, ${alias}.width, ${alias}.height, ${alias}.tags_json AS tagsJson, ${alias}.archived_at AS archivedAt, ${alias}.created_at AS createdAt, ${alias}.updated_at AS updatedAt`;

// Anti-oráculo: `usedInPiecesCount` cuenta únicamente piezas visibles para el actor actual (ADR 0017 §2.3).
const VISIBLE_USED_COUNT_SQL = (alias = "a") => `(
  SELECT count(*) FROM content_piece_media pm
  JOIN content_pieces p ON p.workspace_id = pm.workspace_id AND p.id = pm.piece_id
  WHERE pm.workspace_id = ${alias}.workspace_id AND pm.asset_id = ${alias}.id
    AND (p.visibility = 'workspace' OR p.created_by = ?)
)`;

const WRITER_ROLE_GUARD = `EXISTS (
  SELECT 1 FROM workspace_members m
  WHERE m.workspace_id = ? AND m.user_id = ? AND m.role IN ('owner', 'admin', 'editor')
)`;

const EDIT_PIECE_ROW_GUARD = `(
  (content_pieces.visibility = 'private' AND content_pieces.created_by = ? AND EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = content_pieces.workspace_id AND m.user_id = ? AND m.role IN ('owner', 'admin', 'editor')))
  OR (content_pieces.visibility = 'workspace' AND EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = content_pieces.workspace_id AND m.user_id = ? AND m.role IN ('owner', 'admin', 'editor')))
)`;

const RESERVATION_COLS = `id, workspace_id AS workspaceId, brand_id AS brandId, author_id AS authorId, visibility, file_name AS fileName, mime_type AS mimeType, byte_size AS byteSize, quarantine_path AS quarantinePath, final_path AS finalPath, expires_at AS expiresAt, created_at AS createdAt`;

const mapAsset = (r: RawAssetRow): BrandMediaAsset => ({
  id: r.id,
  workspaceId: r.workspaceId,
  brandId: r.brandId ?? null,
  createdBy: r.createdBy,
  visibility: r.visibility,
  fileName: r.fileName,
  mimeType: r.mimeType,
  byteSize: Number(r.byteSize),
  width: r.width ?? null,
  height: r.height ?? null,
  tags: parseTagsJson(r.tagsJson),
  archivedAt: r.archivedAt ?? null,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
  usageCount: Number(r.usageCount ?? 0),
});

const mapAssetWithPath = (r: RawAssetRow): BrandMediaRecordWithPath => ({
  ...mapAsset(r),
  objectPath: r.objectPath,
});

const mapLink = (r: RawPieceMediaLinkRow): ContentPieceMediaLink => ({
  pieceId: r.pieceId,
  assetId: r.id,
  position: Number(r.position),
  createdAt: r.linkCreatedAt,
  asset: mapAsset(r),
});

const mapReservation = (r: RawReservationRow): BrandMediaReservation => ({
  id: r.id,
  workspaceId: r.workspaceId,
  brandId: r.brandId ?? null,
  authorId: r.authorId,
  visibility: r.visibility,
  fileName: r.fileName,
  mimeType: r.mimeType,
  byteSize: Number(r.byteSize),
  quarantinePath: r.quarantinePath,
  finalPath: r.finalPath,
  expiresAt: r.expiresAt,
  createdAt: r.createdAt,
});

export class D1BrandMediaRepository implements BrandMediaRepository {
  constructor(private readonly tenant: TenantDb) {}

  async getWorkspaceUsage(workspaceId: string): Promise<BrandMediaWorkspaceUsage> {
    return getTenantExecutor(this.tenant).forWorkspace(workspaceId, async (_db, scope, binding) => {
      const now = nowIso();
      const row = await binding
        .prepare(
          `SELECT
             COALESCE((SELECT SUM(byte_size) FROM brand_media_assets WHERE workspace_id = ?), 0) AS usedBytes,
             (SELECT count(*) FROM brand_media_assets WHERE workspace_id = ?) AS assetCount,
             COALESCE((SELECT SUM(byte_size) FROM brand_media_reservations WHERE workspace_id = ? AND expires_at > ?), 0) AS reservedBytes,
             (SELECT count(*) FROM brand_media_reservations WHERE workspace_id = ? AND expires_at > ?) AS reservationCount`,
        )
        .bind(scope.workspaceId, scope.workspaceId, scope.workspaceId, now, scope.workspaceId, now)
        .first<{ usedBytes: number; assetCount: number; reservedBytes: number; reservationCount: number }>();
      return {
        usedBytes: Number(row?.usedBytes ?? 0) + Number(row?.reservedBytes ?? 0),
        assetCount: Number(row?.assetCount ?? 0) + Number(row?.reservationCount ?? 0),
        maxBytes: BRAND_MEDIA_WORKSPACE_MAX_BYTES,
        maxCount: BRAND_MEDIA_WORKSPACE_MAX_COUNT,
      };
    });
  }

  async listAssets(workspaceId: string, filter?: BrandMediaFilter): Promise<BrandMediaAsset[]> {
    return getTenantExecutor(this.tenant).forWorkspace(workspaceId, async (_db, scope, binding) => {
      const clauses: string[] = ["a.workspace_id = ?", "(a.visibility = 'workspace' OR a.created_by = ?)"];
      const binds: unknown[] = [scope.userId, scope.workspaceId, scope.userId];
      if (!filter?.includeArchived) clauses.push("a.archived_at IS NULL");
      if (filter?.brandId !== undefined) {
        if (filter.brandId === null) {
          clauses.push("a.brand_id IS NULL");
        } else {
          clauses.push("a.brand_id = ?");
          binds.push(filter.brandId);
        }
      }
      if (filter?.usage === "used") {
        clauses.push(`EXISTS (
          SELECT 1 FROM content_piece_media pm
          JOIN content_pieces p ON p.workspace_id = pm.workspace_id AND p.id = pm.piece_id
          WHERE pm.workspace_id = a.workspace_id AND pm.asset_id = a.id
            AND (p.visibility = 'workspace' OR p.created_by = ?)
        )`);
        binds.push(scope.userId);
      } else if (filter?.usage === "unused") {
        clauses.push(`NOT EXISTS (
          SELECT 1 FROM content_piece_media pm
          JOIN content_pieces p ON p.workspace_id = pm.workspace_id AND p.id = pm.piece_id
          WHERE pm.workspace_id = a.workspace_id AND pm.asset_id = a.id
            AND (p.visibility = 'workspace' OR p.created_by = ?)
        )`);
        binds.push(scope.userId);
      }
      binds.push(clampLimit(filter?.limit), clampOffset(filter?.offset));

      const res = await binding
        .prepare(
          `SELECT ${ASSET_SELECT_COLS("a")}, ${VISIBLE_USED_COUNT_SQL("a")} AS usageCount
           FROM brand_media_assets a
           WHERE ${clauses.join(" AND ")}
           ORDER BY (a.archived_at IS NOT NULL) ASC, a.created_at DESC, a.id ASC
           LIMIT ? OFFSET ?`,
        )
        .bind(...binds)
        .all<RawAssetRow>();
      return res.results.map(mapAsset);
    });
  }

  async findAssetById(workspaceId: string, assetId: string): Promise<BrandMediaRecordWithPath | null> {
    return getTenantExecutor(this.tenant).forWorkspace(workspaceId, async (_db, scope, binding) => {
      const row = await binding
        .prepare(
          `SELECT ${ASSET_SELECT_COLS("a")}, ${VISIBLE_USED_COUNT_SQL("a")} AS usageCount
           FROM brand_media_assets a
           WHERE a.workspace_id = ? AND a.id = ? AND (a.visibility = 'workspace' OR a.created_by = ?)
           LIMIT 1`,
        )
        .bind(scope.userId, scope.workspaceId, assetId, scope.userId)
        .first<RawAssetRow>();
      return row ? mapAssetWithPath(row) : null;
    });
  }

  async listExpiredReservationPaths(workspaceId: string): Promise<string[]> {
    return getTenantExecutor(this.tenant).forWorkspace(workspaceId, async (_db, scope, binding) => {
      // Solo devuelve claves en cuarentena (`quarantine/...`): nunca `final_path` para impedir cualquier TOCTOU
      // que borrara en R2 un activo ya promovido en `brand_media_assets` (revisión PR #385).
      const isAdmin = scope.role === "owner" || scope.role === "admin";
      const res = await binding
        .prepare(
          `SELECT quarantine_path AS quarantinePath
           FROM brand_media_reservations
           WHERE workspace_id = ? AND expires_at <= ? ${isAdmin ? "" : "AND author_id = ?"}`,
        )
        .bind(...(isAdmin ? [scope.workspaceId, nowIso()] : [scope.workspaceId, nowIso(), scope.userId]))
        .all<{ quarantinePath: string }>();
      return [...new Set(res.results.map((r) => r.quarantinePath))];
    });
  }

  async findActiveReservation(workspaceId: string, reservationId: string): Promise<BrandMediaReservation | null> {
    return getTenantExecutor(this.tenant).forWorkspace(workspaceId, async (_db, scope, binding) => {
      if (!canRoleWrite(scope.role)) return null;
      const row = await binding
        .prepare(
          `SELECT ${RESERVATION_COLS}
           FROM brand_media_reservations
           WHERE id = ? AND workspace_id = ? AND author_id = ? AND expires_at > ?
             AND ${WRITER_ROLE_GUARD}
           LIMIT 1`,
        )
        .bind(reservationId, scope.workspaceId, scope.userId, nowIso(), scope.workspaceId, scope.userId)
        .first<RawReservationRow>();
      return row ? mapReservation(row) : null;
    });
  }

  async reserveAsset(input: {
    workspaceId: string;
    brandId: string | null;
    visibility: ItemVisibility;
    fileName: string;
    mimeType: BrandMediaMimeType;
    byteSize: number;
  }): Promise<BrandMediaReservation> {
    return getTenantExecutor(this.tenant).forWorkspace(input.workspaceId, async (_db, scope, binding) => {
      if (!canRoleWrite(scope.role)) throw new TenantAccessError("Sin permisos para subir medios en este espacio");
      const cleanName = input.fileName.trim();
      if (
        !cleanName ||
        cleanName.length > 120 ||
        !ALLOWED_MIMES.has(input.mimeType) ||
        !Number.isInteger(input.byteSize) ||
        input.byteSize < 1 ||
        input.byteSize > maxBytesForMime(input.mimeType)
      ) {
        throw new ContentRequestError("VALIDATION", "Los metadatos del archivo no cumplen el tamaño o formato permitido.");
      }

      const id = crypto.randomUUID();
      const nowMs = Date.now();
      const nowTs = nowIso(nowMs);
      const expiresAt = nowIso(nowMs + BRAND_MEDIA_RESERVATION_TTL_MS);
      const quarantinePath = brandMediaQuarantineKey(scope.workspaceId, id);
      const finalPath = brandMediaFinalKey(scope.workspaceId, id);

      const [, insRes] = await binding.batch([
        binding
          .prepare(
            `DELETE FROM brand_media_reservations
             WHERE workspace_id = ? AND expires_at <= ? AND ${WRITER_ROLE_GUARD}`,
          )
          .bind(scope.workspaceId, nowTs, scope.workspaceId, scope.userId),
        binding
          .prepare(
            `INSERT INTO brand_media_reservations (
               id, workspace_id, brand_id, author_id, visibility, file_name, mime_type, byte_size,
               quarantine_path, final_path, expires_at, created_at
             )
             SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
             WHERE ${WRITER_ROLE_GUARD}
               AND (? IS NULL OR EXISTS (
                 SELECT 1 FROM brands b
                 WHERE b.workspace_id = ? AND b.id = ? AND b.archived_at IS NULL
                   AND (b.visibility = 'workspace' OR (? = 'private' AND b.created_by = ?))
               ))
               AND (
                 COALESCE((SELECT SUM(byte_size) FROM brand_media_assets WHERE workspace_id = ?), 0)
                 + COALESCE((SELECT SUM(byte_size) FROM brand_media_reservations WHERE workspace_id = ? AND expires_at > ?), 0)
                 + ?
               ) <= ?
               AND (
                 (SELECT count(*) FROM brand_media_assets WHERE workspace_id = ?)
                 + (SELECT count(*) FROM brand_media_reservations WHERE workspace_id = ? AND expires_at > ?)
               ) < ?
             RETURNING ${RESERVATION_COLS}`,
          )
          .bind(
            id, scope.workspaceId, input.brandId, scope.userId, input.visibility, cleanName, input.mimeType, input.byteSize,
            quarantinePath, finalPath, expiresAt, nowTs,
            scope.workspaceId, scope.userId,
            input.brandId, scope.workspaceId, input.brandId, input.visibility, scope.userId,
            scope.workspaceId, scope.workspaceId, nowTs, input.byteSize, BRAND_MEDIA_WORKSPACE_MAX_BYTES,
            scope.workspaceId, scope.workspaceId, nowTs, BRAND_MEDIA_WORKSPACE_MAX_COUNT,
          ),
      ]);
      const row = (insRes?.results?.[0] ?? null) as RawReservationRow | null;
      if (row) return mapReservation(row);

      const liveRole = await binding
        .prepare("SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ? LIMIT 1")
        .bind(scope.workspaceId, scope.userId)
        .first<{ role: WorkspaceRole }>();
      if (!canRoleWrite(liveRole?.role ?? null)) {
        throw new TenantAccessError("Sin permisos para subir medios en este espacio");
      }
      if (input.brandId !== null) {
        const brand = await binding
          .prepare("SELECT visibility, created_by AS createdBy, archived_at AS archivedAt FROM brands WHERE workspace_id = ? AND id = ? AND (visibility = 'workspace' OR created_by = ?) LIMIT 1")
          .bind(scope.workspaceId, input.brandId, scope.userId)
          .first<{ visibility: ItemVisibility; createdBy: string; archivedAt: string | null }>();
        if (!brand) throw new Error("FOREIGN KEY constraint failed");
        if (brand.archivedAt !== null) throw new Error("brand_media_brand_archived");
        if (brand.visibility !== "workspace" && (input.visibility === "workspace" || brand.createdBy !== scope.userId)) {
          throw new Error("workspace_media_requires_workspace_brand");
        }
      }
      const usage = await binding
        .prepare(
          `SELECT
             COALESCE((SELECT SUM(byte_size) FROM brand_media_assets WHERE workspace_id = ?), 0)
             + COALESCE((SELECT SUM(byte_size) FROM brand_media_reservations WHERE workspace_id = ? AND expires_at > ?), 0) AS totalBytes,
             (SELECT count(*) FROM brand_media_assets WHERE workspace_id = ?)
             + (SELECT count(*) FROM brand_media_reservations WHERE workspace_id = ? AND expires_at > ?) AS totalCount`,
        )
        .bind(scope.workspaceId, scope.workspaceId, nowTs, scope.workspaceId, scope.workspaceId, nowTs)
        .first<{ totalBytes: number; totalCount: number }>();
      if (
        Number(usage?.totalBytes ?? 0) + input.byteSize > BRAND_MEDIA_WORKSPACE_MAX_BYTES ||
        Number(usage?.totalCount ?? 0) >= BRAND_MEDIA_WORKSPACE_MAX_COUNT
      ) {
        throw new Error("brand_media_quota_exceeded");
      }
      throw new TenantAccessError("No se pudo reservar el espacio para este medio");
    });
  }

  async deleteReservation(workspaceId: string, reservationId: string): Promise<boolean> {
    return getTenantExecutor(this.tenant).forWorkspace(workspaceId, async (_db, scope, binding) => {
      const res = await binding
        .prepare("DELETE FROM brand_media_reservations WHERE id = ? AND workspace_id = ? AND author_id = ? RETURNING id")
        .bind(reservationId, scope.workspaceId, scope.userId)
        .all<{ id: string }>();
      return res.results.length > 0;
    });
  }

  async commitAsset(input: {
    workspaceId: string;
    reservationId: string;
    fileName: string;
    mimeType: BrandMediaMimeType;
    byteSize: number;
    width: number | null;
    height: number | null;
    tags: string[];
  }): Promise<BrandMediaRecordWithPath> {
    return getTenantExecutor(this.tenant).forWorkspace(input.workspaceId, async (_db, scope, binding) => {
      if (!canRoleWrite(scope.role)) throw new TenantAccessError("Sin permisos para confirmar medios en este espacio");
      const cleanName = input.fileName.trim();
      if (
        !cleanName ||
        cleanName.length > 120 ||
        !ALLOWED_MIMES.has(input.mimeType) ||
        !Number.isInteger(input.byteSize) ||
        input.byteSize < 1 ||
        input.byteSize > maxBytesForMime(input.mimeType) ||
        (input.width !== null && (!Number.isInteger(input.width) || input.width <= 0)) ||
        (input.height !== null && (!Number.isInteger(input.height) || input.height <= 0))
      ) {
        throw new ContentRequestError("VALIDATION", "Los metadatos del archivo saneado no son válidos.");
      }

      const nowTs = nowIso();
      const tagsJson = serializeTags(input.tags);
      // En un único `binding.batch()` atómico (ADR 0017 §2.4): revalida rol vivo, reserva vigente,
      // tamaño <= reservado, marca no archivada y cuota total real (excluyendo la propia reserva).
      const [insRes] = await binding.batch([
        binding
          .prepare(
            `INSERT INTO brand_media_assets (
               id, workspace_id, brand_id, created_by, visibility, object_path, file_name, mime_type,
               byte_size, width, height, tags_json, archived_at, created_at, updated_at
             )
             SELECT r.id, r.workspace_id, r.brand_id, r.author_id, r.visibility, r.final_path, ?, ?, ?, ?, ?, ?, NULL, ?, ?
             FROM brand_media_reservations r
             WHERE r.id = ? AND r.workspace_id = ? AND r.author_id = ?
               AND r.mime_type = ? AND r.expires_at > ? AND ? <= r.byte_size
               AND EXISTS (
                 SELECT 1 FROM workspace_members m
                 WHERE m.workspace_id = r.workspace_id AND m.user_id = r.author_id AND m.role IN ('owner', 'admin', 'editor')
               )
               AND (r.brand_id IS NULL OR EXISTS (
                 SELECT 1 FROM brands b
                 WHERE b.workspace_id = r.workspace_id AND b.id = r.brand_id AND b.archived_at IS NULL
                   AND (b.visibility = 'workspace' OR (r.visibility = 'private' AND b.created_by = r.author_id))
               ))
               AND (
                 COALESCE((SELECT SUM(byte_size) FROM brand_media_assets WHERE workspace_id = r.workspace_id), 0)
                 + COALESCE((SELECT SUM(byte_size) FROM brand_media_reservations WHERE workspace_id = r.workspace_id AND expires_at > ? AND id <> r.id), 0)
                 + ?
               ) <= ?
               AND (
                 (SELECT count(*) FROM brand_media_assets WHERE workspace_id = r.workspace_id)
                 + (SELECT count(*) FROM brand_media_reservations WHERE workspace_id = r.workspace_id AND expires_at > ? AND id <> r.id)
               ) < ?
             RETURNING ${ASSET_SELECT_COLS("brand_media_assets")}, 0 AS usageCount`,
          )
          .bind(
            cleanName, input.mimeType, input.byteSize, input.width, input.height, tagsJson, nowTs, nowTs,
            input.reservationId, scope.workspaceId, scope.userId,
            input.mimeType, nowTs, input.byteSize,
            nowTs, input.byteSize, BRAND_MEDIA_WORKSPACE_MAX_BYTES,
            nowTs, BRAND_MEDIA_WORKSPACE_MAX_COUNT,
          ),
        binding
          .prepare(
            `DELETE FROM brand_media_reservations
             WHERE id = ? AND workspace_id = ? AND author_id = ?
               AND EXISTS (SELECT 1 FROM brand_media_assets a WHERE a.workspace_id = brand_media_reservations.workspace_id AND a.id = brand_media_reservations.id)`,
          )
          .bind(input.reservationId, scope.workspaceId, scope.userId),
      ]);
      const row = (insRes?.results?.[0] ?? null) as RawAssetRow | null;
      if (row) return mapAssetWithPath(row);

      const liveRole = await binding
        .prepare("SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ? LIMIT 1")
        .bind(scope.workspaceId, scope.userId)
        .first<{ role: WorkspaceRole }>();
      if (!canRoleWrite(liveRole?.role ?? null)) {
        throw new TenantAccessError("Sin permisos para confirmar medios en este espacio");
      }
      const resv = await binding
        .prepare(
          `SELECT brand_id AS brandId, visibility, mime_type AS mimeType, byte_size AS byteSize, expires_at AS expiresAt
           FROM brand_media_reservations
           WHERE id = ? AND workspace_id = ? AND author_id = ?
           LIMIT 1`,
        )
        .bind(input.reservationId, scope.workspaceId, scope.userId)
        .first<{ brandId: string | null; visibility: ItemVisibility; mimeType: BrandMediaMimeType; byteSize: number; expiresAt: string }>();
      if (!resv || resv.expiresAt <= nowTs) {
        throw new ContentAccessError("NOT_FOUND", "La reserva de subida no existe o caducó.");
      }
      if (resv.mimeType !== input.mimeType || input.byteSize > Number(resv.byteSize)) {
        throw new ContentRequestError("VALIDATION", "El archivo saneado no coincide con la reserva original.");
      }
      if (resv.brandId !== null) {
        const brand = await binding
          .prepare("SELECT visibility, created_by AS createdBy, archived_at AS archivedAt FROM brands WHERE workspace_id = ? AND id = ? AND (visibility = 'workspace' OR created_by = ?) LIMIT 1")
          .bind(scope.workspaceId, resv.brandId, scope.userId)
          .first<{ visibility: ItemVisibility; createdBy: string; archivedAt: string | null }>();
        if (!brand) throw new Error("FOREIGN KEY constraint failed");
        if (brand.archivedAt !== null) throw new Error("brand_media_brand_archived");
        if (brand.visibility !== "workspace" && (resv.visibility === "workspace" || brand.createdBy !== scope.userId)) {
          throw new Error("workspace_media_requires_workspace_brand");
        }
      }
      const usage = await binding
        .prepare(
          `SELECT
             COALESCE((SELECT SUM(byte_size) FROM brand_media_assets WHERE workspace_id = ?), 0)
             + COALESCE((SELECT SUM(byte_size) FROM brand_media_reservations WHERE workspace_id = ? AND expires_at > ? AND id <> ?), 0) AS totalBytes,
             (SELECT count(*) FROM brand_media_assets WHERE workspace_id = ?)
             + (SELECT count(*) FROM brand_media_reservations WHERE workspace_id = ? AND expires_at > ? AND id <> ?) AS totalCount`,
        )
        .bind(scope.workspaceId, scope.workspaceId, nowTs, input.reservationId, scope.workspaceId, scope.workspaceId, nowTs, input.reservationId)
        .first<{ totalBytes: number; totalCount: number }>();
      if (
        Number(usage?.totalBytes ?? 0) + input.byteSize > BRAND_MEDIA_WORKSPACE_MAX_BYTES ||
        Number(usage?.totalCount ?? 0) >= BRAND_MEDIA_WORKSPACE_MAX_COUNT
      ) {
        throw new Error("brand_media_quota_exceeded");
      }
      throw new ContentRequestError("VALIDATION", "No se pudo confirmar la subida del medio.");
    });
  }

  async updateAsset(input: {
    workspaceId: string;
    assetId: string;
    brandId?: string | null;
    visibility?: ItemVisibility;
    tags?: string[];
    archived?: boolean;
  }): Promise<BrandMediaAsset | null> {
    return getTenantExecutor(this.tenant).forWorkspace(input.workspaceId, async (_db, scope, binding) => {
      if (!canRoleWrite(scope.role)) throw new TenantAccessError("Sin permisos para editar medios en este espacio");
      const existing = await binding
        .prepare(
          `SELECT ${ASSET_SELECT_COLS("a")}, 0 AS usageCount
           FROM brand_media_assets a
           WHERE a.workspace_id = ? AND a.id = ? AND (a.visibility = 'workspace' OR a.created_by = ?)
           LIMIT 1`,
        )
        .bind(scope.workspaceId, input.assetId, scope.userId)
        .first<RawAssetRow>();
      if (!existing) return null;
      if (input.visibility !== undefined && input.visibility !== existing.visibility && existing.createdBy !== scope.userId) {
        throw new TenantAccessError("Solo quien subió este medio puede cambiar su visibilidad");
      }

      const ts = nextTimestamp(existing.updatedAt);
      const setClauses: string[] = [];
      const setBinds: unknown[] = [];
      if (input.brandId !== undefined) { setClauses.push("brand_id = ?"); setBinds.push(input.brandId); }
      if (input.visibility !== undefined) { setClauses.push("visibility = ?"); setBinds.push(input.visibility); }
      if (input.tags !== undefined) { setClauses.push("tags_json = ?"); setBinds.push(serializeTags(input.tags)); }
      if (input.archived !== undefined) {
        if (input.archived) { setClauses.push("archived_at = COALESCE(archived_at, ?)"); setBinds.push(ts); }
        else { setClauses.push("archived_at = NULL"); }
      }
      setClauses.push("updated_at = ?");
      setBinds.push(ts);

      const whereClauses: string[] = [
        "workspace_id = ?",
        "id = ?",
        WRITER_ROLE_GUARD,
        "(visibility = 'workspace' OR created_by = ?)",
      ];
      const whereBinds: unknown[] = [scope.workspaceId, input.assetId, scope.workspaceId, scope.userId, scope.userId];
      if (input.visibility !== undefined) {
        whereClauses.push("(visibility = ? OR created_by = ?)");
        whereBinds.push(input.visibility, scope.userId);
      }

      // `UPDATE ... RETURNING` corre antes de los triggers `AFTER UPDATE` en SQLite; leemos el activo y `usageCount`
      // en la segunda sentencia del mismo `binding.batch()` para reflejar desvinculaciones al privatizar (revisión PR #382).
      const [updRes, selectRes] = await binding.batch([
        binding
          .prepare(
            `UPDATE brand_media_assets
             SET ${setClauses.join(", ")}
             WHERE ${whereClauses.join(" AND ")}
             RETURNING id`,
          )
          .bind(...setBinds, ...whereBinds),
        binding
          .prepare(
            `SELECT ${ASSET_SELECT_COLS("a")}, ${VISIBLE_USED_COUNT_SQL("a")} AS usageCount
             FROM brand_media_assets a
             WHERE a.workspace_id = ? AND a.id = ? AND (a.visibility = 'workspace' OR a.created_by = ?)
             LIMIT 1`,
          )
          .bind(scope.userId, scope.workspaceId, input.assetId, scope.userId),
      ]);
      if (!updRes?.results?.length) {
        const liveRole = await binding
          .prepare("SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ? LIMIT 1")
          .bind(scope.workspaceId, scope.userId)
          .first<{ role: WorkspaceRole }>();
        if (!canRoleWrite(liveRole?.role ?? null)) {
          throw new TenantAccessError("Sin permisos para editar medios en este espacio");
        }
        return null;
      }
      const row = (selectRes?.results?.[0] ?? null) as RawAssetRow | null;
      return row ? mapAsset(row) : null;
    });
  }

  async deleteAsset(workspaceId: string, assetId: string): Promise<{ deleted: true; objectPath: string } | null> {
    return getTenantExecutor(this.tenant).forWorkspace(workspaceId, async (_db, scope, binding) => {
      // Orden seguro D1->R2 (ADR 0017 §3): primero DELETE RETURNING en D1 verificando rol vivo,
      // autoría, protección de piezas `workspace` publicadas en editor y triggers `brand_media_asset_protected`.
      const res = await binding
        .prepare(
          `DELETE FROM brand_media_assets
           WHERE workspace_id = ? AND id = ?
             AND (
               (visibility = 'private' AND created_by = ? AND EXISTS (
                 SELECT 1 FROM workspace_members m WHERE m.workspace_id = brand_media_assets.workspace_id AND m.user_id = ?
               ))
               OR (
                 visibility = 'workspace' AND EXISTS (
                   SELECT 1 FROM workspace_members m
                   WHERE m.workspace_id = brand_media_assets.workspace_id AND m.user_id = ?
                     AND (
                       m.role IN ('owner', 'admin')
                       OR (
                         m.role = 'editor' AND brand_media_assets.created_by = ?
                         AND NOT EXISTS (
                           SELECT 1 FROM content_piece_media pm
                           JOIN content_pieces p ON p.workspace_id = pm.workspace_id AND p.id = pm.piece_id
                           WHERE pm.workspace_id = brand_media_assets.workspace_id
                             AND pm.asset_id = brand_media_assets.id
                             AND p.visibility = 'workspace'
                             AND p.status = 'publicada'
                         )
                       )
                     )
                 )
               )
             )
           RETURNING object_path AS objectPath`,
        )
        .bind(scope.workspaceId, assetId, scope.userId, scope.userId, scope.userId, scope.userId)
        .all<{ objectPath: string }>();
      const deleted = res.results[0];
      if (deleted) return { deleted: true, objectPath: deleted.objectPath };

      const live = await binding
        .prepare(
          `SELECT
             (SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ? LIMIT 1) AS role,
             a.visibility, a.created_by AS createdBy,
             EXISTS (
               SELECT 1 FROM content_piece_media pm
               JOIN content_pieces p ON p.workspace_id = pm.workspace_id AND p.id = pm.piece_id
               WHERE pm.workspace_id = a.workspace_id AND pm.asset_id = a.id
                 AND p.visibility = 'workspace' AND p.status = 'publicada'
             ) AS usedInPublishedWorkspacePiece
           FROM brand_media_assets a
           WHERE a.workspace_id = ? AND a.id = ? AND (a.visibility = 'workspace' OR a.created_by = ?)
           LIMIT 1`,
        )
        .bind(scope.workspaceId, scope.userId, scope.workspaceId, assetId, scope.userId)
        .first<{ role: WorkspaceRole | null; visibility: ItemVisibility; createdBy: string; usedInPublishedWorkspacePiece: number }>();
      if (!live) return null;
      if (live.visibility === "workspace" && live.role === "editor" && live.createdBy === scope.userId && live.usedInPublishedWorkspacePiece) {
        throw new Error("brand_media_asset_protected");
      }
      throw new TenantAccessError("No tienes permisos para eliminar este archivo");
    });
  }

  async listPieceMedia(workspaceId: string, pieceId: string): Promise<ContentPieceMediaLink[]> {
    return getTenantExecutor(this.tenant).forWorkspace(workspaceId, async (_db, scope, binding) => {
      const res = await binding
        .prepare(
          `SELECT ${ASSET_SELECT_COLS("a")}, ${VISIBLE_USED_COUNT_SQL("a")} AS usageCount,
                  pm.piece_id AS pieceId, pm.position, pm.created_at AS linkCreatedAt
           FROM content_piece_media pm
           JOIN content_pieces p ON p.workspace_id = pm.workspace_id AND p.id = pm.piece_id
           JOIN brand_media_assets a ON a.workspace_id = pm.workspace_id AND a.id = pm.asset_id
           WHERE pm.workspace_id = ? AND pm.piece_id = ?
             AND (p.visibility = 'workspace' OR p.created_by = ?)
             AND (a.visibility = 'workspace' OR a.created_by = ?)
           ORDER BY pm.position ASC, pm.created_at ASC, pm.asset_id ASC`,
        )
        .bind(scope.userId, scope.workspaceId, pieceId, scope.userId, scope.userId)
        .all<RawPieceMediaLinkRow>();
      return res.results.map(mapLink);
    });
  }

  async listMediaForPieces(workspaceId: string, pieceIds: readonly string[]): Promise<Record<string, ContentPieceMediaLink[]>> {
    return getTenantExecutor(this.tenant).forWorkspace(workspaceId, async (_db, scope, binding) => {
      const uniqueIds = [...new Set(pieceIds)];
      if (uniqueIds.length === 0) return {};
      const stmts: D1PreparedStatement[] = [];
      for (let i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
        const chunk = uniqueIds.slice(i, i + CHUNK_SIZE);
        const ph = chunk.map(() => "?").join(", ");
        stmts.push(
          binding
            .prepare(
              `SELECT ${ASSET_SELECT_COLS("a")}, ${VISIBLE_USED_COUNT_SQL("a")} AS usageCount,
                      pm.piece_id AS pieceId, pm.position, pm.created_at AS linkCreatedAt
               FROM content_piece_media pm
               JOIN content_pieces p ON p.workspace_id = pm.workspace_id AND p.id = pm.piece_id
               JOIN brand_media_assets a ON a.workspace_id = pm.workspace_id AND a.id = pm.asset_id
               WHERE pm.workspace_id = ? AND pm.piece_id IN (${ph})
                 AND (p.visibility = 'workspace' OR p.created_by = ?)
                 AND (a.visibility = 'workspace' OR a.created_by = ?)
               ORDER BY pm.position ASC, pm.created_at ASC, pm.asset_id ASC`,
            )
            .bind(scope.userId, scope.workspaceId, ...chunk, scope.userId, scope.userId),
        );
      }
      const results = await binding.batch(stmts);
      const grouped: Record<string, ContentPieceMediaLink[]> = {};
      for (const res of results) {
        for (const row of (res?.results ?? []) as RawPieceMediaLinkRow[]) {
          (grouped[row.pieceId] ??= []).push(mapLink(row));
        }
      }
      return grouped;
    });
  }

  async attachAssetToPiece(input: {
    workspaceId: string;
    pieceId: string;
    assetId: string;
    position?: number;
  }): Promise<ContentPieceMediaLink> {
    return getTenantExecutor(this.tenant).forWorkspace(input.workspaceId, async (_db, scope, binding) => {
      if (!canRoleWrite(scope.role)) throw new TenantAccessError("Sin permisos para adjuntar medios a piezas");
      const ts = nowIso();
      const explicitPos = input.position ?? null;
      const [insRes, linkRes] = await binding.batch([
        binding
          .prepare(
            `INSERT INTO content_piece_media (workspace_id, piece_id, asset_id, position, created_at)
             SELECT content_pieces.workspace_id, content_pieces.id, a.id,
                    COALESCE(?, (SELECT COALESCE(MAX(m.position) + 1, 0) FROM content_piece_media m WHERE m.workspace_id = content_pieces.workspace_id AND m.piece_id = content_pieces.id)),
                    ?
             FROM content_pieces
             JOIN brand_media_assets a ON a.workspace_id = content_pieces.workspace_id AND a.id = ?
             WHERE content_pieces.workspace_id = ? AND content_pieces.id = ?
               AND ${EDIT_PIECE_ROW_GUARD}
               AND (a.visibility = 'workspace' OR a.created_by = ?)
             RETURNING asset_id AS assetId`,
          )
          .bind(
            explicitPos, ts, input.assetId, scope.workspaceId, input.pieceId,
            scope.userId, scope.userId, scope.userId, scope.userId,
          ),
        binding
          .prepare(
            `SELECT ${ASSET_SELECT_COLS("a")}, ${VISIBLE_USED_COUNT_SQL("a")} AS usageCount,
                    pm.piece_id AS pieceId, pm.position, pm.created_at AS linkCreatedAt
             FROM content_piece_media pm
             JOIN brand_media_assets a ON a.workspace_id = pm.workspace_id AND a.id = pm.asset_id
             WHERE pm.workspace_id = ? AND pm.piece_id = ? AND pm.asset_id = ?
             LIMIT 1`,
          )
          .bind(scope.userId, scope.workspaceId, input.pieceId, input.assetId),
      ]);
      if (!insRes?.results?.length) {
        const liveRole = await binding
          .prepare("SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ? LIMIT 1")
          .bind(scope.workspaceId, scope.userId)
          .first<{ role: WorkspaceRole }>();
        if (!canRoleWrite(liveRole?.role ?? null)) {
          throw new TenantAccessError("Sin permisos para adjuntar medios a piezas");
        }
        throw new ContentAccessError("NOT_FOUND", "La pieza o el medio indicado no está disponible en este espacio.");
      }
      const row = (linkRes?.results?.[0] ?? null) as RawPieceMediaLinkRow | null;
      if (!row) throw new ContentAccessError("NOT_FOUND");
      return mapLink(row);
    });
  }

  async detachAssetFromPiece(workspaceId: string, pieceId: string, assetId: string): Promise<boolean> {
    return getTenantExecutor(this.tenant).forWorkspace(workspaceId, async (_db, scope, binding) => {
      if (!canRoleWrite(scope.role)) throw new TenantAccessError("Sin permisos para desvincular medios de piezas");
      const res = await binding
        .prepare(
          `DELETE FROM content_piece_media
           WHERE workspace_id = ? AND piece_id = ? AND asset_id = ?
             AND EXISTS (
               SELECT 1 FROM content_pieces
               WHERE content_pieces.workspace_id = content_piece_media.workspace_id
                 AND content_pieces.id = content_piece_media.piece_id
                 AND ${EDIT_PIECE_ROW_GUARD}
             )
           RETURNING asset_id AS assetId`,
        )
        .bind(scope.workspaceId, pieceId, assetId, scope.userId, scope.userId, scope.userId)
        .all<{ assetId: string }>();
      if (res.results.length > 0) return true;
      const liveRole = await binding
        .prepare("SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ? LIMIT 1")
        .bind(scope.workspaceId, scope.userId)
        .first<{ role: WorkspaceRole }>();
      if (!canRoleWrite(liveRole?.role ?? null)) {
        throw new TenantAccessError("Sin permisos para desvincular medios de piezas");
      }
      return false;
    });
  }
}
