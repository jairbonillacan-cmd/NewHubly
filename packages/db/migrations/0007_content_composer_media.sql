-- Migración 0007 (D1 / SQLite · ADR 0017, Issue #379): compositor /contenido (`body`, `version`, comentarios), biblioteca de medios privada en R2 por marca y vínculos opcionales en `todos`.
-- Reversión (SQLite): DROP TRIGGER IF EXISTS trg_todos_check_piece_update; DROP TRIGGER IF EXISTS trg_todos_check_piece_insert; DROP TRIGGER IF EXISTS trg_todos_check_brand_update; DROP TRIGGER IF EXISTS trg_todos_check_brand_insert; DROP TRIGGER IF EXISTS trg_brands_unlink_todos_on_privatized; DROP TRIGGER IF EXISTS trg_brands_unlink_todos_before_delete; DROP TRIGGER IF EXISTS trg_content_pieces_unlink_todos_before_delete; DROP TRIGGER IF EXISTS trg_content_pieces_after_shared; DROP TRIGGER IF EXISTS trg_content_pieces_after_privatized; DROP TRIGGER IF EXISTS trg_content_pieces_check_privatize_comments; DROP TRIGGER IF EXISTS trg_content_pieces_check_body_readiness; DROP TRIGGER IF EXISTS trg_content_piece_media_before_delete; DROP TRIGGER IF EXISTS trg_content_piece_media_before_update; DROP TRIGGER IF EXISTS trg_content_piece_media_before_insert; DROP TRIGGER IF EXISTS trg_brand_media_assets_before_delete; DROP TRIGGER IF EXISTS trg_brand_media_assets_after_privatized; DROP TRIGGER IF EXISTS trg_brand_media_assets_before_privatized; DROP TRIGGER IF EXISTS trg_brands_unlink_media_on_privatized; DROP TRIGGER IF EXISTS trg_brands_unlink_media_before_delete; DROP TRIGGER IF EXISTS trg_brand_media_assets_check_brand_update; DROP TRIGGER IF EXISTS trg_brand_media_assets_check_brand_insert; DROP TRIGGER IF EXISTS trg_brand_media_assets_no_change_immutable; DROP TRIGGER IF EXISTS trg_content_piece_comments_immutable_fields; DROP TRIGGER IF EXISTS trg_content_piece_comments_check_private_insert; DROP INDEX IF EXISTS todos_workspace_piece_idx; DROP INDEX IF EXISTS todos_workspace_brand_idx; DROP TABLE IF EXISTS content_piece_media; DROP TABLE IF EXISTS brand_media_reservations; DROP TABLE IF EXISTS brand_media_assets; DROP TABLE IF EXISTS content_piece_comments; ALTER TABLE todos DROP COLUMN piece_id; ALTER TABLE todos DROP COLUMN brand_id; ALTER TABLE content_pieces DROP COLUMN version; ALTER TABLE content_pieces DROP COLUMN body;

PRAGMA foreign_keys = ON;

-- 1) Extensión aditiva de `content_pieces` (compatible hacia atrás con piezas heredadas pre-0007).
ALTER TABLE content_pieces ADD COLUMN body TEXT NOT NULL DEFAULT '' CHECK (length(body) <= 65000);
ALTER TABLE content_pieces ADD COLUMN version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1);

