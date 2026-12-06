import { z } from "zod";

const cursorSchema = z.number().int().min(0).max(2_147_483_647);
const positiveCursor = cursorSchema.min(1);
const messageBody = z.string().trim().min(1).max(4000).refine((text) => !text.includes("\u0000"));
const channelSlug = z.string().trim().toLowerCase().min(1).max(48).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);
const conversationId = z.uuid();

const timestamp = z.iso.datetime();
const REACTION_EMOJI_MAX_BYTES = 16;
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

/**
 * Valida en O(n) (sin ReDoS) que una reacción sea exactamente un grafema pictográfico
 * (o una bandera de 2 indicadores regionales) de hasta 16 bytes UTF-8, compatible con el CHECK de D1.
 */
export function isValidReactionEmoji(value: string): boolean {
  if (!value || value.length > REACTION_EMOJI_MAX_BYTES) return false;
  const byteLength = utf8ByteLength(value);
  if (byteLength < 1 || byteLength > REACTION_EMOJI_MAX_BYTES) return false;

  let graphemeCount = 0;
  for (const _segment of graphemeSegmenter.segment(value)) {
    void _segment;
    graphemeCount += 1;
    if (graphemeCount > 1) return false;
  }
  if (graphemeCount !== 1) return false;

  const chars = Array.from(value);
  if (chars.length === 2 && isRegionalIndicator(chars[0]!.codePointAt(0)!) && isRegionalIndicator(chars[1]!.codePointAt(0)!)) {
    return true;
  }

  let prevWasZwj = false;
  let prevWasVs16 = false;
  let prevWasPictographic = false;
  let hasPictographic = false;

  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i]!;
    const cp = ch.codePointAt(0)!;
    // Coincide con el CHECK de D1 (`unicode(emoji) >= 8252` y ningún codepoint <= 8204 ni NUL).
    if (i === 0 && cp < 0x203c) return false;
    if (cp <= 0x200c) return false;
    if (cp === 0x200d) {
      if (i === 0 || i === chars.length - 1 || prevWasZwj) return false;
      prevWasZwj = true;
      prevWasVs16 = false;
      prevWasPictographic = false;
      continue;
    }
    if (cp === 0xfe0f) {
      if (i === 0 || prevWasVs16 || prevWasZwj) return false;
      prevWasVs16 = true;
      prevWasPictographic = false;
      continue;
    }
    if (SINGLE_EMOJI_MODIFIER_RE.test(ch)) {
      if (!prevWasPictographic) return false;
      prevWasZwj = false;
      prevWasVs16 = false;
      prevWasPictographic = false;
      continue;
    }
    if (SINGLE_PICTOGRAPHIC_RE.test(ch)) {
      hasPictographic = true;
      prevWasZwj = false;
      prevWasVs16 = false;
      prevWasPictographic = true;
      continue;
    }
    return false;
  }
  return hasPictographic;
}

// Reacción estricta: un solo grafema pictográfico (o bandera) de hasta 16 bytes UTF-8; validado en Zod y D1.
const reactionEmoji = z.string().trim().min(1).max(16).refine(isValidReactionEmoji, {
  message: "La reacción debe ser un único emoji válido.",
});
export const chatReactionSummarySchema = z.object({
  emoji: reactionEmoji,
  count: positiveCursor,
  userIds: z.array(z.uuid()),
});
export const chatUnreadMentionSchema = z.object({
  messageId: z.uuid(),
  conversationId,
  createdAt: timestamp.optional(),
});

