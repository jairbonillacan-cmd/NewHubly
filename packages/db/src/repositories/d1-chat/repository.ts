import "server-only";
import type { D1Database, D1PreparedStatement } from "@cloudflare/workers-types";
import type { WorkspaceRole } from "@hubly/domain";
import {
  ChatAccessError,
  type ChatCommand,
  type ChatCommandResult,
  type ChatConversation,
  type ChatHistory,
  type ChatMessage,
  type ChatParticipant,
  type ChatRepository,
  type ChatSync,
} from "@hubly/application";
import { TenantDb, type TenantScope } from "../../tenant-db";
import { executeChatCommand } from "./commands";
import {
  agencyMemberGuard,
  hydrateMessages,
  isoNow,
  mapExportMessage,
  MENTION_LIMIT,
  MESSAGE_SELECT_SQL,
  normalizeDisplayName,
  PAGE_SIZE,
  runForAgency,
  toIso,
  visibleConvGuard,
  writableConvGuard,
  type ChatUnreadMentionItem,
  type RawConversationRow,
  type RawMessageRow,
  type RawUnreadMentionRow,
} from "./shared";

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
    return runForAgency(this.tenant, this.workspaceId, (_db, scope, binding) => executeChatCommand(binding, scope, input));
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