-- 2) Comentarios internos por pieza editorial (borrado lógico con limpieza de texto a NULL).
CREATE TABLE IF NOT EXISTS content_piece_comments (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  piece_id TEXT NOT NULL,
  author_id TEXT NOT NULL,
  body TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  deleted_at TEXT,
  CHECK (
    (deleted_at IS NULL AND body IS NOT NULL AND length(body) <= 4000 AND length(trim(body, ' ' || char(9) || char(10) || char(13))) BETWEEN 1 AND 4000)
    OR (deleted_at IS NOT NULL AND body IS NULL)
  ),
  FOREIGN KEY (workspace_id, piece_id) REFERENCES content_pieces (workspace_id, id) ON UPDATE CASCADE ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS content_piece_comments_workspace_piece_created_idx
  ON content_piece_comments (workspace_id, piece_id, created_at);

-- 3) Biblioteca reutilizable de medios privados en R2 por marca/espacio.
CREATE TABLE IF NOT EXISTS brand_media_assets (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  brand_id TEXT,
  created_by TEXT NOT NULL,
  visibility TEXT NOT NULL DEFAULT 'workspace' CHECK (visibility IN ('private', 'workspace')),
  object_path TEXT NOT NULL UNIQUE CHECK (object_path GLOB 'media/*' AND length(object_path) <= 128),
  file_name TEXT NOT NULL CHECK (length(file_name) <= 120 AND length(trim(file_name, ' ' || char(9) || char(10) || char(13))) BETWEEN 1 AND 120),
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'image/gif', 'video/mp4')),
  byte_size INTEGER NOT NULL CHECK (
    (mime_type = 'video/mp4' AND byte_size BETWEEN 1 AND 15728640)
    OR (mime_type <> 'video/mp4' AND byte_size BETWEEN 1 AND 10485760)
  ),
  width INTEGER CHECK (width IS NULL OR width > 0),
  height INTEGER CHECK (height IS NULL OR height > 0),
  tags_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tags_json) AND json_type(tags_json) = 'array' AND json_array_length(tags_json) <= 8),
  archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, brand_id) REFERENCES brands (workspace_id, id) ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS brand_media_assets_workspace_brand_archived_idx
  ON brand_media_assets (workspace_id, brand_id, archived_at);
CREATE INDEX IF NOT EXISTS brand_media_assets_workspace_visibility_archived_idx
  ON brand_media_assets (workspace_id, visibility, archived_at);
CREATE INDEX IF NOT EXISTS brand_media_assets_workspace_created_idx
  ON brand_media_assets (workspace_id, created_by);

-- 4) Reservas temporales en cuarentena (TTL 15 min) con cuota atómica en reserve y commit.
CREATE TABLE IF NOT EXISTS brand_media_reservations (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  brand_id TEXT,
  author_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  visibility TEXT NOT NULL DEFAULT 'workspace' CHECK (visibility IN ('private', 'workspace')),
  file_name TEXT NOT NULL CHECK (length(file_name) <= 120 AND length(trim(file_name, ' ' || char(9) || char(10) || char(13))) BETWEEN 1 AND 120),
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'image/gif', 'video/mp4')),
  byte_size INTEGER NOT NULL CHECK (
    (mime_type = 'video/mp4' AND byte_size BETWEEN 1 AND 15728640)
    OR (mime_type <> 'video/mp4' AND byte_size BETWEEN 1 AND 10485760)
  ),
  quarantine_path TEXT NOT NULL UNIQUE CHECK (quarantine_path = 'quarantine/' || workspace_id || '/media/' || id),
  final_path TEXT NOT NULL UNIQUE CHECK (final_path = 'media/' || workspace_id || '/' || id),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS brand_media_reservations_workspace_expires_idx
  ON brand_media_reservations (workspace_id, expires_at);
CREATE INDEX IF NOT EXISTS brand_media_reservations_workspace_author_expires_idx
  ON brand_media_reservations (workspace_id, author_id, expires_at);

