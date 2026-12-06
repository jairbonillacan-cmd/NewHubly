-- Migración 0004 (D1 / SQLite · ADR 0011, ADR 0015, Issues #189, #191, #228): marcas, piezas editoriales e historial inmutable.
-- Reversión (SQLite): DROP TRIGGER IF EXISTS trg_content_piece_events_no_update; DROP TRIGGER IF EXISTS trg_content_pieces_check_brand_visibility_update; DROP TRIGGER IF EXISTS trg_content_pieces_check_brand_visibility_insert; DROP TRIGGER IF EXISTS trg_brands_unlink_pieces_on_privatized; DROP TRIGGER IF EXISTS trg_brands_unlink_pieces_before_delete; DROP TABLE IF EXISTS content_piece_events; DROP TABLE IF EXISTS content_pieces; DROP TABLE IF EXISTS brands;

CREATE TABLE IF NOT EXISTS brands (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  created_by TEXT NOT NULL,
  visibility TEXT NOT NULL DEFAULT 'workspace' CHECK (visibility IN ('private', 'workspace')),
  name TEXT NOT NULL CHECK (length(trim(name, ' ' || char(9) || char(10) || char(13))) BETWEEN 1 AND 120),
  color TEXT NOT NULL DEFAULT 'azul' CHECK (color IN ('azul', 'arena', 'verde', 'lila')),
  archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (workspace_id, id)
);
CREATE INDEX IF NOT EXISTS brands_workspace_visibility_archived_idx ON brands (workspace_id, visibility, archived_at);
CREATE INDEX IF NOT EXISTS brands_workspace_created_idx ON brands (workspace_id, created_by);

CREATE TABLE IF NOT EXISTS content_pieces (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  brand_id TEXT,
  created_by TEXT NOT NULL,
  visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'workspace')),
  title TEXT NOT NULL CHECK (length(trim(title, ' ' || char(9) || char(10) || char(13))) BETWEEN 1 AND 280),
  brief TEXT NOT NULL DEFAULT '' CHECK (length(brief) <= 10000),
  campaign TEXT NOT NULL DEFAULT '' CHECK (length(campaign) <= 120),
  channel TEXT NOT NULL DEFAULT 'instagram' CHECK (channel IN ('instagram', 'facebook', 'tiktok', 'linkedin', 'x', 'youtube', 'blog', 'email', 'otro')),
  planned_date TEXT NOT NULL CHECK (length(planned_date) = 10 AND planned_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  planned_time TEXT CHECK (planned_time IS NULL OR (length(planned_time) = 5 AND (planned_time GLOB '[0-1][0-9]:[0-5][0-9]' OR planned_time GLOB '2[0-3]:[0-5][0-9]'))),
  assignee_id TEXT,
  status TEXT NOT NULL DEFAULT 'idea' CHECK (status IN ('idea', 'borrador', 'revision', 'aprobacion_cliente', 'programada', 'aprobada', 'publicada', 'medida')),
  published_date TEXT CHECK (published_date IS NULL OR (status = 'publicada' AND length(published_date) = 10 AND published_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')),
  archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, brand_id) REFERENCES brands (workspace_id, id) ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS content_pieces_workspace_planned_date_idx ON content_pieces (workspace_id, planned_date);
CREATE INDEX IF NOT EXISTS content_pieces_workspace_brand_idx ON content_pieces (workspace_id, brand_id);
CREATE INDEX IF NOT EXISTS content_pieces_workspace_visibility_archived_idx ON content_pieces (workspace_id, visibility, archived_at);

CREATE TABLE IF NOT EXISTS content_piece_events (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  piece_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('created', 'status', 'rescheduled', 'assigned')),
  from_value TEXT,
  to_value TEXT,
  actor_id TEXT NOT NULL,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (workspace_id, piece_id) REFERENCES content_pieces (workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS content_piece_events_workspace_piece_at_idx ON content_piece_events (workspace_id, piece_id, at);

-- Al borrar una marca, las piezas sobreviven sin marca (brand_id = NULL) (#228).
CREATE TRIGGER IF NOT EXISTS trg_brands_unlink_pieces_before_delete
BEFORE DELETE ON brands FOR EACH ROW
BEGIN
  UPDATE content_pieces SET brand_id = NULL WHERE workspace_id = OLD.workspace_id AND brand_id = OLD.id;
END;

-- Al privatizar una marca (workspace -> private), se desvinculan piezas compartidas y privadas de otros autores (#228).
CREATE TRIGGER IF NOT EXISTS trg_brands_unlink_pieces_on_privatized
AFTER UPDATE OF visibility ON brands FOR EACH ROW
WHEN OLD.visibility = 'workspace' AND NEW.visibility = 'private'
BEGIN
  UPDATE content_pieces
    SET brand_id = NULL
  WHERE workspace_id = NEW.workspace_id
    AND brand_id = NEW.id
    AND (visibility = 'workspace' OR created_by <> NEW.created_by);
END;

-- Invariante #228: una pieza workspace exige marca workspace; una pieza private solo acepta marca workspace o marca private del mismo autor.
CREATE TRIGGER IF NOT EXISTS trg_content_pieces_check_brand_visibility_insert
BEFORE INSERT ON content_pieces FOR EACH ROW
WHEN NEW.brand_id IS NOT NULL
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM brands b
      WHERE b.workspace_id = NEW.workspace_id AND b.id = NEW.brand_id
        AND (b.visibility = 'workspace' OR (NEW.visibility = 'private' AND b.created_by = NEW.created_by))
    )
    THEN RAISE(ABORT, 'workspace_piece_requires_workspace_brand')
  END;
END;

CREATE TRIGGER IF NOT EXISTS trg_content_pieces_check_brand_visibility_update
BEFORE UPDATE OF brand_id, visibility ON content_pieces FOR EACH ROW
WHEN NEW.brand_id IS NOT NULL
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM brands b
      WHERE b.workspace_id = NEW.workspace_id AND b.id = NEW.brand_id
        AND (b.visibility = 'workspace' OR (NEW.visibility = 'private' AND b.created_by = NEW.created_by))
    )
    THEN RAISE(ABORT, 'workspace_piece_requires_workspace_brand')
  END;
END;

-- El historial de eventos editoriales es de solo inserción (inmutable).
CREATE TRIGGER IF NOT EXISTS trg_content_piece_events_no_update
BEFORE UPDATE ON content_piece_events FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'content_piece_events_immutable');
END;
