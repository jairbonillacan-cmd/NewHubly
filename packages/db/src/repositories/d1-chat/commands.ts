import "server-only";
import type { D1Database, D1PreparedStatement } from "@cloudflare/workers-types";
import { ChatAccessError, ChatRequestError, type ChatCommand, type ChatCommandResult } from "@hubly/application";
import type { TenantScope } from "../../tenant-db";
import {
  canManageChannelRole,
  canWriteRole,
  CHANNEL_SLUG_RE,
  EDIT_COOLDOWN_MS,
  errorText,
  hydrateMessages,
  isConversationVisible,
  isConversationWritable,
  isoNow,
  isValidMessageBody,
  isValidReactionEmoji,
  MAX_MENTION_READ_OPS_PER_MINUTE,
  MAX_MENTIONS_PER_MESSAGE,
  MAX_MESSAGES_PER_MINUTE,
  MAX_REACTION_OPS_PER_MINUTE,
  MESSAGE_CLEANUP_TABLES,
  MESSAGE_SELECT_SQL,
  toIso,
  TYPING_COOLDOWN_MS,
  TYPING_TTL_MS,
  UNALLOCATED_CHANGE_GUARD_SQL,
  UNALLOCATED_MESSAGE_GUARD_SQL,
  visibleConvGuard,
  writableConvGuard,
  type RawMessageRow,
} from "./shared";

function validateChannelSlug(rawSlug: string): string {
  const slug = rawSlug.trim().toLowerCase();
  if (!slug || slug.length > 48 || !CHANNEL_SLUG_RE.test(slug) || slug === "general") throw new ChatRequestError("invalid");
  return slug;
}

async function openDirect(binding: D1Database, scope: TenantScope, recipientId: string): Promise<ChatCommandResult> {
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

async function createChannel(binding: D1Database, scope: TenantScope, rawSlug: string): Promise<ChatCommandResult> {
  if (!canManageChannelRole(scope.role)) throw new ChatAccessError();
  const slug = validateChannelSlug(rawSlug), id = crypto.randomUUID(), ts = isoNow();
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

async function renameChannel(binding: D1Database, scope: TenantScope, conversationId: string, rawSlug: string): Promise<ChatCommandResult> {
  if (!canManageChannelRole(scope.role)) throw new ChatAccessError();
  const slug = validateChannelSlug(rawSlug);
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

async function archiveChannel(binding: D1Database, scope: TenantScope, conversationId: string): Promise<ChatCommandResult> {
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

async function sendMessage(binding: D1Database, scope: TenantScope, input: Extract<ChatCommand, { kind: "send" }>): Promise<ChatCommandResult> {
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

async function editMessage(binding: D1Database, scope: TenantScope, conversationId: string, messageId: string, body: string): Promise<ChatCommandResult> {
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

async function removeMessage(binding: D1Database, scope: TenantScope, conversationId: string, messageId: string): Promise<ChatCommandResult> {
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

async function markRead(binding: D1Database, scope: TenantScope, conversationId: string, through: number): Promise<ChatCommandResult> {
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

async function toggleReaction(binding: D1Database, scope: TenantScope, conversationId: string, messageId: string, rawEmoji: string): Promise<ChatCommandResult> {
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

async function setTyping(binding: D1Database, scope: TenantScope, conversationId: string): Promise<ChatCommandResult> {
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

async function markMentionsRead(binding: D1Database, scope: TenantScope, conversationId: string, upToNumber?: number): Promise<ChatCommandResult> {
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

export function executeChatCommand(binding: D1Database, scope: TenantScope, input: ChatCommand): Promise<ChatCommandResult> {
  switch (input.kind) {
    case "openDirect": return openDirect(binding, scope, input.recipientId);
    case "createChannel": return createChannel(binding, scope, input.slug);
    case "renameChannel": return renameChannel(binding, scope, input.conversationId, input.slug);
    case "archiveChannel": return archiveChannel(binding, scope, input.conversationId);
    case "send": return sendMessage(binding, scope, input);
    case "edit": return editMessage(binding, scope, input.conversationId, input.messageId, input.body);
    case "remove": return removeMessage(binding, scope, input.conversationId, input.messageId);
    case "read": return markRead(binding, scope, input.conversationId, input.through);
    case "toggleReaction": return toggleReaction(binding, scope, input.conversationId, input.messageId, input.emoji);
    case "typing": return setTyping(binding, scope, input.conversationId);
    case "markMentionsRead": return markMentionsRead(binding, scope, input.conversationId, input.upToNumber);
  }
}