-- 5) Vínculo N:M pieza <-> medio (sin duplicar bytes en R2).
CREATE TABLE IF NOT EXISTS content_piece_media (
  workspace_id TEXT NOT NULL,
  piece_id TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0 CHECK (position >= 0),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (workspace_id, piece_id, asset_id),
  FOREIGN KEY (workspace_id, piece_id) REFERENCES content_pieces (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, asset_id) REFERENCES brand_media_assets (workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS content_piece_media_workspace_asset_idx
  ON content_piece_media (workspace_id, asset_id);

-- 6) Vínculos opcionales e independientes de `todos` con marca y/o pieza editorial.
ALTER TABLE todos ADD COLUMN brand_id TEXT;
ALTER TABLE todos ADD COLUMN piece_id TEXT;
CREATE INDEX IF NOT EXISTS todos_workspace_brand_idx ON todos (workspace_id, brand_id);
CREATE INDEX IF NOT EXISTS todos_workspace_piece_idx ON todos (workspace_id, piece_id);

-- =============================================================================
-- Triggers de comentarios internos (`content_piece_comments`)
-- =============================================================================

-- En piezas privadas solo su autor puede comentar.
CREATE TRIGGER IF NOT EXISTS trg_content_piece_comments_check_private_insert
BEFORE INSERT ON content_piece_comments FOR EACH ROW
WHEN EXISTS (
  SELECT 1 FROM content_pieces p
  WHERE p.workspace_id = NEW.workspace_id AND p.id = NEW.piece_id
    AND p.visibility = 'private' AND p.created_by <> NEW.author_id
)
BEGIN
  SELECT RAISE(ABORT, 'private_piece_comment_author_mismatch');
END;

-- Inmutabilidad de comentarios: solo se permite borrado lógico (deleted_at + body=NULL) o cascada NV-1 de workspace_id en pieza private.
CREATE TRIGGER IF NOT EXISTS trg_content_piece_comments_immutable_fields
BEFORE UPDATE ON content_piece_comments FOR EACH ROW
WHEN NEW.id <> OLD.id
  OR NEW.piece_id <> OLD.piece_id
  OR NEW.author_id <> OLD.author_id
  OR NEW.created_at <> OLD.created_at
  OR (
    NEW.workspace_id <> OLD.workspace_id AND (
      NEW.body IS NOT OLD.body
      OR NEW.deleted_at IS NOT OLD.deleted_at
      OR NOT EXISTS (
        SELECT 1 FROM content_pieces p
        WHERE p.workspace_id = NEW.workspace_id AND p.id = NEW.piece_id AND p.visibility = 'private'
      )
    )
  )
  OR (
    NEW.workspace_id = OLD.workspace_id AND (
      OLD.deleted_at IS NOT NULL
      OR NEW.deleted_at IS NULL
      OR NEW.body IS NOT NULL
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'content_piece_comments_immutable');
END;

-- =============================================================================
-- Triggers de biblioteca de medios (`brand_media_assets`)
-- =============================================================================

-- Autor y ruta R2 son inmutables tras la creación (permite reubicación NV-1 sin copiar bytes).
CREATE TRIGGER IF NOT EXISTS trg_brand_media_assets_no_change_immutable
BEFORE UPDATE OF created_by, object_path ON brand_media_assets FOR EACH ROW
WHEN NEW.created_by <> OLD.created_by OR NEW.object_path <> OLD.object_path
BEGIN
  SELECT RAISE(ABORT, 'brand_media_object_path_immutable');
END;

-- Coherencia #228 y rechazo de marcas archivadas en `INSERT`.
CREATE TRIGGER IF NOT EXISTS trg_brand_media_assets_check_brand_insert
BEFORE INSERT ON brand_media_assets FOR EACH ROW
WHEN NEW.brand_id IS NOT NULL
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM brands b
      WHERE b.workspace_id = NEW.workspace_id AND b.id = NEW.brand_id
        AND (b.visibility = 'workspace' OR (NEW.visibility = 'private' AND b.created_by = NEW.created_by))
    )
    THEN RAISE(ABORT, 'workspace_media_requires_workspace_brand')
    WHEN EXISTS (
      SELECT 1 FROM brands b
      WHERE b.workspace_id = NEW.workspace_id AND b.id = NEW.brand_id AND b.archived_at IS NOT NULL
    )
    THEN RAISE(ABORT, 'brand_media_brand_archived')
  END;
END;

-- Coherencia #228 en `UPDATE` (rechaza marca archivada solo cuando cambia `brand_id`, preservando vínculos previos y cascada NV-1).
CREATE TRIGGER IF NOT EXISTS trg_brand_media_assets_check_brand_update
BEFORE UPDATE OF workspace_id, brand_id, visibility, created_by ON brand_media_assets FOR EACH ROW
WHEN NEW.brand_id IS NOT NULL
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM brands b
      WHERE b.workspace_id = NEW.workspace_id AND b.id = NEW.brand_id
        AND (b.visibility = 'workspace' OR (NEW.visibility = 'private' AND b.created_by = NEW.created_by))
    )
    THEN RAISE(ABORT, 'workspace_media_requires_workspace_brand')
    WHEN NEW.brand_id IS NOT OLD.brand_id AND EXISTS (
      SELECT 1 FROM brands b
      WHERE b.workspace_id = NEW.workspace_id AND b.id = NEW.brand_id AND b.archived_at IS NOT NULL
    )
    THEN RAISE(ABORT, 'brand_media_brand_archived')
  END;