export const chatScopeSchema = z.object({ workspaceId: z.uuid() });
export const chatHistorySchema = chatScopeSchema.extend({
  conversationId,
  before: positiveCursor.optional(),
  threadRootId: z.uuid().optional(),
});
export const chatSyncSchema = chatScopeSchema.extend({
  conversationId: conversationId.optional(),
  after: cursorSchema.default(0),
});
export const chatCommandSchema = z.discriminatedUnion("kind", [
  chatScopeSchema.extend({ kind: z.literal("createChannel"), slug: channelSlug }),
  chatScopeSchema.extend({ kind: z.literal("renameChannel"), conversationId, slug: channelSlug }),
  chatScopeSchema.extend({ kind: z.literal("archiveChannel"), conversationId }),
  chatScopeSchema.extend({ kind: z.literal("openDirect"), recipientId: z.uuid() }),
  chatScopeSchema.extend({
    kind: z.literal("send"),
    conversationId,
    retryKey: z.uuid(),
    body: messageBody,
    replyToId: z.uuid().nullable().optional(),
    threadRootId: z.uuid().nullable().optional(),
    mentionedUserIds: z.array(z.uuid()).max(50).optional(),
  }),
  chatScopeSchema.extend({ kind: z.literal("edit"), conversationId, messageId: z.uuid(), body: messageBody }),
  chatScopeSchema.extend({ kind: z.literal("remove"), conversationId, messageId: z.uuid() }),
  chatScopeSchema.extend({ kind: z.literal("read"), conversationId, through: positiveCursor }),
  chatScopeSchema.extend({
    kind: z.literal("toggleReaction"),
    conversationId,
    messageId: z.uuid(),
    emoji: reactionEmoji,
  }),
  chatScopeSchema.extend({ kind: z.literal("typing"), conversationId }),
  chatScopeSchema.extend({
    kind: z.literal("markMentionsRead"),
    conversationId,
    upToNumber: positiveCursor.optional(),
  }),
]);
export const chatExportSchema = chatScopeSchema.extend({ format: z.enum(["json", "md"]) });

/** Metadatos del adjunto de un mensaje; las URLs firmadas se piden aparte (caducan, no viajan en cada sondeo). */
const chatAttachmentMimeType = z.enum(["image/jpeg", "image/png", "image/webp", "image/gif", "application/pdf"]);
export const chatMessageAttachmentSchema = z.object({
  id: z.uuid(),
  fileName: z.string().min(1).max(120),
  mimeType: chatAttachmentMimeType,
  byteSize: positiveCursor,
  width: cursorSchema.nullable(),
  height: cursorSchema.nullable(),
});
export const chatConversationSchema = z.object({
  id: conversationId,
  kind: z.enum(["channel", "direct"]),
  slug: channelSlug.nullable(),
  peerId: z.uuid().nullable(),
  archived: z.boolean(),
  writable: z.boolean(),
  unread: z.boolean(),
  changeCursor: cursorSchema,
});
export const chatMessageSchema = z.object({
  id: z.uuid(),
  conversationId,
  authorId: z.uuid(),
  body: messageBody.nullable(),
  number: positiveCursor,
  change: positiveCursor,
  sentAt: timestamp,
  editedAt: timestamp.nullable(),
  deletedAt: timestamp.nullable(),
  replyToId: z.uuid().nullable().optional(),
  threadRootId: z.uuid().nullable().optional(),
  threadReplyCount: cursorSchema.optional(),
  threadLastReplyAt: timestamp.nullable().optional(),
  reactions: z.array(chatReactionSummarySchema).optional(),
  attachments: z.array(chatMessageAttachmentSchema).optional(),
});
export const chatHistoryResultSchema = z.object({
  conversation: chatConversationSchema,
  messages: z.array(chatMessageSchema),
  before: positiveCursor.nullable(),
});
export const chatSyncResultSchema = z.object({
  conversations: z.array(chatConversationSchema),
  conversationAvailable: z.boolean(),
  changes: z.array(chatMessageSchema),
  after: cursorSchema,
  hasMore: z.boolean(),
  reactions: z.record(z.uuid(), z.array(chatReactionSummarySchema)).optional(),
  typingUserIds: z.array(z.uuid()).optional(),
  unreadMentions: z.array(chatUnreadMentionSchema).optional(),
});
export type ChatReactionSummary = z.infer<typeof chatReactionSummarySchema>;
export type ChatMessageAttachment = z.infer<typeof chatMessageAttachmentSchema>;
export type ChatUnreadMention = z.infer<typeof chatUnreadMentionSchema>;
export type ChatConversation = z.infer<typeof chatConversationSchema>;
export type ChatMessage = z.infer<typeof chatMessageSchema>;
export type ChatCommand = z.infer<typeof chatCommandSchema>;
export type ChatHistory = z.infer<typeof chatHistoryResultSchema>;
export type ChatSync = z.infer<typeof chatSyncResultSchema>;
export type ChatCommandResult = {
  conversationId: string;
  message?: ChatMessage;
  through?: number;
  added?: boolean;
  cleared?: number;
  expiresAt?: string;
};

export const chatParticipantSchema = z.object({
  id: z.uuid(),
  name: z.string().max(60).nullable(),
  role: z.enum(["owner", "admin", "editor", "viewer"]),
  status: z.enum(["online", "away", "dnd"]).nullable(),
  hasAvatar: z.boolean().optional(),
  avatarUrl: z.string().nullable().optional(),
});
export type ChatParticipant = z.infer<typeof chatParticipantSchema>;
