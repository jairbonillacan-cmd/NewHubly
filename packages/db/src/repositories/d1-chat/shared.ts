import "server-only";
import type { D1Database, D1PreparedStatement } from "@cloudflare/workers-types";
import type { WorkspaceRole } from "@hubly/domain";
import {
  ChatAccessError,
  type ChatMessage,
  type ChatSync,
} from "@hubly/application";
import { getTenantExecutor, TenantAccessError, TenantDb, type TenantScope } from "../../tenant-db";

export type D1ChatAttachmentMimeType = "image/jpeg" | "image/png" | "image/webp" | "image/gif" | "application/pdf";

export interface D1ChatAttachmentReservation {
  id: string; workspaceId: string; conversationId: string; messageId: string; authorId: string;
  fileName: string; mimeType: D1ChatAttachmentMimeType; byteSize: number;
  quarantinePath: string; finalPath: string; expiresAt: string;
}

export interface D1ChatAttachmentRecord {
  id: string; workspaceId: string; conversationId: string; messageId: string; objectPath: string;
  fileName: string; mimeType: D1ChatAttachmentMimeType; byteSize: number;
  width: number | null; height: number | null; createdAt: string;
}

export interface ReserveChatAttachmentInput {
  conversationId: string; messageId: string; fileName: string; mimeType: D1ChatAttachmentMimeType; byteSize: number;
}

export interface ConfirmChatAttachmentInput {
  conversationId: string; messageId: string; reservationId: string; fileName: string;
  mimeType: D1ChatAttachmentMimeType; byteSize: number; width: number | null; height: number | null;
}

export interface ChatAttachmentPurgePaths {
  requiredFinalPaths: string[];
  optionalPaths: string[];
}

export type ChatReactionItem = NonNullable<ChatMessage["reactions"]>[number];
export type ChatMessageAttachmentItem = NonNullable<ChatMessage["attachments"]>[number];
export type ChatUnreadMentionItem = NonNullable<ChatSync["unreadMentions"]>[number];
export type AgencyDb = Parameters<Parameters<ReturnType<typeof getTenantExecutor>["forAgency"]>[1]>[0];
export type AgencyRun<T> = (db: AgencyDb, scope: TenantScope, binding: D1Database) => Promise<T>;

export const PAGE_SIZE = 50;
export const MENTION_LIMIT = 100;
export const MAX_MESSAGES_PER_MINUTE = 30;
export const EDIT_COOLDOWN_MS = 2_000;
export const MAX_REACTION_OPS_PER_MINUTE = 60;
export const MAX_MENTION_READ_OPS_PER_MINUTE = 60;
export const TYPING_COOLDOWN_MS = 3_000;
export const TYPING_TTL_MS = 6_000;
export const MAX_ATTACHMENTS_PER_MESSAGE = 5;
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const RESERVATION_TTL_MS = 10 * 60_000;
export const MAX_MENTIONS_PER_MESSAGE = 50;
const REACTION_EMOJI_MAX_BYTES = 16;
export const CHANNEL_SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const ALLOWED_ATTACHMENT_MIMES = new Set<D1ChatAttachmentMimeType>([
  "image/jpeg", "image/png", "image/webp", "image/gif", "application/pdf",
]);
export const MESSAGE_CLEANUP_TABLES = ["chat_reactions", "chat_mentions", "chat_attachment_reservations", "chat_attachments"] as const;

const graphemeSegmenter = new Intl.Segmenter("und", { granularity: "grapheme" });
const SINGLE_PICTOGRAPHIC_RE = /^\p{Extended_Pictographic}$/u;
const SINGLE_EMOJI_MODIFIER_RE = /^\p{Emoji_Modifier}$/u;
const isRegionalIndicator = (cp: number) => cp >= 0x1f1e6 && cp <= 0x1f1ff;

function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (const ch of value) {
    const cp = ch.codePointAt(0)!;
    bytes += cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
  }
  return bytes;
}