END;

-- Al borrar o privatizar una marca, los activos incompatibles pasan a `brand_id = NULL` sin perder el archivo.
CREATE TRIGGER IF NOT EXISTS trg_brands_unlink_media_before_delete
BEFORE DELETE ON brands FOR EACH ROW
BEGIN
  UPDATE brand_media_assets SET brand_id = NULL WHERE workspace_id = OLD.workspace_id AND brand_id = OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_brands_unlink_media_on_privatized
AFTER UPDATE OF visibility ON brands FOR EACH ROW
WHEN OLD.visibility = 'workspace' AND NEW.visibility = 'private'
BEGIN
  UPDATE brand_media_assets
    SET brand_id = NULL
  WHERE workspace_id = NEW.workspace_id
    AND brand_id = NEW.id
    AND (visibility = 'workspace' OR created_by <> NEW.created_by);
END;

-- Protección anti-oráculo y anti-bypass al privatizar un activo `workspace -> private` (ADR 0017 §2.3).
CREATE TRIGGER IF NOT EXISTS trg_brand_media_assets_before_privatized
BEFORE UPDATE OF visibility ON brand_media_assets FOR EACH ROW
WHEN OLD.visibility = 'workspace' AND NEW.visibility = 'private'
BEGIN
  SELECT CASE
    WHEN EXISTS (
      SELECT 1 FROM content_piece_media pm
      JOIN content_pieces p ON p.workspace_id = pm.workspace_id AND p.id = pm.piece_id
      WHERE pm.workspace_id = OLD.workspace_id AND pm.asset_id = OLD.id
        AND p.visibility = 'workspace'
        AND (
          p.status IN ('aprobacion_cliente', 'programada', 'publicada')
          OR (
            p.status = 'aprobada'
            AND length(trim(p.body, ' ' || char(9) || char(10) || char(13))) = 0
            AND NOT EXISTS (
              SELECT 1 FROM content_piece_media m2
              WHERE m2.workspace_id = p.workspace_id AND m2.piece_id = p.id AND m2.asset_id <> OLD.id
            )
          )
        )
    )
    THEN RAISE(ABORT, 'brand_media_asset_protected')
  END;

  -- Piezas `private` ajenas ligadas a este activo `workspace` no bloquean ni filtran existencia: se degradan a `borrador` si es necesario.
  INSERT INTO content_piece_events (id, workspace_id, piece_id, kind, from_value, to_value, actor_id, at)
  SELECT
    lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' ||
          substr('89ab', 1 + (random() & 3), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
    p.workspace_id, p.id, 'status', p.status, 'borrador', NEW.created_by, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  FROM content_pieces p
  WHERE p.workspace_id = OLD.workspace_id
    AND p.visibility = 'private'
    AND p.created_by <> NEW.created_by
    AND EXISTS (
      SELECT 1 FROM content_piece_media pm
      WHERE pm.workspace_id = p.workspace_id AND pm.piece_id = p.id AND pm.asset_id = OLD.id
    )
    AND (
      p.status IN ('aprobacion_cliente', 'programada')
      OR (
        p.status IN ('aprobada', 'publicada')
        AND length(trim(p.body, ' ' || char(9) || char(10) || char(13))) = 0
        AND NOT EXISTS (
          SELECT 1 FROM content_piece_media m2
          WHERE m2.workspace_id = p.workspace_id AND m2.piece_id = p.id AND m2.asset_id <> OLD.id
        )
      )
    );

  UPDATE content_pieces
  SET status = 'borrador',
      published_date = NULL,
      version = version + 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE workspace_id = OLD.workspace_id
    AND visibility = 'private'
    AND created_by <> NEW.created_by
    AND EXISTS (
      SELECT 1 FROM content_piece_media pm
      WHERE pm.workspace_id = content_pieces.workspace_id AND pm.piece_id = content_pieces.id AND pm.asset_id = OLD.id
    )
    AND (
      status IN ('aprobacion_cliente', 'programada')
      OR (
        status IN ('aprobada', 'publicada')
        AND length(trim(body, ' ' || char(9) || char(10) || char(13))) = 0
        AND NOT EXISTS (
          SELECT 1 FROM content_piece_media m2
          WHERE m2.workspace_id = content_pieces.workspace_id AND m2.piece_id = content_pieces.id AND m2.asset_id <> OLD.id
        )
      )
    );

  DELETE FROM content_piece_media
  WHERE workspace_id = OLD.workspace_id AND asset_id = OLD.id
    AND EXISTS (
      SELECT 1 FROM content_pieces p
      WHERE p.workspace_id = content_piece_media.workspace_id AND p.id = content_piece_media.piece_id
        AND p.visibility = 'private' AND p.created_by <> NEW.created_by
    );
END;

CREATE TRIGGER IF NOT EXISTS trg_brand_media_assets_after_privatized
AFTER UPDATE OF visibility ON brand_media_assets FOR EACH ROW
WHEN OLD.visibility = 'workspace' AND NEW.visibility = 'private'
BEGIN
  DELETE FROM content_piece_media
  WHERE workspace_id = NEW.workspace_id AND asset_id = NEW.id
    AND EXISTS (
      SELECT 1 FROM content_pieces p
      WHERE p.workspace_id = content_piece_media.workspace_id AND p.id = content_piece_media.piece_id
        AND (p.visibility = 'workspace' OR p.created_by <> NEW.created_by)
    );
END;

-- Protección anti-oráculo y anti-bypass al borrar un activo (permite cascada limpia al eliminar el workspace completo).
CREATE TRIGGER IF NOT EXISTS trg_brand_media_assets_before_delete
BEFORE DELETE ON brand_media_assets FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM workspaces w WHERE w.id = OLD.workspace_id)
BEGIN
  SELECT CASE
    WHEN EXISTS (
      SELECT 1 FROM content_piece_media pm
      JOIN content_pieces p ON p.workspace_id = pm.workspace_id AND p.id = pm.piece_id
      WHERE pm.workspace_id = OLD.workspace_id AND pm.asset_id = OLD.id
        AND (
          (OLD.visibility = 'workspace' AND p.visibility = 'workspace')
          OR (OLD.visibility = 'private' AND p.visibility = 'private' AND p.created_by = OLD.created_by)
        )
        AND (
          p.status IN ('aprobacion_cliente', 'programada')
          OR (
            p.status IN ('aprobada', 'publicada')
            AND length(trim(p.body, ' ' || char(9) || char(10) || char(13))) = 0
            AND NOT EXISTS (
              SELECT 1 FROM content_piece_media m2
              WHERE m2.workspace_id = p.workspace_id AND m2.piece_id = p.id AND m2.asset_id <> OLD.id
            )
          )
        )
    )
    THEN RAISE(ABORT, 'brand_media_asset_protected')
  END;

  -- Al borrar un activo `workspace`, cualquier pieza `private` (de cualquier autor) protegida se degrada a `borrador` sin bloquear ni revelar nada.
  INSERT INTO content_piece_events (id, workspace_id, piece_id, kind, from_value, to_value, actor_id, at)
  SELECT
    lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' ||
          substr('89ab', 1 + (random() & 3), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
    p.workspace_id, p.id, 'status', p.status, 'borrador', p.created_by, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  FROM content_pieces p
  WHERE OLD.visibility = 'workspace'
    AND p.workspace_id = OLD.workspace_id
    AND p.visibility = 'private'
    AND EXISTS (
      SELECT 1 FROM content_piece_media pm
      WHERE pm.workspace_id = p.workspace_id AND pm.piece_id = p.id AND pm.asset_id = OLD.id
    )
    AND (
      p.status IN ('aprobacion_cliente', 'programada')
      OR (
        p.status IN ('aprobada', 'publicada')
        AND length(trim(p.body, ' ' || char(9) || char(10) || char(13))) = 0
        AND NOT EXISTS (
          SELECT 1 FROM content_piece_media m2
          WHERE m2.workspace_id = p.workspace_id AND m2.piece_id = p.id AND m2.asset_id <> OLD.id
        )
      )
    );

  UPDATE content_pieces
  SET status = 'borrador',
      published_date = NULL,
      version = version + 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE OLD.visibility = 'workspace'
    AND workspace_id = OLD.workspace_id
    AND visibility = 'private'
    AND EXISTS (
      SELECT 1 FROM content_piece_media pm
      WHERE pm.workspace_id = content_pieces.workspace_id AND pm.piece_id = content_pieces.id AND pm.asset_id = OLD.id
    )
    AND (
      status IN ('aprobacion_cliente', 'programada')
      OR (
        status IN ('aprobada', 'publicada')
        AND length(trim(body, ' ' || char(9) || char(10) || char(13))) = 0
        AND NOT EXISTS (
          SELECT 1 FROM content_piece_media m2
          WHERE m2.workspace_id = content_pieces.workspace_id AND m2.piece_id = content_pieces.id AND m2.asset_id <> OLD.id
        )
      )
    );

  DELETE FROM content_piece_media
  WHERE workspace_id = OLD.workspace_id AND asset_id = OLD.id;
END;

-- =============================================================================
-- Triggers de vínculos pieza <-> medio (`content_piece_media`)
-- =============================================================================

CREATE TRIGGER IF NOT EXISTS trg_content_piece_media_before_insert
BEFORE INSERT ON content_piece_media FOR EACH ROW
BEGIN
  SELECT CASE
    WHEN EXISTS (
      SELECT 1 FROM brand_media_assets a
      WHERE a.workspace_id = NEW.workspace_id AND a.id = NEW.asset_id AND a.archived_at IS NOT NULL
    )
    THEN RAISE(ABORT, 'brand_media_asset_archived')
    WHEN NOT EXISTS (
      SELECT 1 FROM content_pieces p
      JOIN brand_media_assets a ON a.workspace_id = p.workspace_id AND a.id = NEW.asset_id
      WHERE p.workspace_id = NEW.workspace_id AND p.id = NEW.piece_id
        AND (a.visibility = 'workspace' OR (p.visibility = 'private' AND a.created_by = p.created_by))
    )
    THEN RAISE(ABORT, 'workspace_piece_requires_workspace_media')
    WHEN (
      SELECT count(*) FROM content_piece_media m
      WHERE m.workspace_id = NEW.workspace_id AND m.piece_id = NEW.piece_id
    ) >= 10
    THEN RAISE(ABORT, 'content_piece_media_limit')
  END;
END;

CREATE TRIGGER IF NOT EXISTS trg_content_piece_media_before_update
BEFORE UPDATE ON content_piece_media FOR EACH ROW
WHEN NEW.workspace_id <> OLD.workspace_id
  OR NEW.piece_id <> OLD.piece_id
  OR NEW.asset_id <> OLD.asset_id
BEGIN
  SELECT RAISE(ABORT, 'content_piece_media_key_immutable');
END;

CREATE TRIGGER IF NOT EXISTS trg_content_piece_media_before_delete
BEFORE DELETE ON content_piece_media FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM workspaces w WHERE w.id = OLD.workspace_id)
  AND EXISTS (SELECT 1 FROM content_pieces p WHERE p.workspace_id = OLD.workspace_id AND p.id = OLD.piece_id)
