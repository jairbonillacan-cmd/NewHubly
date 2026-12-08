import "server-only";
import type { D1PreparedStatement } from "@cloudflare/workers-types";
import { ContentAccessError, ContentRequestError, type ContentPieceFilter, type ContentRepository } from "@hubly/application";
import {
  canIssueApprovalLink,
  canManageBrands,
  canTransitionContentStatus,
  canWriteContentPiece,
  DEFAULT_CONTENT_PIECES_LIMIT,
  MAX_BRAND_MEDIA_TAGS,
  MAX_CONTENT_PIECES_LIMIT,
  type Brand,
  type BrandColor,
  type BrandMediaMimeType,
  type ContentChannel,
  type ContentPiece,
  type ContentPieceComment,
  type ContentPieceEvent,
  type ContentPieceEventKind,
  type ContentPieceMediaLink,
  type ContentPieceStatus,
  type ContentV1Status,
  type HubContentSummary,
  type ItemVisibility,
  type WorkspaceMemberSummary,
  type WorkspaceRole,
} from "@hubly/domain";
import { getTenantExecutor, TenantAccessError, TenantDb } from "../tenant-db";

const nowIso = () => new Date().toISOString();
const nextTimestamp = (previousIso?: string | null): string => {
  const now = Date.now();
  const prev = previousIso ? Date.parse(previousIso) : Number.NaN;
  return new Date(Number.isFinite(prev) && now <= prev ? prev + 1 : now).toISOString();
};

const clampLimit = (limit: number | undefined): number => {
  if (typeof limit !== "number" || !Number.isFinite(limit)) return DEFAULT_CONTENT_PIECES_LIMIT;
  return Math.min(MAX_CONTENT_PIECES_LIMIT, Math.max(1, Math.trunc(limit)));
};

const clampOffset = (offset: number | undefined): number => {
  if (typeof offset !== "number" || !Number.isFinite(offset)) return 0;
  return Math.max(0, Math.trunc(offset));
};

const normalizeDisplayName = (raw: string | null): string | null => {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(/[\u0000-\u001F\u007F-\u009F]/g, "").replace(/\s+/g, " ").trim().slice(0, 60);
  return cleaned.length > 0 ? cleaned : null;
};

const formatScheduleValue = (date: string, time: string | null): string => (time ? `${date} ${time}` : date);

const MAX_CONFLICT_RETRIES = 3;

const foldSpanishCase = (value: string): string =>
  value
    .trim()
    .replace(/Á/g, "á")
    .replace(/É/g, "é")
    .replace(/Í/g, "í")
    .replace(/Ó/g, "ó")
    .replace(/Ú/g, "ú")
    .replace(/Ü/g, "ü")
    .replace(/Ñ/g, "ñ")
    .toLowerCase();

const SQL_FOLD_CAMPAIGN =
  "lower(replace(replace(replace(replace(replace(replace(replace(trim(campaign), 'Á', 'á'), 'É', 'é'), 'Í', 'í'), 'Ó', 'ó'), 'Ú', 'ú'), 'Ü', 'ü'), 'Ñ', 'ñ'))";

