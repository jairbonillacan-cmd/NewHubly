-- Migración 0002 (D1 / SQLite · ADR 0010, ADR 0012, ADR 0015): 9 tablas de Chat con cuarentena R2 bajo prefijo raíz `quarantine/`.
-- Reversión (SQLite): DROP TABLE IF EXISTS chat_attachment_reservations; DROP TABLE IF EXISTS chat_attachments; DROP TABLE IF EXISTS chat_quotas; DROP TABLE IF EXISTS chat_typing; DROP TABLE IF EXISTS chat_mentions; DROP TABLE IF EXISTS chat_reactions; DROP TABLE IF EXISTS chat_reads; DROP TABLE IF EXISTS chat_messages; DROP TABLE IF EXISTS chat_conversations;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS chat_conversations (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('channel', 'direct')),
  slug TEXT CHECK (slug IS NULL OR (length(slug) BETWEEN 1 AND 48 AND slug = lower(slug) AND slug NOT GLOB '*[^a-z0-9-]*' AND slug NOT GLOB '-*' AND slug NOT GLOB '*-' AND slug NOT GLOB '*--*')),
  member_low TEXT,
  member_high TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  archived_at TEXT,
  last_message_number INTEGER NOT NULL DEFAULT 0 CHECK (last_message_number >= 0),
  last_change_number INTEGER NOT NULL DEFAULT 0 CHECK (last_change_number >= last_message_number),
  PRIMARY KEY (workspace_id, id),
  UNIQUE (workspace_id, slug),
  UNIQUE (workspace_id, member_low, member_high),
  CHECK (
    (kind = 'channel' AND slug IS NOT NULL AND member_low IS NULL AND member_high IS NULL AND (slug <> 'general' OR archived_at IS NULL))
    OR
    (kind = 'direct' AND slug IS NULL AND archived_at IS NULL AND member_low IS NOT NULL AND member_high IS NOT NULL AND member_low < member_high)
  )
);

