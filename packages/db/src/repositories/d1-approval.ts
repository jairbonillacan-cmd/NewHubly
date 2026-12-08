import "server-only";
import type { D1PreparedStatement } from "@cloudflare/workers-types";
import {
  ApprovalAccessError,
  ApprovalRequestError,
  type ApprovalLinkRepository,
  type ApprovalPublicRepository,
  type IssueApprovalLinkRepoInput,
  type ListApprovalLinksOptions,
  type RecordPublicApprovalDecisionInput,
  type RecordPublicApprovalDecisionResult,
} from "@hubly/application";
import {
  APPROVAL_COMMENT_MAX,
  APPROVAL_DECISIONS,
  APPROVAL_LINK_LABEL_MAX,
  APPROVAL_LINK_MAX_PIECES,
  APPROVAL_LINK_TTL_MAX_DAYS,
  APPROVAL_REVIEWER_NAME_MAX,
  canIssueApprovalLink,
  isPieceEligibleForApproval,
  statusAfterClientDecision,
  type ApprovalDecision,
  type ApprovalDecisionRecord,
  type ApprovalHubChangesItem,
  type ApprovalHubExpiredItem,
  type ApprovalHubSummary,
  type ApprovalLinkPieceRecord,
  type ApprovalLinkPieceState,
  type ApprovalLinkSummary,
  type BrandColor,
  type BrandMediaMimeType,
  type ContentChannel,
  type ContentPiece,
  type ContentPieceStatus,
  type ItemVisibility,
  type PublicApprovalMediaItem,
  type PublicApprovalMediaObject,
  type PublicApprovalPiece,
  type PublicApprovalPortalView,
  type WorkspaceRole,
} from "@hubly/domain";
import {
  getPublicApprovalExecutor,
  getTenantExecutor,
  TenantAccessError,
  type PublicApprovalDb,
  type TenantDb,
} from "../tenant-db";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN_HASH_RE = /^[0-9a-f]{64}$/;
const STRICT_UTC_ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const CONTROL_CHARS_RE = /\p{Cc}/u;
const COMMENT_CONTROL_CHARS_RE = /[^\P{Cc}\n\r\t]/u;
const DEFAULT_LINKS_LIMIT = 50;
const MAX_LINKS_LIMIT = 100;
const DEFAULT_HUB_APPROVAL_LIMIT = 6;
const MAX_HUB_APPROVAL_LIMIT = 20;
const QUERY_CHUNK_SIZE = 50;
const APPROVAL_MAX_TTL_MS = APPROVAL_LINK_TTL_MAX_DAYS * 24 * 60 * 60 * 1000;
// Contenido congelado o aprobado intacto por este mismo enlace (evita filtrar borradores WIP o ediciones post-aprobación).
const PUBLIC_CONTENT_INTACT_SQL = `(
  (lp.state = 'pendiente' AND p.status = 'aprobacion_cliente')
  OR (
    lp.state = 'aprobada'
    AND p.client_approved = 1
    AND p.status IN ('aprobada', 'publicada')
    AND NOT EXISTS (
      SELECT 1 FROM approval_link_pieces lp2
      WHERE lp2.workspace_id = lp.workspace_id AND lp2.piece_id = lp.piece_id AND lp2.rowid > lp.rowid
    )
  )
)`;

const PIECE_COLS = `id, workspace_id AS workspaceId, brand_id AS brandId, created_by AS createdBy, title, brief, body, campaign, channel, planned_date AS plannedDate, planned_time AS plannedTime, assignee_id AS assigneeId, status, client_approved AS clientApproved, published_date AS publishedDate, version, visibility, archived_at AS archivedAt, created_at AS createdAt, updated_at AS updatedAt`;

const isStrictUtcIso = (value: string): boolean => {
  if (typeof value !== "string" || !STRICT_UTC_ISO_RE.test(value)) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
};

const clampLimit = (limit: number | undefined, fallback: number, max: number): number => {
  if (typeof limit !== "number" || !Number.isFinite(limit)) return fallback;
  return Math.min(max, Math.max(1, Math.trunc(limit)));
};

const nextTimestamp = (previousIso?: string | null, preferredIso?: string): string => {
  const base = preferredIso && isStrictUtcIso(preferredIso) ? Date.parse(preferredIso) : Date.now();
  const prev = previousIso ? Date.parse(previousIso) : Number.NaN;
  return new Date(Number.isFinite(prev) && base <= prev ? prev + 1 : base).toISOString();
};

const sqlErrorMessage = (error: unknown): string => {
  const err = error as { message?: unknown; cause?: { message?: unknown } } | null;
  return `${typeof err?.message === "string" ? err.message : ""} ${typeof err?.cause?.message === "string" ? err.cause.message : ""}`;
};

function translateApprovalSqlError(error: unknown): never {
  if (error instanceof TenantAccessError || error instanceof ApprovalAccessError || error instanceof ApprovalRequestError) {
    throw error;
  }
  const msg = sqlErrorMessage(error);
  if (msg.includes("approval_link_issuer_forbidden") || msg.includes("approval_link_revoker_forbidden")) {
    throw new TenantAccessError("Solo propietarios y administradores pueden gestionar enlaces de aprobación");
  }
  if (msg.includes("approval_links_live_limit")) {
    throw new ApprovalRequestError("CONFLICT", "Se alcanzó el límite de 50 enlaces de aprobación activos en este espacio.");
  }
  if (msg.includes("approval_piece_already_pending")) {
    throw new ApprovalRequestError("CONFLICT", "Una o más piezas ya están pendientes en otro enlace de aprobación.");
  }
  if (msg.includes("approval_link_pieces_limit")) {
    throw new ApprovalRequestError("VALIDATION", `Un enlace admite como máximo ${APPROVAL_LINK_MAX_PIECES} piezas.`);
  }
  if (msg.includes("approval_link_brand_invalid")) {
    throw new ApprovalRequestError("VALIDATION", "La marca asociada no es válida para un enlace público.");
  }
  if (msg.includes("approval_piece_not_eligible") || msg.includes("client_approval_requires_link")) {
    throw new ApprovalRequestError("CONFLICT", "Una o más piezas ya no cumplen los requisitos para enviarse a aprobación.");
  }
  if (msg.includes("approval_link_immutable") || msg.includes("UNIQUE constraint failed")) {
    throw new ApprovalRequestError("CONFLICT", "Conflicto con un enlace de aprobación existente.");
  }
  if (msg.includes("approval_link_invalid") || msg.includes("CHECK constraint failed")) {
    throw new ApprovalRequestError("VALIDATION", "Los datos del enlace de aprobación no son válidos.");
  }
  throw error;
}

type RawLinkRow = {
  id: string;
  workspaceId: string;
  brandId: string | null;
  label: string | null;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  revokedBy: string | null;
};

type RawLinkPieceRow = {
  linkId: string;
  pieceId: string;
  state: ApprovalLinkPieceState;
  decidedAt: string | null;
};

