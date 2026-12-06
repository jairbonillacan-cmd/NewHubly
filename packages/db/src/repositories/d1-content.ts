import "server-only";
import type { D1PreparedStatement } from "@cloudflare/workers-types";
import type { ContentPieceFilter, ContentRepository } from "@hubly/application";
import {
  canManageBrands,
  canWriteContentPiece,
  DEFAULT_CONTENT_PIECES_LIMIT,
  MAX_CONTENT_PIECES_LIMIT,
  type Brand,
  type BrandColor,
  type ContentChannel,
  type ContentPiece,
  type ContentPieceEvent,
  type ContentPieceEventKind,
  type ContentPieceStatus,
  type ContentV1Status,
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
  campaign: string;
  channel: ContentChannel;
  plannedDate: string;
  plannedTime: string | null;
  assigneeId: string | null;
  status: ContentPieceStatus;
  publishedDate: string | null;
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

const BRAND_COLS = `id, workspace_id AS workspaceId, created_by AS createdBy, name, color, visibility, archived_at AS archivedAt, created_at AS createdAt, updated_at AS updatedAt`;

const PIECE_COLS = `id, workspace_id AS workspaceId, brand_id AS brandId, created_by AS createdBy, title, brief, campaign, channel, planned_date AS plannedDate, planned_time AS plannedTime, assignee_id AS assigneeId, status, published_date AS publishedDate, visibility, archived_at AS archivedAt, created_at AS createdAt, updated_at AS updatedAt`;

const EVENT_COLS = `e.id, e.workspace_id AS workspaceId, e.piece_id AS pieceId, e.kind, e.from_value AS "from", e.to_value AS "to", e.actor_id AS actorId, e.at`;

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
  campaign: r.campaign,
  channel: r.channel,
  plannedDate: r.plannedDate,
  plannedTime: r.plannedTime ?? null,
  assigneeId: r.assigneeId ?? null,
  status: r.status,
  publishedDate: r.publishedDate ?? null,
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
      const nextVisibility = input.visibility ?? existing.visibility;
      if (nextVisibility !== existing.visibility && existing.createdBy !== scope.userId) {
        throw new TenantAccessError("Solo el autor puede cambiar la visibilidad de esta marca");
      }
      const ts = nowIso();
      const nextName = input.name !== undefined ? input.name.trim() : existing.name;
      const nextColor = input.color ?? existing.color;
      const nextArchivedAt =
        input.archived === undefined ? existing.archivedAt : input.archived ? (existing.archivedAt ?? ts) : null;

      // El trigger `trg_brands_unlink_pieces_on_privatized` desvincula atómicamente piezas compartidas o privadas ajenas (#228).
      const res = await binding
        .prepare(
          `UPDATE brands
           SET name = ?, color = ?, visibility = ?, archived_at = ?, updated_at = ?
           WHERE workspace_id = ? AND id = ?
             AND ${ADMIN_ROLE_GUARD}
             AND (visibility = 'workspace' OR created_by = ?)
             AND (visibility = ? OR created_by = ?)
           RETURNING ${BRAND_COLS}`,
        )
        .bind(
          nextName, nextColor, nextVisibility, nextArchivedAt, ts,
          scope.workspaceId, input.brandId,
          scope.workspaceId, scope.userId,
          scope.userId, nextVisibility, scope.userId,
        )
        .all<RawBrandRow>();
      return res.results[0] ? mapBrand(res.results[0]) : null;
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
      if (filter?.campaign?.trim()) { clauses.push("lower(trim(campaign)) = ?"); binds.push(filter.campaign.trim().toLowerCase()); }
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
           ORDER BY e.at ASC, e.id ASC`,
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
               id, workspace_id, brand_id, created_by, visibility, title, brief, campaign, channel,
               planned_date, planned_time, assignee_id, status, published_date, archived_at, created_at, updated_at
             )
             SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?
             WHERE ${WRITER_ROLE_GUARD}
               AND ${BRAND_LINK_GUARD}
               AND ${ASSIGNEE_MEMBER_GUARD}
             RETURNING ${PIECE_COLS}`,
          )
          .bind(
            id, scope.workspaceId, input.brandId, scope.userId, input.visibility,
            input.title.trim(), input.brief, input.campaign.trim(), input.channel,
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
             WHERE p.workspace_id = ? AND p.id = ?`,
          )
          .bind(eventId, scope.userId, ts, scope.workspaceId, id),
      ]);
      const row = (pieceRes?.results?.[0] ?? null) as RawPieceRow | null;
      if (!row) {
        if (input.brandId !== null) {
          const brand = await binding
            .prepare("SELECT visibility, created_by AS createdBy FROM brands WHERE workspace_id = ? AND id = ? LIMIT 1")
            .bind(scope.workspaceId, input.brandId)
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
    campaign?: string;
    channel?: ContentChannel;
    assigneeId?: string | null;
    visibility?: ItemVisibility;
    archived?: boolean;
  }): Promise<ContentPiece | null> {
    return getTenantExecutor(this.tenant).forWorkspace(input.workspaceId, async (_db, scope, binding) => {
      if (!canWriteContentPiece(scope.role)) throw new TenantAccessError("Sin permisos para editar piezas editoriales");
      const existing = await binding
        .prepare(
          `SELECT ${PIECE_COLS} FROM content_pieces
           WHERE workspace_id = ? AND id = ? AND (visibility = 'workspace' OR created_by = ?)
           LIMIT 1`,
        )
        .bind(scope.workspaceId, input.pieceId, scope.userId)
        .first<RawPieceRow>();
      if (!existing) return null;

      const nextVisibility = input.visibility ?? existing.visibility;
      if (nextVisibility !== existing.visibility && existing.createdBy !== scope.userId) {
        throw new TenantAccessError("Solo el autor puede cambiar la visibilidad de esta pieza");
      }
      const nextBrandId = input.brandId !== undefined ? input.brandId : existing.brandId;
      const nextTitle = input.title !== undefined ? input.title.trim() : existing.title;
      const nextBrief = input.brief !== undefined ? input.brief : existing.brief;
      const nextCampaign = input.campaign !== undefined ? input.campaign.trim() : existing.campaign;
      const nextChannel = input.channel ?? existing.channel;
      const nextAssigneeId = input.assigneeId !== undefined ? input.assigneeId : existing.assigneeId;
      const ts = nextTimestamp(existing.updatedAt);
      const nextArchivedAt =
        input.archived === undefined ? existing.archivedAt : input.archived ? (existing.archivedAt ?? ts) : null;

      const stmts: D1PreparedStatement[] = [
        binding
          .prepare(
            `UPDATE content_pieces
             SET brand_id = ?, title = ?, brief = ?, campaign = ?, channel = ?, assignee_id = ?, visibility = ?, archived_at = ?, updated_at = ?
             WHERE workspace_id = ? AND id = ?
               AND ${EDIT_PIECE_ROW_GUARD}
               AND (visibility = ? OR created_by = ?)
               AND ${BRAND_LINK_GUARD}
               AND ${ASSIGNEE_MEMBER_GUARD}
             RETURNING ${PIECE_COLS}`,
          )
          .bind(
            nextBrandId, nextTitle, nextBrief, nextCampaign, nextChannel, nextAssigneeId, nextVisibility, nextArchivedAt, ts,
            scope.workspaceId, input.pieceId,
            scope.userId, scope.userId, scope.userId,
            nextVisibility, scope.userId,
            nextBrandId, scope.workspaceId, nextBrandId, nextVisibility, scope.userId,
            nextAssigneeId, scope.workspaceId, nextAssigneeId,
          ),
      ];
      if (nextAssigneeId !== existing.assigneeId) {
        stmts.push(
          binding
            .prepare(
              `INSERT INTO content_piece_events (id, workspace_id, piece_id, kind, from_value, to_value, actor_id, at)
               SELECT ?, p.workspace_id, p.id, 'assigned', ?, p.assignee_id, ?, ?
               FROM content_pieces p
               WHERE p.workspace_id = ? AND p.id = ? AND p.assignee_id IS ? AND p.updated_at = ?`,
            )
            .bind(crypto.randomUUID(), existing.assigneeId, scope.userId, ts, scope.workspaceId, input.pieceId, nextAssigneeId, ts),
        );
      }

      const [updateRes] = await binding.batch(stmts);
      const row = (updateRes?.results?.[0] ?? null) as RawPieceRow | null;
      if (!row) {
        if (nextBrandId !== null) {
          const brand = await binding
            .prepare("SELECT visibility, created_by AS createdBy FROM brands WHERE workspace_id = ? AND id = ? LIMIT 1")
            .bind(scope.workspaceId, nextBrandId)
            .first<{ visibility: ItemVisibility; createdBy: string }>();
          if (!brand) throw new Error("FOREIGN KEY constraint failed");
          if (brand.visibility !== "workspace" && (nextVisibility === "workspace" || brand.createdBy !== scope.userId)) {
            throw new Error("workspace_piece_requires_workspace_brand");
          }
        }
        if (nextAssigneeId !== null) {
          const member = await binding
            .prepare("SELECT 1 AS ok FROM workspace_members WHERE workspace_id = ? AND user_id = ? LIMIT 1")
            .bind(scope.workspaceId, nextAssigneeId)
            .first<{ ok: number }>();
          if (!member) throw new Error("FOREIGN KEY constraint failed");
        }
        const liveRole = await binding
          .prepare("SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ? LIMIT 1")
          .bind(scope.workspaceId, scope.userId)
          .first<{ role: WorkspaceRole }>();
        if (!canWriteContentPiece(liveRole?.role ?? null)) {
          throw new TenantAccessError("Sin permisos para editar piezas editoriales");
        }
        return null;
      }
      return mapPiece(row);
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
          `SELECT ${PIECE_COLS} FROM content_pieces
           WHERE workspace_id = ? AND id = ? AND (visibility = 'workspace' OR created_by = ?)
           LIMIT 1`,
        )
        .bind(scope.workspaceId, input.pieceId, scope.userId)
        .first<RawPieceRow>();
      if (!existing) return null;

      const ts = nextTimestamp(existing.updatedAt);
      const [updateRes] = await binding.batch([
        binding
          .prepare(
            `UPDATE content_pieces
             SET status = ?, published_date = ?, updated_at = ?
             WHERE workspace_id = ? AND id = ? AND status = ?
               AND ${EDIT_PIECE_ROW_GUARD}
               AND ${V1_TRANSITION_GUARD}
             RETURNING ${PIECE_COLS}`,
          )
          .bind(
            input.status, input.publishedDate, ts,
            scope.workspaceId, input.pieceId, existing.status,
            scope.userId, scope.userId, scope.userId,
            input.status, input.status, input.status, input.status,
          ),
        binding
          .prepare(
            `INSERT INTO content_piece_events (id, workspace_id, piece_id, kind, from_value, to_value, actor_id, at)
             SELECT ?, p.workspace_id, p.id, 'status', ?, p.status, ?, ?
             FROM content_pieces p
             WHERE p.workspace_id = ? AND p.id = ? AND p.status = ? AND p.updated_at = ?`,
          )
          .bind(crypto.randomUUID(), existing.status, scope.userId, ts, scope.workspaceId, input.pieceId, input.status, ts),
      ]);
      const row = (updateRes?.results?.[0] ?? null) as RawPieceRow | null;
      if (!row) {
        const check = await binding
          .prepare(
            `SELECT
               (SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ? LIMIT 1) AS role,
               (SELECT 1 FROM content_pieces WHERE workspace_id = ? AND id = ? AND (visibility = 'workspace' OR created_by = ?) LIMIT 1) AS readable`,
          )
          .bind(scope.workspaceId, scope.userId, scope.workspaceId, input.pieceId, scope.userId)
          .first<{ role: WorkspaceRole | null; readable: number | null }>();
        if (!canWriteContentPiece(check?.role ?? null)) {
          throw new TenantAccessError("Sin permisos para cambiar el estado de la pieza");
        }
        if (check?.readable) throw new Error("invalid_content_status_transition");
        return null;
      }
      return mapPiece(row);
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
      const existing = await binding
        .prepare(
          `SELECT ${PIECE_COLS} FROM content_pieces
           WHERE workspace_id = ? AND id = ? AND (visibility = 'workspace' OR created_by = ?)
           LIMIT 1`,
        )
        .bind(scope.workspaceId, input.pieceId, scope.userId)
        .first<RawPieceRow>();
      if (!existing) return null;

      const nextTime = input.plannedTime !== undefined ? input.plannedTime : existing.plannedTime;
      const changed = existing.plannedDate !== input.plannedDate || existing.plannedTime !== nextTime;
      const ts = nextTimestamp(existing.updatedAt);
      const stmts: D1PreparedStatement[] = [
        binding
          .prepare(
            `UPDATE content_pieces
             SET planned_date = ?, planned_time = ?, updated_at = ?
             WHERE workspace_id = ? AND id = ?
               AND ${EDIT_PIECE_ROW_GUARD}
             RETURNING ${PIECE_COLS}`,
          )
          .bind(input.plannedDate, nextTime, ts, scope.workspaceId, input.pieceId, scope.userId, scope.userId, scope.userId),
      ];
      if (changed) {
        stmts.push(
          binding
            .prepare(
              `INSERT INTO content_piece_events (id, workspace_id, piece_id, kind, from_value, to_value, actor_id, at)
               SELECT ?, p.workspace_id, p.id, 'rescheduled', ?, ?, ?, ?
               FROM content_pieces p
               WHERE p.workspace_id = ? AND p.id = ? AND p.planned_date = ? AND p.planned_time IS ? AND p.updated_at = ?`,
            )
            .bind(
              crypto.randomUUID(),
              formatScheduleValue(existing.plannedDate, existing.plannedTime),
              formatScheduleValue(input.plannedDate, nextTime),
              scope.userId,
              ts,
              scope.workspaceId,
              input.pieceId,
              input.plannedDate,
              nextTime,
              ts,
            ),
        );
      }
      const [updateRes] = await binding.batch(stmts);
      const row = (updateRes?.results?.[0] ?? null) as RawPieceRow | null;
      return row ? mapPiece(row) : null;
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
}
