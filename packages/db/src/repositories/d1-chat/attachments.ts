import "server-only";
import type { D1Database, D1PreparedStatement } from "@cloudflare/workers-types";
import { ChatAccessError, ChatRequestError } from "@hubly/application";
import { TenantDb } from "../../tenant-db";
import {
  ALLOWED_ATTACHMENT_MIMES,
  attachmentCols,
  canWriteRole,
  isoNow,
  isValidDimension,
  isValidFileName,
  mapAttachmentRecord,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS_PER_MESSAGE,
  PAGE_SIZE,
  RESERVATION_TTL_MS,
  reservationCols,
  runForAgency,
  toIso,
  UNALLOCATED_CHANGE_GUARD_SQL,
  visibleConvGuard,
  visibleConvStmt,
  writableConvGuard,
  type ChatAttachmentPurgePaths,
  type ConfirmChatAttachmentInput,
  type D1ChatAttachmentRecord,
  type D1ChatAttachmentReservation,
  type ReserveChatAttachmentInput,
} from "./shared";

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