type RawDecisionRow = {
  id: string;
  workspaceId: string;
  linkId: string;
  pieceId: string;
  decision: ApprovalDecision;
  reviewerName: string;
  comment: string | null;
  createdAt: string;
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

type RawEligibilityRow = {
  id: string;
  brandId: string | null;
  status: ContentPieceStatus;
  visibility: ItemVisibility;
  createdBy: string;
  archivedAt: string | null;
  body: string;
  updatedAt: string;
  mediaCount: number;
};

const mapLink = (r: RawLinkRow, pieces: ApprovalLinkPieceRecord[]): ApprovalLinkSummary => ({
  id: r.id,
  workspaceId: r.workspaceId,
  brandId: r.brandId ?? null,
  label: r.label ?? null,
  createdBy: r.createdBy,
  createdAt: r.createdAt,
  expiresAt: r.expiresAt,
  revokedAt: r.revokedAt ?? null,
  revokedBy: r.revokedBy ?? null,
  pieces,
});

const mapDecision = (r: RawDecisionRow): ApprovalDecisionRecord => ({
  id: r.id,
  workspaceId: r.workspaceId,
  linkId: r.linkId,
  pieceId: r.pieceId,
  decision: r.decision,
  reviewerName: r.reviewerName,
  comment: r.comment ?? null,
  createdAt: r.createdAt,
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

export class D1ApprovalLinkRepository implements ApprovalLinkRepository {
  constructor(private readonly tenant: TenantDb) {}

  async issueLink(input: IssueApprovalLinkRepoInput): Promise<ApprovalLinkSummary> {
    return getTenantExecutor(this.tenant).forWorkspace(input.workspaceId, async (_db, scope, binding) => {
      if (!canIssueApprovalLink(scope.role)) {
        throw new TenantAccessError("Solo propietarios y administradores pueden emitir enlaces de aprobación");
      }
      if (!UUID_RE.test(input.linkId)) {
        throw new ApprovalRequestError("VALIDATION", "ID de enlace de aprobación inválido.");
      }
      const linkId = input.linkId.toLowerCase();
      if (!TOKEN_HASH_RE.test(input.tokenHash)) {
        throw new ApprovalRequestError("VALIDATION", "El hash del token debe ser SHA-256 hexadecimal de 64 caracteres.");
      }
      if (!isStrictUtcIso(input.createdAt) || !isStrictUtcIso(input.expiresAt)) {
        throw new ApprovalRequestError("VALIDATION", "Las fechas del enlace deben estar en formato ISO 8601 UTC.");
      }
      const createdMs = Date.parse(input.createdAt);
      const expiresMs = Date.parse(input.expiresAt);
      const nowMs = Date.now();
      if (
        expiresMs <= createdMs
        || expiresMs - createdMs > APPROVAL_MAX_TTL_MS + 8_640
        || createdMs > nowMs + 60_000
        || expiresMs <= nowMs
        || expiresMs > nowMs + APPROVAL_MAX_TTL_MS + 8_640
      ) {
        throw new ApprovalRequestError(
          "VALIDATION",
          `La vigencia del enlace debe estar activa y no superar los ${APPROVAL_LINK_TTL_MAX_DAYS} días.`,
        );
      }
      const cleanLabel = input.label === null ? null : input.label.trim();
      const normalizedLabel = cleanLabel && cleanLabel.length > 0 ? cleanLabel : null;
      if (normalizedLabel !== null && (normalizedLabel.length > APPROVAL_LINK_LABEL_MAX || CONTROL_CHARS_RE.test(normalizedLabel))) {
        throw new ApprovalRequestError("VALIDATION", "La etiqueta del enlace no es válida.");
      }
      if (!Array.isArray(input.pieceIds) || input.pieceIds.length < 1 || input.pieceIds.length > APPROVAL_LINK_MAX_PIECES) {
        throw new ApprovalRequestError("VALIDATION", `Elige entre 1 y ${APPROVAL_LINK_MAX_PIECES} piezas para el enlace.`);
      }
      const seen = new Set<string>();
      const pieceIds: string[] = [];
      for (const rawId of input.pieceIds) {
        if (typeof rawId !== "string" || !UUID_RE.test(rawId)) {
          throw new ApprovalRequestError("VALIDATION", "Uno de los IDs de pieza no es válido.");
        }
        const lower = rawId.toLowerCase();
        if (seen.has(lower)) {
          throw new ApprovalRequestError("VALIDATION", "Hay piezas repetidas en el enlace.");
        }
        seen.add(lower);
        pieceIds.push(lower);
      }

      const placeholders = pieceIds.map(() => "?").join(", ");
      const found = await binding
        .prepare(
          `SELECT id, brand_id AS brandId, status, visibility, created_by AS createdBy,
                  archived_at AS archivedAt, body, updated_at AS updatedAt,
                  (SELECT count(*) FROM content_piece_media m
                   WHERE m.workspace_id = content_pieces.workspace_id AND m.piece_id = content_pieces.id) AS mediaCount
           FROM content_pieces
           WHERE workspace_id = ? AND id IN (${placeholders}) AND (visibility = 'workspace' OR created_by = ?)`,
        )
        .bind(scope.workspaceId, ...pieceIds, scope.userId)
        .all<RawEligibilityRow>();

      if (found.results.length !== pieceIds.length) {
        throw new ApprovalAccessError("NOT_FOUND", "Una o más piezas no están disponibles en este espacio.");
      }

      let maxUpdatedAt: string | null = null;
      const brandKeys = new Set<string>();
      for (const piece of found.results) {
        const check = isPieceEligibleForApproval(
          {
            status: piece.status,
            visibility: piece.visibility,
            createdBy: piece.createdBy,
            archivedAt: piece.archivedAt ?? null,
            body: piece.body ?? "",
            mediaCount: Number(piece.mediaCount ?? 0),
          },
          { workspaceKind: scope.workspaceKind, issuerId: scope.userId },
        );
        if (!check.eligible) {
          if (check.reason === "not_in_review") {
            throw new ApprovalRequestError("CONFLICT", "Solo las piezas en revisión interna pueden enviarse a aprobación del cliente.");
          }
          if (check.reason === "archived") {
            throw new ApprovalRequestError("VALIDATION", "No se pueden enviar piezas archivadas a aprobación.");
          }
          if (check.reason === "missing_content") {
            throw new ApprovalRequestError("VALIDATION", "Cada pieza necesita copy o al menos un medio antes de enviarse al cliente.");
          }
          throw new ApprovalRequestError("VALIDATION", "En una agencia no se pueden enviar piezas privadas a aprobación del cliente.");
        }
        brandKeys.add(piece.brandId ?? "");
        if (!maxUpdatedAt || piece.updatedAt > maxUpdatedAt) maxUpdatedAt = piece.updatedAt;
      }

      if (brandKeys.size > 1) {
        throw new ApprovalRequestError("VALIDATION", "Todas las piezas de un enlace deben pertenecer a la misma marca.");
      }

      const brandId = found.results[0]!.brandId ?? null;
      const pieceTs = nextTimestamp(maxUpdatedAt, input.createdAt);

      const stmts: D1PreparedStatement[] = [
        binding
          .prepare(
            `INSERT INTO approval_links (id, workspace_id, brand_id, token_hash, label, created_by, created_at, expires_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(linkId, scope.workspaceId, brandId, input.tokenHash, normalizedLabel, scope.userId, input.createdAt, input.expiresAt),
        ...pieceIds.map((pieceId) =>
          binding
            .prepare("INSERT INTO approval_link_pieces (workspace_id, link_id, piece_id) VALUES (?, ?, ?)")
            .bind(scope.workspaceId, linkId, pieceId),
        ),
        ...pieceIds.map((pieceId) =>
          binding
            .prepare(
              `UPDATE content_pieces
               SET status = 'aprobacion_cliente', version = version + 1, updated_at = ?
               WHERE workspace_id = ? AND id = ? AND status = 'revision'
                 AND EXISTS (
                   SELECT 1 FROM approval_link_pieces lp
                   WHERE lp.workspace_id = content_pieces.workspace_id
                     AND lp.link_id = ? AND lp.piece_id = content_pieces.id AND lp.state = 'pendiente'
                 )`,
            )
            .bind(pieceTs, scope.workspaceId, pieceId, linkId),
        ),
        ...pieceIds.map((pieceId) =>
          binding
            .prepare(
              `INSERT INTO content_piece_events (id, workspace_id, piece_id, kind, from_value, to_value, actor_id, at)
               VALUES (?, ?, ?, 'status', 'revision', 'aprobacion_cliente', ?, ?)`,
            )
            .bind(crypto.randomUUID(), scope.workspaceId, pieceId, scope.userId, pieceTs),
        ),
      ];

      try {
        await binding.batch(stmts);
      } catch (error) {
        translateApprovalSqlError(error);
      }

      return {
        id: linkId,
        workspaceId: scope.workspaceId,
        brandId,
        label: normalizedLabel,
        createdBy: scope.userId,
        createdAt: input.createdAt,
        expiresAt: input.expiresAt,
        revokedAt: null,
        revokedBy: null,
        pieces: pieceIds.map((pieceId) => ({
          linkId,
          pieceId,
          state: "pendiente",
          decidedAt: null,
        })),
      };
    });
  }

  async countLinksCreatedSince(workspaceId: string, sinceIso: string): Promise<number> {
    return getTenantExecutor(this.tenant).forWorkspace(workspaceId, async (_db, scope, binding) => {
      if (!isStrictUtcIso(sinceIso)) {
        throw new ApprovalRequestError("VALIDATION", "Ventana temporal inválida para consultar cuota de envíos.");
      }
      const row = await binding
        .prepare("SELECT COUNT(*) AS total FROM approval_links WHERE workspace_id = ? AND created_at >= ?")
        .bind(scope.workspaceId, sinceIso)
        .first<{ total: number }>();
      return Number(row?.total ?? 0);
    });
  }

  async countLinksCreatedByCurrentUserSince(sinceIso: string): Promise<number> {
    return getTenantExecutor(this.tenant).forUser(async (_db, session, binding) => {
      if (!isStrictUtcIso(sinceIso)) {
        throw new ApprovalRequestError("VALIDATION", "Ventana temporal inválida para consultar cuota de envíos.");
      }
      const row = await binding
        .prepare("SELECT COUNT(*) AS total FROM approval_links WHERE created_by = ? AND created_at >= ?")
        .bind(session.userId, sinceIso)
        .first<{ total: number }>();
      return Number(row?.total ?? 0);
    });
  }

  async listLinks(workspaceId: string, options?: ListApprovalLinksOptions): Promise<ApprovalLinkSummary[]> {
    return getTenantExecutor(this.tenant).forWorkspace(workspaceId, async (_db, scope, binding) => {
      const limit = clampLimit(options?.limit, DEFAULT_LINKS_LIMIT, MAX_LINKS_LIMIT);
      if (options?.pieceId !== undefined && !UUID_RE.test(options.pieceId)) {
        return [];
      }
      const normalizedPieceId = options?.pieceId?.toLowerCase();

      const whereClauses: string[] = ["l.workspace_id = ?"];
      const binds: unknown[] = [scope.workspaceId];
      if (options?.onlyLive) {
        whereClauses.push("l.revoked_at IS NULL AND julianday(l.expires_at) > julianday('now')");
      }
      if (normalizedPieceId) {
        whereClauses.push(
          `EXISTS (
            SELECT 1 FROM approval_link_pieces lp
            JOIN content_pieces p ON p.workspace_id = lp.workspace_id AND p.id = lp.piece_id
            WHERE lp.workspace_id = l.workspace_id AND lp.link_id = l.id AND lp.piece_id = ?
              AND (p.visibility = 'workspace' OR p.created_by = ?)
          )`,
        );
        binds.push(normalizedPieceId, scope.userId);
      }

      const linksRes = await binding
        .prepare(
          `SELECT l.id, l.workspace_id AS workspaceId, l.brand_id AS brandId, l.label,
                  l.created_by AS createdBy, l.created_at AS createdAt, l.expires_at AS expiresAt,
                  l.revoked_at AS revokedAt, l.revoked_by AS revokedBy
           FROM approval_links l
           WHERE ${whereClauses.join(" AND ")}
           ORDER BY l.created_at DESC, l.id DESC
           LIMIT ?`,
        )
        .bind(...binds, limit)
        .all<RawLinkRow>();

      if (linksRes.results.length === 0) return [];

      const piecesByLink = new Map<string, ApprovalLinkPieceRecord[]>();
      const linkIds = linksRes.results.map((l) => l.id);
      const chunkStmts: D1PreparedStatement[] = [];
      for (let i = 0; i < linkIds.length; i += QUERY_CHUNK_SIZE) {
        const chunk = linkIds.slice(i, i + QUERY_CHUNK_SIZE);
        const placeholders = chunk.map(() => "?").join(", ");
        chunkStmts.push(
          binding
            .prepare(
              `SELECT lp.link_id AS linkId, lp.piece_id AS pieceId, lp.state, lp.decided_at AS decidedAt
               FROM approval_link_pieces lp
               JOIN content_pieces p ON p.workspace_id = lp.workspace_id AND p.id = lp.piece_id
               WHERE lp.workspace_id = ? AND lp.link_id IN (${placeholders})
                 AND (p.visibility = 'workspace' OR p.created_by = ?)
               ORDER BY lp.link_id ASC, lp.rowid ASC`,
            )
            .bind(scope.workspaceId, ...chunk, scope.userId),
        );
      }
      const chunkResults = await binding.batch(chunkStmts);
      for (const piecesRes of chunkResults) {
        for (const row of (piecesRes?.results ?? []) as RawLinkPieceRow[]) {
          const list = piecesByLink.get(row.linkId) ?? [];
          list.push({
            linkId: row.linkId,
            pieceId: row.pieceId,
            state: row.state,
            decidedAt: row.decidedAt ?? null,
          });
          piecesByLink.set(row.linkId, list);
        }
      }

      return linksRes.results.map((link) => mapLink(link, piecesByLink.get(link.id) ?? []));
    });
  }

  async listLinksForPieces(workspaceId: string, pieceIds: readonly string[]): Promise<ApprovalLinkSummary[]> {
    return getTenantExecutor(this.tenant).forWorkspace(workspaceId, async (_db, scope, binding) => {
      const uniqueIds = Array.from(
        new Set(pieceIds.filter((id) => typeof id === "string" && UUID_RE.test(id)).map((id) => id.toLowerCase())),
      );
      if (uniqueIds.length === 0) return [];

      const linkStmts: D1PreparedStatement[] = [];
      const pieceStmts: D1PreparedStatement[] = [];
      for (let i = 0; i < uniqueIds.length; i += QUERY_CHUNK_SIZE) {
        const chunk = uniqueIds.slice(i, i + QUERY_CHUNK_SIZE);
        const placeholders = chunk.map(() => "?").join(", ");
        linkStmts.push(
          binding
            .prepare(
              `SELECT DISTINCT l.id, l.workspace_id AS workspaceId, l.brand_id AS brandId, l.label,
                               l.created_by AS createdBy, l.created_at AS createdAt, l.expires_at AS expiresAt,
                               l.revoked_at AS revokedAt, l.revoked_by AS revokedBy
               FROM approval_links l
               JOIN approval_link_pieces lp ON lp.workspace_id = l.workspace_id AND lp.link_id = l.id
               JOIN content_pieces p ON p.workspace_id = lp.workspace_id AND p.id = lp.piece_id
               WHERE l.workspace_id = ? AND lp.piece_id IN (${placeholders})
                 AND (p.visibility = 'workspace' OR p.created_by = ?)`,
            )
            .bind(scope.workspaceId, ...chunk, scope.userId),
        );
        pieceStmts.push(
          binding
            .prepare(
              `SELECT lp.link_id AS linkId, lp.piece_id AS pieceId, lp.state, lp.decided_at AS decidedAt
               FROM approval_link_pieces lp
               JOIN content_pieces p ON p.workspace_id = lp.workspace_id AND p.id = lp.piece_id
               WHERE lp.workspace_id = ? AND lp.piece_id IN (${placeholders})
                 AND (p.visibility = 'workspace' OR p.created_by = ?)
               ORDER BY lp.link_id ASC, lp.rowid ASC`,
            )
            .bind(scope.workspaceId, ...chunk, scope.userId),
        );
      }

      const batchResults = await binding.batch([...linkStmts, ...pieceStmts]);
      const linksById = new Map<string, RawLinkRow>();
      for (let i = 0; i < linkStmts.length; i += 1) {
        for (const row of (batchResults[i]?.results ?? []) as RawLinkRow[]) {
          if (!linksById.has(row.id)) linksById.set(row.id, row);
        }
      }
      if (linksById.size === 0) return [];

      const piecesByLink = new Map<string, ApprovalLinkPieceRecord[]>();
      for (let i = linkStmts.length; i < batchResults.length; i += 1) {
        for (const row of (batchResults[i]?.results ?? []) as RawLinkPieceRow[]) {
          const list = piecesByLink.get(row.linkId) ?? [];
          list.push({
            linkId: row.linkId,
            pieceId: row.pieceId,
            state: row.state,
            decidedAt: row.decidedAt ?? null,
          });
          piecesByLink.set(row.linkId, list);
        }
      }

      return Array.from(linksById.values())
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
        .map((link) => mapLink(link, piecesByLink.get(link.id) ?? []));
    });
  }

  async listPieceDecisions(workspaceId: string, pieceId: string): Promise<ApprovalDecisionRecord[]> {
    return getTenantExecutor(this.tenant).forWorkspace(workspaceId, async (_db, scope, binding) => {
      if (!UUID_RE.test(pieceId)) return [];
      const normalizedPieceId = pieceId.toLowerCase();
      const res = await binding
        .prepare(
          `SELECT d.id, d.workspace_id AS workspaceId, d.link_id AS linkId, d.piece_id AS pieceId,
                  d.decision, d.reviewer_name AS reviewerName, d.comment, d.created_at AS createdAt
           FROM approval_decisions d
           JOIN content_pieces p ON p.workspace_id = d.workspace_id AND p.id = d.piece_id
           WHERE d.workspace_id = ? AND d.piece_id = ?
             AND (p.visibility = 'workspace' OR p.created_by = ?)
           ORDER BY d.created_at ASC, d.id ASC`,
        )
        .bind(scope.workspaceId, normalizedPieceId, scope.userId)
        .all<RawDecisionRow>();
      return res.results.map(mapDecision);
    });
  }

  async listDecisionsForPieces(workspaceId: string, pieceIds: readonly string[]): Promise<Record<string, ApprovalDecisionRecord[]>> {
    return getTenantExecutor(this.tenant).forWorkspace(workspaceId, async (_db, scope, binding) => {
      const uniqueIds = Array.from(
        new Set(pieceIds.filter((id) => typeof id === "string" && UUID_RE.test(id)).map((id) => id.toLowerCase())),
      );
      const grouped: Record<string, ApprovalDecisionRecord[]> = {};
      if (uniqueIds.length === 0) return grouped;

      const chunkStmts: D1PreparedStatement[] = [];
      for (let i = 0; i < uniqueIds.length; i += QUERY_CHUNK_SIZE) {
        const chunk = uniqueIds.slice(i, i + QUERY_CHUNK_SIZE);
        const placeholders = chunk.map(() => "?").join(", ");
        chunkStmts.push(
          binding
            .prepare(
              `SELECT d.id, d.workspace_id AS workspaceId, d.link_id AS linkId, d.piece_id AS pieceId,
                      d.decision, d.reviewer_name AS reviewerName, d.comment, d.created_at AS createdAt
               FROM approval_decisions d
               JOIN content_pieces p ON p.workspace_id = d.workspace_id AND p.id = d.piece_id
               WHERE d.workspace_id = ? AND d.piece_id IN (${placeholders})
                 AND (p.visibility = 'workspace' OR p.created_by = ?)
               ORDER BY d.piece_id ASC, d.created_at ASC, d.id ASC`,
            )
            .bind(scope.workspaceId, ...chunk, scope.userId),
        );
      }
      const chunkResults = await binding.batch(chunkStmts);
      for (const res of chunkResults) {
        for (const row of (res?.results ?? []) as RawDecisionRow[]) {
          const list = grouped[row.pieceId] ?? [];
          list.push(mapDecision(row));
          grouped[row.pieceId] = list;
        }
      }
      return grouped;
    });
  }

  async listHubApprovalSummary(workspaceId: string, nowIso: string, limit?: number): Promise<ApprovalHubSummary> {
    return getTenantExecutor(this.tenant).forWorkspace(workspaceId, async (_db, scope, binding) => {
      if (!isStrictUtcIso(nowIso)) {
        throw new ApprovalRequestError("VALIDATION", "Fecha de referencia inválida.");
      }
      const safeLimit = clampLimit(limit, DEFAULT_HUB_APPROVAL_LIMIT, MAX_HUB_APPROVAL_LIMIT);
      const [expiredRes, changesRes] = await binding.batch([
        binding
          .prepare(
            `SELECT p.id AS pieceId, p.title AS pieceTitle, p.brand_id AS brandId, p.channel,
                    p.planned_date AS plannedDate, l.id AS linkId, l.expires_at AS expiresAt
             FROM approval_link_pieces lp
             JOIN approval_links l ON l.workspace_id = lp.workspace_id AND l.id = lp.link_id
             JOIN content_pieces p ON p.workspace_id = lp.workspace_id AND p.id = lp.piece_id
             WHERE lp.workspace_id = ? AND lp.state = 'pendiente'
               AND p.status = 'aprobacion_cliente' AND p.archived_at IS NULL
               AND (p.visibility = 'workspace' OR p.created_by = ?)
               AND (l.revoked_at IS NOT NULL OR julianday(l.expires_at) <= julianday(?))
             ORDER BY l.expires_at ASC, p.id ASC
             LIMIT ?`,
          )
          .bind(scope.workspaceId, scope.userId, nowIso, safeLimit),
        binding
          .prepare(
            `SELECT p.id AS pieceId, p.title AS pieceTitle, p.brand_id AS brandId, p.channel,
                    p.planned_date AS plannedDate, d.id AS decisionId, d.link_id AS linkId,
                    d.reviewer_name AS reviewerName, d.comment, d.created_at AS decidedAt
             FROM content_pieces p
             JOIN approval_decisions d ON d.workspace_id = p.workspace_id AND d.piece_id = p.id
             WHERE p.workspace_id = ? AND p.status = 'borrador' AND p.archived_at IS NULL
               AND (p.visibility = 'workspace' OR p.created_by = ?)
               AND d.decision = 'cambios'
               AND (
                 SELECT e.actor_id = ('cliente:' || d.id) AND e.to_value = 'borrador'
                 FROM content_piece_events e
                 WHERE e.workspace_id = p.workspace_id AND e.piece_id = p.id AND e.kind = 'status'
                 ORDER BY e.rowid DESC LIMIT 1
               ) IS 1
             ORDER BY d.created_at DESC, p.id ASC
             LIMIT ?`,
          )
          .bind(scope.workspaceId, scope.userId, safeLimit),
      ]);

      const expiredPending = ((expiredRes?.results ?? []) as ApprovalHubExpiredItem[]).map((r) => ({
        pieceId: r.pieceId,
        pieceTitle: r.pieceTitle,
        brandId: r.brandId ?? null,
        channel: r.channel,
        plannedDate: r.plannedDate,
        linkId: r.linkId,
        expiresAt: r.expiresAt,
      }));
      const recentChangesRequested = ((changesRes?.results ?? []) as ApprovalHubChangesItem[]).map((r) => ({
        pieceId: r.pieceId,
        pieceTitle: r.pieceTitle,
        brandId: r.brandId ?? null,
        channel: r.channel,
        plannedDate: r.plannedDate,
        decisionId: r.decisionId,
        linkId: r.linkId,
        reviewerName: r.reviewerName,
        comment: r.comment ?? null,
        decidedAt: r.decidedAt,
      }));
      return { expiredPending, recentChangesRequested };
    });
  }

  async revokeLink(input: { workspaceId: string; linkId: string; revokedAt: string }): Promise<ApprovalLinkSummary | null> {
    return getTenantExecutor(this.tenant).forWorkspace(input.workspaceId, async (_db, scope, binding) => {
      if (!canIssueApprovalLink(scope.role)) {
        throw new TenantAccessError("Solo propietarios y administradores pueden revocar enlaces de aprobación");
      }
      if (!UUID_RE.test(input.linkId)) return null;
      const linkId = input.linkId.toLowerCase();
      if (!isStrictUtcIso(input.revokedAt)) {
        throw new ApprovalRequestError("VALIDATION", "Fecha de revocación inválida.");
      }

      const prevTimes = await binding
        .prepare(
          `SELECT max(p.updated_at) AS maxUpdatedAt,
                  (
                    SELECT max(e.at)
                    FROM approval_link_pieces lp2
                    JOIN content_piece_events e ON e.workspace_id = lp2.workspace_id AND e.piece_id = lp2.piece_id
                    WHERE lp2.workspace_id = ? AND lp2.link_id = ? AND lp2.state = 'pendiente'
                  ) AS maxEventAt
           FROM approval_link_pieces lp
           JOIN content_pieces p ON p.workspace_id = lp.workspace_id AND p.id = lp.piece_id
           WHERE lp.workspace_id = ? AND lp.link_id = ? AND lp.state = 'pendiente'`,
        )
        .bind(scope.workspaceId, linkId, scope.workspaceId, linkId)
        .first<{ maxUpdatedAt: string | null; maxEventAt: string | null }>();
      const maxObserved =
        prevTimes?.maxUpdatedAt && prevTimes?.maxEventAt
          ? prevTimes.maxUpdatedAt > prevTimes.maxEventAt
            ? prevTimes.maxUpdatedAt
            : prevTimes.maxEventAt
          : (prevTimes?.maxUpdatedAt ?? prevTimes?.maxEventAt ?? null);
      const pieceTs = nextTimestamp(maxObserved, input.revokedAt);

      let batchRes;
      try {
        batchRes = await binding.batch([
          binding
            .prepare(
              `UPDATE approval_links
               SET revoked_at = ?, revoked_by = ?
               WHERE workspace_id = ? AND id = ? AND revoked_at IS NULL
               RETURNING id, workspace_id AS workspaceId, brand_id AS brandId, label,
                         created_by AS createdBy, created_at AS createdAt, expires_at AS expiresAt,
                         revoked_at AS revokedAt, revoked_by AS revokedBy`,
            )
            .bind(input.revokedAt, scope.userId, scope.workspaceId, linkId),
          binding
            .prepare(
              `INSERT INTO content_piece_events (id, workspace_id, piece_id, kind, from_value, to_value, actor_id, at)
               SELECT
                 lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' ||
                       substr('89ab', 1 + (random() & 3), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
                 p.workspace_id, p.id, 'status', 'aprobacion_cliente', 'revision', ?,
                 CASE WHEN ? > p.updated_at THEN ? ELSE strftime('%Y-%m-%dT%H:%M:%fZ', p.updated_at, '+0.001 seconds') END
               FROM content_pieces p
               JOIN approval_link_pieces lp ON lp.workspace_id = p.workspace_id AND lp.piece_id = p.id
               WHERE changes() > 0 AND lp.workspace_id = ? AND lp.link_id = ?
                 AND lp.state = 'pendiente' AND p.status = 'aprobacion_cliente'`,
            )
            .bind(scope.userId, pieceTs, pieceTs, scope.workspaceId, linkId),
          binding
            .prepare(
              `UPDATE content_pieces
               SET status = 'revision', version = version + 1,
                   updated_at = CASE WHEN ? > updated_at THEN ? ELSE strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0.001 seconds') END
               WHERE workspace_id = ? AND status = 'aprobacion_cliente'
                 AND EXISTS (
                   SELECT 1 FROM workspace_members m
                   WHERE m.workspace_id = content_pieces.workspace_id AND m.user_id = ? AND m.role IN ('owner', 'admin')
                 )
                 AND EXISTS (
                   SELECT 1 FROM approval_link_pieces lp
                   JOIN approval_links l ON l.workspace_id = lp.workspace_id AND l.id = lp.link_id
                   WHERE lp.workspace_id = content_pieces.workspace_id AND lp.link_id = ?
                     AND lp.piece_id = content_pieces.id AND lp.state = 'pendiente'
                     AND l.revoked_at = ? AND l.revoked_by = ?
                 )`,
            )
            .bind(pieceTs, pieceTs, scope.workspaceId, scope.userId, linkId, input.revokedAt, scope.userId),
          binding
            .prepare(
              `SELECT id, workspace_id AS workspaceId, brand_id AS brandId, label,
                      created_by AS createdBy, created_at AS createdAt, expires_at AS expiresAt,
                      revoked_at AS revokedAt, revoked_by AS revokedBy
               FROM approval_links
               WHERE workspace_id = ? AND id = ?
               LIMIT 1`,
            )
            .bind(scope.workspaceId, linkId),
          binding
            .prepare(
              `SELECT lp.link_id AS linkId, lp.piece_id AS pieceId, lp.state, lp.decided_at AS decidedAt
               FROM approval_link_pieces lp
               JOIN content_pieces p ON p.workspace_id = lp.workspace_id AND p.id = lp.piece_id
               WHERE lp.workspace_id = ? AND lp.link_id = ?
                 AND (p.visibility = 'workspace' OR p.created_by = ?)
               ORDER BY lp.rowid ASC`,
            )
            .bind(scope.workspaceId, linkId, scope.userId),
        ]);
      } catch (error) {
        translateApprovalSqlError(error);
      }

      const updated = (batchRes[0]?.results?.[0] ?? null) as RawLinkRow | null;
      if (!updated) {
        // Si no modificó filas (ya revocado o inexistente), verificar rol vivo para evitar bypass de RBAC.
        const liveRole = await binding
          .prepare("SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ? LIMIT 1")
          .bind(scope.workspaceId, scope.userId)
          .first<{ role: WorkspaceRole }>();
        if (!canIssueApprovalLink(liveRole?.role ?? null)) {
          throw new TenantAccessError("Solo propietarios y administradores pueden revocar enlaces de aprobación");
        }
      }

      const linkRow = (batchRes[3]?.results?.[0] ?? null) as RawLinkRow | null;
      if (!linkRow) return null;
      const pieceRows = (batchRes[4]?.results ?? []) as RawLinkPieceRow[];
      return mapLink(
        linkRow,
        pieceRows.map((p) => ({
          linkId: p.linkId,
          pieceId: p.pieceId,
          state: p.state,
          decidedAt: p.decidedAt ?? null,
        })),
      );
    });
  }

  async withdrawPiece(input: { workspaceId: string; pieceId: string; withdrawnAt: string }): Promise<ContentPiece | null> {
    return getTenantExecutor(this.tenant).forWorkspace(input.workspaceId, async (_db, scope, binding) => {
      if (!canIssueApprovalLink(scope.role)) {
        throw new TenantAccessError("Solo propietarios y administradores pueden retirar piezas de aprobación");
      }
      if (!UUID_RE.test(input.pieceId)) return null;
      const pieceId = input.pieceId.toLowerCase();
      if (!isStrictUtcIso(input.withdrawnAt)) {
        throw new ApprovalRequestError("VALIDATION", "Fecha de retirada inválida.");
      }

      const existing = await binding
        .prepare(
          `SELECT p.status, p.updated_at AS updatedAt,
                  (SELECT max(e.at) FROM content_piece_events e WHERE e.workspace_id = p.workspace_id AND e.piece_id = p.id) AS maxEventAt
           FROM content_pieces p
           WHERE p.workspace_id = ? AND p.id = ? AND (p.visibility = 'workspace' OR p.created_by = ?)
           LIMIT 1`,
        )
        .bind(scope.workspaceId, pieceId, scope.userId)
        .first<{ status: ContentPieceStatus; updatedAt: string; maxEventAt: string | null }>();

      if (!existing) {
        const liveRole = await binding
          .prepare("SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ? LIMIT 1")
          .bind(scope.workspaceId, scope.userId)
          .first<{ role: WorkspaceRole }>();
        if (!canIssueApprovalLink(liveRole?.role ?? null)) {
          throw new TenantAccessError("Solo propietarios y administradores pueden retirar piezas de aprobación");
        }
        return null;
      }

      const maxPrev = existing.maxEventAt && existing.maxEventAt > existing.updatedAt ? existing.maxEventAt : existing.updatedAt;
      const ts = nextTimestamp(maxPrev, input.withdrawnAt);
      const [updateRes] = await binding.batch([
        binding
          .prepare(
            `UPDATE content_pieces
             SET status = 'revision', version = version + 1,
                 updated_at = CASE WHEN ? > updated_at THEN ? ELSE strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0.001 seconds') END
             WHERE workspace_id = ? AND id = ? AND status = 'aprobacion_cliente'
               AND (visibility = 'workspace' OR created_by = ?)
               AND EXISTS (
                 SELECT 1 FROM workspace_members m
                 WHERE m.workspace_id = content_pieces.workspace_id AND m.user_id = ? AND m.role IN ('owner', 'admin')
               )
             RETURNING ${PIECE_COLS}`,
          )
          .bind(ts, ts, scope.workspaceId, pieceId, scope.userId, scope.userId),
        binding
          .prepare(
            `INSERT INTO content_piece_events (id, workspace_id, piece_id, kind, from_value, to_value, actor_id, at)
             SELECT ?, p.workspace_id, p.id, 'status', 'aprobacion_cliente', 'revision', ?, p.updated_at
             FROM content_pieces p
             WHERE changes() > 0 AND p.workspace_id = ? AND p.id = ? AND p.status = 'revision'`,
          )
          .bind(crypto.randomUUID(), scope.userId, scope.workspaceId, pieceId),
      ]);

      const row = (updateRes?.results?.[0] ?? null) as RawPieceRow | null;
      if (row) return mapPiece(row);

      const liveRole = await binding
        .prepare("SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ? LIMIT 1")
        .bind(scope.workspaceId, scope.userId)
        .first<{ role: WorkspaceRole }>();
      if (!canIssueApprovalLink(liveRole?.role ?? null)) {
        throw new TenantAccessError("Solo propietarios y administradores pueden retirar piezas de aprobación");
      }
      const stillVisible = await binding
        .prepare("SELECT 1 AS ok FROM content_pieces WHERE workspace_id = ? AND id = ? AND (visibility = 'workspace' OR created_by = ?) LIMIT 1")
        .bind(scope.workspaceId, pieceId, scope.userId)
        .first<{ ok: number }>();
      if (!stillVisible) return null;
      throw new ApprovalRequestError("CONFLICT", "La pieza ya no está esperando aprobación del cliente.");
    });
  }
}

type RawPublicHeaderRow = {
  workspaceName: string;
  brandName: string | null;
  brandColor: BrandColor | null;
};

type RawPublicPieceRow = {
  id: string;
  title: string;
  channel: ContentChannel;
  plannedDate: string;
  plannedTime: string | null;
  body: string;
  state: ApprovalLinkPieceState;
  decidedAt: string | null;
  contentSuperseded: number;
  decision: ApprovalDecision | null;
  reviewerName: string | null;
  comment: string | null;
  decisionCreatedAt: string | null;
};

type RawPublicMediaRow = {
  pieceId: string;
  assetId: string;
  fileName: string;
  mimeType: BrandMediaMimeType;
  byteSize: number;
  width: number | null;
  height: number | null;
  position: number;
};

type RawPublicMediaObjectRow = {
  assetId: string;
  workspaceId: string;
  objectPath: string;
  fileName: string;
  mimeType: BrandMediaMimeType;
  byteSize: number;
};

export class D1ApprovalPublicRepository implements ApprovalPublicRepository {
  constructor(private readonly publicDb: PublicApprovalDb) {}

  async findLiveLinkByTokenHash(tokenHash: string): Promise<PublicApprovalPortalView | null> {
    return getPublicApprovalExecutor(this.publicDb).forLiveLinkByTokenHash(tokenHash, async (scope, binding) => {
      // Revalida vigencia del enlace (`revoked_at IS NULL AND expires_at > now`) y pertenencia de marca (`p.brand_id IS l.brand_id`)
      // atómicamente dentro del mismo batch: elimina TOCTOU de revocación y fugas cross-brand/post-decisión.
      const [headerRes, piecesRes, mediaRes] = await binding.batch([
        binding
          .prepare(
            `SELECT w.name AS workspaceName, b.name AS brandName, b.color AS brandColor
             FROM approval_links l
             JOIN workspaces w ON w.id = l.workspace_id
             LEFT JOIN brands b
               ON b.workspace_id = l.workspace_id AND b.id = l.brand_id
               AND (b.visibility = 'workspace' OR (w.kind = 'personal' AND b.created_by = l.created_by))
             WHERE l.workspace_id = ? AND l.id = ?
               AND l.revoked_at IS NULL AND julianday(l.expires_at) > julianday('now')
             LIMIT 1`,
          )
          .bind(scope.workspaceId, scope.linkId),
        binding
          .prepare(
            `SELECT p.id, p.title, p.channel, p.planned_date AS plannedDate, p.planned_time AS plannedTime,
                    CASE WHEN ${PUBLIC_CONTENT_INTACT_SQL} THEN p.body ELSE '' END AS body,
                    lp.state, lp.decided_at AS decidedAt,
                    CASE WHEN ${PUBLIC_CONTENT_INTACT_SQL} THEN 0 ELSE 1 END AS contentSuperseded,
                    d.decision, d.reviewer_name AS reviewerName, d.comment, d.created_at AS decisionCreatedAt
             FROM approval_link_pieces lp
             JOIN approval_links l ON l.workspace_id = lp.workspace_id AND l.id = lp.link_id
             JOIN workspaces w ON w.id = lp.workspace_id
             JOIN content_pieces p ON p.workspace_id = lp.workspace_id AND p.id = lp.piece_id
             LEFT JOIN approval_decisions d
               ON d.workspace_id = lp.workspace_id AND d.link_id = lp.link_id AND d.piece_id = lp.piece_id
             WHERE lp.workspace_id = ? AND lp.link_id = ?
               AND l.revoked_at IS NULL AND julianday(l.expires_at) > julianday('now')
               AND lp.state <> 'retirada'
               AND p.archived_at IS NULL
               AND p.brand_id IS l.brand_id
               AND (p.visibility = 'workspace' OR (w.kind = 'personal' AND p.created_by = l.created_by))
             ORDER BY p.planned_date ASC, (p.planned_time IS NULL) ASC, p.planned_time ASC, p.id ASC`,
          )
          .bind(scope.workspaceId, scope.linkId),
        binding
          .prepare(
            `SELECT pm.piece_id AS pieceId, a.id AS assetId, a.file_name AS fileName,
                    a.mime_type AS mimeType, a.byte_size AS byteSize, a.width, a.height, pm.position
             FROM approval_link_pieces lp
             JOIN approval_links l ON l.workspace_id = lp.workspace_id AND l.id = lp.link_id
             JOIN workspaces w ON w.id = lp.workspace_id
             JOIN content_pieces p ON p.workspace_id = lp.workspace_id AND p.id = lp.piece_id
             JOIN content_piece_media pm ON pm.workspace_id = lp.workspace_id AND pm.piece_id = lp.piece_id
             JOIN brand_media_assets a ON a.workspace_id = pm.workspace_id AND a.id = pm.asset_id
             WHERE lp.workspace_id = ? AND lp.link_id = ?
               AND l.revoked_at IS NULL AND julianday(l.expires_at) > julianday('now')
               AND lp.state <> 'retirada'
               AND p.archived_at IS NULL
               AND p.brand_id IS l.brand_id
               AND ${PUBLIC_CONTENT_INTACT_SQL}
               AND (p.visibility = 'workspace' OR (w.kind = 'personal' AND p.created_by = l.created_by))
               AND (a.visibility = 'workspace' OR (w.kind = 'personal' AND a.created_by = l.created_by))
             ORDER BY pm.piece_id ASC, pm.position ASC, pm.created_at ASC, a.id ASC`,
          )
          .bind(scope.workspaceId, scope.linkId),
      ]);

      const header = (headerRes?.results?.[0] ?? null) as RawPublicHeaderRow | null;
      if (!header) return null;

      const mediaByPiece = new Map<string, PublicApprovalMediaItem[]>();
      for (const m of (mediaRes?.results ?? []) as RawPublicMediaRow[]) {
        const list = mediaByPiece.get(m.pieceId) ?? [];
        list.push({
          assetId: m.assetId,
          fileName: m.fileName,
          mimeType: m.mimeType,
          byteSize: Number(m.byteSize),
          width: m.width ?? null,
          height: m.height ?? null,
          position: Number(m.position),
        });
        mediaByPiece.set(m.pieceId, list);
      }

      const pieces: PublicApprovalPiece[] = ((piecesRes?.results ?? []) as RawPublicPieceRow[]).map((p) => ({
        id: p.id,
        title: p.title,
        channel: p.channel,
        plannedDate: p.plannedDate,
        plannedTime: p.plannedTime ?? null,
        body: p.body ?? "",
        state: p.state,
        decidedAt: p.decidedAt ?? null,
        contentSuperseded: Boolean(p.contentSuperseded),
        decision:
          p.decision && p.reviewerName && p.decisionCreatedAt
            ? {
                decision: p.decision,
                reviewerName: p.reviewerName,
                comment: p.comment ?? null,
                createdAt: p.decisionCreatedAt,
              }
            : null,
        media: mediaByPiece.get(p.id) ?? [],
      }));

      return {
        linkId: scope.linkId,
        workspaceName: header.workspaceName,
        brand: header.brandName && header.brandColor ? { name: header.brandName, color: header.brandColor } : null,
        label: scope.label,
        expiresAt: scope.expiresAt,
        pieces,
      };
    });
  }

  async recordDecision(input: RecordPublicApprovalDecisionInput): Promise<RecordPublicApprovalDecisionResult> {
    if (!UUID_RE.test(input.decisionId)) {
      throw new ApprovalRequestError("VALIDATION", "ID de decisión inválido.");
    }
    const decisionId = input.decisionId.toLowerCase();
    if (!isStrictUtcIso(input.decidedAt)) {
      throw new ApprovalRequestError("VALIDATION", "Fecha de decisión inválida.");
    }
    if (!(APPROVAL_DECISIONS as readonly string[]).includes(input.decision)) {
      throw new ApprovalRequestError("VALIDATION", "Decisión de aprobación inválida.");
    }
    const reviewerName = input.reviewerName.trim();
    if (reviewerName.length < 1 || reviewerName.length > APPROVAL_REVIEWER_NAME_MAX || CONTROL_CHARS_RE.test(reviewerName)) {
      throw new ApprovalRequestError("VALIDATION", "El nombre de quien aprueba no es válido.");
    }
    const rawComment = input.comment === null ? null : input.comment.trim();
    const comment = rawComment && rawComment.length > 0 ? rawComment : null;
    if (comment !== null && (comment.length > APPROVAL_COMMENT_MAX || COMMENT_CONTROL_CHARS_RE.test(comment))) {
      throw new ApprovalRequestError("VALIDATION", "El comentario de aprobación no es válido.");
    }
    if (input.decision === "cambios" && comment === null) {
      throw new ApprovalRequestError("VALIDATION", "Cuenta qué cambios necesitas.");
    }

    const result = await getPublicApprovalExecutor(this.publicDb).forLiveLinkByTokenHash(
      input.tokenHash,
      async (scope, binding): Promise<RecordPublicApprovalDecisionResult> => {
        if (!UUID_RE.test(input.pieceId)) {
          return { status: "piece_not_found" };
        }
        const pieceId = input.pieceId.toLowerCase();
        try {
          await binding.batch([
            binding
              .prepare(
                `INSERT INTO approval_decisions (id, workspace_id, link_id, piece_id, decision, reviewer_name, comment, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
              )
              .bind(
                decisionId,
                scope.workspaceId,
                scope.linkId,
                pieceId,
                input.decision,
                reviewerName,
                comment,
                input.decidedAt,
              ),
            binding
              .prepare(
                `UPDATE approval_link_pieces
                 SET state = ?, decided_at = ?
                 WHERE workspace_id = ? AND link_id = ? AND piece_id = ? AND state = 'pendiente'`,
              )
              .bind(input.decision, input.decidedAt, scope.workspaceId, scope.linkId, pieceId),
          ]);
        } catch (error) {
          const msg = sqlErrorMessage(error);
          if (msg.includes("approval_link_not_live")) {
            return { status: "link_unavailable" };
          }
          if (msg.includes("CHECK constraint failed")) {
            throw new ApprovalRequestError("VALIDATION", "Los datos de la decisión no son válidos.");
          }
          if (
            msg.includes("approval_decision_without_link_piece")
            || msg.includes("approval_decisions_immutable")
            || msg.includes("client_decision_required")
            || msg.includes("UNIQUE constraint failed")
          ) {
            const stateRow = await binding
              .prepare(
                `SELECT
                   (l.revoked_at IS NULL AND julianday(l.expires_at) > julianday('now')) AS linkLive,
                   lp.state AS pieceState
                 FROM approval_links l
                 LEFT JOIN approval_link_pieces lp
                   ON lp.workspace_id = l.workspace_id AND lp.link_id = l.id AND lp.piece_id = ?
                 WHERE l.workspace_id = ? AND l.id = ?
                 LIMIT 1`,
              )
              .bind(pieceId, scope.workspaceId, scope.linkId)
              .first<{ linkLive: number; pieceState: ApprovalLinkPieceState | null }>();

            if (!stateRow || Number(stateRow.linkLive) !== 1) {
              return { status: "link_unavailable" };
            }
            if (!stateRow.pieceState) {
              return { status: "piece_not_found" };
            }
            if (stateRow.pieceState !== "pendiente") {
              return { status: "already_decided", currentState: stateRow.pieceState };
            }
            if (msg.includes("approval_decisions_immutable") || msg.includes("UNIQUE constraint failed")) {
              throw new ApprovalRequestError("CONFLICT", "Conflicto con un identificador de decisión existente.");
            }
            return { status: "piece_not_found" };
          }
          throw error;
        }

        return {
          status: "recorded",
          linkId: scope.linkId,
          decision: {
            id: decisionId,
            workspaceId: scope.workspaceId,
            linkId: scope.linkId,
            pieceId,
            decision: input.decision,
            reviewerName,
            comment,
            createdAt: input.decidedAt,
          },
          pieceStatus: statusAfterClientDecision(input.decision),
        };
      },
    );

    return result ?? { status: "link_unavailable" };
  }

  async resolveLiveMediaObject(linkId: string, assetId: string): Promise<PublicApprovalMediaObject | null> {
    if (!UUID_RE.test(assetId)) return null;
    const normalizedAssetId = assetId.toLowerCase();
    return getPublicApprovalExecutor(this.publicDb).forLiveLinkById(linkId, async (scope, binding) => {
      const row = await binding
        .prepare(
          `SELECT a.id AS assetId, a.workspace_id AS workspaceId, a.object_path AS objectPath,
                  a.file_name AS fileName, a.mime_type AS mimeType, a.byte_size AS byteSize
           FROM approval_link_pieces lp
           JOIN approval_links l ON l.workspace_id = lp.workspace_id AND l.id = lp.link_id
           JOIN workspaces w ON w.id = lp.workspace_id
           JOIN content_pieces p ON p.workspace_id = lp.workspace_id AND p.id = lp.piece_id
           JOIN content_piece_media pm ON pm.workspace_id = lp.workspace_id AND pm.piece_id = lp.piece_id
           JOIN brand_media_assets a ON a.workspace_id = pm.workspace_id AND a.id = pm.asset_id
           WHERE lp.workspace_id = ? AND lp.link_id = ? AND a.id = ?
             AND l.revoked_at IS NULL AND julianday(l.expires_at) > julianday('now')
             AND lp.state <> 'retirada'
             AND p.archived_at IS NULL
             AND p.brand_id IS l.brand_id
             AND ${PUBLIC_CONTENT_INTACT_SQL}
             AND (p.visibility = 'workspace' OR (w.kind = 'personal' AND p.created_by = l.created_by))
             AND (a.visibility = 'workspace' OR (w.kind = 'personal' AND a.created_by = l.created_by))
           LIMIT 1`,
        )
        .bind(scope.workspaceId, scope.linkId, normalizedAssetId)
        .first<RawPublicMediaObjectRow>();

      if (!row) return null;
      return {
        linkId: scope.linkId,
        workspaceId: row.workspaceId,
        assetId: row.assetId,
        objectPath: row.objectPath,
        fileName: row.fileName,
        mimeType: row.mimeType,
        byteSize: Number(row.byteSize),
      };
    });
  }
}