/** Misma validación O(n) libre de ReDoS que `packages/contracts/src/chat.ts` y compatible con el CHECK de D1. */
export function isValidReactionEmoji(value: string): boolean {
  if (!value || value.length > REACTION_EMOJI_MAX_BYTES) return false;
  const byteLength = utf8ByteLength(value);
  if (byteLength < 1 || byteLength > REACTION_EMOJI_MAX_BYTES) return false;
  let graphemeCount = 0;
  for (const _segment of graphemeSegmenter.segment(value)) {
    void _segment;
    if (++graphemeCount > 1) return false;
  }
  if (graphemeCount !== 1) return false;
  const chars = Array.from(value);
  if (chars.length === 2 && isRegionalIndicator(chars[0]!.codePointAt(0)!) && isRegionalIndicator(chars[1]!.codePointAt(0)!)) return true;

  let prevWasZwj = false, prevWasVs16 = false, prevWasPictographic = false, hasPictographic = false;
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i]!, cp = ch.codePointAt(0)!;
    if ((i === 0 && cp < 0x203c) || cp <= 0x200c) return false;
    if (cp === 0x200d) {
      if (i === 0 || i === chars.length - 1 || prevWasZwj) return false;
      prevWasZwj = true; prevWasVs16 = false; prevWasPictographic = false; continue;
    }
    if (cp === 0xfe0f) {
      if (i === 0 || prevWasVs16 || prevWasZwj) return false;
      prevWasVs16 = true; prevWasPictographic = false; continue;
    }
    if (SINGLE_EMOJI_MODIFIER_RE.test(ch)) {
      if (!prevWasPictographic) return false;
      prevWasZwj = false; prevWasVs16 = false; prevWasPictographic = false; continue;
    }
    if (SINGLE_PICTOGRAPHIC_RE.test(ch)) {
      hasPictographic = true; prevWasZwj = false; prevWasVs16 = false; prevWasPictographic = true; continue;
    }
    return false;
  }
  return hasPictographic;
}

export const canWriteRole = (role: WorkspaceRole) => role === "owner" || role === "admin" || role === "editor";
export const canManageChannelRole = (role: WorkspaceRole) => role === "owner" || role === "admin";
export const isoNow = (ms = Date.now()) => new Date(ms).toISOString();
export const toIso = (value: string) => new Date(value).toISOString();
export const isValidMessageBody = (body: unknown): body is string =>
  typeof body === "string" && !body.includes("\u0000") && body.length <= 4000 && body.trim().length > 0;
export const isValidFileName = (name: unknown): name is string =>
  typeof name === "string" && !name.includes("\u0000") && name.length <= 255 && name.trim().length > 0;
export const isValidDimension = (value: unknown): value is number | null =>
  value === null || (typeof value === "number" && Number.isInteger(value) && value > 0);
export const normalizeDisplayName = (raw: string | null): string | null => {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(/\s+/g, " ").trim().slice(0, 60);
  return cleaned.length > 0 ? cleaned : null;
};

export function errorText(err: unknown): string {
  const e = err as { message?: unknown; cause?: { message?: unknown } } | null;
  return `${typeof e?.message === "string" ? e.message : ""} ${typeof e?.cause?.message === "string" ? e.cause.message : ""}`;
}

// Guardas SQL vivas (1 parámetro: actorId) para eliminar TOCTOU dentro de binding.batch().
export const agencyMemberGuard = (wsExpr: string) => `EXISTS (
  SELECT 1 FROM workspace_members am JOIN workspaces aw ON aw.id = am.workspace_id
  WHERE am.workspace_id = ${wsExpr} AND am.user_id = ? AND aw.kind = 'agency'
)`;

export const visibleConvGuard = (a: string) => `EXISTS (
  SELECT 1 FROM workspace_members vm JOIN workspaces vw ON vw.id = vm.workspace_id
  WHERE vm.workspace_id = ${a}.workspace_id AND vm.user_id = ? AND vw.kind = 'agency'
    AND (${a}.kind = 'channel' OR (${a}.kind = 'direct' AND vm.role IN ('owner', 'admin', 'editor') AND vm.user_id IN (${a}.member_low, ${a}.member_high)))
)`;

export const writableConvGuard = (a: string) => `(${a}.archived_at IS NULL AND EXISTS (
  SELECT 1 FROM workspace_members wm JOIN workspaces ww ON ww.id = wm.workspace_id
  WHERE wm.workspace_id = ${a}.workspace_id AND wm.user_id = ? AND ww.kind = 'agency' AND wm.role IN ('owner', 'admin', 'editor')
    AND (${a}.kind = 'channel' OR (${a}.kind = 'direct' AND wm.user_id IN (${a}.member_low, ${a}.member_high)
      AND (SELECT count(*) FROM workspace_members dm WHERE dm.workspace_id = ${a}.workspace_id AND dm.user_id IN (${a}.member_low, ${a}.member_high) AND dm.role IN ('owner', 'admin', 'editor')) = 2))
))`;