type RawBrandRow = {
  id: string;
  workspaceId: string;
  createdBy: string;
  name: string;
  color: BrandColor;
  visibility: ItemVisibility;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

type RawPieceRow = {
  id: string;
  workspaceId: string;
  brandId: string | null;
  createdBy: string;
  title: string;
  brief: string;
  body: string;
  campaign: string;
  channel: ContentChannel;
  plannedDate: string;
  plannedTime: string | null;
  assigneeId: string | null;
  status: ContentPieceStatus;
  clientApproved: number;
  publishedDate: string | null;
  version: number;
  visibility: ItemVisibility;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

type RawEventRow = {
  id: string;
  workspaceId: string;
  pieceId: string;
  kind: ContentPieceEventKind;
  from: string | null;
  to: string | null;
  actorId: string;
  at: string;
};

type RawCommentRow = {
  id: string;
  workspaceId: string;
  pieceId: string;
  authorId: string;
  body: string;
  createdAt: string;
};

type RawPieceMediaRow = {
  pieceId: string;
  position: number;
  linkCreatedAt: string;
  id: string;
  workspaceId: string;
  brandId: string | null;
  createdBy: string;
  visibility: ItemVisibility;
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

const BRAND_COLS = `id, workspace_id AS workspaceId, created_by AS createdBy, name, color, visibility, archived_at AS archivedAt, created_at AS createdAt, updated_at AS updatedAt`;

const PIECE_COLS = `id, workspace_id AS workspaceId, brand_id AS brandId, created_by AS createdBy, title, brief, body, campaign, channel, planned_date AS plannedDate, planned_time AS plannedTime, assignee_id AS assigneeId, status, client_approved AS clientApproved, published_date AS publishedDate, version, visibility, archived_at AS archivedAt, created_at AS createdAt, updated_at AS updatedAt`;

const EVENT_COLS = `e.id, e.workspace_id AS workspaceId, e.piece_id AS pieceId, e.kind, e.from_value AS "from", e.to_value AS "to", e.actor_id AS actorId, e.at`;

const COMMENT_CHUNK_SIZE = 50;
const HUB_PIECES_LIMIT = 6;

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

const mapBrand = (r: RawBrandRow): Brand => ({
  id: r.id,
  workspaceId: r.workspaceId,
  createdBy: r.createdBy,
  name: r.name,
  color: r.color,
  visibility: r.visibility,
  archivedAt: r.archivedAt ?? null,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
});

const mapPiece = (r: RawPieceRow): ContentPiece => ({
  id: r.id,
  workspaceId: r.workspaceId,
  brandId: r.brandId ?? null,
  createdBy: r.createdBy,
  title: r.title,
  brief: r.brief,
  body: r.body ?? "",
  campaign: r.campaign,
  channel: r.channel,
  plannedDate: r.plannedDate,
  plannedTime: r.plannedTime ?? null,
  assigneeId: r.assigneeId ?? null,
  status: r.status,
  clientApproved: Boolean(r.clientApproved),
  publishedDate: r.publishedDate ?? null,
  version: Number(r.version ?? 1),
  visibility: r.visibility,
  archivedAt: r.archivedAt ?? null,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
});

const mapEvent = (r: RawEventRow): ContentPieceEvent => ({
  id: r.id,
  workspaceId: r.workspaceId,
  pieceId: r.pieceId,
  kind: r.kind,
  from: r.from ?? null,
  to: r.to ?? null,
  actorId: r.actorId,
  at: r.at,
});

const mapComment = (r: RawCommentRow): ContentPieceComment => ({
  id: r.id,
  workspaceId: r.workspaceId,
  pieceId: r.pieceId,
  authorId: r.authorId,
  body: r.body,
  createdAt: r.createdAt,
});

const mapPieceMedia = (r: RawPieceMediaRow): ContentPieceMediaLink => ({
  pieceId: r.pieceId,
  assetId: r.id,
  position: Number(r.position),
  createdAt: r.linkCreatedAt,
  asset: {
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
    usageCount: Number(r.usageCount ?? 0),
    archivedAt: r.archivedAt ?? null,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  },
});

// Guardas SQL vivas (sin TOCTOU) alineadas con ADR 0007, ADR 0011, ADR 0015 y #228.
const ADMIN_ROLE_GUARD = `EXISTS (
  SELECT 1 FROM workspace_members m
  WHERE m.workspace_id = ? AND m.user_id = ? AND m.role IN ('owner', 'admin')
)`;

const WRITER_ROLE_GUARD = `EXISTS (
  SELECT 1 FROM workspace_members m
  WHERE m.workspace_id = ? AND m.user_id = ? AND m.role IN ('owner', 'admin', 'editor')
)`;

const EDIT_PIECE_ROW_GUARD = `(
  (visibility = 'private' AND created_by = ? AND EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = content_pieces.workspace_id AND m.user_id = ? AND m.role IN ('owner', 'admin', 'editor')))
  OR (visibility = 'workspace' AND EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = content_pieces.workspace_id AND m.user_id = ? AND m.role IN ('owner', 'admin', 'editor')))
)`;

const BRAND_LINK_GUARD = `(? IS NULL OR EXISTS (
  SELECT 1 FROM brands b
  WHERE b.workspace_id = ? AND b.id = ?
    AND (b.visibility = 'workspace' OR (? = 'private' AND b.created_by = ?))
))`;

const ASSIGNEE_MEMBER_GUARD = `(? IS NULL OR EXISTS (
  SELECT 1 FROM workspace_members am
  WHERE am.workspace_id = ? AND am.user_id = ?
))`;

const V1_TRANSITION_GUARD = `(
  (status = 'idea' AND ? = 'borrador')
  OR (status = 'borrador' AND ? IN ('idea', 'revision'))
  OR (status = 'revision' AND ? IN ('borrador', 'aprobada'))
  OR (status = 'aprobada' AND ? IN ('revision', 'publicada'))
  OR (
    status = 'aprobacion_cliente'
    AND ? = 'revision'
    AND EXISTS (
      SELECT 1 FROM workspace_members m
      WHERE m.workspace_id = content_pieces.workspace_id AND m.user_id = ? AND m.role IN ('owner', 'admin')
    )
  )
)`;

export class D1ContentRepository implements ContentRepository {
  constructor(private readonly tenant: TenantDb) {}

  async listBrands(workspaceId: string, includeArchived = false): Promise<Brand[]> {
    return getTenantExecutor(this.tenant).forWorkspace(workspaceId, async (_db, scope, binding) => {
      const archiveClause = includeArchived ? "" : "AND archived_at IS NULL";
      const res = await binding
        .prepare(
          `SELECT ${BRAND_COLS} FROM brands
           WHERE workspace_id = ? AND (visibility = 'workspace' OR created_by = ?) ${archiveClause}
           ORDER BY (archived_at IS NOT NULL) ASC, lower(name) ASC, id ASC`,
        )
        .bind(scope.workspaceId, scope.userId)
        .all<RawBrandRow>();
      return res.results.map(mapBrand);
    });
  }

  async findBrandById(workspaceId: string, brandId: string): Promise<Brand | null> {
    return getTenantExecutor(this.tenant).forWorkspace(workspaceId, async (_db, scope, binding) => {
      const row = await binding
        .prepare(
          `SELECT ${BRAND_COLS} FROM brands
           WHERE workspace_id = ? AND id = ? AND (visibility = 'workspace' OR created_by = ?)
           LIMIT 1`,
        )
        .bind(scope.workspaceId, brandId, scope.userId)
        .first<RawBrandRow>();
      return row ? mapBrand(row) : null;
    });
  }

  async createBrand(input: {
    workspaceId: string;
    createdBy: string;
    name: string;
    color: BrandColor;
    visibility: ItemVisibility;
  }): Promise<Brand> {
    return getTenantExecutor(this.tenant).forWorkspace(input.workspaceId, async (_db, scope, binding) => {
      if (!canManageBrands(scope.role)) throw new TenantAccessError("Solo propietarios y administradores pueden gestionar marcas");
      if (input.createdBy !== scope.userId) throw new TenantAccessError("No puedes crear marcas a nombre de otra persona");
      const id = crypto.randomUUID(), ts = nowIso();
      const res = await binding
        .prepare(
          `INSERT INTO brands (id, workspace_id, created_by, visibility, name, color, archived_at, created_at, updated_at)
           SELECT ?, ?, ?, ?, ?, ?, NULL, ?, ?
           WHERE ${ADMIN_ROLE_GUARD}
           RETURNING ${BRAND_COLS}`,
        )
        .bind(id, scope.workspaceId, scope.userId, input.visibility, input.name.trim(), input.color, ts, ts, scope.workspaceId, scope.userId)
        .all<RawBrandRow>();
      const row = res.results[0];
      if (!row) throw new TenantAccessError("Solo propietarios y administradores pueden gestionar marcas");
      return mapBrand(row);
    });
  }

  async updateBrand(input: {
    workspaceId: string;
    brandId: string;
    name?: string;
    color?: BrandColor;
    visibility?: ItemVisibility;
    archived?: boolean;
  }): Promise<Brand | null> {
    return getTenantExecutor(this.tenant).forWorkspace(input.workspaceId, async (_db, scope, binding) => {
      if (!canManageBrands(scope.role)) throw new TenantAccessError("Solo propietarios y administradores pueden gestionar marcas");
      const existing = await binding
        .prepare(
          `SELECT ${BRAND_COLS} FROM brands
           WHERE workspace_id = ? AND id = ? AND (visibility = 'workspace' OR created_by = ?)
           LIMIT 1`,
        )
        .bind(scope.workspaceId, input.brandId, scope.userId)
        .first<RawBrandRow>();
      if (!existing) return null;
      if (input.visibility !== undefined && input.visibility !== existing.visibility && existing.createdBy !== scope.userId) {
        throw new TenantAccessError("Solo el autor puede cambiar la visibilidad de esta marca");
      }
      const ts = nextTimestamp(existing.updatedAt);
      const setClauses: string[] = [];
      const setBinds: unknown[] = [];
      if (input.name !== undefined) { setClauses.push("name = ?"); setBinds.push(input.name.trim()); }
      if (input.color !== undefined) { setClauses.push("color = ?"); setBinds.push(input.color); }
      if (input.visibility !== undefined) { setClauses.push("visibility = ?"); setBinds.push(input.visibility); }
      if (input.archived !== undefined) {
        if (input.archived) { setClauses.push("archived_at = COALESCE(archived_at, ?)"); setBinds.push(ts); }
        else { setClauses.push("archived_at = NULL"); }
      }
      setClauses.push("updated_at = ?");
      setBinds.push(ts);

      const whereClauses = [
        "workspace_id = ?",
        "id = ?",
        ADMIN_ROLE_GUARD,
        "(visibility = 'workspace' OR created_by = ?)",
      ];
      const whereBinds: unknown[] = [
        scope.workspaceId,
        input.brandId,
        scope.workspaceId,
        scope.userId,
        scope.userId,
      ];
      if (input.visibility !== undefined) {
        whereClauses.push("(visibility = ? OR created_by = ?)");
        whereBinds.push(input.visibility, scope.userId);
      }

      // Solo escribe columnas pedidas (evita que una edición parcial restaure visibility/estado previo) y el trigger
      // `trg_brands_unlink_pieces_on_privatized` desvincula atómicamente piezas compartidas o privadas ajenas (#228).
      const res = await binding
        .prepare(
          `UPDATE brands
           SET ${setClauses.join(", ")}
           WHERE ${whereClauses.join(" AND ")}
           RETURNING ${BRAND_COLS}`,
        )
        .bind(...setBinds, ...whereBinds)
        .all<RawBrandRow>();
      const row = res.results[0];
      if (!row) {
        const liveRole = await binding
          .prepare("SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ? LIMIT 1")
          .bind(scope.workspaceId, scope.userId)
          .first<{ role: WorkspaceRole }>();
        if (!canManageBrands(liveRole?.role ?? null)) {
          throw new TenantAccessError("Solo propietarios y administradores pueden gestionar marcas");
        }
        return null;
      }
      return mapBrand(row);
    });
  }

  async listPieces(workspaceId: string, filter?: ContentPieceFilter): Promise<ContentPiece[]> {
    return getTenantExecutor(this.tenant).forWorkspace(workspaceId, async (_db, scope, binding) => {
      const clauses: string[] = ["workspace_id = ?", "(visibility = 'workspace' OR created_by = ?)"];
      const binds: unknown[] = [scope.workspaceId, scope.userId];
      if (!filter?.includeArchived) clauses.push("archived_at IS NULL");
      if (filter?.from) { clauses.push("planned_date >= ?"); binds.push(filter.from); }
      if (filter?.to) { clauses.push("planned_date <= ?"); binds.push(filter.to); }
      if (filter?.brandId) { clauses.push("brand_id = ?"); binds.push(filter.brandId); }
      if (filter?.channel) { clauses.push("channel = ?"); binds.push(filter.channel); }
      if (filter?.status) { clauses.push("status = ?"); binds.push(filter.status); }
      if (filter?.assigneeId) { clauses.push("assignee_id = ?"); binds.push(filter.assigneeId); }
      if (filter?.campaign?.trim()) { clauses.push(`${SQL_FOLD_CAMPAIGN} = ?`); binds.push(foldSpanishCase(filter.campaign)); }
      const limit = clampLimit(filter?.limit);
      const offset = clampOffset(filter?.offset);
      binds.push(limit, offset);

      const res = await binding
        .prepare(
          `SELECT ${PIECE_COLS} FROM content_pieces
           WHERE ${clauses.join(" AND ")}
           ORDER BY planned_date ASC, (planned_time IS NULL) ASC, planned_time ASC, id ASC
           LIMIT ? OFFSET ?`,
        )
        .bind(...binds)
        .all<RawPieceRow>();
      return res.results.map(mapPiece);
    });
  }

  async findPieceById(workspaceId: string, pieceId: string): Promise<ContentPiece | null> {
    return getTenantExecutor(this.tenant).forWorkspace(workspaceId, async (_db, scope, binding) => {
      const row = await binding
        .prepare(
          `SELECT ${PIECE_COLS} FROM content_pieces
           WHERE workspace_id = ? AND id = ? AND (visibility = 'workspace' OR created_by = ?)
           LIMIT 1`,
        )
        .bind(scope.workspaceId, pieceId, scope.userId)
        .first<RawPieceRow>();
      return row ? mapPiece(row) : null;
    });
  }

  async listPieceEvents(workspaceId: string, pieceId: string): Promise<ContentPieceEvent[]> {
    return getTenantExecutor(this.tenant).forWorkspace(workspaceId, async (_db, scope, binding) => {
      const res = await binding
        .prepare(
          `SELECT ${EVENT_COLS}
           FROM content_piece_events e
           JOIN content_pieces p ON p.workspace_id = e.workspace_id AND p.id = e.piece_id
           WHERE e.workspace_id = ? AND e.piece_id = ?
             AND (p.visibility = 'workspace' OR p.created_by = ?)
           ORDER BY e.at ASC, e.rowid ASC`,
        )
        .bind(scope.workspaceId, pieceId, scope.userId)
        .all<RawEventRow>();
      return res.results.map(mapEvent);
    });
  }

  async createPiece(input: {
    workspaceId: string;
    brandId: string | null;
    createdBy: string;
    title: string;
    brief: string;
    body?: string;
    campaign: string;
    channel: ContentChannel;
    plannedDate: string;
    plannedTime: string | null;
    assigneeId: string | null;
    status: "idea" | "borrador";
    visibility: ItemVisibility;
  }): Promise<ContentPiece> {
    return getTenantExecutor(this.tenant).forWorkspace(input.workspaceId, async (_db, scope, binding) => {
      if (!canWriteContentPiece(scope.role)) throw new TenantAccessError("Sin permisos para crear piezas editoriales");
      if (input.createdBy !== scope.userId) throw new TenantAccessError("No puedes crear piezas a nombre de otra persona");
      const id = crypto.randomUUID(), eventId = crypto.randomUUID(), ts = nowIso();
      const [pieceRes] = await binding.batch([
        binding
          .prepare(
            `INSERT INTO content_pieces (
               id, workspace_id, brand_id, created_by, visibility, title, brief, body, campaign, channel,
               planned_date, planned_time, assignee_id, status, published_date, version, archived_at, created_at, updated_at
             )
             SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 1, NULL, ?, ?
             WHERE ${WRITER_ROLE_GUARD}
               AND ${BRAND_LINK_GUARD}
               AND ${ASSIGNEE_MEMBER_GUARD}
             RETURNING ${PIECE_COLS}`,
          )
          .bind(
            id, scope.workspaceId, input.brandId, scope.userId, input.visibility,
            input.title.trim(), input.brief, input.body ?? "", input.campaign.trim(), input.channel,
            input.plannedDate, input.plannedTime, input.assigneeId, input.status, ts, ts,
            scope.workspaceId, scope.userId,
            input.brandId, scope.workspaceId, input.brandId, input.visibility, scope.userId,
            input.assigneeId, scope.workspaceId, input.assigneeId,
          ),
        binding
          .prepare(
            `INSERT INTO content_piece_events (id, workspace_id, piece_id, kind, from_value, to_value, actor_id, at)
             SELECT ?, p.workspace_id, p.id, 'created', NULL, p.status, ?, ?
             FROM content_pieces p
             WHERE changes() > 0 AND p.workspace_id = ? AND p.id = ?`,
          )
          .bind(eventId, scope.userId, ts, scope.workspaceId, id),
      ]);
      const row = (pieceRes?.results?.[0] ?? null) as RawPieceRow | null;
      if (!row) {
        if (input.brandId !== null) {
          const brand = await binding
            .prepare("SELECT visibility, created_by AS createdBy FROM brands WHERE workspace_id = ? AND id = ? AND (visibility = 'workspace' OR created_by = ?) LIMIT 1")
            .bind(scope.workspaceId, input.brandId, scope.userId)
            .first<{ visibility: ItemVisibility; createdBy: string }>();
          if (!brand) throw new Error("FOREIGN KEY constraint failed");
          if (brand.visibility !== "workspace" && (input.visibility === "workspace" || brand.createdBy !== scope.userId)) {
            throw new Error("workspace_piece_requires_workspace_brand");
          }
        }
        if (input.assigneeId !== null) {
          const member = await binding
            .prepare("SELECT 1 AS ok FROM workspace_members WHERE workspace_id = ? AND user_id = ? LIMIT 1")
            .bind(scope.workspaceId, input.assigneeId)
            .first<{ ok: number }>();
          if (!member) throw new Error("FOREIGN KEY constraint failed");
        }
        throw new TenantAccessError("No se pudo crear la pieza editorial");
      }
      return mapPiece(row);
    });
  }

  async updatePiece(input: {
    workspaceId: string;
    pieceId: string;
    brandId?: string | null;
    title?: string;
    brief?: string;
    body?: string;
    campaign?: string;
    channel?: ContentChannel;
    assigneeId?: string | null;
    visibility?: ItemVisibility;
    archived?: boolean;
    expectedVersion?: number;
  }): Promise<ContentPiece | null> {
    return getTenantExecutor(this.tenant).forWorkspace(input.workspaceId, async (_db, scope, binding) => {
      if (!canWriteContentPiece(scope.role)) throw new TenantAccessError("Sin permisos para editar piezas editoriales");

      // Con `expectedVersion` jamás se reintenta silenciosamente (ADR 0017 §2.1): un único UPDATE optimista.
      const maxAttempts = input.expectedVersion !== undefined ? 1 : MAX_CONFLICT_RETRIES;
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        const existing = await binding
          .prepare(
            `SELECT ${PIECE_COLS} FROM content_pieces
             WHERE workspace_id = ? AND id = ? AND (visibility = 'workspace' OR created_by = ?)
             LIMIT 1`,
          )
          .bind(scope.workspaceId, input.pieceId, scope.userId)
          .first<RawPieceRow>();
        if (!existing) return null;

        if (input.visibility !== undefined && input.visibility !== existing.visibility && existing.createdBy !== scope.userId) {
          throw new TenantAccessError("Solo el autor puede cambiar la visibilidad de esta pieza");
        }
        const ts = nextTimestamp(existing.updatedAt);
        const setClauses: string[] = [];
        const setBinds: unknown[] = [];
        if (input.brandId !== undefined) { setClauses.push("brand_id = ?"); setBinds.push(input.brandId); }
        if (input.title !== undefined) { setClauses.push("title = ?"); setBinds.push(input.title.trim()); }
        if (input.brief !== undefined) { setClauses.push("brief = ?"); setBinds.push(input.brief); }
        if (input.body !== undefined) { setClauses.push("body = ?"); setBinds.push(input.body); }
        if (input.campaign !== undefined) { setClauses.push("campaign = ?"); setBinds.push(input.campaign.trim()); }
        if (input.channel !== undefined) { setClauses.push("channel = ?"); setBinds.push(input.channel); }
        if (input.assigneeId !== undefined) { setClauses.push("assignee_id = ?"); setBinds.push(input.assigneeId); }
        if (input.visibility !== undefined) { setClauses.push("visibility = ?"); setBinds.push(input.visibility); }
        if (input.archived !== undefined) {
          if (input.archived) { setClauses.push("archived_at = COALESCE(archived_at, ?)"); setBinds.push(ts); }
          else { setClauses.push("archived_at = NULL"); }
        }
        setClauses.push("version = version + 1", "updated_at = ?");
        setBinds.push(ts);

        const whereClauses = [
          "workspace_id = ?",
          "id = ?",
          EDIT_PIECE_ROW_GUARD,
        ];
        const whereBinds: unknown[] = [
          scope.workspaceId,
          input.pieceId,
          scope.userId,
          scope.userId,
          scope.userId,
        ];
        if (input.expectedVersion !== undefined) {
          whereClauses.push("version = ?");
          whereBinds.push(input.expectedVersion);
        }
        if (input.visibility !== undefined) {
          whereClauses.push("(visibility = ? OR created_by = ?)");
          whereBinds.push(input.visibility, scope.userId);
        }
        if (input.brandId !== undefined && input.visibility !== undefined) {
          whereClauses.push(BRAND_LINK_GUARD);
          whereBinds.push(input.brandId, scope.workspaceId, input.brandId, input.visibility, scope.userId);
        } else if (input.brandId !== undefined) {
          whereClauses.push(`(? IS NULL OR EXISTS (
            SELECT 1 FROM brands b
            WHERE b.workspace_id = ? AND b.id = ?
              AND (b.visibility = 'workspace' OR (content_pieces.visibility = 'private' AND b.created_by = content_pieces.created_by))
          ))`);
          whereBinds.push(input.brandId, scope.workspaceId, input.brandId);
        } else if (input.visibility !== undefined) {
          whereClauses.push(`(content_pieces.brand_id IS NULL OR EXISTS (
            SELECT 1 FROM brands b
            WHERE b.workspace_id = content_pieces.workspace_id AND b.id = content_pieces.brand_id
              AND (b.visibility = 'workspace' OR (? = 'private' AND b.created_by = content_pieces.created_by))
          ))`);
          whereBinds.push(input.visibility);
        }
        if (input.assigneeId !== undefined) {
          whereClauses.push("assignee_id IS ?");
          whereBinds.push(existing.assigneeId);
          whereClauses.push(ASSIGNEE_MEMBER_GUARD);
          whereBinds.push(input.assigneeId, scope.workspaceId, input.assigneeId);
        }

        const stmts: D1PreparedStatement[] = [
          binding
            .prepare(
              `UPDATE content_pieces
               SET ${setClauses.join(", ")}
               WHERE ${whereClauses.join(" AND ")}
               RETURNING ${PIECE_COLS}`,
            )
            .bind(...setBinds, ...whereBinds),
        ];
        if (input.assigneeId !== undefined && input.assigneeId !== existing.assigneeId) {
          stmts.push(
            binding
              .prepare(
                `INSERT INTO content_piece_events (id, workspace_id, piece_id, kind, from_value, to_value, actor_id, at)
                 SELECT ?, p.workspace_id, p.id, 'assigned', ?, p.assignee_id, ?, ?
                 FROM content_pieces p
                 WHERE changes() > 0 AND p.workspace_id = ? AND p.id = ? AND p.assignee_id IS ? AND p.updated_at = ?`,
              )
              .bind(crypto.randomUUID(), existing.assigneeId, scope.userId, ts, scope.workspaceId, input.pieceId, input.assigneeId, ts),
          );
        }

        // Releer tras posibles triggers AFTER UPDATE (p. ej. ruptura de aprobación del cliente en 0009),
        // porque SQLite RETURNING devuelve la fila previa al trigger (status/version desfasados).
        stmts.push(
          binding
            .prepare(`SELECT ${PIECE_COLS} FROM content_pieces WHERE workspace_id = ? AND id = ? LIMIT 1`)
            .bind(scope.workspaceId, input.pieceId),
        );

        const batchRes = await binding.batch(stmts);
        const updatedRow = (batchRes[0]?.results?.[0] ?? null) as RawPieceRow | null;
        if (updatedRow) {
          const committedRow = (batchRes[batchRes.length - 1]?.results?.[0] ?? updatedRow) as RawPieceRow;
          return mapPiece(committedRow);
        }

        const liveRole = await binding
          .prepare("SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ? LIMIT 1")
          .bind(scope.workspaceId, scope.userId)
          .first<{ role: WorkspaceRole }>();
        if (!canWriteContentPiece(liveRole?.role ?? null)) {
          throw new TenantAccessError("Sin permisos para editar piezas editoriales");
        }
        const livePiece = await binding
          .prepare(
            `SELECT brand_id AS brandId, assignee_id AS assigneeId, visibility, created_by AS createdBy, version
             FROM content_pieces
             WHERE workspace_id = ? AND id = ? AND (visibility = 'workspace' OR created_by = ?)
             LIMIT 1`,
          )
          .bind(scope.workspaceId, input.pieceId, scope.userId)
          .first<{ brandId: string | null; assigneeId: string | null; visibility: ItemVisibility; createdBy: string; version: number }>();
        if (!livePiece) return null;

        if (input.visibility !== undefined && input.visibility !== livePiece.visibility && livePiece.createdBy !== scope.userId) {
          throw new TenantAccessError("Solo el autor puede cambiar la visibilidad de esta pieza");
        }
        if (input.expectedVersion !== undefined && Number(livePiece.version) !== input.expectedVersion) {
          throw new ContentRequestError(
            "CONFLICT",
            "Alguien guardó una versión más reciente de esta pieza. Recarga antes de volver a guardar.",
          );
        }

        if (input.brandId !== undefined || input.visibility !== undefined) {
          const effectiveBrandId = input.brandId !== undefined ? input.brandId : livePiece.brandId;
          const effectiveVisibility = input.visibility ?? livePiece.visibility;
          if (effectiveBrandId !== null) {
            const brand = await binding
              .prepare("SELECT visibility, created_by AS createdBy FROM brands WHERE workspace_id = ? AND id = ? AND (visibility = 'workspace' OR created_by = ?) LIMIT 1")
              .bind(scope.workspaceId, effectiveBrandId, scope.userId)
              .first<{ visibility: ItemVisibility; createdBy: string }>();
            if (!brand) throw new Error("FOREIGN KEY constraint failed");
            if (brand.visibility !== "workspace" && (effectiveVisibility === "workspace" || brand.createdBy !== livePiece.createdBy)) {
              throw new Error("workspace_piece_requires_workspace_brand");
            }
          }
        }
        if (input.assigneeId !== undefined && input.assigneeId !== null) {
          const member = await binding
            .prepare("SELECT 1 AS ok FROM workspace_members WHERE workspace_id = ? AND user_id = ? LIMIT 1")
            .bind(scope.workspaceId, input.assigneeId)
            .first<{ ok: number }>();
          if (!member) throw new Error("FOREIGN KEY constraint failed");
        }
        if (input.assigneeId !== undefined && livePiece.assigneeId !== existing.assigneeId && attempt < maxAttempts - 1) {
          continue;
        }
        return null;
      }
      return null;
    });
  }

  async transitionPieceStatus(input: {
    workspaceId: string;
    pieceId: string;
    status: ContentV1Status;
    publishedDate: string | null;
  }): Promise<ContentPiece | null> {
    return getTenantExecutor(this.tenant).forWorkspace(input.workspaceId, async (_db, scope, binding) => {
      if (!canWriteContentPiece(scope.role)) throw new TenantAccessError("Sin permisos para cambiar el estado de la pieza");
      const existing = await binding
        .prepare(
          `SELECT ${PIECE_COLS},
                  (SELECT max(e.at) FROM content_piece_events e WHERE e.workspace_id = content_pieces.workspace_id AND e.piece_id = content_pieces.id) AS maxEventAt
           FROM content_pieces
           WHERE workspace_id = ? AND id = ? AND (visibility = 'workspace' OR created_by = ?)
           LIMIT 1`,
        )
        .bind(scope.workspaceId, input.pieceId, scope.userId)
        .first<RawPieceRow & { maxEventAt: string | null }>();
      if (!existing) return null;
      if (existing.status === "aprobacion_cliente" && !canIssueApprovalLink(scope.role)) {
        throw new TenantAccessError("Solo propietarios y administradores pueden retirar piezas de aprobación del cliente");
      }

      const maxPrev = existing.maxEventAt && existing.maxEventAt > existing.updatedAt ? existing.maxEventAt : existing.updatedAt;
      const ts = nextTimestamp(maxPrev);
      const batchRes = await binding.batch([
        binding
          .prepare(
            `UPDATE content_pieces
             SET status = ?, published_date = ?, version = version + 1, updated_at = ?
             WHERE workspace_id = ? AND id = ? AND status = ?
               AND ${EDIT_PIECE_ROW_GUARD}
               AND ${V1_TRANSITION_GUARD}
               AND (
                 ? NOT IN ('aprobada', 'publicada')
                 OR length(trim(body, ' ' || char(9) || char(10) || char(13))) > 0
                 OR EXISTS (
                   SELECT 1 FROM content_piece_media m
                   WHERE m.workspace_id = content_pieces.workspace_id AND m.piece_id = content_pieces.id
                 )
               )
             RETURNING ${PIECE_COLS}`,
          )
          .bind(
            input.status, input.publishedDate, ts,
            scope.workspaceId, input.pieceId, existing.status,
            scope.userId, scope.userId, scope.userId,
            input.status, input.status, input.status, input.status, input.status, scope.userId,
            input.status,
          ),
        binding
          .prepare(
            `INSERT INTO content_piece_events (id, workspace_id, piece_id, kind, from_value, to_value, actor_id, at)
             SELECT ?, p.workspace_id, p.id, 'status', ?, p.status, ?, ?
             FROM content_pieces p
             WHERE changes() > 0 AND p.workspace_id = ? AND p.id = ? AND p.status = ? AND p.updated_at = ?`,
          )
          .bind(crypto.randomUUID(), existing.status, scope.userId, ts, scope.workspaceId, input.pieceId, input.status, ts),
        // Releer tras triggers AFTER UPDATE (p. ej. apagado de client_approved al salir de aprobada en 0009).
        binding
          .prepare(`SELECT ${PIECE_COLS} FROM content_pieces WHERE workspace_id = ? AND id = ? LIMIT 1`)
          .bind(scope.workspaceId, input.pieceId),
      ]);
      const updatedRow = (batchRes[0]?.results?.[0] ?? null) as RawPieceRow | null;
      if (!updatedRow) {
        const check = await binding
          .prepare(
            `SELECT
               (SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ? LIMIT 1) AS role,
               p.status, p.body,
               (SELECT count(*) FROM content_piece_media m WHERE m.workspace_id = p.workspace_id AND m.piece_id = p.id) AS mediaCount
             FROM content_pieces p
             WHERE p.workspace_id = ? AND p.id = ? AND (p.visibility = 'workspace' OR p.created_by = ?)
             LIMIT 1`,
          )
          .bind(scope.workspaceId, scope.userId, scope.workspaceId, input.pieceId, scope.userId)
          .first<{ role: WorkspaceRole | null; status: ContentPieceStatus; body: string; mediaCount: number }>();
        const liveRole = check?.role ?? (await binding
          .prepare("SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ? LIMIT 1")
          .bind(scope.workspaceId, scope.userId)
          .first<{ role: WorkspaceRole }>())?.role ?? null;
        if (!canWriteContentPiece(liveRole)) {
          throw new TenantAccessError("Sin permisos para cambiar el estado de la pieza");
        }
        if (!check) return null;
        if (check.status === "aprobacion_cliente" && !canIssueApprovalLink(liveRole)) {
          throw new TenantAccessError("Solo propietarios y administradores pueden retirar piezas de aprobación del cliente");
        }
        if (
          canTransitionContentStatus(check.status, input.status) &&
          (input.status === "aprobada" || input.status === "publicada") &&
          check.body.trim().length === 0 &&
          Number(check.mediaCount ?? 0) === 0
        ) {
          throw new Error("piece_missing_content");
        }
        throw new Error("invalid_content_status_transition");
      }
      const committedRow = (batchRes[2]?.results?.[0] ?? updatedRow) as RawPieceRow;
      return mapPiece(committedRow);
    });
  }

  async reschedulePiece(input: {
    workspaceId: string;
    pieceId: string;
    plannedDate: string;
    plannedTime?: string | null;
  }): Promise<ContentPiece | null> {
    return getTenantExecutor(this.tenant).forWorkspace(input.workspaceId, async (_db, scope, binding) => {
      if (!canWriteContentPiece(scope.role)) throw new TenantAccessError("Sin permisos para reprogramar piezas editoriales");

      for (let attempt = 0; attempt < MAX_CONFLICT_RETRIES; attempt += 1) {
        const existing = await binding
          .prepare(
            `SELECT ${PIECE_COLS} FROM content_pieces
             WHERE workspace_id = ? AND id = ? AND (visibility = 'workspace' OR created_by = ?)
             LIMIT 1`,
          )
          .bind(scope.workspaceId, input.pieceId, scope.userId)
          .first<RawPieceRow>();
        if (!existing) return null;

        const hasTimePatch = input.plannedTime !== undefined;
        const nextTime = hasTimePatch ? input.plannedTime : existing.plannedTime;
        const changed = existing.plannedDate !== input.plannedDate || (hasTimePatch && existing.plannedTime !== nextTime);
        const ts = nextTimestamp(existing.updatedAt);
        const stmts: D1PreparedStatement[] = [
          hasTimePatch
            ? binding
                .prepare(
                  `UPDATE content_pieces
                   SET planned_date = ?, planned_time = ?, version = version + 1, updated_at = ?
                   WHERE workspace_id = ? AND id = ?
                     AND planned_date = ? AND planned_time IS ?
                     AND ${EDIT_PIECE_ROW_GUARD}
                   RETURNING ${PIECE_COLS}`,
                )
                .bind(
                  input.plannedDate, nextTime, ts,
                  scope.workspaceId, input.pieceId,
                  existing.plannedDate, existing.plannedTime,
                  scope.userId, scope.userId, scope.userId,
                )
            : binding
                .prepare(
                  `UPDATE content_pieces
                   SET planned_date = ?, version = version + 1, updated_at = ?
                   WHERE workspace_id = ? AND id = ?
                     AND planned_date = ? AND planned_time IS ?
                     AND ${EDIT_PIECE_ROW_GUARD}
                   RETURNING ${PIECE_COLS}`,
                )
                .bind(
                  input.plannedDate, ts,
                  scope.workspaceId, input.pieceId,
                  existing.plannedDate, existing.plannedTime,
                  scope.userId, scope.userId, scope.userId,
                ),
        ];
        if (changed) {
          stmts.push(
            hasTimePatch
              ? binding
                  .prepare(
                    `INSERT INTO content_piece_events (id, workspace_id, piece_id, kind, from_value, to_value, actor_id, at)
                     SELECT ?, p.workspace_id, p.id, 'rescheduled', ?, ?, ?, ?
                     FROM content_pieces p
                     WHERE changes() > 0 AND p.workspace_id = ? AND p.id = ? AND p.planned_date = ? AND p.planned_time IS ? AND p.updated_at = ?`,
                  )
                  .bind(
                    crypto.randomUUID(),
                    formatScheduleValue(existing.plannedDate, existing.plannedTime),
                    formatScheduleValue(input.plannedDate, nextTime ?? null),
                    scope.userId,
                    ts,
                    scope.workspaceId,
                    input.pieceId,
                    input.plannedDate,
                    nextTime ?? null,
                    ts,
                  )
              : binding
                  .prepare(
                    `INSERT INTO content_piece_events (id, workspace_id, piece_id, kind, from_value, to_value, actor_id, at)
                     SELECT ?, p.workspace_id, p.id, 'rescheduled', ?, CASE WHEN p.planned_time IS NULL THEN p.planned_date ELSE p.planned_date || ' ' || p.planned_time END, ?, ?
                     FROM content_pieces p
                     WHERE changes() > 0 AND p.workspace_id = ? AND p.id = ? AND p.planned_date = ? AND p.updated_at = ?`,
                  )
                  .bind(
                    crypto.randomUUID(),
                    formatScheduleValue(existing.plannedDate, existing.plannedTime),
                    scope.userId,
                    ts,
                    scope.workspaceId,
                    input.pieceId,
                    input.plannedDate,
                    ts,
                  ),
          );
        }
        const [updateRes] = await binding.batch(stmts);
        const row = (updateRes?.results?.[0] ?? null) as RawPieceRow | null;
        if (row) return mapPiece(row);

        const liveRole = await binding
          .prepare("SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ? LIMIT 1")
          .bind(scope.workspaceId, scope.userId)
          .first<{ role: WorkspaceRole }>();
        if (!canWriteContentPiece(liveRole?.role ?? null)) {
          throw new TenantAccessError("Sin permisos para reprogramar piezas editoriales");
        }
        const livePiece = await binding
          .prepare(
            `SELECT planned_date AS plannedDate, planned_time AS plannedTime
             FROM content_pieces
             WHERE workspace_id = ? AND id = ? AND (visibility = 'workspace' OR created_by = ?)
             LIMIT 1`,
          )
          .bind(scope.workspaceId, input.pieceId, scope.userId)
          .first<{ plannedDate: string; plannedTime: string | null }>();
        if (!livePiece) return null;
        if ((livePiece.plannedDate !== existing.plannedDate || livePiece.plannedTime !== existing.plannedTime) && attempt < MAX_CONFLICT_RETRIES - 1) {
          continue;
        }
        return null;
      }
      return null;
    });
  }

  async deletePiece(workspaceId: string, pieceId: string): Promise<boolean> {
    return getTenantExecutor(this.tenant).forWorkspace(workspaceId, async (_db, scope, binding) => {
      const res = await binding
        .prepare(
          `DELETE FROM content_pieces
           WHERE workspace_id = ? AND id = ?
             AND (
               (visibility = 'private' AND created_by = ? AND EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = content_pieces.workspace_id AND m.user_id = ?))
               OR (visibility = 'workspace' AND EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = content_pieces.workspace_id AND m.user_id = ? AND (m.role IN ('owner', 'admin') OR (m.role = 'editor' AND content_pieces.created_by = ?))))
             )
           RETURNING id`,
        )
        .bind(scope.workspaceId, pieceId, scope.userId, scope.userId, scope.userId, scope.userId)
        .all<{ id: string }>();
      return res.results.length > 0;
    });
  }

  async countPiecesInRange(workspaceId: string, from: string, to: string): Promise<number> {
    return getTenantExecutor(this.tenant).forWorkspace(workspaceId, async (_db, scope, binding) => {
      const row = await binding
        .prepare(
          `SELECT count(*) AS n FROM content_pieces
           WHERE workspace_id = ? AND archived_at IS NULL AND planned_date >= ? AND planned_date <= ?
             AND (visibility = 'workspace' OR created_by = ?)`,
        )
        .bind(scope.workspaceId, from, to, scope.userId)
        .first<{ n: number }>();
      return Number(row?.n ?? 0);
    });
  }

  async listMembers(workspaceId: string): Promise<WorkspaceMemberSummary[]> {
    return getTenantExecutor(this.tenant).forWorkspace(workspaceId, async (_db, scope, binding) => {
      const res = await binding
        .prepare(
          `SELECT m.user_id AS userId, m.role, u.display_name AS displayName
           FROM workspace_members m
           LEFT JOIN user u ON u.id = m.user_id
           WHERE m.workspace_id = ?
           ORDER BY m.created_at ASC, m.user_id ASC`,
        )
        .bind(scope.workspaceId)
        .all<{ userId: string; role: WorkspaceRole; displayName: string | null }>();
      return res.results.map((r) => ({
        userId: r.userId,
        role: r.role,
        displayName: normalizeDisplayName(r.displayName),
      }));
    });
  }

  async listPieceComments(workspaceId: string, pieceId: string): Promise<ContentPieceComment[]> {
    return getTenantExecutor(this.tenant).forWorkspace(workspaceId, async (_db, scope, binding) => {
      const res = await binding
        .prepare(
          `SELECT c.id, c.workspace_id AS workspaceId, c.piece_id AS pieceId, c.author_id AS authorId,
                  c.body, c.created_at AS createdAt
           FROM content_piece_comments c
           JOIN content_pieces p ON p.workspace_id = c.workspace_id AND p.id = c.piece_id
           WHERE c.workspace_id = ? AND c.piece_id = ?
             AND c.deleted_at IS NULL AND c.body IS NOT NULL
             AND (p.visibility = 'workspace' OR p.created_by = ?)
           ORDER BY c.created_at ASC, c.id ASC`,
        )
        .bind(scope.workspaceId, pieceId, scope.userId)
        .all<RawCommentRow>();
      return res.results.map(mapComment);
    });
  }

  async listCommentsForPieces(workspaceId: string, pieceIds: readonly string[]): Promise<Record<string, ContentPieceComment[]>> {
    return getTenantExecutor(this.tenant).forWorkspace(workspaceId, async (_db, scope, binding) => {
      const uniqueIds = [...new Set(pieceIds)];
      if (uniqueIds.length === 0) return {};
      const stmts: D1PreparedStatement[] = [];
      for (let i = 0; i < uniqueIds.length; i += COMMENT_CHUNK_SIZE) {
        const chunk = uniqueIds.slice(i, i + COMMENT_CHUNK_SIZE);
        const ph = chunk.map(() => "?").join(", ");
        stmts.push(
          binding
            .prepare(
              `SELECT c.id, c.workspace_id AS workspaceId, c.piece_id AS pieceId, c.author_id AS authorId,
                      c.body, c.created_at AS createdAt
               FROM content_piece_comments c
               JOIN content_pieces p ON p.workspace_id = c.workspace_id AND p.id = c.piece_id
               WHERE c.workspace_id = ? AND c.piece_id IN (${ph})
                 AND c.deleted_at IS NULL AND c.body IS NOT NULL
                 AND (p.visibility = 'workspace' OR p.created_by = ?)
               ORDER BY c.created_at ASC, c.id ASC`,
            )
            .bind(scope.workspaceId, ...chunk, scope.userId),
        );
      }
      const results = await binding.batch(stmts);
      const grouped: Record<string, ContentPieceComment[]> = {};
      for (const res of results) {
        for (const row of (res?.results ?? []) as RawCommentRow[]) {
          (grouped[row.pieceId] ??= []).push(mapComment(row));
        }
      }
      return grouped;
    });
  }

  async createPieceComment(input: {
    workspaceId: string;
    pieceId: string;
    authorId: string;
    body: string;
  }): Promise<ContentPieceComment> {
    return getTenantExecutor(this.tenant).forWorkspace(input.workspaceId, async (_db, scope, binding) => {
      if (!canWriteContentPiece(scope.role)) throw new TenantAccessError("Sin permisos para comentar en piezas editoriales");
      if (input.authorId !== scope.userId) throw new TenantAccessError("No puedes comentar a nombre de otra persona");
      const id = crypto.randomUUID(), ts = nowIso();
      const res = await binding
        .prepare(
          `INSERT INTO content_piece_comments (id, workspace_id, piece_id, author_id, body, created_at, deleted_at)
           SELECT ?, content_pieces.workspace_id, content_pieces.id, ?, ?, ?, NULL
           FROM content_pieces
           WHERE content_pieces.workspace_id = ? AND content_pieces.id = ?
             AND ${EDIT_PIECE_ROW_GUARD}
           RETURNING id, workspace_id AS workspaceId, piece_id AS pieceId, author_id AS authorId, body, created_at AS createdAt`,
        )
        .bind(
          id, scope.userId, input.body.trim(), ts,
          scope.workspaceId, input.pieceId,
          scope.userId, scope.userId, scope.userId,
        )
        .all<RawCommentRow>();
      const row = res.results[0];
      if (!row) {
        const liveRole = await binding
          .prepare("SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ? LIMIT 1")
          .bind(scope.workspaceId, scope.userId)
          .first<{ role: WorkspaceRole }>();
        if (!canWriteContentPiece(liveRole?.role ?? null)) {
          throw new TenantAccessError("Sin permisos para comentar en piezas editoriales");
        }
        throw new ContentAccessError("NOT_FOUND");
      }
      return mapComment(row);
    });
  }

  async deletePieceComment(workspaceId: string, pieceId: string, commentId: string): Promise<boolean> {
    return getTenantExecutor(this.tenant).forWorkspace(workspaceId, async (_db, scope, binding) => {
      const ts = nowIso();
      const res = await binding
        .prepare(
          `UPDATE content_piece_comments
           SET deleted_at = ?, body = NULL
           WHERE workspace_id = ? AND piece_id = ? AND id = ? AND deleted_at IS NULL
             AND EXISTS (
               SELECT 1 FROM content_pieces p
               JOIN workspace_members m ON m.workspace_id = p.workspace_id AND m.user_id = ?
               WHERE p.workspace_id = content_piece_comments.workspace_id
                 AND p.id = content_piece_comments.piece_id
                 AND (
                   (p.visibility = 'private' AND p.created_by = ? AND content_piece_comments.author_id = ?)
                   OR (p.visibility = 'workspace' AND (m.role IN ('owner', 'admin') OR (m.role = 'editor' AND content_piece_comments.author_id = ?)))
                 )
             )
           RETURNING id`,
        )
        .bind(ts, scope.workspaceId, pieceId, commentId, scope.userId, scope.userId, scope.userId, scope.userId)
        .all<{ id: string }>();
      if (res.results.length > 0) return true;
      const existing = await binding
        .prepare(
          `SELECT 1 AS ok
           FROM content_piece_comments c
           JOIN content_pieces p ON p.workspace_id = c.workspace_id AND p.id = c.piece_id
           WHERE c.workspace_id = ? AND c.piece_id = ? AND c.id = ? AND c.deleted_at IS NULL
             AND (p.visibility = 'workspace' OR p.created_by = ?)
           LIMIT 1`,
        )
        .bind(scope.workspaceId, pieceId, commentId, scope.userId)
        .first<{ ok: number }>();
      if (existing) throw new TenantAccessError("No tienes permisos para eliminar este comentario");
      return false;
    });
  }

  async countPieceMedia(workspaceId: string, pieceId: string): Promise<number> {
    return getTenantExecutor(this.tenant).forWorkspace(workspaceId, async (_db, scope, binding) => {
      const row = await binding
        .prepare(
          `SELECT count(*) AS n
           FROM content_piece_media pm
           JOIN content_pieces p ON p.workspace_id = pm.workspace_id AND p.id = pm.piece_id
           JOIN brand_media_assets a ON a.workspace_id = pm.workspace_id AND a.id = pm.asset_id
           WHERE pm.workspace_id = ? AND pm.piece_id = ?
             AND (p.visibility = 'workspace' OR p.created_by = ?)
             AND (a.visibility = 'workspace' OR a.created_by = ?)`,
        )
        .bind(scope.workspaceId, pieceId, scope.userId, scope.userId)
        .first<{ n: number }>();
      return Number(row?.n ?? 0);
    });
  }

  async listPieceMedia(workspaceId: string, pieceId: string): Promise<ContentPieceMediaLink[]> {
    return getTenantExecutor(this.tenant).forWorkspace(workspaceId, async (_db, scope, binding) => {
      const res = await binding
        .prepare(
          `SELECT a.id, a.workspace_id AS workspaceId, a.brand_id AS brandId, a.created_by AS createdBy, a.visibility,
                  a.file_name AS fileName, a.mime_type AS mimeType, a.byte_size AS byteSize, a.width, a.height,
                  a.tags_json AS tagsJson, a.archived_at AS archivedAt, a.created_at AS createdAt, a.updated_at AS updatedAt,
                  (
                    SELECT count(*) FROM content_piece_media pm2
                    JOIN content_pieces p2 ON p2.workspace_id = pm2.workspace_id AND p2.id = pm2.piece_id
                    WHERE pm2.workspace_id = a.workspace_id AND pm2.asset_id = a.id
                      AND (p2.visibility = 'workspace' OR p2.created_by = ?)
                  ) AS usageCount,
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
        .all<RawPieceMediaRow>();
      return res.results.map(mapPieceMedia);
    });
  }

  async listHubPieces(workspaceId: string, todayDate: string, includeReview: boolean): Promise<HubContentSummary> {
    return getTenantExecutor(this.tenant).forWorkspace(workspaceId, async (_db, scope, binding) => {
      const stmts: D1PreparedStatement[] = [
        binding
          .prepare(
            `SELECT ${PIECE_COLS}
             FROM content_pieces
             WHERE workspace_id = ? AND archived_at IS NULL
               AND status NOT IN ('publicada', 'medida')
               AND planned_date <= ?
               AND (visibility = 'workspace' OR created_by = ?)
             ORDER BY planned_date ASC, (planned_time IS NULL) ASC, planned_time ASC, id ASC
             LIMIT ?`,
          )
          .bind(scope.workspaceId, todayDate, scope.userId, HUB_PIECES_LIMIT),
      ];
      if (includeReview) {
        stmts.push(
          binding
            .prepare(
              `SELECT ${PIECE_COLS}
               FROM content_pieces
               WHERE workspace_id = ? AND archived_at IS NULL
                 AND status = 'revision'
                 AND (visibility = 'workspace' OR created_by = ?)
               ORDER BY planned_date ASC, (planned_time IS NULL) ASC, planned_time ASC, id ASC
               LIMIT ?`,
            )
            .bind(scope.workspaceId, scope.userId, HUB_PIECES_LIMIT),
        );
      }
      const results = await binding.batch(stmts);
      const dueRows = ((results[0]?.results ?? []) as RawPieceRow[]).map(mapPiece);
      const reviewRows = includeReview ? ((results[1]?.results ?? []) as RawPieceRow[]).map(mapPiece) : [];
      return { dueTodayOrOverdue: dueRows, pendingReview: reviewRows };
    });
  }
}
