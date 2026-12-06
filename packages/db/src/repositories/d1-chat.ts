import "server-only";
import type { D1Database, D1PreparedStatement } from "@cloudflare/workers-types";
import type { WorkspaceRole } from "@hubly/domain";
import {
  ChatAccessError, ChatRequestError, type ChatCommand, type ChatCommandResult, type ChatConversation,
  type ChatHistory, type ChatMessage, type ChatParticipant, type ChatRepository, type ChatSync,
} from "@hubly/application";
import { getTenantExecutor, TenantAccessError, TenantDb, type TenantScope } from "../tenant-db";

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

type ChatReactionItem = NonNullable<ChatMessage["reactions"]>[number];
type ChatMessageAttachmentItem = NonNullable<ChatMessage["attachments"]>[number];
type ChatUnreadMentionItem = NonNullable<ChatSync["unreadMentions"]>[number];
type AgencyDb = Parameters<Parameters<ReturnType<typeof getTenantExecutor>["forAgency"]>[1]>[0];
type AgencyRun<T> = (db: AgencyDb, scope: TenantScope, binding: D1Database) => Promise<T>;

const PAGE_SIZE = 50;
const MENTION_LIMIT = 100;
const MAX_MESSAGES_PER_MINUTE = 30;
const EDIT_COOLDOWN_MS = 2_000;
const MAX_REACTION_OPS_PER_MINUTE = 60;
const MAX_MENTION_READ_OPS_PER_MINUTE = 60;
const TYPING_COOLDOWN_MS = 3_000;
const TYPING_TTL_MS = 6_000;
const MAX_ATTACHMENTS_PER_MESSAGE = 5;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const RESERVATION_TTL_MS = 10 * 60_000;
const MAX_MENTIONS_PER_MESSAGE = 50;
const REACTION_EMOJI_MAX_BYTES = 16;
const CHANNEL_SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const ALLOWED_ATTACHMENT_MIMES = new Set<D1ChatAttachmentMimeType>([
  "image/jpeg", "image/png", "image/webp", "image/gif", "application/pdf",
]);
const MESSAGE_CLEANUP_TABLES = ["chat_reactions", "chat_mentions", "chat_attachment_reservations", "chat_attachments"] as const;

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
function isValidReactionEmoji(value: string): boolean {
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

const canWriteRole = (role: WorkspaceRole) => role === "owner" || role === "admin" || role === "editor";
const canManageChannelRole = (role: WorkspaceRole) => role === "owner" || role === "admin";
const isoNow = (ms = Date.now()) => new Date(ms).toISOString();
const toIso = (value: string) => new Date(value).toISOString();
const isValidMessageBody = (body: unknown): body is string =>
  typeof body === "string" && !body.includes("\u0000") && body.length <= 4000 && body.trim().length > 0;
const isValidFileName = (name: unknown): name is string =>
  typeof name === "string" && !name.includes("\u0000") && name.length <= 255 && name.trim().length > 0;
const isValidDimension = (value: unknown): value is number | null =>
  value === null || (typeof value === "number" && Number.isInteger(value) && value > 0);
const normalizeDisplayName = (raw: string | null): string | null => {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(/\s+/g, " ").trim().slice(0, 60);
  return cleaned.length > 0 ? cleaned : null;
};

function errorText(err: unknown): string {
  const e = err as { message?: unknown; cause?: { message?: unknown } } | null;
  return `${typeof e?.message === "string" ? e.message : ""} ${typeof e?.cause?.message === "string" ? e.cause.message : ""}`;
}

// Guardas SQL vivas (1 parámetro: actorId) para eliminar TOCTOU dentro de binding.batch().
const agencyMemberGuard = (wsExpr: string) => `EXISTS (
  SELECT 1 FROM workspace_members am JOIN workspaces aw ON aw.id = am.workspace_id
  WHERE am.workspace_id = ${wsExpr} AND am.user_id = ? AND aw.kind = 'agency'
)`;

const visibleConvGuard = (a: string) => `EXISTS (
  SELECT 1 FROM workspace_members vm JOIN workspaces vw ON vw.id = vm.workspace_id
  WHERE vm.workspace_id = ${a}.workspace_id AND vm.user_id = ? AND vw.kind = 'agency'
    AND (${a}.kind = 'channel' OR (${a}.kind = 'direct' AND vm.role IN ('owner', 'admin', 'editor') AND vm.user_id IN (${a}.member_low, ${a}.member_high)))
)`;

const writableConvGuard = (a: string) => `(${a}.archived_at IS NULL AND EXISTS (
  SELECT 1 FROM workspace_members wm JOIN workspaces ww ON ww.id = wm.workspace_id
  WHERE wm.workspace_id = ${a}.workspace_id AND wm.user_id = ? AND ww.kind = 'agency' AND wm.role IN ('owner', 'admin', 'editor')
    AND (${a}.kind = 'channel' OR (${a}.kind = 'direct' AND wm.user_id IN (${a}.member_low, ${a}.member_high)
      AND (SELECT count(*) FROM workspace_members dm WHERE dm.workspace_id = ${a}.workspace_id AND dm.user_id IN (${a}.member_low, ${a}.member_high) AND dm.role IN ('owner', 'admin', 'editor')) = 2))
))`;

const UNALLOCATED_MESSAGE_GUARD_SQL = `(c.last_message_number > 0 AND NOT EXISTS (
  SELECT 1 FROM chat_messages m2 WHERE m2.workspace_id = c.workspace_id AND m2.conversation_id = c.id AND m2.message_number = c.last_message_number
))`;

const UNALLOCATED_CHANGE_GUARD_SQL = `(c.last_change_number > 0 AND NOT EXISTS (
  SELECT 1 FROM chat_messages m2 WHERE m2.workspace_id = c.workspace_id AND m2.conversation_id = c.id AND m2.change_number = c.last_change_number
))`;

const MESSAGE_SELECT_SQL = `SELECT m.id, m.conversation_id AS conversationId, m.author_id AS authorId, m.body,
  m.message_number AS number, m.change_number AS change, m.created_at AS sentAt, m.edited_at AS editedAt,
  m.deleted_at AS deletedAt, m.reply_to_id AS replyToId, m.thread_root_id AS threadRootId,
  m.thread_reply_count AS threadReplyCount, m.thread_last_reply_at AS threadLastReplyAt`;

const attachmentCols = (p = "") =>
  `${p}id, ${p}workspace_id AS workspaceId, ${p}conversation_id AS conversationId, ${p}message_id AS messageId, ${p}object_path AS objectPath, ${p}file_name AS fileName, ${p}mime_type AS mimeType, ${p}byte_size AS byteSize, ${p}width, ${p}height, ${p}created_at AS createdAt`;

const reservationCols = (p = "") =>
  `${p}id, ${p}workspace_id AS workspaceId, ${p}conversation_id AS conversationId, ${p}message_id AS messageId, ${p}author_id AS authorId, ${p}file_name AS fileName, ${p}mime_type AS mimeType, ${p}byte_size AS byteSize, ${p}quarantine_path AS quarantinePath, ${p}final_path AS finalPath, ${p}expires_at AS expiresAt`;

type RawConversationRow = {
  id: string; kind: "channel" | "direct"; slug: string | null; peerId: string | null;
  archived: number; writable: number; unread: number; changeCursor: number;
};
type RawMessageRow = {
  id: string; conversationId: string; authorId: string; body: string | null; number: number; change: number;
  sentAt: string; editedAt: string | null; deletedAt: string | null; replyToId?: string | null;
  threadRootId?: string | null; threadReplyCount?: number; threadLastReplyAt?: string | null;
};
type RawReactionRow = { messageId: string; emoji: string; userId: string; createdAt: string };
type RawUnreadMentionRow = { messageId: string; conversationId: string; createdAt: string };
type RawAttachmentItemRow = {
  messageId: string; id: string; fileName: string; mimeType: D1ChatAttachmentMimeType;
  byteSize: number; width: number | null; height: number | null;
};

const mapAttachmentRecord = (r: D1ChatAttachmentRecord): D1ChatAttachmentRecord => ({
  ...r, width: r.width ?? null, height: r.height ?? null, createdAt: toIso(r.createdAt),
});

async function runForAgency<T>(tenant: TenantDb, workspaceId: string, fn: AgencyRun<T>): Promise<T> {
  try {
    return await getTenantExecutor(tenant).forAgency(workspaceId, fn);
  } catch (err) {
    if (err instanceof TenantAccessError) throw new ChatAccessError();
    throw err;
  }
}

const visibleConvStmt = (binding: D1Database, wsId: string, convId: string, actorId: string): D1PreparedStatement =>
  binding
    .prepare(`SELECT 1 AS ok FROM chat_conversations c WHERE c.workspace_id = ? AND c.id = ? AND ${visibleConvGuard("c")} LIMIT 1`)
    .bind(wsId, convId, actorId);

async function isConversationVisible(binding: D1Database, wsId: string, convId: string, actorId: string): Promise<boolean> {
  const row = await visibleConvStmt(binding, wsId, convId, actorId).first<{ ok: number }>();
  return Boolean(row);
}

async function isConversationWritable(binding: D1Database, wsId: string, convId: string, actorId: string): Promise<boolean> {
  const row = await binding
    .prepare(`SELECT 1 AS ok FROM chat_conversations c WHERE c.workspace_id = ? AND c.id = ? AND ${writableConvGuard("c")} LIMIT 1`)
    .bind(wsId, convId, actorId).first<{ ok: number }>();
  return Boolean(row);
}

function mapExportMessage(row: RawMessageRow): ChatMessage {
  return {
    id: row.id, conversationId: row.conversationId, authorId: row.authorId, body: row.body,
    number: row.number, change: row.change, sentAt: toIso(row.sentAt),
    editedAt: row.editedAt ? toIso(row.editedAt) : null, deletedAt: row.deletedAt ? toIso(row.deletedAt) : null,
  };
}

async function hydrateMessages(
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

export class D1ChatRepository implements ChatRepository {
  constructor(private readonly tenant: TenantDb, private readonly workspaceId: string) {}

  private summariesStmt(binding: D1Database, scope: TenantScope, conversationId?: string): D1PreparedStatement {
    const binds: unknown[] = [scope.userId, scope.userId, scope.userId, scope.userId, scope.workspaceId, scope.userId];
    if (conversationId) binds.push(conversationId);
    return binding
      .prepare(
        `SELECT c.id, c.kind, c.slug,
                CASE WHEN c.kind = 'direct' THEN (CASE WHEN c.member_low = ? THEN c.member_high ELSE c.member_low END) ELSE NULL END AS peerId,
                CASE WHEN c.archived_at IS NOT NULL THEN 1 ELSE 0 END AS archived,
                CASE WHEN ${writableConvGuard("c")} THEN 1 ELSE 0 END AS writable,
                CASE WHEN EXISTS (
                  SELECT 1 FROM chat_messages m WHERE m.workspace_id = c.workspace_id AND m.conversation_id = c.id
                    AND m.author_id <> ? AND m.deleted_at IS NULL AND m.thread_root_id IS NULL AND m.message_number > COALESCE(r.message_number, 0)
                ) THEN 1 ELSE 0 END AS unread,
                c.last_change_number AS changeCursor
         FROM chat_conversations c
         LEFT JOIN chat_reads r ON r.workspace_id = c.workspace_id AND r.conversation_id = c.id AND r.user_id = ?
         WHERE c.workspace_id = ? AND ${visibleConvGuard("c")} ${conversationId ? "AND c.id = ?" : ""}
         ORDER BY (c.archived_at IS NOT NULL) ASC, (COALESCE(c.slug, '') <> 'general') ASC, (c.slug IS NULL) ASC, c.slug ASC, c.created_at DESC, c.id ASC`,
      )
      .bind(...binds);
  }

  private mapConversations(rows: readonly RawConversationRow[]): ChatConversation[] {
    return rows.map((r) => ({
      id: r.id, kind: r.kind, slug: r.slug ?? null, peerId: r.peerId ?? null,
      archived: Boolean(r.archived), writable: Boolean(r.writable), unread: Boolean(r.unread), changeCursor: r.changeCursor,
    }));
  }

  private async summaries(binding: D1Database, scope: TenantScope, conversationId?: string): Promise<ChatConversation[]> {
    const res = await this.summariesStmt(binding, scope, conversationId).all<RawConversationRow>();
    return this.mapConversations(res.results);
  }

  private unreadMentionsStmt(binding: D1Database, scope: TenantScope): D1PreparedStatement {
    return binding
      .prepare(
        `SELECT n.message_id AS messageId, n.conversation_id AS conversationId, n.created_at AS createdAt
         FROM chat_mentions n
         JOIN chat_messages m ON m.workspace_id = n.workspace_id AND m.conversation_id = n.conversation_id AND m.id = n.message_id AND m.deleted_at IS NULL
         JOIN chat_conversations c ON c.workspace_id = n.workspace_id AND c.id = n.conversation_id
         WHERE n.workspace_id = ? AND n.mentioned_user_id = ? AND n.read_at IS NULL AND ${visibleConvGuard("c")}
         ORDER BY n.created_at ASC, n.message_id ASC LIMIT ?`,
      )
      .bind(scope.workspaceId, scope.userId, scope.userId, MENTION_LIMIT);
  }

  private mapUnreadMentions(rows: readonly RawUnreadMentionRow[]): ChatUnreadMentionItem[] {
    return rows.map((r) => ({ messageId: r.messageId, conversationId: r.conversationId, createdAt: toIso(r.createdAt) }));
  }

  conversations(): Promise<ChatConversation[]> {
    return runForAgency(this.tenant, this.workspaceId, (_db, scope, binding) => this.summaries(binding, scope));
  }

  conversation(id: string): Promise<ChatConversation | null> {
    return runForAgency(this.tenant, this.workspaceId, async (_db, scope, binding) => (await this.summaries(binding, scope, id))[0] ?? null);
  }

  canContact(userId: string): Promise<boolean> {
    return runForAgency(this.tenant, this.workspaceId, async (_db, scope, binding) => {
      const row = await binding
        .prepare(
          `SELECT 1 AS ok FROM workspace_members m
           WHERE m.workspace_id = ? AND m.user_id = ? AND m.role IN ('owner', 'admin', 'editor')
             AND ${agencyMemberGuard("m.workspace_id")} LIMIT 1`,
        )
        .bind(scope.workspaceId, userId, scope.userId).first<{ ok: number }>();
      return Boolean(row);
    });
  }

  ownsMessage(conversationId: string, messageId: string): Promise<boolean> {
    return runForAgency(this.tenant, this.workspaceId, async (_db, scope, binding) => {
      const row = await binding
        .prepare(
          `SELECT 1 AS ok FROM chat_messages m JOIN chat_conversations c ON c.workspace_id = m.workspace_id AND c.id = m.conversation_id
           WHERE m.workspace_id = ? AND m.conversation_id = ? AND m.id = ? AND m.author_id = ? AND m.deleted_at IS NULL AND ${visibleConvGuard("c")} LIMIT 1`,
        )
        .bind(scope.workspaceId, conversationId, messageId, scope.userId, scope.userId).first<{ ok: number }>();
      return Boolean(row);
    });
  }

  history(id: string, before?: number, threadRootId?: string): Promise<ChatHistory | null> {
    return runForAgency(this.tenant, this.workspaceId, async (_db, scope, binding) => {
      const msgBinds: unknown[] = [scope.workspaceId, id, scope.userId];
      let filterSql = threadRootId ? "AND m.thread_root_id = ?" : "AND m.thread_root_id IS NULL";
      if (threadRootId) msgBinds.push(threadRootId);
      if (before !== undefined) { filterSql += " AND m.message_number < ?"; msgBinds.push(before); }
      msgBinds.push(PAGE_SIZE + 1);
      const [convRes, msgRes] = await binding.batch([
        this.summariesStmt(binding, scope, id),
        binding
          .prepare(
            `${MESSAGE_SELECT_SQL} FROM chat_messages m
             JOIN chat_conversations c ON c.workspace_id = m.workspace_id AND c.id = m.conversation_id
             WHERE m.workspace_id = ? AND m.conversation_id = ? AND ${visibleConvGuard("c")} ${filterSql}
             ORDER BY m.message_number DESC LIMIT ?`,
          )
          .bind(...msgBinds),
      ]);
      const [conversation] = this.mapConversations((convRes?.results ?? []) as RawConversationRow[]);
      if (!conversation) return null;
      const rawRows = (msgRes?.results ?? []) as RawMessageRow[];
      const messages = await hydrateMessages(binding, scope.workspaceId, id, scope.userId, rawRows.slice(0, PAGE_SIZE).reverse());
      return { conversation, messages, before: rawRows.length > PAGE_SIZE ? (messages[0]?.number ?? null) : null };
    });
  }

  sync(id: string | undefined, after: number): Promise<ChatSync> {
    return runForAgency(this.tenant, this.workspaceId, async (_db, scope, binding) => {
      const stmts: D1PreparedStatement[] = [
        this.summariesStmt(binding, scope),
        this.unreadMentionsStmt(binding, scope),
      ];
      if (id) {
        stmts.push(
          binding
            .prepare(
              `${MESSAGE_SELECT_SQL} FROM chat_messages m
               JOIN chat_conversations c ON c.workspace_id = m.workspace_id AND c.id = m.conversation_id
               WHERE m.workspace_id = ? AND m.conversation_id = ? AND m.change_number > ? AND ${visibleConvGuard("c")}
               ORDER BY m.change_number ASC LIMIT ?`,
            )
            .bind(scope.workspaceId, id, after, scope.userId, PAGE_SIZE + 1),
          binding
            .prepare(
              `SELECT t.user_id AS userId FROM chat_typing t
               JOIN chat_conversations c ON c.workspace_id = t.workspace_id AND c.id = t.conversation_id
               WHERE t.workspace_id = ? AND t.conversation_id = ? AND t.user_id <> ? AND t.expires_at > ? AND ${visibleConvGuard("c")}
               ORDER BY t.updated_at ASC, t.user_id ASC`,
            )
            .bind(scope.workspaceId, id, scope.userId, isoNow(), scope.userId),
        );
      }
      const [convRes, mentionsRes, msgRes, typingRes] = await binding.batch(stmts);
      const conversations = this.mapConversations((convRes?.results ?? []) as RawConversationRow[]);
      const unreadMentions = this.mapUnreadMentions((mentionsRes?.results ?? []) as RawUnreadMentionRow[]);
      if (!id || !conversations.some((entry) => entry.id === id)) {
        return { conversations, conversationAvailable: !id, changes: [], after, hasMore: false, reactions: {}, typingUserIds: [], unreadMentions };
      }
      const rawRows = (msgRes?.results ?? []) as RawMessageRow[];
      const changes = await hydrateMessages(binding, scope.workspaceId, id, scope.userId, rawRows.slice(0, PAGE_SIZE));
      return {
        conversations, conversationAvailable: true, changes, after: changes.at(-1)?.change ?? after, hasMore: rawRows.length > PAGE_SIZE,
        reactions: Object.fromEntries(changes.map((entry) => [entry.id, entry.reactions ?? []])),
        typingUserIds: ((typingRes?.results ?? []) as Array<{ userId: string }>).map((r) => r.userId),
        unreadMentions,
      };
    });
  }

  ensureGeneral(): Promise<string> {
    return runForAgency(this.tenant, this.workspaceId, async (_db, scope, binding) => {
      const candidateId = crypto.randomUUID(), ts = isoNow();
      const [, selectRes] = await binding.batch([
        binding.prepare(
          `INSERT OR IGNORE INTO chat_conversations (workspace_id, id, kind, slug, created_at)
           SELECT ?, ?, 'channel', 'general', ?
           WHERE EXISTS (SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id WHERE m.workspace_id = ? AND m.user_id = ? AND w.kind = 'agency')`,
        ).bind(scope.workspaceId, candidateId, ts, scope.workspaceId, scope.userId),
        binding.prepare(
          `SELECT c.id FROM chat_conversations c WHERE c.workspace_id = ? AND c.slug = 'general'
             AND EXISTS (SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id WHERE m.workspace_id = c.workspace_id AND m.user_id = ? AND w.kind = 'agency') LIMIT 1`,
        ).bind(scope.workspaceId, scope.userId),
      ]);
      const id = (selectRes?.results?.[0] as { id?: string } | undefined)?.id;
      if (!id) throw new ChatAccessError();
      return id;
    });
  }

  command(input: ChatCommand): Promise<ChatCommandResult> {
    if (input.workspaceId.trim().toLowerCase() !== this.workspaceId.trim().toLowerCase()) return Promise.reject(new ChatAccessError());
    return runForAgency(this.tenant, this.workspaceId, async (_db, scope, binding) => {
      switch (input.kind) {
        case "openDirect": return this.openDirect(binding, scope, input.recipientId);
        case "createChannel": return this.createChannel(binding, scope, input.slug);
        case "renameChannel": return this.renameChannel(binding, scope, input.conversationId, input.slug);
        case "archiveChannel": return this.archiveChannel(binding, scope, input.conversationId);
        case "send": return this.sendMessage(binding, scope, input);
        case "edit": return this.editMessage(binding, scope, input.conversationId, input.messageId, input.body);
        case "remove": return this.removeMessage(binding, scope, input.conversationId, input.messageId);
        case "read": return this.markRead(binding, scope, input.conversationId, input.through);
        case "toggleReaction": return this.toggleReaction(binding, scope, input.conversationId, input.messageId, input.emoji);
        case "typing": return this.setTyping(binding, scope, input.conversationId);
        case "markMentionsRead": return this.markMentionsRead(binding, scope, input.conversationId, input.upToNumber);
      }
    });
  }

  private async openDirect(binding: D1Database, scope: TenantScope, recipientId: string): Promise<ChatCommandResult> {
    if (!recipientId || recipientId === scope.userId) throw new ChatRequestError("invalid");
    if (!canWriteRole(scope.role)) throw new ChatAccessError();
    const [lowId, highId] = scope.userId < recipientId ? [scope.userId, recipientId] : [recipientId, scope.userId];
    const candidateId = crypto.randomUUID(), ts = isoNow();
    const writersGuard = `(SELECT count(*) FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id WHERE m.workspace_id = ? AND w.kind = 'agency' AND m.user_id IN (?, ?) AND m.role IN ('owner', 'admin', 'editor')) = 2`;
    const [, selectRes] = await binding.batch([
      binding.prepare(`INSERT OR IGNORE INTO chat_conversations (workspace_id, id, kind, member_low, member_high, created_at) SELECT ?, ?, 'direct', ?, ?, ? WHERE ${writersGuard}`)
        .bind(scope.workspaceId, candidateId, lowId, highId, ts, scope.workspaceId, lowId, highId),
      binding.prepare(`SELECT id FROM chat_conversations WHERE workspace_id = ? AND kind = 'direct' AND member_low = ? AND member_high = ? AND ${writersGuard} LIMIT 1`)
        .bind(scope.workspaceId, lowId, highId, scope.workspaceId, lowId, highId),
    ]);
    const id = (selectRes?.results?.[0] as { id?: string } | undefined)?.id;
    if (!id) throw new ChatAccessError();
    return { conversationId: id };
  }

  private validateChannelSlug(rawSlug: string): string {
    const slug = rawSlug.trim().toLowerCase();
    if (!slug || slug.length > 48 || !CHANNEL_SLUG_RE.test(slug) || slug === "general") throw new ChatRequestError("invalid");
    return slug;
  }

  private async createChannel(binding: D1Database, scope: TenantScope, rawSlug: string): Promise<ChatCommandResult> {
    if (!canManageChannelRole(scope.role)) throw new ChatAccessError();
    const slug = this.validateChannelSlug(rawSlug), id = crypto.randomUUID(), ts = isoNow();
    try {
      const res = await binding.prepare(
        `INSERT INTO chat_conversations (workspace_id, id, kind, slug, created_at) SELECT ?, ?, 'channel', ?, ?
         WHERE EXISTS (SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id WHERE m.workspace_id = ? AND m.user_id = ? AND w.kind = 'agency' AND m.role IN ('owner', 'admin')) RETURNING id`,
      ).bind(scope.workspaceId, id, slug, ts, scope.workspaceId, scope.userId).all<{ id: string }>();
      if (!res.results[0]?.id) throw new ChatAccessError();
      return { conversationId: res.results[0].id };
    } catch (err) {
      if (err instanceof ChatAccessError || err instanceof ChatRequestError) throw err;
      const msg = errorText(err);
      if (msg.includes("UNIQUE constraint failed")) throw new ChatRequestError("conflict");
      if (msg.includes("CHECK constraint failed")) throw new ChatRequestError("invalid");
      throw err;
    }
  }

  private async renameChannel(binding: D1Database, scope: TenantScope, conversationId: string, rawSlug: string): Promise<ChatCommandResult> {
    if (!canManageChannelRole(scope.role)) throw new ChatAccessError();
    const slug = this.validateChannelSlug(rawSlug);
    try {
      const res = await binding.prepare(
        `UPDATE chat_conversations SET slug = ?
         WHERE workspace_id = ? AND id = ? AND kind = 'channel' AND slug <> 'general' AND archived_at IS NULL
           AND EXISTS (SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id WHERE m.workspace_id = chat_conversations.workspace_id AND m.user_id = ? AND w.kind = 'agency' AND m.role IN ('owner', 'admin'))
         RETURNING id`,
      ).bind(slug, scope.workspaceId, conversationId, scope.userId).all<{ id: string }>();
      if (!res.results.length) throw new ChatAccessError();
      return { conversationId };
    } catch (err) {
      if (err instanceof ChatAccessError || err instanceof ChatRequestError) throw err;
      const msg = errorText(err);
      if (msg.includes("UNIQUE constraint failed")) throw new ChatRequestError("conflict");
      if (msg.includes("CHECK constraint failed")) throw new ChatRequestError("invalid");
      throw err;
    }
  }

  private async archiveChannel(binding: D1Database, scope: TenantScope, conversationId: string): Promise<ChatCommandResult> {
    if (!canManageChannelRole(scope.role)) throw new ChatAccessError();
    const res = await binding.prepare(
      `UPDATE chat_conversations SET archived_at = COALESCE(archived_at, ?)
       WHERE workspace_id = ? AND id = ? AND kind = 'channel' AND slug <> 'general'
         AND EXISTS (SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id WHERE m.workspace_id = chat_conversations.workspace_id AND m.user_id = ? AND w.kind = 'agency' AND m.role IN ('owner', 'admin'))
       RETURNING id`,
    ).bind(isoNow(), scope.workspaceId, conversationId, scope.userId).all<{ id: string }>();
    if (!res.results.length) throw new ChatAccessError();
    return { conversationId };
  }

  private async sendMessage(binding: D1Database, scope: TenantScope, input: Extract<ChatCommand, { kind: "send" }>): Promise<ChatCommandResult> {
    if (!canWriteRole(scope.role)) throw new ChatAccessError();
    if (!isValidMessageBody(input.body)) throw new ChatRequestError("invalid");
    const rawMentions = input.mentionedUserIds ?? [];
    if (rawMentions.some((u) => typeof u !== "string" || !u.trim())) throw new ChatRequestError("invalid");
    const mentionedIds = [...new Set(rawMentions)];
    if (mentionedIds.length > MAX_MENTIONS_PER_MESSAGE) throw new ChatRequestError("invalid");

    const replyToId = input.replyToId ?? null, threadRootId = input.threadRootId ?? null;
    const nowMs = Date.now(), sentAt = isoNow(nowMs), oneMinuteAgo = isoNow(nowMs - 60_000), newMessageId = crypto.randomUUID();
    const clauses: string[] = [
      "workspace_id = ?", "id = ?", writableConvGuard("chat_conversations"),
      "NOT EXISTS (SELECT 1 FROM chat_messages r WHERE r.workspace_id = chat_conversations.workspace_id AND r.conversation_id = chat_conversations.id AND r.author_id = ? AND r.retry_key = ?)",
      `(SELECT count(*) FROM chat_messages q WHERE q.workspace_id = chat_conversations.workspace_id AND q.author_id = ? AND q.created_at > ?) < ${MAX_MESSAGES_PER_MINUTE}`,
    ];
    const binds: unknown[] = [threadRootId ? 2 : 1, scope.workspaceId, input.conversationId, scope.userId, scope.userId, input.retryKey, scope.userId, oneMinuteAgo];
    if (replyToId) {
      clauses.push("EXISTS (SELECT 1 FROM chat_messages rp WHERE rp.workspace_id = chat_conversations.workspace_id AND rp.conversation_id = chat_conversations.id AND rp.id = ? AND rp.deleted_at IS NULL)");
      binds.push(replyToId);
    }
    if (threadRootId) {
      clauses.push("EXISTS (SELECT 1 FROM chat_messages tr WHERE tr.workspace_id = chat_conversations.workspace_id AND tr.conversation_id = chat_conversations.id AND tr.id = ? AND tr.thread_root_id IS NULL AND tr.deleted_at IS NULL)");
      binds.push(threadRootId);
    }
    if (mentionedIds.length > 0) {
      const ph = mentionedIds.map(() => "?").join(", ");
      clauses.push(`(SELECT count(*) FROM workspace_members mm WHERE mm.workspace_id = chat_conversations.workspace_id AND mm.user_id IN (${ph}) AND (chat_conversations.kind = 'channel' OR mm.user_id IN (chat_conversations.member_low, chat_conversations.member_high))) = ?`);
      binds.push(...mentionedIds, mentionedIds.length);
    }

    const stmts: D1PreparedStatement[] = [
      binding.prepare(`UPDATE chat_conversations SET last_message_number = last_message_number + 1, last_change_number = last_change_number + ? WHERE ${clauses.join(" AND ")} RETURNING last_message_number`).bind(...binds),
    ];
    if (threadRootId) {
      stmts.push(
        binding.prepare(
          `UPDATE chat_messages SET thread_reply_count = thread_reply_count + 1, thread_last_reply_at = ?,
             change_number = (SELECT c.last_change_number - 1 FROM chat_conversations c WHERE c.workspace_id = chat_messages.workspace_id AND c.id = chat_messages.conversation_id)
           WHERE workspace_id = ? AND conversation_id = ? AND id = ?
             AND EXISTS (SELECT 1 FROM chat_conversations c WHERE c.workspace_id = chat_messages.workspace_id AND c.id = chat_messages.conversation_id AND ${UNALLOCATED_MESSAGE_GUARD_SQL})`,
        ).bind(sentAt, scope.workspaceId, input.conversationId, threadRootId),
      );
    }
    const insertIdx = stmts.length;
    stmts.push(
      binding.prepare(
        `INSERT INTO chat_messages (workspace_id, conversation_id, id, author_id, retry_key, message_number, change_number, body, reply_to_id, thread_root_id, created_at)
         SELECT c.workspace_id, c.id, ?, ?, ?, c.last_message_number, c.last_change_number, ?, ?, ?, ?
         FROM chat_conversations c WHERE c.workspace_id = ? AND c.id = ? AND ${UNALLOCATED_MESSAGE_GUARD_SQL} RETURNING id`,
      ).bind(newMessageId, scope.userId, input.retryKey, input.body, replyToId, threadRootId, sentAt, scope.workspaceId, input.conversationId),
    );
    if (mentionedIds.length > 0) {
      const unionSql = mentionedIds.map(() => "SELECT ? AS uid").join(" UNION ALL ");
      stmts.push(
        binding.prepare(
          `INSERT INTO chat_mentions (workspace_id, conversation_id, message_id, mentioned_user_id, created_at)
           SELECT m.workspace_id, m.conversation_id, m.id, v.uid, ? FROM chat_messages m CROSS JOIN (${unionSql}) v
           WHERE m.workspace_id = ? AND m.conversation_id = ? AND m.id = ?`,
        ).bind(sentAt, ...mentionedIds, scope.workspaceId, input.conversationId, newMessageId),
      );
    }

    const results = await binding.batch(stmts);
    let resolvedId = (results[insertIdx]?.results?.[0] as { id?: string } | undefined)?.id;
    if (!resolvedId) {
      if (!(await isConversationWritable(binding, scope.workspaceId, input.conversationId, scope.userId))) throw new ChatAccessError();
      const existing = await binding
        .prepare("SELECT id FROM chat_messages WHERE workspace_id = ? AND conversation_id = ? AND author_id = ? AND retry_key = ? LIMIT 1")
        .bind(scope.workspaceId, input.conversationId, scope.userId, input.retryKey).first<{ id: string }>();
      if (existing?.id) {
        resolvedId = existing.id;
      } else {
        const rate = await binding.prepare("SELECT count(*) AS n FROM chat_messages WHERE workspace_id = ? AND author_id = ? AND created_at > ?")
          .bind(scope.workspaceId, scope.userId, oneMinuteAgo).first<{ n: number }>();
        if ((rate?.n ?? 0) >= MAX_MESSAGES_PER_MINUTE) throw new ChatRequestError("rate-limit");
        throw new ChatRequestError("invalid");
      }
    }
    const row = await binding.prepare(
      `${MESSAGE_SELECT_SQL} FROM chat_messages m
       JOIN chat_conversations c ON c.workspace_id = m.workspace_id AND c.id = m.conversation_id
       WHERE m.workspace_id = ? AND m.conversation_id = ? AND m.id = ? AND ${visibleConvGuard("c")} LIMIT 1`,
    ).bind(scope.workspaceId, input.conversationId, resolvedId, scope.userId).first<RawMessageRow>();
    if (!row) throw new ChatAccessError();
    const [hydrated] = await hydrateMessages(binding, scope.workspaceId, input.conversationId, scope.userId, [row]);
    return { conversationId: input.conversationId, message: hydrated! };
  }

  private async editMessage(binding: D1Database, scope: TenantScope, conversationId: string, messageId: string, body: string): Promise<ChatCommandResult> {
    if (!canWriteRole(scope.role)) throw new ChatAccessError();
    if (!isValidMessageBody(body)) throw new ChatRequestError("invalid");
    const nowMs = Date.now(), nowTs = isoNow(nowMs), cooldownCutoff = isoNow(nowMs - EDIT_COOLDOWN_MS);
    const [, msgRes] = await binding.batch([
      binding.prepare(
        `UPDATE chat_conversations SET last_change_number = last_change_number + 1
         WHERE workspace_id = ? AND id = ? AND ${writableConvGuard("chat_conversations")}
           AND EXISTS (SELECT 1 FROM chat_messages m WHERE m.workspace_id = chat_conversations.workspace_id AND m.conversation_id = chat_conversations.id AND m.id = ? AND m.author_id = ? AND m.deleted_at IS NULL AND (m.edited_at IS NULL OR m.edited_at <= ?))
         RETURNING last_change_number`,
      ).bind(scope.workspaceId, conversationId, scope.userId, messageId, scope.userId, cooldownCutoff),
      binding.prepare(
        `UPDATE chat_messages SET body = ?, edited_at = ?,
           change_number = (SELECT c.last_change_number FROM chat_conversations c WHERE c.workspace_id = chat_messages.workspace_id AND c.id = chat_messages.conversation_id)
         WHERE workspace_id = ? AND conversation_id = ? AND id = ? AND author_id = ? AND deleted_at IS NULL
           AND EXISTS (SELECT 1 FROM chat_conversations c WHERE c.workspace_id = chat_messages.workspace_id AND c.id = chat_messages.conversation_id AND ${UNALLOCATED_CHANGE_GUARD_SQL})
         RETURNING id`,
      ).bind(body, nowTs, scope.workspaceId, conversationId, messageId, scope.userId),
    ]);
    if (!msgRes?.results?.length) {
      if (await isConversationWritable(binding, scope.workspaceId, conversationId, scope.userId)) {
        const cooled = await binding
          .prepare("SELECT 1 AS ok FROM chat_messages WHERE workspace_id = ? AND conversation_id = ? AND id = ? AND author_id = ? AND deleted_at IS NULL AND edited_at > ? LIMIT 1")
          .bind(scope.workspaceId, conversationId, messageId, scope.userId, cooldownCutoff).first<{ ok: number }>();
        if (cooled) throw new ChatRequestError("rate-limit");
      }
      throw new ChatAccessError();
    }
    return { conversationId };
  }

  private async removeMessage(binding: D1Database, scope: TenantScope, conversationId: string, messageId: string): Promise<ChatCommandResult> {
    if (!canWriteRole(scope.role)) throw new ChatAccessError();
    const nowTs = isoNow();
    const cleanupStmts = MESSAGE_CLEANUP_TABLES.map((tbl) =>
      binding.prepare(
        `DELETE FROM ${tbl} WHERE workspace_id = ? AND conversation_id = ? AND message_id = ?
           AND EXISTS (SELECT 1 FROM chat_messages m WHERE m.workspace_id = ? AND m.conversation_id = ? AND m.id = ? AND m.author_id = ? AND m.deleted_at IS NOT NULL)`,
      ).bind(scope.workspaceId, conversationId, messageId, scope.workspaceId, conversationId, messageId, scope.userId),
    );
    const [, msgRes] = await binding.batch([
      binding.prepare(
        `UPDATE chat_conversations SET last_change_number = last_change_number + (
           CASE WHEN EXISTS (SELECT 1 FROM chat_messages m WHERE m.workspace_id = chat_conversations.workspace_id AND m.conversation_id = chat_conversations.id AND m.id = ? AND m.thread_root_id IS NOT NULL) THEN 2 ELSE 1 END)
         WHERE workspace_id = ? AND id = ? AND ${writableConvGuard("chat_conversations")}
           AND EXISTS (SELECT 1 FROM chat_messages m WHERE m.workspace_id = chat_conversations.workspace_id AND m.conversation_id = chat_conversations.id AND m.id = ? AND m.author_id = ? AND m.deleted_at IS NULL)
         RETURNING last_change_number`,
      ).bind(messageId, scope.workspaceId, conversationId, scope.userId, messageId, scope.userId),
      binding.prepare(
        `UPDATE chat_messages SET body = NULL, deleted_at = ?,
           change_number = (SELECT CASE WHEN chat_messages.thread_root_id IS NOT NULL THEN c.last_change_number - 1 ELSE c.last_change_number END FROM chat_conversations c WHERE c.workspace_id = chat_messages.workspace_id AND c.id = chat_messages.conversation_id)
         WHERE workspace_id = ? AND conversation_id = ? AND id = ? AND author_id = ? AND deleted_at IS NULL
           AND EXISTS (SELECT 1 FROM chat_conversations c WHERE c.workspace_id = chat_messages.workspace_id AND c.id = chat_messages.conversation_id AND ${UNALLOCATED_CHANGE_GUARD_SQL})
         RETURNING id`,
      ).bind(nowTs, scope.workspaceId, conversationId, messageId, scope.userId),
      ...cleanupStmts,
      binding.prepare(
        `UPDATE chat_messages SET thread_reply_count = MAX(thread_reply_count - 1, 0),
           thread_last_reply_at = (SELECT MAX(r.created_at) FROM chat_messages r WHERE r.workspace_id = chat_messages.workspace_id AND r.conversation_id = chat_messages.conversation_id AND r.thread_root_id = chat_messages.id AND r.deleted_at IS NULL),
           change_number = (SELECT c.last_change_number FROM chat_conversations c WHERE c.workspace_id = chat_messages.workspace_id AND c.id = chat_messages.conversation_id)
         WHERE workspace_id = ? AND conversation_id = ?
           AND id = (SELECT m.thread_root_id FROM chat_messages m WHERE m.workspace_id = ? AND m.conversation_id = ? AND m.id = ? AND m.deleted_at IS NOT NULL AND m.thread_root_id IS NOT NULL)
           AND EXISTS (SELECT 1 FROM chat_conversations c WHERE c.workspace_id = chat_messages.workspace_id AND c.id = chat_messages.conversation_id AND ${UNALLOCATED_CHANGE_GUARD_SQL})`,
      ).bind(scope.workspaceId, conversationId, scope.workspaceId, conversationId, messageId),
    ]);
    if (!msgRes?.results?.length) throw new ChatAccessError();
    return { conversationId };
  }

  private async markRead(binding: D1Database, scope: TenantScope, conversationId: string, through: number): Promise<ChatCommandResult> {
    if (!Number.isInteger(through) || through <= 0) {
      if (!(await isConversationVisible(binding, scope.workspaceId, conversationId, scope.userId))) throw new ChatAccessError();
      throw new ChatRequestError("invalid");
    }
    const res = await binding.prepare(
      `INSERT INTO chat_reads (workspace_id, conversation_id, user_id, message_number)
       SELECT c.workspace_id, c.id, ?, ? FROM chat_conversations c
       WHERE c.workspace_id = ? AND c.id = ? AND ${visibleConvGuard("c")}
         AND EXISTS (SELECT 1 FROM chat_messages m WHERE m.workspace_id = c.workspace_id AND m.conversation_id = c.id AND m.message_number = ?)
       ON CONFLICT (workspace_id, conversation_id, user_id) DO UPDATE SET message_number = MAX(chat_reads.message_number, excluded.message_number)
       RETURNING message_number AS through`,
    ).bind(scope.userId, through, scope.workspaceId, conversationId, scope.userId, through).all<{ through: number }>();
    const persisted = res.results[0]?.through;
    if (persisted === undefined) {
      if (!(await isConversationVisible(binding, scope.workspaceId, conversationId, scope.userId))) throw new ChatAccessError();
      throw new ChatRequestError("invalid");
    }
    return { conversationId, through: persisted };
  }

  private async toggleReaction(binding: D1Database, scope: TenantScope, conversationId: string, messageId: string, rawEmoji: string): Promise<ChatCommandResult> {
    if (!canWriteRole(scope.role)) throw new ChatAccessError();
    const emoji = typeof rawEmoji === "string" ? rawEmoji.trim() : "";
    if (!isValidReactionEmoji(emoji)) {
      if (!(await isConversationWritable(binding, scope.workspaceId, conversationId, scope.userId))) throw new ChatAccessError();
      throw new ChatRequestError("invalid");
    }
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const nowMs = Date.now(), nowTs = isoNow(nowMs), bucket = Math.floor(nowMs / 60_000);
      const existing = await binding
        .prepare("SELECT 1 AS ok FROM chat_reactions WHERE workspace_id = ? AND conversation_id = ? AND message_id = ? AND user_id = ? AND emoji = ? LIMIT 1")
        .bind(scope.workspaceId, conversationId, messageId, scope.userId, emoji).first<{ ok: number }>();
      const wantAdd = !existing;
      const presenceClause = `${wantAdd ? "NOT " : ""}EXISTS (SELECT 1 FROM chat_reactions r WHERE r.workspace_id = chat_conversations.workspace_id AND r.conversation_id = chat_conversations.id AND r.message_id = ? AND r.user_id = ? AND r.emoji = ?)`;
      const mutateStmt = wantAdd
        ? binding.prepare(`INSERT INTO chat_reactions (workspace_id, conversation_id, message_id, user_id, emoji, created_at) SELECT c.workspace_id, c.id, ?, ?, ?, ? FROM chat_conversations c WHERE c.workspace_id = ? AND c.id = ? AND ${UNALLOCATED_CHANGE_GUARD_SQL} RETURNING emoji`)
            .bind(messageId, scope.userId, emoji, nowTs, scope.workspaceId, conversationId)
        : binding.prepare(`DELETE FROM chat_reactions WHERE workspace_id = ? AND conversation_id = ? AND message_id = ? AND user_id = ? AND emoji = ? AND EXISTS (SELECT 1 FROM chat_conversations c WHERE c.workspace_id = chat_reactions.workspace_id AND c.id = chat_reactions.conversation_id AND ${UNALLOCATED_CHANGE_GUARD_SQL}) RETURNING emoji`)
            .bind(scope.workspaceId, conversationId, messageId, scope.userId, emoji);

      const [, reactRes] = await binding.batch([
        binding.prepare(
          `UPDATE chat_conversations SET last_change_number = last_change_number + 1
           WHERE workspace_id = ? AND id = ? AND ${writableConvGuard("chat_conversations")}
             AND EXISTS (SELECT 1 FROM chat_messages m WHERE m.workspace_id = chat_conversations.workspace_id AND m.conversation_id = chat_conversations.id AND m.id = ? AND m.deleted_at IS NULL)
             AND COALESCE((SELECT q.n FROM chat_quotas q WHERE q.workspace_id = chat_conversations.workspace_id AND q.user_id = ? AND q.kind = 'reaction' AND q.bucket = ?), 0) < ${MAX_REACTION_OPS_PER_MINUTE}
             AND ${presenceClause}
           RETURNING last_change_number`,
        ).bind(scope.workspaceId, conversationId, scope.userId, messageId, scope.userId, bucket, messageId, scope.userId, emoji),
        mutateStmt,
        binding.prepare(
          `INSERT INTO chat_quotas (workspace_id, user_id, kind, bucket, n)
           SELECT c.workspace_id, ?, 'reaction', ?, 1 FROM chat_conversations c WHERE c.workspace_id = ? AND c.id = ? AND ${UNALLOCATED_CHANGE_GUARD_SQL}
           ON CONFLICT (workspace_id, user_id, kind) DO UPDATE SET bucket = excluded.bucket, n = CASE WHEN chat_quotas.bucket = excluded.bucket THEN chat_quotas.n + 1 ELSE 1 END`,
        ).bind(scope.userId, bucket, scope.workspaceId, conversationId),
        binding.prepare(
          `UPDATE chat_messages SET change_number = (SELECT c.last_change_number FROM chat_conversations c WHERE c.workspace_id = chat_messages.workspace_id AND c.id = chat_messages.conversation_id)
           WHERE workspace_id = ? AND conversation_id = ? AND id = ? AND deleted_at IS NULL
             AND EXISTS (SELECT 1 FROM chat_conversations c WHERE c.workspace_id = chat_messages.workspace_id AND c.id = chat_messages.conversation_id AND ${UNALLOCATED_CHANGE_GUARD_SQL}) RETURNING id`,
        ).bind(scope.workspaceId, conversationId, messageId),
      ]);
      if (reactRes?.results?.length) return { conversationId, added: wantAdd };
      if (!(await isConversationWritable(binding, scope.workspaceId, conversationId, scope.userId))) throw new ChatAccessError();
      const quota = await binding.prepare("SELECT n FROM chat_quotas WHERE workspace_id = ? AND user_id = ? AND kind = 'reaction' AND bucket = ? LIMIT 1")
        .bind(scope.workspaceId, scope.userId, bucket).first<{ n: number }>();
      if ((quota?.n ?? 0) >= MAX_REACTION_OPS_PER_MINUTE) throw new ChatRequestError("rate-limit");
      const msg = await binding.prepare("SELECT 1 AS ok FROM chat_messages WHERE workspace_id = ? AND conversation_id = ? AND id = ? AND deleted_at IS NULL LIMIT 1")
        .bind(scope.workspaceId, conversationId, messageId).first<{ ok: number }>();
      if (!msg) throw new ChatAccessError();
    }
    throw new ChatAccessError();
  }

  private async setTyping(binding: D1Database, scope: TenantScope, conversationId: string): Promise<ChatCommandResult> {
    if (!canWriteRole(scope.role)) throw new ChatAccessError();
    const nowMs = Date.now(), nowTs = isoNow(nowMs), cooldownCutoff = isoNow(nowMs - TYPING_COOLDOWN_MS), expiresAt = isoNow(nowMs + TYPING_TTL_MS);
    const res = await binding.prepare(
      `INSERT INTO chat_typing (workspace_id, conversation_id, user_id, updated_at, expires_at)
       SELECT c.workspace_id, c.id, ?, ?, ? FROM chat_conversations c
       WHERE c.workspace_id = ? AND c.id = ? AND ${writableConvGuard("c")}
         AND NOT EXISTS (SELECT 1 FROM chat_typing t WHERE t.workspace_id = c.workspace_id AND t.conversation_id = c.id AND t.user_id = ? AND t.updated_at > ?)
       ON CONFLICT (workspace_id, conversation_id, user_id) DO UPDATE SET updated_at = excluded.updated_at, expires_at = excluded.expires_at
       RETURNING expires_at AS expiresAt`,
    ).bind(scope.userId, nowTs, expiresAt, scope.workspaceId, conversationId, scope.userId, scope.userId, cooldownCutoff).all<{ expiresAt: string }>();
    if (!res.results[0]?.expiresAt) {
      if (await isConversationWritable(binding, scope.workspaceId, conversationId, scope.userId)) throw new ChatRequestError("rate-limit");
      throw new ChatAccessError();
    }
    return { conversationId, expiresAt: toIso(res.results[0].expiresAt) };
  }

  private async markMentionsRead(binding: D1Database, scope: TenantScope, conversationId: string, upToNumber?: number): Promise<ChatCommandResult> {
    if (upToNumber !== undefined && (!Number.isInteger(upToNumber) || upToNumber <= 0)) {
      if (!(await isConversationVisible(binding, scope.workspaceId, conversationId, scope.userId))) throw new ChatAccessError();
      throw new ChatRequestError("invalid");
    }
    const nowMs = Date.now(), nowTs = isoNow(nowMs), bucket = Math.floor(nowMs / 60_000);
    const [clearedRes, quotaRes] = await binding.batch([
      binding.prepare(
        `UPDATE chat_mentions SET read_at = ?
         WHERE workspace_id = ? AND conversation_id = ? AND mentioned_user_id = ? AND read_at IS NULL
           AND EXISTS (SELECT 1 FROM chat_conversations c WHERE c.workspace_id = chat_mentions.workspace_id AND c.id = chat_mentions.conversation_id AND ${visibleConvGuard("c")})
           AND EXISTS (SELECT 1 FROM chat_messages msg WHERE msg.workspace_id = chat_mentions.workspace_id AND msg.conversation_id = chat_mentions.conversation_id AND msg.id = chat_mentions.message_id AND msg.deleted_at IS NULL AND (? IS NULL OR msg.message_number <= ?))
           AND COALESCE((SELECT q.n FROM chat_quotas q WHERE q.workspace_id = chat_mentions.workspace_id AND q.user_id = ? AND q.kind = 'mention_read' AND q.bucket = ?), 0) < ${MAX_MENTION_READ_OPS_PER_MINUTE}
         RETURNING message_id`,
      ).bind(nowTs, scope.workspaceId, conversationId, scope.userId, scope.userId, upToNumber ?? null, upToNumber ?? null, scope.userId, bucket),
      binding.prepare(
        `INSERT INTO chat_quotas (workspace_id, user_id, kind, bucket, n)
         SELECT c.workspace_id, ?, 'mention_read', ?, 1 FROM chat_conversations c
         WHERE c.workspace_id = ? AND c.id = ? AND ${visibleConvGuard("c")}
           AND COALESCE((SELECT q.n FROM chat_quotas q WHERE q.workspace_id = c.workspace_id AND q.user_id = ? AND q.kind = 'mention_read' AND q.bucket = ?), 0) < ${MAX_MENTION_READ_OPS_PER_MINUTE}
         ON CONFLICT (workspace_id, user_id, kind) DO UPDATE SET bucket = excluded.bucket, n = CASE WHEN chat_quotas.bucket = excluded.bucket THEN chat_quotas.n + 1 ELSE 1 END
         RETURNING n`,
      ).bind(scope.userId, bucket, scope.workspaceId, conversationId, scope.userId, scope.userId, bucket),
    ]);
    if (!quotaRes?.results?.length) {
      if (!(await isConversationVisible(binding, scope.workspaceId, conversationId, scope.userId))) throw new ChatAccessError();
      throw new ChatRequestError("rate-limit");
    }
    return { conversationId, cleared: clearedRes?.results?.length ?? 0 };
  }

  directory(): Promise<ChatParticipant[]> {
    return runForAgency(this.tenant, this.workspaceId, async (_db, scope, binding) => {
      const res = await binding.prepare(
        `SELECT m.user_id AS id, u.display_name AS displayName, m.role, p.status, COALESCE(u.has_avatar, 0) AS hasAvatar
         FROM workspace_members m LEFT JOIN user u ON u.id = m.user_id LEFT JOIN user_presence p ON p.user_id = m.user_id
         WHERE m.workspace_id = ? AND ${agencyMemberGuard("m.workspace_id")}
         ORDER BY m.created_at ASC, m.user_id ASC`,
      ).bind(scope.workspaceId, scope.userId).all<{ id: string; displayName: string | null; role: WorkspaceRole; status: "online" | "away" | "dnd" | null; hasAvatar: number }>();
      return res.results.map((r) => ({ id: r.id, name: normalizeDisplayName(r.displayName), role: r.role, status: r.status ?? null, hasAvatar: Boolean(r.hasAvatar) }));
    });
  }

  agencyExportMessages(): Promise<ChatMessage[]> {
    return runForAgency(this.tenant, this.workspaceId, async (_db, scope, binding) => {
      if (scope.role !== "owner") throw new ChatAccessError();
      const res = await binding.prepare(
        `SELECT m.id, m.conversation_id AS conversationId, m.author_id AS authorId, m.body,
                m.message_number AS number, m.change_number AS change, m.created_at AS sentAt, m.edited_at AS editedAt, m.deleted_at AS deletedAt
         FROM chat_messages m JOIN chat_conversations c ON c.workspace_id = m.workspace_id AND c.id = m.conversation_id
         WHERE m.workspace_id = ? AND m.deleted_at IS NULL
           AND EXISTS (SELECT 1 FROM workspace_members om JOIN workspaces w ON w.id = om.workspace_id WHERE om.workspace_id = m.workspace_id AND om.user_id = ? AND om.role = 'owner' AND w.kind = 'agency')
           AND (c.kind = 'channel' OR (c.kind = 'direct' AND ? IN (c.member_low, c.member_high)))
         ORDER BY m.created_at ASC, m.conversation_id ASC, m.message_number ASC`,
      ).bind(scope.workspaceId, scope.userId, scope.userId).all<RawMessageRow>();
      return res.results.map(mapExportMessage);
    });
  }
}

export class D1ChatAttachmentRepository {
  constructor(private readonly tenant: TenantDb, private readonly workspaceId: string) {}

  private ownsWritableMessageStmt(binding: D1Database, wsId: string, convId: string, msgId: string, actorId: string): D1PreparedStatement {
    return binding.prepare(
      `SELECT 1 AS ok FROM chat_messages m JOIN chat_conversations c ON c.workspace_id = m.workspace_id AND c.id = m.conversation_id
       WHERE m.workspace_id = ? AND m.conversation_id = ? AND m.id = ? AND m.author_id = ? AND m.deleted_at IS NULL AND ${writableConvGuard("c")} LIMIT 1`,
    ).bind(wsId, convId, msgId, actorId, actorId);
  }

  private async ownsWritableMessage(binding: D1Database, wsId: string, convId: string, msgId: string, actorId: string): Promise<boolean> {
    const row = await this.ownsWritableMessageStmt(binding, wsId, convId, msgId, actorId).first<{ ok: number }>();
    return Boolean(row);
  }

  listExpiredReservationPaths(conversationId: string, messageId: string): Promise<string[]> {
    return runForAgency(this.tenant, this.workspaceId, async (_db, scope, binding) => {
      const res = await binding.prepare(
        "SELECT quarantine_path AS quarantinePath, final_path AS finalPath FROM chat_attachment_reservations WHERE workspace_id = ? AND conversation_id = ? AND message_id = ? AND author_id = ? AND expires_at <= ?",
      ).bind(scope.workspaceId, conversationId, messageId, scope.userId, isoNow()).all<{ quarantinePath: string; finalPath: string }>();
      return [...new Set(res.results.flatMap((r) => [r.quarantinePath, r.finalPath]))];
    });
  }

  reserveAttachment(input: ReserveChatAttachmentInput): Promise<D1ChatAttachmentReservation> {
    return runForAgency(this.tenant, this.workspaceId, async (_db, scope, binding) => {
      if (!canWriteRole(scope.role)) throw new ChatAccessError();
      const validMeta = isValidFileName(input.fileName) && ALLOWED_ATTACHMENT_MIMES.has(input.mimeType)
        && Number.isInteger(input.byteSize) && input.byteSize >= 1 && input.byteSize <= MAX_ATTACHMENT_BYTES;
      if (!validMeta) {
        if (!(await this.ownsWritableMessage(binding, scope.workspaceId, input.conversationId, input.messageId, scope.userId))) throw new ChatAccessError();
        throw new ChatRequestError("invalid");
      }
      const id = crypto.randomUUID(), nowMs = Date.now(), nowTs = isoNow(nowMs), expiresAt = isoNow(nowMs + RESERVATION_TTL_MS);
      const quarantinePath = `quarantine/${scope.workspaceId}/${input.conversationId}/${id}`;
      const finalPath = `${scope.workspaceId}/${input.conversationId}/${id}`;
      const [, insRes] = await binding.batch([
        binding.prepare(
          `DELETE FROM chat_attachment_reservations WHERE workspace_id = ? AND conversation_id = ? AND message_id = ? AND expires_at <= ?
             AND EXISTS (SELECT 1 FROM chat_messages m JOIN chat_conversations c ON c.workspace_id = m.workspace_id AND c.id = m.conversation_id
               WHERE m.workspace_id = chat_attachment_reservations.workspace_id AND m.conversation_id = chat_attachment_reservations.conversation_id
                 AND m.id = chat_attachment_reservations.message_id AND m.author_id = ? AND m.deleted_at IS NULL AND ${writableConvGuard("c")})`,
        ).bind(scope.workspaceId, input.conversationId, input.messageId, nowTs, scope.userId, scope.userId),
        binding.prepare(
          `INSERT INTO chat_attachment_reservations (id, workspace_id, conversation_id, message_id, author_id, file_name, mime_type, byte_size, quarantine_path, final_path, expires_at)
           SELECT ?, m.workspace_id, m.conversation_id, m.id, ?, ?, ?, ?, ?, ?, ?
           FROM chat_messages m JOIN chat_conversations c ON c.workspace_id = m.workspace_id AND c.id = m.conversation_id
           WHERE m.workspace_id = ? AND m.conversation_id = ? AND m.id = ? AND m.author_id = ? AND m.deleted_at IS NULL AND ${writableConvGuard("c")}
             AND ((SELECT count(*) FROM chat_attachments a WHERE a.workspace_id = m.workspace_id AND a.conversation_id = m.conversation_id AND a.message_id = m.id)
               + (SELECT count(*) FROM chat_attachment_reservations r WHERE r.workspace_id = m.workspace_id AND r.conversation_id = m.conversation_id AND r.message_id = m.id AND r.expires_at > ?)) < ${MAX_ATTACHMENTS_PER_MESSAGE}
           RETURNING ${reservationCols()}`,
        ).bind(id, scope.userId, input.fileName, input.mimeType, input.byteSize, quarantinePath, finalPath, expiresAt, scope.workspaceId, input.conversationId, input.messageId, scope.userId, scope.userId, nowTs),
      ]);
      const row = (insRes?.results?.[0] ?? null) as D1ChatAttachmentReservation | null;
      if (!row) {
        if (!(await this.ownsWritableMessage(binding, scope.workspaceId, input.conversationId, input.messageId, scope.userId))) throw new ChatAccessError();
        throw new ChatRequestError("invalid");
      }
      return { ...row, expiresAt: toIso(row.expiresAt) };
    });
  }

  findActiveReservation(conversationId: string, messageId: string, reservationId: string): Promise<D1ChatAttachmentReservation | null> {
    return runForAgency(this.tenant, this.workspaceId, async (_db, scope, binding) => {
      if (!canWriteRole(scope.role)) return null;
      const row = await binding.prepare(
        `SELECT ${reservationCols("r.")} FROM chat_attachment_reservations r
         JOIN chat_messages m ON m.workspace_id = r.workspace_id AND m.conversation_id = r.conversation_id AND m.id = r.message_id
         JOIN chat_conversations c ON c.workspace_id = r.workspace_id AND c.id = r.conversation_id
         WHERE r.id = ? AND r.workspace_id = ? AND r.conversation_id = ? AND r.message_id = ? AND r.author_id = ? AND r.expires_at > ? AND m.author_id = ? AND m.deleted_at IS NULL AND ${writableConvGuard("c")} LIMIT 1`,
      ).bind(reservationId, scope.workspaceId, conversationId, messageId, scope.userId, isoNow(), scope.userId, scope.userId).first<D1ChatAttachmentReservation>();
      return row ? { ...row, expiresAt: toIso(row.expiresAt) } : null;
    });
  }

  confirmAttachment(input: ConfirmChatAttachmentInput): Promise<D1ChatAttachmentRecord> {
    return runForAgency(this.tenant, this.workspaceId, async (_db, scope, binding) => {
      if (!canWriteRole(scope.role)) throw new ChatAccessError();
      const validMeta = isValidFileName(input.fileName) && ALLOWED_ATTACHMENT_MIMES.has(input.mimeType)
        && Number.isInteger(input.byteSize) && input.byteSize >= 1 && input.byteSize <= MAX_ATTACHMENT_BYTES
        && isValidDimension(input.width) && isValidDimension(input.height);
      if (!validMeta) {
        if (!(await this.ownsWritableMessage(binding, scope.workspaceId, input.conversationId, input.messageId, scope.userId))) throw new ChatAccessError();
        throw new ChatRequestError("invalid");
      }
      const nowTs = isoNow(), objectPath = `${scope.workspaceId}/${input.conversationId}/${input.reservationId}`;
      const [, , insRes] = await binding.batch([
        binding.prepare(
          `UPDATE chat_conversations SET last_change_number = last_change_number + 1
           WHERE workspace_id = ? AND id = ? AND ${writableConvGuard("chat_conversations")}
             AND EXISTS (SELECT 1 FROM chat_messages m WHERE m.workspace_id = chat_conversations.workspace_id AND m.conversation_id = chat_conversations.id AND m.id = ? AND m.author_id = ? AND m.deleted_at IS NULL)
             AND (SELECT count(*) FROM chat_attachments a WHERE a.workspace_id = chat_conversations.workspace_id AND a.conversation_id = chat_conversations.id AND a.message_id = ?) < ${MAX_ATTACHMENTS_PER_MESSAGE}
             AND EXISTS (SELECT 1 FROM chat_attachment_reservations r WHERE r.id = ? AND r.workspace_id = chat_conversations.workspace_id AND r.conversation_id = chat_conversations.id AND r.message_id = ? AND r.author_id = ? AND r.expires_at > ?)
           RETURNING last_change_number`,
        ).bind(scope.workspaceId, input.conversationId, scope.userId, input.messageId, scope.userId, input.messageId, input.reservationId, input.messageId, scope.userId, nowTs),
        binding.prepare(
          `DELETE FROM chat_attachment_reservations WHERE id = ? AND workspace_id = ? AND conversation_id = ? AND message_id = ? AND author_id = ? AND expires_at > ?
             AND EXISTS (SELECT 1 FROM chat_conversations c WHERE c.workspace_id = chat_attachment_reservations.workspace_id AND c.id = chat_attachment_reservations.conversation_id AND ${UNALLOCATED_CHANGE_GUARD_SQL}) RETURNING id`,
        ).bind(input.reservationId, scope.workspaceId, input.conversationId, input.messageId, scope.userId, nowTs),
        binding.prepare(
          `INSERT INTO chat_attachments (workspace_id, conversation_id, message_id, id, object_path, file_name, mime_type, byte_size, width, height, created_at)
           SELECT c.workspace_id, c.id, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM chat_conversations c
           WHERE c.workspace_id = ? AND c.id = ? AND ${UNALLOCATED_CHANGE_GUARD_SQL} RETURNING ${attachmentCols()}`,
        ).bind(input.messageId, input.reservationId, objectPath, input.fileName, input.mimeType, input.byteSize, input.width, input.height, nowTs, scope.workspaceId, input.conversationId),
        binding.prepare(
          `UPDATE chat_messages SET change_number = (SELECT c.last_change_number FROM chat_conversations c WHERE c.workspace_id = chat_messages.workspace_id AND c.id = chat_messages.conversation_id)
           WHERE workspace_id = ? AND conversation_id = ? AND id = ? AND author_id = ? AND deleted_at IS NULL
             AND EXISTS (SELECT 1 FROM chat_conversations c WHERE c.workspace_id = chat_messages.workspace_id AND c.id = chat_messages.conversation_id AND ${UNALLOCATED_CHANGE_GUARD_SQL}) RETURNING change_number`,
        ).bind(scope.workspaceId, input.conversationId, input.messageId, scope.userId),
      ]);
      const row = (insRes?.results?.[0] ?? null) as D1ChatAttachmentRecord | null;
      if (!row) {
        if (!(await this.ownsWritableMessage(binding, scope.workspaceId, input.conversationId, input.messageId, scope.userId))) throw new ChatAccessError();
        throw new ChatRequestError("invalid");
      }
      return mapAttachmentRecord(row);
    });
  }

  deleteReservation(conversationId: string, messageId: string, reservationId: string): Promise<boolean> {
    return runForAgency(this.tenant, this.workspaceId, async (_db, scope, binding) => {
      const res = await binding
        .prepare("DELETE FROM chat_attachment_reservations WHERE id = ? AND workspace_id = ? AND conversation_id = ? AND message_id = ? AND author_id = ? RETURNING id")
        .bind(reservationId, scope.workspaceId, conversationId, messageId, scope.userId).all<{ id: string }>();
      return res.results.length > 0;
    });
  }

  listMessageAttachments(conversationId: string, messageId: string): Promise<D1ChatAttachmentRecord[]> {
    return runForAgency(this.tenant, this.workspaceId, async (_db, scope, binding) => {
      const [visibleMsgRes, attRes] = await binding.batch([
        binding.prepare(
          `SELECT 1 AS ok FROM chat_messages m JOIN chat_conversations c ON c.workspace_id = m.workspace_id AND c.id = m.conversation_id
           WHERE m.workspace_id = ? AND m.conversation_id = ? AND m.id = ? AND m.deleted_at IS NULL AND ${visibleConvGuard("c")} LIMIT 1`,
        ).bind(scope.workspaceId, conversationId, messageId, scope.userId),
        binding.prepare(
          `SELECT ${attachmentCols("a.")} FROM chat_attachments a
           JOIN chat_messages m ON m.workspace_id = a.workspace_id AND m.conversation_id = a.conversation_id AND m.id = a.message_id
           JOIN chat_conversations c ON c.workspace_id = a.workspace_id AND c.id = a.conversation_id
           WHERE a.workspace_id = ? AND a.conversation_id = ? AND a.message_id = ? AND m.deleted_at IS NULL AND ${visibleConvGuard("c")}
           ORDER BY a.created_at ASC, a.id ASC`,
        ).bind(scope.workspaceId, conversationId, messageId, scope.userId),
      ]);
      if (!visibleMsgRes?.results?.length) throw new ChatAccessError();
      return ((attRes?.results ?? []) as D1ChatAttachmentRecord[]).map(mapAttachmentRecord);
    });
  }

  listConversationAttachments(conversationId: string, messageIds?: readonly string[]): Promise<D1ChatAttachmentRecord[]> {
    return runForAgency(this.tenant, this.workspaceId, async (_db, scope, binding) => {
      const stmts: D1PreparedStatement[] = [visibleConvStmt(binding, scope.workspaceId, conversationId, scope.userId)];
      if (messageIds !== undefined) {
        const uniqueIds = [...new Set(messageIds)];
        for (let offset = 0; offset < uniqueIds.length; offset += PAGE_SIZE) {
          const chunk = uniqueIds.slice(offset, offset + PAGE_SIZE);
          const ph = chunk.map(() => "?").join(", ");
          stmts.push(
            binding.prepare(
              `SELECT ${attachmentCols("a.")} FROM chat_attachments a
               JOIN chat_messages m ON m.workspace_id = a.workspace_id AND m.conversation_id = a.conversation_id AND m.id = a.message_id
               JOIN chat_conversations c ON c.workspace_id = a.workspace_id AND c.id = a.conversation_id
               WHERE a.workspace_id = ? AND a.conversation_id = ? AND m.deleted_at IS NULL AND a.message_id IN (${ph}) AND ${visibleConvGuard("c")}
               ORDER BY a.created_at ASC, a.id ASC`,
            ).bind(scope.workspaceId, conversationId, ...chunk, scope.userId),
          );
        }
      } else {
        stmts.push(
          binding.prepare(
            `SELECT ${attachmentCols("a.")} FROM chat_attachments a
             JOIN chat_messages m ON m.workspace_id = a.workspace_id AND m.conversation_id = a.conversation_id AND m.id = a.message_id
             JOIN chat_conversations c ON c.workspace_id = a.workspace_id AND c.id = a.conversation_id
             WHERE a.workspace_id = ? AND a.conversation_id = ? AND m.deleted_at IS NULL AND ${visibleConvGuard("c")}
             ORDER BY a.created_at ASC, a.id ASC`,
          ).bind(scope.workspaceId, conversationId, scope.userId),
        );
      }
      const [visibleRes, ...dataResults] = await binding.batch(stmts);
      if (!visibleRes?.results?.length) throw new ChatAccessError();
      const collected = dataResults.flatMap((res) => ((res?.results ?? []) as D1ChatAttachmentRecord[]).map(mapAttachmentRecord));
      if (dataResults.length > 1) {
        collected.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      }
      return collected;
    });
  }

  findAccessibleAttachment(attachmentId: string, conversationId?: string): Promise<D1ChatAttachmentRecord | null> {
    return runForAgency(this.tenant, this.workspaceId, async (_db, scope, binding) => {
      const binds: unknown[] = [scope.workspaceId, attachmentId];
      let convFilter = "";
      if (conversationId !== undefined) {
        convFilter = "AND a.conversation_id = ?";
        binds.push(conversationId);
      }
      binds.push(scope.userId);
      const row = await binding.prepare(
        `SELECT ${attachmentCols("a.")} FROM chat_attachments a
         JOIN chat_messages m ON m.workspace_id = a.workspace_id AND m.conversation_id = a.conversation_id AND m.id = a.message_id
         JOIN chat_conversations c ON c.workspace_id = a.workspace_id AND c.id = a.conversation_id
         WHERE a.workspace_id = ? AND a.id = ? ${convFilter} AND m.deleted_at IS NULL AND ${visibleConvGuard("c")} LIMIT 1`,
      ).bind(...binds).first<D1ChatAttachmentRecord>();
      return row ? mapAttachmentRecord(row) : null;
    });
  }

  listMessagePurgePaths(conversationId: string, messageId: string): Promise<ChatAttachmentPurgePaths> {
    return runForAgency(this.tenant, this.workspaceId, async (_db, scope, binding) => {
      const [ownsRes, attRes, resvRes] = await binding.batch([
        this.ownsWritableMessageStmt(binding, scope.workspaceId, conversationId, messageId, scope.userId),
        binding.prepare(
          `SELECT a.id, a.object_path AS objectPath FROM chat_attachments a
           JOIN chat_messages m ON m.workspace_id = a.workspace_id AND m.conversation_id = a.conversation_id AND m.id = a.message_id
           JOIN chat_conversations c ON c.workspace_id = a.workspace_id AND c.id = a.conversation_id
           WHERE a.workspace_id = ? AND a.conversation_id = ? AND a.message_id = ? AND m.author_id = ? AND m.deleted_at IS NULL AND ${writableConvGuard("c")}`,
        ).bind(scope.workspaceId, conversationId, messageId, scope.userId, scope.userId),
        binding.prepare(
          `SELECT r.quarantine_path AS quarantinePath, r.final_path AS finalPath FROM chat_attachment_reservations r
           JOIN chat_messages m ON m.workspace_id = r.workspace_id AND m.conversation_id = r.conversation_id AND m.id = r.message_id
           JOIN chat_conversations c ON c.workspace_id = r.workspace_id AND c.id = r.conversation_id
           WHERE r.workspace_id = ? AND r.conversation_id = ? AND r.message_id = ? AND m.author_id = ? AND m.deleted_at IS NULL AND ${writableConvGuard("c")}`,
        ).bind(scope.workspaceId, conversationId, messageId, scope.userId, scope.userId),
      ]);
      if (!ownsRes?.results?.length) throw new ChatAccessError();
      const requiredFinalPaths: string[] = [], optionalSet = new Set<string>();
      for (const a of (attRes?.results ?? []) as Array<{ id: string; objectPath: string }>) {
        requiredFinalPaths.push(a.objectPath);
        optionalSet.add(`quarantine/${scope.workspaceId}/${conversationId}/${a.id}`);
      }
      for (const r of (resvRes?.results ?? []) as Array<{ quarantinePath: string; finalPath: string }>) {
        optionalSet.add(r.quarantinePath);
        optionalSet.add(r.finalPath);
      }
      return { requiredFinalPaths, optionalPaths: [...optionalSet] };
    });
  }
}