export const UNALLOCATED_MESSAGE_GUARD_SQL = `(c.last_message_number > 0 AND NOT EXISTS (
  SELECT 1 FROM chat_messages m2 WHERE m2.workspace_id = c.workspace_id AND m2.conversation_id = c.id AND m2.message_number = c.last_message_number
))`;

export const UNALLOCATED_CHANGE_GUARD_SQL = `(c.last_change_number > 0 AND NOT EXISTS (
  SELECT 1 FROM chat_messages m2 WHERE m2.workspace_id = c.workspace_id AND m2.conversation_id = c.id AND m2.change_number = c.last_change_number
))`;

export const MESSAGE_SELECT_SQL = `SELECT m.id, m.conversation_id AS conversationId, m.author_id AS authorId, m.body,
  m.message_number AS number, m.change_number AS change, m.created_at AS sentAt, m.edited_at AS editedAt,
  m.deleted_at AS deletedAt, m.reply_to_id AS replyToId, m.thread_root_id AS threadRootId,
  m.thread_reply_count AS threadReplyCount, m.thread_last_reply_at AS threadLastReplyAt`;

export const attachmentCols = (p = "") =>
  `${p}id, ${p}workspace_id AS workspaceId, ${p}conversation_id AS conversationId, ${p}message_id AS messageId, ${p}object_path AS objectPath, ${p}file_name AS fileName, ${p}mime_type AS mimeType, ${p}byte_size AS byteSize, ${p}width, ${p}height, ${p}created_at AS createdAt`;

export const reservationCols = (p = "") =>
  `${p}id, ${p}workspace_id AS workspaceId, ${p}conversation_id AS conversationId, ${p}message_id AS messageId, ${p}author_id AS authorId, ${p}file_name AS fileName, ${p}mime_type AS mimeType, ${p}byte_size AS byteSize, ${p}quarantine_path AS quarantinePath, ${p}final_path AS finalPath, ${p}expires_at AS expiresAt`;

export type RawConversationRow = {
  id: string; kind: "channel" | "direct"; slug: string | null; peerId: string | null;
  archived: number; writable: number; unread: number; changeCursor: number;
};

export type RawMessageRow = {
  id: string; conversationId: string; authorId: string; body: string | null; number: number; change: number;
  sentAt: string; editedAt: string | null; deletedAt: string | null; replyToId?: string | null;
  threadRootId?: string | null; threadReplyCount?: number; threadLastReplyAt?: string | null;
};

export type RawReactionRow = { messageId: string; emoji: string; userId: string; createdAt: string };
export type RawUnreadMentionRow = { messageId: string; conversationId: string; createdAt: string };
export type RawAttachmentItemRow = {
  messageId: string; id: string; fileName: string; mimeType: D1ChatAttachmentMimeType;
  byteSize: number; width: number | null; height: number | null;
};

export const mapAttachmentRecord = (r: D1ChatAttachmentRecord): D1ChatAttachmentRecord => ({
  ...r, width: r.width ?? null, height: r.height ?? null, createdAt: toIso(r.createdAt),
});

export async function runForAgency<T>(tenant: TenantDb, workspaceId: string, fn: AgencyRun<T>): Promise<T> {
  try {
    return await getTenantExecutor(tenant).forAgency(workspaceId, fn);
  } catch (err) {
    if (err instanceof TenantAccessError) throw new ChatAccessError();
    throw err;
  }
}

export const visibleConvStmt = (binding: D1Database, wsId: string, convId: string, actorId: string): D1PreparedStatement =>
  binding
    .prepare(`SELECT 1 AS ok FROM chat_conversations c WHERE c.workspace_id = ? AND c.id = ? AND ${visibleConvGuard("c")} LIMIT 1`)
    .bind(wsId, convId, actorId);

export async function isConversationVisible(binding: D1Database, wsId: string, convId: string, actorId: string): Promise<boolean> {
  const row = await visibleConvStmt(binding, wsId, convId, actorId).first<{ ok: number }>();
  return Boolean(row);
}