CREATE TABLE IF NOT EXISTS chat_messages (
  workspace_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  id TEXT NOT NULL,
  author_id TEXT NOT NULL,
  retry_key TEXT NOT NULL,
  message_number INTEGER NOT NULL CHECK (message_number > 0),
  change_number INTEGER NOT NULL CHECK (change_number >= message_number),
  body TEXT,
  reply_to_id TEXT,
  thread_root_id TEXT,
  thread_reply_count INTEGER NOT NULL DEFAULT 0 CHECK (thread_reply_count >= 0),
  thread_last_reply_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  edited_at TEXT,
  deleted_at TEXT,
  PRIMARY KEY (workspace_id, conversation_id, id),
  FOREIGN KEY (workspace_id, conversation_id) REFERENCES chat_conversations(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, conversation_id, reply_to_id) REFERENCES chat_messages(workspace_id, conversation_id, id),
  FOREIGN KEY (workspace_id, conversation_id, thread_root_id) REFERENCES chat_messages(workspace_id, conversation_id, id),
  UNIQUE (workspace_id, conversation_id, author_id, retry_key),
  UNIQUE (workspace_id, conversation_id, message_number),
  UNIQUE (workspace_id, conversation_id, change_number),
  CHECK ((deleted_at IS NULL AND body IS NOT NULL AND length(body) <= 4000 AND length(trim(body, ' ' || char(9) || char(10) || char(13))) > 0) OR (deleted_at IS NOT NULL AND body IS NULL)),
  CHECK ((reply_to_id IS NULL OR reply_to_id <> id) AND (thread_root_id IS NULL OR thread_root_id <> id) AND (thread_root_id IS NULL OR (thread_reply_count = 0 AND thread_last_reply_at IS NULL)))
);
CREATE INDEX IF NOT EXISTS chat_messages_author_created_idx ON chat_messages (workspace_id, author_id, created_at);
CREATE INDEX IF NOT EXISTS chat_messages_thread_idx
  ON chat_messages (workspace_id, conversation_id, thread_root_id, message_number) WHERE thread_root_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS chat_reads (
  workspace_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  message_number INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, conversation_id, user_id),
  FOREIGN KEY (workspace_id, conversation_id, message_number)
    REFERENCES chat_messages(workspace_id, conversation_id, message_number) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS chat_reactions (
  workspace_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL CHECK (
    length(CAST(emoji AS BLOB)) BETWEEN 1 AND 16
    AND unicode(emoji) >= 8252
    AND instr(emoji, char(0)) = 0
    AND emoji NOT GLOB '*[' || char(1) || '-' || char(8204) || ']*'
  ),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (workspace_id, conversation_id, message_id, user_id, emoji),
  UNIQUE (message_id, user_id, emoji),
  FOREIGN KEY (workspace_id, conversation_id, message_id)
    REFERENCES chat_messages(workspace_id, conversation_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS chat_mentions (
  workspace_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  mentioned_user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  read_at TEXT,
  PRIMARY KEY (workspace_id, conversation_id, message_id, mentioned_user_id),
  FOREIGN KEY (workspace_id, conversation_id, message_id)
    REFERENCES chat_messages(workspace_id, conversation_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS chat_mentions_unread_idx
  ON chat_mentions (workspace_id, mentioned_user_id, conversation_id) WHERE read_at IS NULL;

CREATE TABLE IF NOT EXISTS chat_typing (
  workspace_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  expires_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, conversation_id, user_id),
  FOREIGN KEY (workspace_id, conversation_id) REFERENCES chat_conversations(workspace_id, id) ON DELETE CASCADE,
  CHECK (expires_at > updated_at)
);

CREATE TABLE IF NOT EXISTS chat_quotas (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('reaction', 'mention_read')),
  bucket INTEGER NOT NULL,
  n INTEGER NOT NULL DEFAULT 0 CHECK (n >= 0),
  PRIMARY KEY (workspace_id, user_id, kind)
);

CREATE TABLE IF NOT EXISTS chat_attachments (
  workspace_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  id TEXT NOT NULL,
  object_path TEXT NOT NULL UNIQUE,
  file_name TEXT NOT NULL CHECK (length(file_name) BETWEEN 1 AND 255 AND length(trim(file_name, ' ' || char(9) || char(10) || char(13))) > 0),
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf')),
  byte_size INTEGER NOT NULL CHECK (byte_size BETWEEN 1 AND 10485760),
  width INTEGER CHECK (width IS NULL OR width > 0),
  height INTEGER CHECK (height IS NULL OR height > 0),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (workspace_id, conversation_id, message_id, id),
  FOREIGN KEY (workspace_id, conversation_id, message_id)
    REFERENCES chat_messages(workspace_id, conversation_id, id) ON DELETE CASCADE,
  CHECK (object_path = workspace_id || '/' || conversation_id || '/' || id)
);

CREATE TABLE IF NOT EXISTS chat_attachment_reservations (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  author_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  file_name TEXT NOT NULL CHECK (length(file_name) BETWEEN 1 AND 255 AND length(trim(file_name, ' ' || char(9) || char(10) || char(13))) > 0),
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf')),
  byte_size INTEGER NOT NULL CHECK (byte_size BETWEEN 1 AND 10485760),
  quarantine_path TEXT NOT NULL UNIQUE,
  final_path TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  FOREIGN KEY (workspace_id, conversation_id, message_id)
    REFERENCES chat_messages(workspace_id, conversation_id, id) ON DELETE CASCADE,
  CHECK (quarantine_path = 'quarantine/' || workspace_id || '/' || conversation_id || '/' || id
    AND final_path = workspace_id || '/' || conversation_id || '/' || id)
);
CREATE INDEX IF NOT EXISTS chat_attachment_reservations_ws_msg_idx
  ON chat_attachment_reservations (workspace_id, conversation_id, message_id, author_id, expires_at);