BEGIN
  SELECT CASE
    WHEN EXISTS (
      SELECT 1 FROM content_pieces p
      WHERE p.workspace_id = OLD.workspace_id AND p.id = OLD.piece_id
        AND (
          p.status IN ('aprobacion_cliente', 'programada')
          OR (
            p.status IN ('aprobada', 'publicada')
            AND length(trim(p.body, ' ' || char(9) || char(10) || char(13))) = 0
            AND NOT EXISTS (
              SELECT 1 FROM content_piece_media m2
              WHERE m2.workspace_id = OLD.workspace_id AND m2.piece_id = OLD.piece_id AND m2.asset_id <> OLD.asset_id
            )
          )
        )
    )
    THEN RAISE(ABORT, 'brand_media_asset_protected')
  END;
END;

-- =============================================================================
-- Triggers de preparación (`body`), comentarios y visibilidad en `content_pieces`
-- =============================================================================

-- Impide vaciar `body` en piezas aprobadas/publicadas sin medios (solo cuando cambia `body` para mantener compatibilidad con piezas heredadas pre-0007).
CREATE TRIGGER IF NOT EXISTS trg_content_pieces_check_body_readiness
BEFORE UPDATE OF body ON content_pieces FOR EACH ROW
WHEN NEW.body IS NOT OLD.body
  AND NEW.status IN ('aprobada', 'publicada')
  AND length(trim(NEW.body, ' ' || char(9) || char(10) || char(13))) = 0
  AND NOT EXISTS (
    SELECT 1 FROM content_piece_media m
    WHERE m.workspace_id = NEW.workspace_id AND m.piece_id = NEW.id
  )