export async function isConversationWritable(binding: D1Database, wsId: string, convId: string, actorId: string): Promise<boolean> {
  const row = await binding
    .prepare(`SELECT 1 AS ok FROM chat_conversations c WHERE c.workspace_id = ? AND c.id = ? AND ${writableConvGuard("c")} LIMIT 1`)
    .bind(wsId, convId, actorId).first<{ ok: number }>();
  return Boolean(row);
}

export function mapExportMessage(row: RawMessageRow): ChatMessage {
  return {
    id: row.id, conversationId: row.conversationId, authorId: row.authorId, body: row.body,
    number: row.number, change: row.change, sentAt: toIso(row.sentAt),
    editedAt: row.editedAt ? toIso(row.editedAt) : null, deletedAt: row.deletedAt ? toIso(row.deletedAt) : null,
  };
}

export async function hydrateMessages(
  binding: D1Database,
  wsId: string,
  convId: string,
  actorId: string,
  rows: readonly RawMessageRow[],
): Promise<ChatMessage[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const ph = ids.map(() => "?").join(", ");
  const [reactionsRes, attachmentsRes] = await binding.batch([
    binding
      .prepare(
        `SELECT r.message_id AS messageId, r.emoji, r.user_id AS userId, r.created_at AS createdAt
         FROM chat_reactions r
         JOIN chat_conversations c ON c.workspace_id = r.workspace_id AND c.id = r.conversation_id
         WHERE r.workspace_id = ? AND r.conversation_id = ? AND r.message_id IN (${ph}) AND ${visibleConvGuard("c")}
         ORDER BY r.created_at ASC, r.user_id ASC`,
      )
      .bind(wsId, convId, ...ids, actorId),
    binding
      .prepare(
        `SELECT a.message_id AS messageId, a.id, a.file_name AS fileName, a.mime_type AS mimeType, a.byte_size AS byteSize, a.width, a.height
         FROM chat_attachments a
         JOIN chat_conversations c ON c.workspace_id = a.workspace_id AND c.id = a.conversation_id
         WHERE a.workspace_id = ? AND a.conversation_id = ? AND a.message_id IN (${ph}) AND ${visibleConvGuard("c")}
         ORDER BY a.created_at ASC, a.id ASC`,
      )
      .bind(wsId, convId, ...ids, actorId),
  ]);

  const reactionsByMessage = new Map<string, Map<string, { firstAt: string; userIds: string[] }>>();
  for (const r of (reactionsRes?.results ?? []) as RawReactionRow[]) {
    let byEmoji = reactionsByMessage.get(r.messageId);
    if (!byEmoji) { byEmoji = new Map(); reactionsByMessage.set(r.messageId, byEmoji); }
    let bucket = byEmoji.get(r.emoji);
    if (!bucket) { bucket = { firstAt: r.createdAt, userIds: [] }; byEmoji.set(r.emoji, bucket); }
    bucket.userIds.push(r.userId);
  }

  const attachmentsByMessage = new Map<string, ChatMessageAttachmentItem[]>();
  for (const a of (attachmentsRes?.results ?? []) as RawAttachmentItemRow[]) {
    let list = attachmentsByMessage.get(a.messageId);
    if (!list) { list = []; attachmentsByMessage.set(a.messageId, list); }
    list.push({ id: a.id, fileName: a.fileName, mimeType: a.mimeType, byteSize: a.byteSize, width: a.width ?? null, height: a.height ?? null });
  }

  return rows.map((row): ChatMessage => {
    const emojiMap = reactionsByMessage.get(row.id);
    const reactions: ChatReactionItem[] = emojiMap
      ? [...emojiMap.entries()]
          .sort(([eA, a], [eB, b]) => (a.firstAt < b.firstAt ? -1 : a.firstAt > b.firstAt ? 1 : eA < eB ? -1 : eA > eB ? 1 : 0))
          .map(([emoji, group]) => ({ emoji, count: group.userIds.length, userIds: group.userIds }))
      : [];
    return {
      ...mapExportMessage(row),
      replyToId: row.replyToId ?? null,
      threadRootId: row.threadRootId ?? null,
      threadReplyCount: row.threadReplyCount ?? 0,
      threadLastReplyAt: row.threadLastReplyAt ? toIso(row.threadLastReplyAt) : null,
      reactions,
      attachments: row.deletedAt ? [] : (attachmentsByMessage.get(row.id) ?? []),
    };
  });
}
