import "server-only";
import { sql } from "drizzle-orm";
import { foreignKey, index, integer, primaryKey, sqliteTable, text, unique, uniqueIndex, type AnySQLiteColumn } from "drizzle-orm/sqlite-core";

// Fuente de verdad: migraciones SQL en packages/db/migrations (ADR 0015, ADR 0017, ADR 0018). 30 tablas: 4 Better Auth + 7 Core + 9 Chat + 7 Contenido y Medios + 3 Aprobación del Cliente.
export const user = sqliteTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull().default(""),
  email: text("email").notNull().unique(),
  emailVerified: integer("email_verified", { mode: "boolean" }).notNull().default(false),
  image: text("image"),
  displayName: text("display_name"),
  workspaceName: text("workspace_name"),
  hasAvatar: integer("has_avatar", { mode: "boolean" }).notNull().default(false),
  avatarUpdatedAt: text("avatar_updated_at"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const session = sqliteTable("session", {
  id: text("id").primaryKey(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  token: text("token").notNull().unique(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
}, (t) => [index("session_user_id_idx").on(t.userId)]);

export const account = sqliteTable("account", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: integer("access_token_expires_at", { mode: "timestamp_ms" }),
  refreshTokenExpiresAt: integer("refresh_token_expires_at", { mode: "timestamp_ms" }),
  scope: text("scope"),
  password: text("password"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
}, (t) => [unique("account_provider_account_unique").on(t.providerId, t.accountId), index("account_user_id_idx").on(t.userId)]);

export const verification = sqliteTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
}, (t) => [index("verification_identifier_idx").on(t.identifier)]);

export const workspaces = sqliteTable("workspaces", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  kind: text("kind", { enum: ["personal", "agency"] }).notNull().default("personal"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const workspaceMembers = sqliteTable("workspace_members", {
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  role: text("role", { enum: ["owner", "admin", "editor", "viewer"] }).notNull().default("owner"),
  createdAt: text("created_at").notNull(),
}, (t) => [primaryKey({ columns: [t.workspaceId, t.userId] }), index("workspace_members_user_workspace_idx").on(t.userId, t.workspaceId)]);

export const workspaceInvitations = sqliteTable("workspace_invitations", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  role: text("role", { enum: ["admin", "editor", "viewer"] }).notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  invitedBy: text("invited_by").notNull(),
  expiresAt: text("expires_at").notNull(),
  acceptedAt: text("accepted_at"),
  acceptedBy: text("accepted_by"),
  revokedAt: text("revoked_at"),
  createdAt: text("created_at").notNull(),
}, (t) => [
  uniqueIndex("workspace_invitations_active_email_idx").on(t.workspaceId, t.email).where(sql`${t.acceptedAt} IS NULL AND ${t.revokedAt} IS NULL`),
  index("workspace_invitations_workspace_status_idx").on(t.workspaceId, t.acceptedAt, t.revokedAt, t.expiresAt),
]);

export const notes = sqliteTable("notes", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  createdBy: text("created_by").notNull(),
  visibility: text("visibility", { enum: ["private", "workspace"] }).notNull().default("private"),
  title: text("title").notNull().default(""),
  content: text("content").notNull().default(""),
  isPinned: integer("is_pinned", { mode: "boolean" }).notNull().default(false),
  isArchived: integer("is_archived", { mode: "boolean" }).notNull().default(false),
  version: integer("version").notNull().default(1),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (t) => [
  unique("notes_workspace_id_id_unique").on(t.workspaceId, t.id),
  index("notes_workspace_created_archived_idx").on(t.workspaceId, t.createdBy, t.isArchived),
  index("notes_workspace_visibility_archived_idx").on(t.workspaceId, t.visibility, t.isArchived),
]);

export const todos = sqliteTable("todos", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  createdBy: text("created_by").notNull(),
  noteId: text("note_id"),
  brandId: text("brand_id"),
  pieceId: text("piece_id"),
  visibility: text("visibility", { enum: ["private", "workspace"] }).notNull().default("private"),
  title: text("title").notNull(),
  detail: text("detail").notNull().default(""),
  dueDate: text("due_date"),
  priority: text("priority", { enum: ["low", "medium", "high"] }).notNull().default("medium"),
  isDone: integer("is_done", { mode: "boolean" }).notNull().default(false),
  doneAt: text("done_at"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (t) => [
  unique("todos_workspace_id_id_unique").on(t.workspaceId, t.id),
  foreignKey({ columns: [t.workspaceId, t.noteId], foreignColumns: [notes.workspaceId, notes.id], name: "todos_workspace_note_fk" }).onUpdate("cascade"),
  index("todos_workspace_created_done_due_idx").on(t.workspaceId, t.createdBy, t.isDone, t.dueDate),
  index("todos_workspace_visibility_done_due_idx").on(t.workspaceId, t.visibility, t.isDone, t.dueDate),
  index("todos_workspace_brand_idx").on(t.workspaceId, t.brandId),
  index("todos_workspace_piece_idx").on(t.workspaceId, t.pieceId),
]);

export const userPreferences = sqliteTable("user_preferences", {
  userId: text("user_id").primaryKey().references(() => user.id, { onDelete: "cascade" }),
  wallpaper: text("wallpaper", { enum: ["contornos", "patron", "tinta", "grafito", "puntos", "cuadricula", "aurora", "hubis", "arena", "aurora-polar", "bosque-de-niebla", "dunas-de-cobre", "herbario-de-tinta", "jardin-japones", "jardin-submarino", "lluvia-en-casa", "luz-de-cantera", "marea-lenta", "papel-plegado", "refugio-alpino", "tokio-nocturno", "imagen"] }).notNull().default("contornos"),
  panelOpacity: integer("panel_opacity").notNull().default(80),
  layoutMode: text("layout_mode", { enum: ["free", "side_by_side", "focus"] }).notNull().default("free"),
  visiblePanels: text("visible_panels").notNull(),
  theme: text("theme", { enum: ["light", "dark", "system"] }).notNull().default("light"),
  onboardingCompletedAt: text("onboarding_completed_at"),
  updatedAt: text("updated_at").notNull(),
});

export const userPresence = sqliteTable("user_presence", {
  userId: text("user_id").primaryKey().references(() => user.id, { onDelete: "cascade" }),
  status: text("status", { enum: ["online", "away", "dnd"] }).notNull().default("online"),
  updatedAt: text("updated_at").notNull(),
});

export const chatConversations = sqliteTable("chat_conversations", {
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  id: text("id").notNull(),
  kind: text("kind", { enum: ["channel", "direct"] }).notNull(),
  slug: text("slug"),
  memberLow: text("member_low"),
  memberHigh: text("member_high"),
  createdAt: text("created_at").notNull(),
  archivedAt: text("archived_at"),
  lastMessageNumber: integer("last_message_number").notNull().default(0),
  lastChangeNumber: integer("last_change_number").notNull().default(0),
}, (t) => [
  primaryKey({ columns: [t.workspaceId, t.id] }),
  unique("chat_conversations_ws_slug_unique").on(t.workspaceId, t.slug),
  unique("chat_conversations_ws_direct_unique").on(t.workspaceId, t.memberLow, t.memberHigh),
]);

export const chatMessages = sqliteTable("chat_messages", {
  workspaceId: text("workspace_id").notNull(),
  conversationId: text("conversation_id").notNull(),
  id: text("id").notNull(),
  authorId: text("author_id").notNull(),
  retryKey: text("retry_key").notNull(),
  messageNumber: integer("message_number").notNull(),
  changeNumber: integer("change_number").notNull(),
  body: text("body"),
  replyToId: text("reply_to_id"),
  threadRootId: text("thread_root_id"),
  threadReplyCount: integer("thread_reply_count").notNull().default(0),
  threadLastReplyAt: text("thread_last_reply_at"),
  createdAt: text("created_at").notNull(),
  editedAt: text("edited_at"),
  deletedAt: text("deleted_at"),
}, (t) => [
  primaryKey({ columns: [t.workspaceId, t.conversationId, t.id] }),
  foreignKey({ columns: [t.workspaceId, t.conversationId], foreignColumns: [chatConversations.workspaceId, chatConversations.id] }).onDelete("cascade"),
  foreignKey({ columns: [t.workspaceId, t.conversationId, t.replyToId], foreignColumns: [t.workspaceId as AnySQLiteColumn, t.conversationId as AnySQLiteColumn, t.id as AnySQLiteColumn] }),
  foreignKey({ columns: [t.workspaceId, t.conversationId, t.threadRootId], foreignColumns: [t.workspaceId as AnySQLiteColumn, t.conversationId as AnySQLiteColumn, t.id as AnySQLiteColumn] }),
  unique("chat_messages_retry_unique").on(t.workspaceId, t.conversationId, t.authorId, t.retryKey),
  unique("chat_messages_number_unique").on(t.workspaceId, t.conversationId, t.messageNumber),
  unique("chat_messages_change_unique").on(t.workspaceId, t.conversationId, t.changeNumber),
  index("chat_messages_author_created_idx").on(t.workspaceId, t.authorId, t.createdAt),
  index("chat_messages_thread_idx").on(t.workspaceId, t.conversationId, t.threadRootId, t.messageNumber).where(sql`${t.threadRootId} IS NOT NULL`),
]);

export const chatReads = sqliteTable("chat_reads", {
  workspaceId: text("workspace_id").notNull(),
  conversationId: text("conversation_id").notNull(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  messageNumber: integer("message_number").notNull(),
}, (t) => [
  primaryKey({ columns: [t.workspaceId, t.conversationId, t.userId] }),
  foreignKey({ columns: [t.workspaceId, t.conversationId, t.messageNumber], foreignColumns: [chatMessages.workspaceId, chatMessages.conversationId, chatMessages.messageNumber] }).onDelete("cascade"),
]);

export const chatReactions = sqliteTable("chat_reactions", {
  workspaceId: text("workspace_id").notNull(),
  conversationId: text("conversation_id").notNull(),
  messageId: text("message_id").notNull(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  emoji: text("emoji").notNull(),
  createdAt: text("created_at").notNull(),
}, (t) => [
  primaryKey({ columns: [t.workspaceId, t.conversationId, t.messageId, t.userId, t.emoji] }),
  unique("chat_reactions_msg_user_emoji_unique").on(t.messageId, t.userId, t.emoji),
  foreignKey({ columns: [t.workspaceId, t.conversationId, t.messageId], foreignColumns: [chatMessages.workspaceId, chatMessages.conversationId, chatMessages.id] }).onDelete("cascade"),
]);

export const chatMentions = sqliteTable("chat_mentions", {
  workspaceId: text("workspace_id").notNull(),
  conversationId: text("conversation_id").notNull(),
  messageId: text("message_id").notNull(),
  mentionedUserId: text("mentioned_user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  createdAt: text("created_at").notNull(),
  readAt: text("read_at"),
}, (t) => [
  primaryKey({ columns: [t.workspaceId, t.conversationId, t.messageId, t.mentionedUserId] }),
  foreignKey({ columns: [t.workspaceId, t.conversationId, t.messageId], foreignColumns: [chatMessages.workspaceId, chatMessages.conversationId, chatMessages.id] }).onDelete("cascade"),
  index("chat_mentions_unread_idx").on(t.workspaceId, t.mentionedUserId, t.conversationId).where(sql`${t.readAt} IS NULL`),
]);

export const chatTyping = sqliteTable("chat_typing", {
  workspaceId: text("workspace_id").notNull(),
  conversationId: text("conversation_id").notNull(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  updatedAt: text("updated_at").notNull(),
  expiresAt: text("expires_at").notNull(),
}, (t) => [
  primaryKey({ columns: [t.workspaceId, t.conversationId, t.userId] }),
  foreignKey({ columns: [t.workspaceId, t.conversationId], foreignColumns: [chatConversations.workspaceId, chatConversations.id] }).onDelete("cascade"),
]);

export const chatQuotas = sqliteTable("chat_quotas", {
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  kind: text("kind", { enum: ["reaction", "mention_read"] }).notNull(),
  bucket: integer("bucket").notNull(),
  n: integer("n").notNull().default(0),
}, (t) => [primaryKey({ columns: [t.workspaceId, t.userId, t.kind] })]);

export const chatAttachments = sqliteTable("chat_attachments", {
  workspaceId: text("workspace_id").notNull(),
  conversationId: text("conversation_id").notNull(),
  messageId: text("message_id").notNull(),
  id: text("id").notNull(),
  objectPath: text("object_path").notNull().unique(),
  fileName: text("file_name").notNull(),
  mimeType: text("mime_type", { enum: ["image/jpeg", "image/png", "image/webp", "image/gif", "application/pdf"] }).notNull(),
  byteSize: integer("byte_size").notNull(),
  width: integer("width"),
  height: integer("height"),
  createdAt: text("created_at").notNull(),
}, (t) => [
  primaryKey({ columns: [t.workspaceId, t.conversationId, t.messageId, t.id] }),
  foreignKey({ columns: [t.workspaceId, t.conversationId, t.messageId], foreignColumns: [chatMessages.workspaceId, chatMessages.conversationId, chatMessages.id] }).onDelete("cascade"),
]);

export const chatAttachmentReservations = sqliteTable("chat_attachment_reservations", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull(),
  conversationId: text("conversation_id").notNull(),
  messageId: text("message_id").notNull(),
  authorId: text("author_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  fileName: text("file_name").notNull(),
  mimeType: text("mime_type", { enum: ["image/jpeg", "image/png", "image/webp", "image/gif", "application/pdf"] }).notNull(),
  byteSize: integer("byte_size").notNull(),
  quarantinePath: text("quarantine_path").notNull().unique(),
  finalPath: text("final_path").notNull().unique(),
  expiresAt: text("expires_at").notNull(),
}, (t) => [
  foreignKey({ columns: [t.workspaceId, t.conversationId, t.messageId], foreignColumns: [chatMessages.workspaceId, chatMessages.conversationId, chatMessages.id] }).onDelete("cascade"),
  index("chat_attachment_reservations_ws_msg_idx").on(t.workspaceId, t.conversationId, t.messageId, t.authorId, t.expiresAt),
]);

export const brands = sqliteTable("brands", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  createdBy: text("created_by").notNull(),
  visibility: text("visibility", { enum: ["private", "workspace"] }).notNull().default("workspace"),
  name: text("name").notNull(),
  color: text("color", { enum: ["azul", "arena", "verde", "lila"] }).notNull().default("azul"),
  archivedAt: text("archived_at"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (t) => [
  unique("brands_workspace_id_id_unique").on(t.workspaceId, t.id),
  index("brands_workspace_visibility_archived_idx").on(t.workspaceId, t.visibility, t.archivedAt),
  index("brands_workspace_created_idx").on(t.workspaceId, t.createdBy),
]);

export const contentPieces = sqliteTable("content_pieces", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  brandId: text("brand_id"),
  createdBy: text("created_by").notNull(),
  visibility: text("visibility", { enum: ["private", "workspace"] }).notNull().default("private"),
  title: text("title").notNull(),
  brief: text("brief").notNull().default(""),
  body: text("body").notNull().default(""),
  campaign: text("campaign").notNull().default(""),
  channel: text("channel", { enum: ["instagram", "facebook", "tiktok", "linkedin", "x", "youtube", "blog", "email", "otro"] }).notNull().default("instagram"),
  plannedDate: text("planned_date").notNull(),
  plannedTime: text("planned_time"),
  assigneeId: text("assignee_id"),
  status: text("status", { enum: ["idea", "borrador", "revision", "aprobacion_cliente", "programada", "aprobada", "publicada", "medida"] }).notNull().default("idea"),
  publishedDate: text("published_date"),
  version: integer("version").notNull().default(1),
  // ADR 0018: solo la base lo enciende (decisión del cliente) y lo apaga (cambio de lo que vio). Nunca se escribe desde la app.
  clientApproved: integer("client_approved").notNull().default(0),
  archivedAt: text("archived_at"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (t) => [
  unique("content_pieces_workspace_id_id_unique").on(t.workspaceId, t.id),
  foreignKey({ columns: [t.workspaceId, t.brandId], foreignColumns: [brands.workspaceId, brands.id], name: "content_pieces_workspace_brand_fk" }).onUpdate("cascade"),
  index("content_pieces_workspace_planned_date_idx").on(t.workspaceId, t.plannedDate),
  index("content_pieces_workspace_brand_idx").on(t.workspaceId, t.brandId),
  index("content_pieces_workspace_visibility_archived_idx").on(t.workspaceId, t.visibility, t.archivedAt),
]);

export const contentPieceEvents = sqliteTable("content_piece_events", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  pieceId: text("piece_id").notNull(),
  kind: text("kind", { enum: ["created", "status", "rescheduled", "assigned"] }).notNull(),
  fromValue: text("from_value"),
  toValue: text("to_value"),
  actorId: text("actor_id").notNull(),
  at: text("at").notNull(),
}, (t) => [
  foreignKey({ columns: [t.workspaceId, t.pieceId], foreignColumns: [contentPieces.workspaceId, contentPieces.id], name: "content_piece_events_workspace_piece_fk" }).onUpdate("cascade").onDelete("cascade"),
  index("content_piece_events_workspace_piece_at_idx").on(t.workspaceId, t.pieceId, t.at),
]);

export const contentPieceComments = sqliteTable("content_piece_comments", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  pieceId: text("piece_id").notNull(),
  authorId: text("author_id").notNull(),
  body: text("body"),
  createdAt: text("created_at").notNull(),
  deletedAt: text("deleted_at"),
}, (t) => [
  foreignKey({ columns: [t.workspaceId, t.pieceId], foreignColumns: [contentPieces.workspaceId, contentPieces.id], name: "content_piece_comments_workspace_piece_fk" }).onUpdate("cascade").onDelete("cascade"),
  index("content_piece_comments_workspace_piece_created_idx").on(t.workspaceId, t.pieceId, t.createdAt),
]);

export const brandMediaAssets = sqliteTable("brand_media_assets", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  brandId: text("brand_id"),
  createdBy: text("created_by").notNull(),
  visibility: text("visibility", { enum: ["private", "workspace"] }).notNull().default("workspace"),
  objectPath: text("object_path").notNull().unique(),
  fileName: text("file_name").notNull(),
  mimeType: text("mime_type", { enum: ["image/jpeg", "image/png", "image/webp", "image/gif", "video/mp4"] }).notNull(),
  byteSize: integer("byte_size").notNull(),
  width: integer("width"),
  height: integer("height"),
  tagsJson: text("tags_json").notNull().default("[]"),
  archivedAt: text("archived_at"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (t) => [
  unique("brand_media_assets_workspace_id_id_unique").on(t.workspaceId, t.id),
  foreignKey({ columns: [t.workspaceId, t.brandId], foreignColumns: [brands.workspaceId, brands.id], name: "brand_media_assets_workspace_brand_fk" }).onUpdate("cascade"),
  index("brand_media_assets_workspace_brand_archived_idx").on(t.workspaceId, t.brandId, t.archivedAt),
  index("brand_media_assets_workspace_visibility_archived_idx").on(t.workspaceId, t.visibility, t.archivedAt),
  index("brand_media_assets_workspace_created_idx").on(t.workspaceId, t.createdBy),
]);

export const brandMediaReservations = sqliteTable("brand_media_reservations", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  brandId: text("brand_id"),
  authorId: text("author_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  visibility: text("visibility", { enum: ["private", "workspace"] }).notNull().default("workspace"),
  fileName: text("file_name").notNull(),
  mimeType: text("mime_type", { enum: ["image/jpeg", "image/png", "image/webp", "image/gif", "video/mp4"] }).notNull(),
  byteSize: integer("byte_size").notNull(),
  quarantinePath: text("quarantine_path").notNull().unique(),
  finalPath: text("final_path").notNull().unique(),
  expiresAt: text("expires_at").notNull(),
  createdAt: text("created_at").notNull(),
}, (t) => [
  index("brand_media_reservations_workspace_expires_idx").on(t.workspaceId, t.expiresAt),
  index("brand_media_reservations_workspace_author_expires_idx").on(t.workspaceId, t.authorId, t.expiresAt),
]);

export const contentPieceMedia = sqliteTable("content_piece_media", {
  workspaceId: text("workspace_id").notNull(),
  pieceId: text("piece_id").notNull(),
  assetId: text("asset_id").notNull(),
  position: integer("position").notNull().default(0),
  createdAt: text("created_at").notNull(),
}, (t) => [
  primaryKey({ columns: [t.workspaceId, t.pieceId, t.assetId] }),
  foreignKey({ columns: [t.workspaceId, t.pieceId], foreignColumns: [contentPieces.workspaceId, contentPieces.id], name: "content_piece_media_workspace_piece_fk" }).onDelete("cascade"),
  foreignKey({ columns: [t.workspaceId, t.assetId], foreignColumns: [brandMediaAssets.workspaceId, brandMediaAssets.id], name: "content_piece_media_workspace_asset_fk" }).onDelete("cascade"),
  index("content_piece_media_workspace_asset_idx").on(t.workspaceId, t.assetId),
]);

// Portal de aprobación del cliente (ADR 0018, migración 0009). Los triggers viven en SQL.
export const approvalLinks = sqliteTable("approval_links", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  brandId: text("brand_id"),
  tokenHash: text("token_hash").notNull().unique(),
  label: text("label"),
  createdBy: text("created_by").notNull(),
  createdAt: text("created_at").notNull(),
  expiresAt: text("expires_at").notNull(),
  revokedAt: text("revoked_at"),
  revokedBy: text("revoked_by"),
}, (t) => [
  unique("approval_links_workspace_id_id_unique").on(t.workspaceId, t.id),
  foreignKey({ columns: [t.workspaceId, t.brandId], foreignColumns: [brands.workspaceId, brands.id], name: "approval_links_workspace_brand_fk" }).onUpdate("cascade"),
  index("approval_links_workspace_live_idx").on(t.workspaceId, t.revokedAt, t.expiresAt),
]);

export const approvalLinkPieces = sqliteTable("approval_link_pieces", {
  workspaceId: text("workspace_id").notNull(),
  linkId: text("link_id").notNull(),
  pieceId: text("piece_id").notNull(),
  state: text("state", { enum: ["pendiente", "aprobada", "cambios", "retirada"] }).notNull().default("pendiente"),
  decidedAt: text("decided_at"),
}, (t) => [
  primaryKey({ columns: [t.workspaceId, t.linkId, t.pieceId] }),
  foreignKey({ columns: [t.workspaceId, t.linkId], foreignColumns: [approvalLinks.workspaceId, approvalLinks.id], name: "approval_link_pieces_workspace_link_fk" }).onUpdate("cascade").onDelete("cascade"),
  foreignKey({ columns: [t.workspaceId, t.pieceId], foreignColumns: [contentPieces.workspaceId, contentPieces.id], name: "approval_link_pieces_workspace_piece_fk" }).onUpdate("cascade").onDelete("cascade"),
  uniqueIndex("approval_link_pieces_one_pending_idx").on(t.workspaceId, t.pieceId).where(sql`state = 'pendiente'`),
  index("approval_link_pieces_workspace_piece_idx").on(t.workspaceId, t.pieceId),
]);

export const approvalDecisions = sqliteTable("approval_decisions", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  linkId: text("link_id").notNull(),
  pieceId: text("piece_id").notNull(),
  decision: text("decision", { enum: ["aprobada", "cambios"] }).notNull(),
  reviewerName: text("reviewer_name").notNull(),
  comment: text("comment"),
  createdAt: text("created_at").notNull(),
}, (t) => [
  unique("approval_decisions_workspace_link_piece_unique").on(t.workspaceId, t.linkId, t.pieceId),
  foreignKey({ columns: [t.workspaceId, t.linkId], foreignColumns: [approvalLinks.workspaceId, approvalLinks.id], name: "approval_decisions_workspace_link_fk" }).onUpdate("cascade").onDelete("cascade"),
  foreignKey({ columns: [t.workspaceId, t.pieceId], foreignColumns: [contentPieces.workspaceId, contentPieces.id], name: "approval_decisions_workspace_piece_fk" }).onUpdate("cascade").onDelete("cascade"),
  index("approval_decisions_workspace_piece_created_idx").on(t.workspaceId, t.pieceId, t.createdAt),
]);

export const d1Schema = {
  user, session, account, verification,
  workspaces, workspaceMembers, workspaceInvitations, notes, todos, userPreferences, userPresence,
  chatConversations, chatMessages, chatReads, chatReactions, chatMentions, chatTyping, chatQuotas, chatAttachments, chatAttachmentReservations,
  brands, contentPieces, contentPieceEvents, contentPieceComments, brandMediaAssets, brandMediaReservations, contentPieceMedia,
  approvalLinks, approvalLinkPieces, approvalDecisions,
};
export type D1Schema = typeof d1Schema;