BEGIN
  SELECT RAISE(ABORT, 'piece_missing_content');
END;

-- Impide privatizar una pieza que tiene comentarios activos de otras personas.
CREATE TRIGGER IF NOT EXISTS trg_content_pieces_check_privatize_comments
BEFORE UPDATE OF visibility ON content_pieces FOR EACH ROW
WHEN OLD.visibility = 'workspace' AND NEW.visibility = 'private'
  AND EXISTS (
    SELECT 1 FROM content_piece_comments c
    WHERE c.workspace_id = NEW.workspace_id AND c.piece_id = NEW.id
      AND c.deleted_at IS NULL AND c.author_id <> NEW.created_by
  )
BEGIN
  SELECT RAISE(ABORT, 'piece_has_shared_comments');
END;

-- Al privatizar una pieza: purga comentarios ya borrados de otros autores y desvincula `todos` incompatibles.
CREATE TRIGGER IF NOT EXISTS trg_content_pieces_after_privatized
AFTER UPDATE OF visibility ON content_pieces FOR EACH ROW
WHEN OLD.visibility = 'workspace' AND NEW.visibility = 'private'
BEGIN
  DELETE FROM content_piece_comments
  WHERE workspace_id = NEW.workspace_id AND piece_id = NEW.id
    AND deleted_at IS NOT NULL AND author_id <> NEW.created_by;
  UPDATE todos
    SET piece_id = NULL
  WHERE workspace_id = NEW.workspace_id AND piece_id = NEW.id
    AND (visibility = 'workspace' OR created_by <> NEW.created_by);
END;

-- Al compartir una pieza (`private -> workspace`): desvincula medios `private` (aborta si la pieza protegida quedaría vacía).
CREATE TRIGGER IF NOT EXISTS trg_content_pieces_after_shared
AFTER UPDATE OF visibility ON content_pieces FOR EACH ROW
WHEN OLD.visibility = 'private' AND NEW.visibility = 'workspace'
BEGIN
  DELETE FROM content_piece_media
  WHERE workspace_id = NEW.workspace_id AND piece_id = NEW.id
    AND EXISTS (
      SELECT 1 FROM brand_media_assets a
      WHERE a.workspace_id = content_piece_media.workspace_id AND a.id = content_piece_media.asset_id
        AND a.visibility = 'private'
    );
END;

-- =============================================================================
-- Triggers de vínculos opcionales en `todos` (`brand_id` y `piece_id`)
-- =============================================================================

CREATE TRIGGER IF NOT EXISTS trg_content_pieces_unlink_todos_before_delete
BEFORE DELETE ON content_pieces FOR EACH ROW
BEGIN
  UPDATE todos SET piece_id = NULL WHERE workspace_id = OLD.workspace_id AND piece_id = OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_brands_unlink_todos_before_delete
BEFORE DELETE ON brands FOR EACH ROW
BEGIN
  UPDATE todos SET brand_id = NULL WHERE workspace_id = OLD.workspace_id AND brand_id = OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_brands_unlink_todos_on_privatized
AFTER UPDATE OF visibility ON brands FOR EACH ROW
WHEN OLD.visibility = 'workspace' AND NEW.visibility = 'private'
BEGIN
  UPDATE todos
    SET brand_id = NULL
  WHERE workspace_id = NEW.workspace_id AND brand_id = NEW.id
    AND (visibility = 'workspace' OR created_by <> NEW.created_by);
END;

CREATE TRIGGER IF NOT EXISTS trg_todos_check_brand_insert
BEFORE INSERT ON todos FOR EACH ROW
WHEN NEW.brand_id IS NOT NULL
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM brands b
      WHERE b.workspace_id = NEW.workspace_id AND b.id = NEW.brand_id
        AND (b.visibility = 'workspace' OR (NEW.visibility = 'private' AND b.created_by = NEW.created_by))
    )
    THEN RAISE(ABORT, 'todo_brand_link_invalid')
    WHEN EXISTS (
      SELECT 1 FROM brands b
      WHERE b.workspace_id = NEW.workspace_id AND b.id = NEW.brand_id AND b.archived_at IS NOT NULL
    )
    THEN RAISE(ABORT, 'todo_brand_archived')
  END;
END;

CREATE TRIGGER IF NOT EXISTS trg_todos_check_brand_update
BEFORE UPDATE OF workspace_id, brand_id, visibility, created_by ON todos FOR EACH ROW
WHEN NEW.brand_id IS NOT NULL
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM brands b
      WHERE b.workspace_id = NEW.workspace_id AND b.id = NEW.brand_id
        AND (b.visibility = 'workspace' OR (NEW.visibility = 'private' AND b.created_by = NEW.created_by))
    )
    THEN RAISE(ABORT, 'todo_brand_link_invalid')
    WHEN NEW.brand_id IS NOT OLD.brand_id AND EXISTS (
      SELECT 1 FROM brands b
      WHERE b.workspace_id = NEW.workspace_id AND b.id = NEW.brand_id AND b.archived_at IS NOT NULL
    )
    THEN RAISE(ABORT, 'todo_brand_archived')
  END;
END;

CREATE TRIGGER IF NOT EXISTS trg_todos_check_piece_insert
BEFORE INSERT ON todos FOR EACH ROW
WHEN NEW.piece_id IS NOT NULL
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM content_pieces p
      WHERE p.workspace_id = NEW.workspace_id AND p.id = NEW.piece_id
        AND (p.visibility = 'workspace' OR (NEW.visibility = 'private' AND p.created_by = NEW.created_by))
    )
    THEN RAISE(ABORT, 'todo_piece_link_invalid')
    WHEN EXISTS (
      SELECT 1 FROM content_pieces p
      WHERE p.workspace_id = NEW.workspace_id AND p.id = NEW.piece_id AND p.archived_at IS NOT NULL
    )
    THEN RAISE(ABORT, 'todo_piece_archived')
  END;
END;

CREATE TRIGGER IF NOT EXISTS trg_todos_check_piece_update
BEFORE UPDATE OF workspace_id, piece_id, visibility, created_by ON todos FOR EACH ROW
WHEN NEW.piece_id IS NOT NULL
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM content_pieces p
      WHERE p.workspace_id = NEW.workspace_id AND p.id = NEW.piece_id
        AND (p.visibility = 'workspace' OR (NEW.visibility = 'private' AND p.created_by = NEW.created_by))
    )
    THEN RAISE(ABORT, 'todo_piece_link_invalid')
    WHEN NEW.piece_id IS NOT OLD.piece_id AND EXISTS (
      SELECT 1 FROM content_pieces p
      WHERE p.workspace_id = NEW.workspace_id AND p.id = NEW.piece_id AND p.archived_at IS NOT NULL
    )
    THEN RAISE(ABORT, 'todo_piece_archived')
  END;
END;
