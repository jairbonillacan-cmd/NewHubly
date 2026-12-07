-- Migración 0009 (D1 / SQLite · ADR 0018): portal de aprobación del cliente sin cuenta.
-- Reversión (SQLite): DROP TRIGGER IF EXISTS trg_content_piece_events_no_replace; DROP TRIGGER IF EXISTS trg_content_piece_media_clear_client_approval_published_delete; DROP TRIGGER IF EXISTS trg_content_piece_media_clear_client_approval_published_change; DROP TRIGGER IF EXISTS trg_content_piece_media_clear_client_approval_published; DROP TRIGGER IF EXISTS trg_content_pieces_client_approved_guard; DROP TRIGGER IF EXISTS trg_content_piece_events_actor_provenance; DROP TRIGGER IF EXISTS trg_content_piece_media_break_client_approval_position; DROP TRIGGER IF EXISTS trg_brand_media_assets_frozen_delete; DROP TRIGGER IF EXISTS trg_approval_link_pieces_apply_decision; DROP TRIGGER IF EXISTS trg_content_piece_media_break_client_approval_delete; DROP TRIGGER IF EXISTS trg_content_piece_media_break_client_approval_insert; DROP TRIGGER IF EXISTS trg_content_pieces_break_client_approval; DROP TRIGGER IF EXISTS trg_content_pieces_withdraw_client_approval; DROP TRIGGER IF EXISTS trg_content_pieces_client_approval_status; DROP TRIGGER IF EXISTS trg_content_pieces_id_immutable; DROP TRIGGER IF EXISTS trg_content_pieces_client_approval_insert; DROP TRIGGER IF EXISTS trg_content_pieces_no_privatize_with_approval; DROP TRIGGER IF EXISTS trg_content_piece_media_frozen_update; DROP TRIGGER IF EXISTS trg_content_piece_media_frozen_insert; DROP TRIGGER IF EXISTS trg_content_pieces_awaiting_client_decision; DROP TRIGGER IF EXISTS trg_brands_unlink_approval_links_on_privatized; DROP TRIGGER IF EXISTS trg_brands_unlink_approval_links_before_delete; DROP TRIGGER IF EXISTS trg_approval_decisions_no_delete; DROP TRIGGER IF EXISTS trg_approval_decisions_no_update; DROP TRIGGER IF EXISTS trg_approval_decisions_check_insert; DROP TRIGGER IF EXISTS trg_approval_link_pieces_no_delete; DROP TRIGGER IF EXISTS trg_approval_link_pieces_check_update; DROP TRIGGER IF EXISTS trg_approval_link_pieces_check_insert; DROP TRIGGER IF EXISTS trg_approval_links_no_delete; DROP TRIGGER IF EXISTS trg_approval_links_immutable; DROP TRIGGER IF EXISTS trg_approval_links_check_insert; DROP TABLE IF EXISTS approval_decisions; DROP TABLE IF EXISTS approval_link_pieces; DROP TABLE IF EXISTS approval_links; ALTER TABLE content_pieces DROP COLUMN client_approved;
--
-- Notas frente al texto del ADR 0018 §3:
-- * `approval_links.brand_id` no usa `ON DELETE SET NULL`: en una clave compuesta pondría también `workspace_id` a NULL
--   (NOT NULL) y abortaría. Como en 0004/0007, un trigger `BEFORE DELETE ON brands` desvincula el enlace.
-- * Una pieza con historial de aprobación no se puede privatizar en una agencia: si su autor saliera (NV-1), el
--   `ON UPDATE CASCADE` movería sus filas de aprobación a otro espacio y rompería la clave hacia el enlace.

PRAGMA foreign_keys = ON;

-- =============================================================================
-- Tablas
-- =============================================================================

-- 1 solo mientras la pieza muestra exactamente lo que aprobó el cliente (ver triggers al final). Aditiva: 0 por defecto.
ALTER TABLE content_pieces ADD COLUMN client_approved INTEGER NOT NULL DEFAULT 0 CHECK (client_approved IN (0, 1));

CREATE TABLE IF NOT EXISTS approval_links (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  brand_id TEXT,
  token_hash TEXT NOT NULL UNIQUE CHECK (length(token_hash) = 64 AND token_hash NOT GLOB '*[^0-9a-f]*'),
  label TEXT CHECK (label IS NULL OR length(label) <= 80),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  revoked_by TEXT,
  UNIQUE (workspace_id, id),
  -- Fechas ISO 8601 en UTC estrictas (`IS` evita que NULL pase un CHECK en SQLite); comparaciones con `julianday`.
  CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at),
  CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', expires_at) IS expires_at),
  CHECK (revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', revoked_at) IS revoked_at),
  CHECK (
    julianday(created_at) IS NOT NULL
    AND julianday(expires_at) IS NOT NULL
    AND julianday(expires_at) > julianday(created_at)
    AND julianday(expires_at) - julianday(created_at) <= 14.0001
  ),
  CHECK ((revoked_at IS NULL) = (revoked_by IS NULL)),
  CHECK (revoked_by IS NULL OR length(trim(revoked_by, ' ' || char(9) || char(10) || char(13))) > 0),
  CHECK (revoked_at IS NULL OR (julianday(revoked_at) IS NOT NULL AND julianday(revoked_at) >= julianday(created_at))),
  FOREIGN KEY (workspace_id, brand_id) REFERENCES brands (workspace_id, id) ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS approval_links_workspace_live_idx ON approval_links (workspace_id, revoked_at, expires_at);

CREATE TABLE IF NOT EXISTS approval_link_pieces (
  workspace_id TEXT NOT NULL,
  link_id TEXT NOT NULL,
  piece_id TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pendiente' CHECK (state IN ('pendiente', 'aprobada', 'cambios', 'retirada')),
  decided_at TEXT CHECK (decided_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', decided_at) IS decided_at),
  PRIMARY KEY (workspace_id, link_id, piece_id),
  CHECK ((state = 'pendiente') = (decided_at IS NULL)),
  FOREIGN KEY (workspace_id, link_id) REFERENCES approval_links (workspace_id, id) ON UPDATE CASCADE ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, piece_id) REFERENCES content_pieces (workspace_id, id) ON UPDATE CASCADE ON DELETE CASCADE
);
-- Una pieza está como mucho en un enlace pendiente.
CREATE UNIQUE INDEX IF NOT EXISTS approval_link_pieces_one_pending_idx
  ON approval_link_pieces (workspace_id, piece_id) WHERE state = 'pendiente';
CREATE INDEX IF NOT EXISTS approval_link_pieces_workspace_piece_idx ON approval_link_pieces (workspace_id, piece_id);

CREATE TABLE IF NOT EXISTS approval_decisions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  link_id TEXT NOT NULL,
  piece_id TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('aprobada', 'cambios')),
  reviewer_name TEXT NOT NULL CHECK (
    length(reviewer_name) <= 80
    AND length(trim(reviewer_name, ' ' || char(9) || char(10) || char(13))) BETWEEN 1 AND 80
    AND reviewer_name NOT GLOB ('*[' || char(1) || '-' || char(31) || char(127) || ']*')
    AND instr(reviewer_name, char(0)) = 0
  ),
  comment TEXT CHECK (comment IS NULL OR (length(comment) <= 2000 AND instr(comment, char(0)) = 0)),
  created_at TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at),
  UNIQUE (workspace_id, link_id, piece_id),
  CHECK (decision = 'aprobada' OR length(trim(coalesce(comment, ''), ' ' || char(9) || char(10) || char(13))) >= 1),
  FOREIGN KEY (workspace_id, link_id) REFERENCES approval_links (workspace_id, id) ON UPDATE CASCADE ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, piece_id) REFERENCES content_pieces (workspace_id, id) ON UPDATE CASCADE ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS approval_decisions_workspace_piece_created_idx ON approval_decisions (workspace_id, piece_id, created_at);

-- =============================================================================
-- Enlaces (`approval_links`)
-- =============================================================================

-- Solo un owner/admin vivo emite; nace sin revocar; tope de 50 enlaces vivos por espacio.
CREATE TRIGGER IF NOT EXISTS trg_approval_links_check_insert
BEFORE INSERT ON approval_links FOR EACH ROW
BEGIN
  SELECT CASE
    -- `INSERT OR REPLACE` borraría el enlace (y en cascada su historial) sin disparar `*_no_delete`: D1 corre con
    -- `recursive_triggers` apagado. Este trigger corre antes de resolver el conflicto.
    WHEN EXISTS (SELECT 1 FROM approval_links l WHERE l.id = NEW.id OR l.token_hash = NEW.token_hash)
      THEN RAISE(ABORT, 'approval_link_immutable')
    WHEN NEW.revoked_at IS NOT NULL THEN RAISE(ABORT, 'approval_link_invalid')
    WHEN NOT EXISTS (
      SELECT 1 FROM workspace_members m
      WHERE m.workspace_id = NEW.workspace_id AND m.user_id = NEW.created_by AND m.role IN ('owner', 'admin')
    ) THEN RAISE(ABORT, 'approval_link_issuer_forbidden')
    -- El portal muestra la marca a un externo: debe ser compartida, o la `private` del propio owner en `personal`.
    WHEN NEW.brand_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM brands b JOIN workspaces w ON w.id = b.workspace_id
      WHERE b.workspace_id = NEW.workspace_id AND b.id = NEW.brand_id
        AND (b.visibility = 'workspace' OR (w.kind = 'personal' AND b.created_by = NEW.created_by))
    ) THEN RAISE(ABORT, 'approval_link_brand_invalid')
    -- Con el reloj de la base: ni fechas inválidas (NULL en julianday) ni un `created_at` futuro pueden alargar la vida más allá de 14 días desde hoy.
    WHEN julianday(NEW.created_at) IS NULL
      OR julianday(NEW.expires_at) IS NULL
      OR julianday(NEW.created_at) > julianday('now') + (1.0 / 1440)
      OR julianday(NEW.expires_at) > julianday('now') + 14.0001
    THEN RAISE(ABORT, 'approval_link_invalid')
    WHEN (
      SELECT count(*) FROM approval_links l
      WHERE l.workspace_id = NEW.workspace_id AND l.revoked_at IS NULL AND julianday(l.expires_at) > julianday('now')
    ) >= 50 THEN RAISE(ABORT, 'approval_links_live_limit')
  END;
END;

-- Hash, espacio, emisor, fechas y etiqueta son inmutables. La revocación es de un solo sentido y solo la realiza un
-- owner/admin vivo. La marca solo puede pasar a NULL cuando ya no quedan piezas pendientes (al borrar o privatizar la marca).
CREATE TRIGGER IF NOT EXISTS trg_approval_links_immutable
BEFORE UPDATE ON approval_links FOR EACH ROW
BEGIN
  SELECT CASE
    WHEN NEW.id <> OLD.id
      OR NEW.workspace_id <> OLD.workspace_id
      OR NEW.token_hash <> OLD.token_hash
      OR NEW.created_by <> OLD.created_by
      OR NEW.created_at <> OLD.created_at
      OR NEW.expires_at <> OLD.expires_at
      OR NEW.label IS NOT OLD.label
      OR (NEW.brand_id IS NOT OLD.brand_id AND NEW.brand_id IS NOT NULL)
      OR (OLD.revoked_at IS NOT NULL AND (NEW.revoked_at IS NOT OLD.revoked_at OR NEW.revoked_by IS NOT OLD.revoked_by))
    THEN RAISE(ABORT, 'approval_link_immutable')
    WHEN OLD.brand_id IS NOT NULL AND NEW.brand_id IS NULL
      AND EXISTS (SELECT 1 FROM workspaces w WHERE w.id = OLD.workspace_id)
      AND EXISTS (
        SELECT 1 FROM approval_link_pieces lp
        WHERE lp.workspace_id = OLD.workspace_id AND lp.link_id = OLD.id AND lp.state = 'pendiente'
      )
    THEN RAISE(ABORT, 'piece_awaiting_client_decision')
    WHEN OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL AND NEW.revoked_by IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM workspace_members m
        WHERE m.workspace_id = NEW.workspace_id AND m.user_id = NEW.revoked_by AND m.role IN ('owner', 'admin')
      )
    THEN RAISE(ABORT, 'approval_link_revoker_forbidden')
  END;
END;

-- Un enlace no se borra (se revoca); solo cae en cascada con su espacio.
CREATE TRIGGER IF NOT EXISTS trg_approval_links_no_delete
BEFORE DELETE ON approval_links FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM workspaces w WHERE w.id = OLD.workspace_id)
BEGIN
  SELECT RAISE(ABORT, 'approval_link_immutable');
END;

-- =============================================================================
-- Piezas del enlace (`approval_link_pieces`)
-- =============================================================================

-- Elegibilidad (espejo de `isPieceEligibleForApproval`): pieza viva, en `revision`, con la marca del enlace, con
-- contenido y compartida. En una agencia nunca entra una pieza `private`, ni la del emisor. Máximo 20 por enlace.
CREATE TRIGGER IF NOT EXISTS trg_approval_link_pieces_check_insert
BEFORE INSERT ON approval_link_pieces FOR EACH ROW
BEGIN
  SELECT CASE
    -- Sin `INSERT OR REPLACE`: sustituir una fila decidida por una pendiente reabriría una decisión vieja.
    WHEN EXISTS (
      SELECT 1 FROM approval_link_pieces x
      WHERE x.workspace_id = NEW.workspace_id AND x.link_id = NEW.link_id AND x.piece_id = NEW.piece_id
    ) THEN RAISE(ABORT, 'approval_link_pieces_immutable')
    -- Tampoco vía el índice parcial: REPLACE/IGNORE con otro enlace movería o perdería en silencio la fila pendiente.
    WHEN EXISTS (
      SELECT 1 FROM approval_link_pieces x
      WHERE x.workspace_id = NEW.workspace_id AND x.piece_id = NEW.piece_id AND x.state = 'pendiente'
    ) THEN RAISE(ABORT, 'approval_piece_already_pending')
    WHEN NEW.state <> 'pendiente' THEN RAISE(ABORT, 'approval_piece_not_eligible')
    WHEN NOT EXISTS (
      SELECT 1 FROM approval_links l
      WHERE l.workspace_id = NEW.workspace_id AND l.id = NEW.link_id
        AND l.revoked_at IS NULL AND julianday(l.expires_at) > julianday('now')
    ) THEN RAISE(ABORT, 'approval_piece_not_eligible')
    WHEN NOT EXISTS (
      SELECT 1
      FROM content_pieces p
      JOIN approval_links l ON l.workspace_id = p.workspace_id AND l.id = NEW.link_id
      JOIN workspaces w ON w.id = p.workspace_id
      WHERE p.workspace_id = NEW.workspace_id AND p.id = NEW.piece_id
        AND p.archived_at IS NULL
        AND p.status = 'revision'
        AND p.brand_id IS l.brand_id
        AND NOT EXISTS (
          SELECT 1 FROM approval_link_pieces lp2
          JOIN content_pieces p2 ON p2.workspace_id = lp2.workspace_id AND p2.id = lp2.piece_id
          WHERE lp2.workspace_id = NEW.workspace_id AND lp2.link_id = NEW.link_id
            AND p2.brand_id IS NOT p.brand_id
        )
        AND (
          length(trim(p.body, ' ' || char(9) || char(10) || char(13))) > 0
          OR EXISTS (SELECT 1 FROM content_piece_media m WHERE m.workspace_id = p.workspace_id AND m.piece_id = p.id)
        )
        AND (p.visibility = 'workspace' OR (w.kind = 'personal' AND p.created_by = l.created_by))
    ) THEN RAISE(ABORT, 'approval_piece_not_eligible')
    WHEN (
      SELECT count(*) FROM approval_link_pieces lp WHERE lp.workspace_id = NEW.workspace_id AND lp.link_id = NEW.link_id
    ) >= 20 THEN RAISE(ABORT, 'approval_link_pieces_limit')
  END;
END;

-- Solo `state` y `decided_at` cambian, una vez y desde `pendiente`:
-- * `aprobada`/`cambios` exigen la decisión del cliente ya insertada con ese mismo resultado.
-- * `retirada` solo cuando la pieza ya salió de `aprobacion_cliente` (lo hace el trigger de retirada). Así, una pieza en
--   `aprobacion_cliente` siempre tiene exactamente una fila pendiente, y solo la decisión del cliente la saca de ahí.
CREATE TRIGGER IF NOT EXISTS trg_approval_link_pieces_check_update
BEFORE UPDATE ON approval_link_pieces FOR EACH ROW
BEGIN
  SELECT CASE
    WHEN NEW.workspace_id <> OLD.workspace_id OR NEW.link_id <> OLD.link_id OR NEW.piece_id <> OLD.piece_id
      OR OLD.state <> 'pendiente' OR NEW.state = 'pendiente'
    THEN RAISE(ABORT, 'approval_link_pieces_immutable')
    -- La decisión vale solo para lo que el cliente vio: la pieza sigue en `aprobacion_cliente` y el enlace sigue vivo.
    WHEN NEW.state IN ('aprobada', 'cambios') AND NOT EXISTS (
      SELECT 1 FROM approval_decisions d
      JOIN content_pieces p ON p.workspace_id = d.workspace_id AND p.id = d.piece_id
      JOIN approval_links l ON l.workspace_id = d.workspace_id AND l.id = d.link_id
      WHERE d.workspace_id = NEW.workspace_id AND d.link_id = NEW.link_id AND d.piece_id = NEW.piece_id
        AND d.decision = NEW.state AND p.status = 'aprobacion_cliente'
        AND l.revoked_at IS NULL AND julianday(l.expires_at) > julianday('now')
    ) THEN RAISE(ABORT, 'client_decision_required')
    WHEN NEW.state = 'retirada' AND EXISTS (
      SELECT 1 FROM content_pieces p
      WHERE p.workspace_id = NEW.workspace_id AND p.id = NEW.piece_id AND p.status = 'aprobacion_cliente'
    ) THEN RAISE(ABORT, 'client_approval_withdraw_via_status')
  END;
END;

-- La decisión del cliente mueve la pieza y deja el evento `cliente:<decisionId>` en la misma escritura.
CREATE TRIGGER IF NOT EXISTS trg_approval_link_pieces_apply_decision
AFTER UPDATE OF state ON approval_link_pieces FOR EACH ROW
WHEN OLD.state = 'pendiente' AND NEW.state IN ('aprobada', 'cambios')
  AND EXISTS (
    SELECT 1 FROM content_pieces p
    WHERE p.workspace_id = NEW.workspace_id AND p.id = NEW.piece_id AND p.status = 'aprobacion_cliente'
  )
BEGIN
  UPDATE content_pieces
    SET status = CASE NEW.state WHEN 'aprobada' THEN 'aprobada' ELSE 'borrador' END,
        client_approved = CASE NEW.state WHEN 'aprobada' THEN 1 ELSE 0 END,
        published_date = NULL,
        version = version + 1,
        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE workspace_id = NEW.workspace_id AND id = NEW.piece_id AND status = 'aprobacion_cliente';
  INSERT INTO content_piece_events (id, workspace_id, piece_id, kind, from_value, to_value, actor_id, at)
  SELECT
    lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' ||
          substr('89ab', 1 + (random() & 3), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
    NEW.workspace_id, NEW.piece_id, 'status', 'aprobacion_cliente',
    CASE NEW.state WHEN 'aprobada' THEN 'aprobada' ELSE 'borrador' END,
    'cliente:' || d.id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  FROM approval_decisions d
  WHERE d.workspace_id = NEW.workspace_id AND d.link_id = NEW.link_id AND d.piece_id = NEW.piece_id;
END;

CREATE TRIGGER IF NOT EXISTS trg_approval_link_pieces_no_delete
BEFORE DELETE ON approval_link_pieces FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM workspaces w WHERE w.id = OLD.workspace_id)
  AND EXISTS (SELECT 1 FROM content_pieces p WHERE p.workspace_id = OLD.workspace_id AND p.id = OLD.piece_id)
  AND EXISTS (SELECT 1 FROM approval_links l WHERE l.workspace_id = OLD.workspace_id AND l.id = OLD.link_id)
BEGIN
  SELECT RAISE(ABORT, 'approval_link_pieces_immutable');
END;

-- =============================================================================
-- Historial del cliente (`approval_decisions`)
-- =============================================================================

-- Una decisión solo se registra sobre una fila pendiente de un enlace vivo. La vigencia se mide con el reloj de la base,
-- nunca con una fecha que envíe quien escribe.
CREATE TRIGGER IF NOT EXISTS trg_approval_decisions_check_insert
BEFORE INSERT ON approval_decisions FOR EACH ROW
BEGIN
  SELECT CASE
    -- Sin `INSERT OR REPLACE`: una decisión no se sobrescribe.
    WHEN EXISTS (
      SELECT 1 FROM approval_decisions x
      WHERE x.id = NEW.id
        OR (x.workspace_id = NEW.workspace_id AND x.link_id = NEW.link_id AND x.piece_id = NEW.piece_id)
    ) THEN RAISE(ABORT, 'approval_decisions_immutable')
    WHEN NOT EXISTS (
      SELECT 1 FROM approval_link_pieces lp
      JOIN content_pieces p ON p.workspace_id = lp.workspace_id AND p.id = lp.piece_id
      WHERE lp.workspace_id = NEW.workspace_id AND lp.link_id = NEW.link_id AND lp.piece_id = NEW.piece_id
        AND lp.state = 'pendiente' AND p.status = 'aprobacion_cliente'
    ) THEN RAISE(ABORT, 'approval_decision_without_link_piece')
    WHEN NOT EXISTS (
      SELECT 1 FROM approval_links l
      WHERE l.workspace_id = NEW.workspace_id AND l.id = NEW.link_id
        AND l.revoked_at IS NULL AND julianday(l.expires_at) > julianday('now')
    ) THEN RAISE(ABORT, 'approval_link_not_live')
  END;
END;

CREATE TRIGGER IF NOT EXISTS trg_approval_decisions_no_update
BEFORE UPDATE ON approval_decisions FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'approval_decisions_immutable');
END;

CREATE TRIGGER IF NOT EXISTS trg_approval_decisions_no_delete
BEFORE DELETE ON approval_decisions FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM workspaces w WHERE w.id = OLD.workspace_id)
  AND EXISTS (SELECT 1 FROM content_pieces p WHERE p.workspace_id = OLD.workspace_id AND p.id = OLD.piece_id)
  AND EXISTS (SELECT 1 FROM approval_links l WHERE l.workspace_id = OLD.workspace_id AND l.id = OLD.link_id)
BEGIN
  SELECT RAISE(ABORT, 'approval_decisions_immutable');
END;

-- =============================================================================
-- Marcas
-- =============================================================================

CREATE TRIGGER IF NOT EXISTS trg_brands_unlink_approval_links_before_delete
BEFORE DELETE ON brands FOR EACH ROW
BEGIN
  UPDATE approval_links SET brand_id = NULL WHERE workspace_id = OLD.workspace_id AND brand_id = OLD.id;
END;

-- Al privatizar una marca, el enlace deja de mostrarla salvo que alguna de sus piezas la conserve, es decir, una pieza
-- `private` del autor de la marca (solo posible en el espacio personal). La condición no depende de si
-- `trg_brands_unlink_pieces_on_privatized` (0004) ya corrió: SQLite no garantiza el orden entre triggers.
CREATE TRIGGER IF NOT EXISTS trg_brands_unlink_approval_links_on_privatized
AFTER UPDATE OF visibility ON brands FOR EACH ROW
WHEN OLD.visibility = 'workspace' AND NEW.visibility = 'private'
BEGIN
  UPDATE approval_links
    SET brand_id = NULL
  WHERE workspace_id = NEW.workspace_id
    AND brand_id = NEW.id
    AND NOT EXISTS (
      SELECT 1 FROM approval_link_pieces lp
      JOIN content_pieces p ON p.workspace_id = lp.workspace_id AND p.id = lp.piece_id
      WHERE lp.workspace_id = approval_links.workspace_id AND lp.link_id = approval_links.id
        AND p.brand_id = NEW.id AND p.visibility = 'private' AND p.created_by = NEW.created_by
    );
END;

-- =============================================================================
-- Piezas editoriales (`content_pieces` / `content_piece_media`)
-- =============================================================================

-- Contenido congelado mientras el cliente decide: el cliente siempre decide sobre lo que se le envió. La fecha y el
-- responsable sí cambian. No aplica en la cascada de borrado del espacio.
CREATE TRIGGER IF NOT EXISTS trg_content_pieces_awaiting_client_decision
BEFORE UPDATE OF title, body, channel, brand_id, visibility, archived_at ON content_pieces FOR EACH ROW
WHEN OLD.status = 'aprobacion_cliente' AND NEW.status = 'aprobacion_cliente'
  AND (
    NEW.title IS NOT OLD.title OR NEW.body IS NOT OLD.body OR NEW.channel IS NOT OLD.channel
    OR NEW.brand_id IS NOT OLD.brand_id OR NEW.visibility IS NOT OLD.visibility OR NEW.archived_at IS NOT OLD.archived_at
  )
  AND EXISTS (SELECT 1 FROM workspaces w WHERE w.id = OLD.workspace_id)
BEGIN
  SELECT RAISE(ABORT, 'piece_awaiting_client_decision');
END;

CREATE TRIGGER IF NOT EXISTS trg_content_piece_media_frozen_insert
BEFORE INSERT ON content_piece_media FOR EACH ROW
WHEN EXISTS (
  SELECT 1 FROM content_pieces p
  WHERE p.workspace_id = NEW.workspace_id AND p.id = NEW.piece_id AND p.status = 'aprobacion_cliente'
)
BEGIN
  SELECT RAISE(ABORT, 'piece_awaiting_client_decision');
END;

CREATE TRIGGER IF NOT EXISTS trg_content_piece_media_frozen_update
BEFORE UPDATE OF position ON content_piece_media FOR EACH ROW
WHEN NEW.position IS NOT OLD.position AND EXISTS (
  SELECT 1 FROM content_pieces p
  WHERE p.workspace_id = OLD.workspace_id AND p.id = OLD.piece_id AND p.status = 'aprobacion_cliente'
)
BEGIN
  SELECT RAISE(ABORT, 'piece_awaiting_client_decision');
END;

-- Un medio vinculado a una pieza pendiente del cliente no se borra (cualquier visibilidad). Sin esto, en el espacio
-- personal 0007 intentaría degradar la pieza privada a `borrador` y abortaría con un error confuso.
CREATE TRIGGER IF NOT EXISTS trg_brand_media_assets_frozen_delete
BEFORE DELETE ON brand_media_assets FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM workspaces w WHERE w.id = OLD.workspace_id)
  AND EXISTS (
    SELECT 1 FROM content_piece_media pm
    JOIN content_pieces p ON p.workspace_id = pm.workspace_id AND p.id = pm.piece_id
    WHERE pm.workspace_id = OLD.workspace_id AND pm.asset_id = OLD.id AND p.status = 'aprobacion_cliente'
  )
BEGIN
  SELECT RAISE(ABORT, 'brand_media_asset_protected');
END;

CREATE TRIGGER IF NOT EXISTS trg_content_pieces_no_privatize_with_approval
BEFORE UPDATE OF visibility ON content_pieces FOR EACH ROW
WHEN OLD.visibility = 'workspace' AND NEW.visibility = 'private'
  AND EXISTS (SELECT 1 FROM workspaces w WHERE w.id = NEW.workspace_id AND w.kind = 'agency')
  AND EXISTS (SELECT 1 FROM approval_link_pieces lp WHERE lp.workspace_id = NEW.workspace_id AND lp.piece_id = NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'piece_has_client_approval_history');
END;

-- Una pieza nace sin aprobación del cliente, y `INSERT OR REPLACE` no puede sustituir una existente (borraría en cascada
-- su historial inmutable sin pasar por `*_no_delete`).
CREATE TRIGGER IF NOT EXISTS trg_content_pieces_client_approval_insert
BEFORE INSERT ON content_pieces FOR EACH ROW
BEGIN
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM content_pieces p WHERE p.id = NEW.id) THEN RAISE(ABORT, 'content_piece_no_replace')
    WHEN NEW.status = 'aprobacion_cliente' THEN RAISE(ABORT, 'client_approval_requires_link')
    WHEN NEW.client_approved <> 0 THEN RAISE(ABORT, 'client_actor_forged')
  END;
END;

-- El `id` de una pieza es inmutable: bloquea `UPDATE OR REPLACE content_pieces SET id = ...` (borraría historial en cascada).
CREATE TRIGGER IF NOT EXISTS trg_content_pieces_id_immutable
BEFORE UPDATE OF id ON content_pieces FOR EACH ROW
WHEN NEW.id <> OLD.id
BEGIN
  SELECT RAISE(ABORT, 'content_piece_id_immutable');
END;

-- Máquina de estados en la base (ADR 0018 §1): se entra a `aprobacion_cliente` solo desde `revision` y con una fila
-- pendiente; se sale a `revision` (retirar) o a `aprobada`/`borrador` solo con la decisión del cliente en el ciclo
-- vigente (la última fila del enlace para esa pieza). El equipo no puede fingir la decisión.
CREATE TRIGGER IF NOT EXISTS trg_content_pieces_client_approval_status
BEFORE UPDATE OF status ON content_pieces FOR EACH ROW
WHEN NEW.status IS NOT OLD.status AND (NEW.status = 'aprobacion_cliente' OR OLD.status = 'aprobacion_cliente')
BEGIN
  SELECT CASE
    -- Al entrar se revalida la elegibilidad con los valores nuevos: enlace vivo, misma marca, viva, con contenido y
    -- compartida (o la `private` del emisor en `personal`). Cubre una fila insertada fuera del batch de emisión.
    WHEN NEW.status = 'aprobacion_cliente' AND (
      OLD.status <> 'revision'
      OR NOT EXISTS (
        SELECT 1 FROM approval_link_pieces lp
        JOIN approval_links l ON l.workspace_id = lp.workspace_id AND l.id = lp.link_id
        JOIN workspaces w ON w.id = lp.workspace_id
        WHERE lp.workspace_id = NEW.workspace_id AND lp.piece_id = NEW.id AND lp.state = 'pendiente'
          AND l.revoked_at IS NULL AND julianday(l.expires_at) > julianday('now')
          AND NEW.brand_id IS l.brand_id
          AND NEW.archived_at IS NULL
          AND (
            length(trim(NEW.body, ' ' || char(9) || char(10) || char(13))) > 0
            OR EXISTS (SELECT 1 FROM content_piece_media m WHERE m.workspace_id = NEW.workspace_id AND m.piece_id = NEW.id)
          )
          AND (NEW.visibility = 'workspace' OR (w.kind = 'personal' AND NEW.created_by = l.created_by))
      )
    ) THEN RAISE(ABORT, 'client_approval_requires_link')
    WHEN OLD.status = 'aprobacion_cliente' AND NEW.status NOT IN ('revision', 'aprobada', 'borrador')
      THEN RAISE(ABORT, 'client_approval_invalid_exit')
    -- Mientras la pieza está en `aprobacion_cliente` su fila sigue pendiente, y las piezas heredadas pre-0009 sin enlace
    -- tampoco tienen decisión aplicada: solo `trg_approval_link_pieces_apply_decision`, tras decidirla, llega aquí.
    WHEN OLD.status = 'aprobacion_cliente' AND NEW.status IN ('aprobada', 'borrador') AND (
      EXISTS (
        SELECT 1 FROM approval_link_pieces lp
        WHERE lp.workspace_id = NEW.workspace_id AND lp.piece_id = NEW.id AND lp.state = 'pendiente'
      )
      OR NOT EXISTS (
        SELECT 1 FROM approval_decisions d
        JOIN approval_link_pieces lp
          ON lp.workspace_id = d.workspace_id AND lp.link_id = d.link_id AND lp.piece_id = d.piece_id
        WHERE d.workspace_id = NEW.workspace_id AND d.piece_id = NEW.id
          AND lp.state = d.decision
          AND NEW.status = CASE d.decision WHEN 'aprobada' THEN 'aprobada' ELSE 'borrador' END
      )
    ) THEN RAISE(ABORT, 'client_decision_required')
  END;
END;

-- Retirar la pieza (equipo o revocación) marca `retirada` su fila pendiente.
CREATE TRIGGER IF NOT EXISTS trg_content_pieces_withdraw_client_approval
AFTER UPDATE OF status ON content_pieces FOR EACH ROW
WHEN OLD.status = 'aprobacion_cliente' AND NEW.status = 'revision'
BEGIN
  UPDATE approval_link_pieces
    SET state = 'retirada', decided_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE workspace_id = NEW.workspace_id AND piece_id = NEW.id AND state = 'pendiente';
END;


-- =============================================================================
-- «Aprobada por el cliente» (`content_pieces.client_approved`)
-- =============================================================================
-- No se deduce del historial (que se podría reescribir con REPLACE o con cambios de estado sin evento): es un estado de
-- la propia pieza que solo la base enciende y apaga.
-- * Se enciende solo en `aprobacion_cliente → aprobada`, transición que únicamente hace
--   `trg_approval_link_pieces_apply_decision` tras la decisión del cliente (invariante de la fila pendiente).
-- * Se apaga en cuanto cambia lo que vio el cliente (título, copy, canal, marca o medios, incluido su orden) o la pieza
--   sale de `aprobada` hacia algo que no sea `publicada`. Si estaba en `aprobada`, además vuelve a `revision` con un
--   evento `sistema:aprobacion_invalidada`.

CREATE TRIGGER IF NOT EXISTS trg_content_pieces_client_approved_guard
BEFORE UPDATE OF client_approved, status ON content_pieces FOR EACH ROW
WHEN (
  NEW.client_approved = 1 AND OLD.client_approved = 0
  AND NOT (OLD.status = 'aprobacion_cliente' AND NEW.status = 'aprobada')
) OR (
  OLD.client_approved = 1 AND NEW.client_approved = 0
  AND OLD.status = 'aprobada' AND NEW.status IN ('aprobada', 'publicada')
)
BEGIN
  SELECT RAISE(ABORT, 'client_actor_forged');
END;

CREATE TRIGGER IF NOT EXISTS trg_content_pieces_break_client_approval
AFTER UPDATE OF title, body, channel, brand_id, status ON content_pieces FOR EACH ROW
WHEN OLD.client_approved = 1 AND NEW.client_approved = 1
  AND EXISTS (SELECT 1 FROM workspaces w WHERE w.id = NEW.workspace_id)
  AND (
    NEW.title IS NOT OLD.title OR NEW.body IS NOT OLD.body OR NEW.channel IS NOT OLD.channel OR NEW.brand_id IS NOT OLD.brand_id
    OR NEW.status NOT IN ('aprobada', 'publicada')
  )
BEGIN
  UPDATE content_pieces
    SET client_approved = 0,
        status = CASE WHEN NEW.status = 'aprobada' THEN 'revision' ELSE status END,
        version = version + CASE WHEN NEW.status = 'aprobada' THEN 1 ELSE 0 END,
        updated_at = CASE
          WHEN NEW.status = 'aprobada' AND NEW.updated_at IS OLD.updated_at THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
          ELSE updated_at
        END
  WHERE workspace_id = NEW.workspace_id AND id = NEW.id;
  INSERT INTO content_piece_events (id, workspace_id, piece_id, kind, from_value, to_value, actor_id, at)
  SELECT
    lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' ||
          substr('89ab', 1 + (random() & 3), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
    NEW.workspace_id, NEW.id, 'status', 'aprobada', 'revision', 'sistema:aprobacion_invalidada', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE NEW.status = 'aprobada';
END;

-- Medios (alta, baja o reorden) de una pieza aprobada por el cliente y aún en `aprobada`: vuelve a `revision`.
CREATE TRIGGER IF NOT EXISTS trg_content_piece_media_break_client_approval_insert
AFTER INSERT ON content_piece_media FOR EACH ROW
WHEN EXISTS (
  SELECT 1 FROM content_pieces p
  WHERE p.workspace_id = NEW.workspace_id AND p.id = NEW.piece_id AND p.client_approved = 1 AND p.status = 'aprobada'
)
BEGIN
  UPDATE content_pieces
    SET client_approved = 0, status = 'revision', version = version + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE workspace_id = NEW.workspace_id AND id = NEW.piece_id;
  INSERT INTO content_piece_events (id, workspace_id, piece_id, kind, from_value, to_value, actor_id, at)
  VALUES (
    lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' ||
          substr('89ab', 1 + (random() & 3), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
    NEW.workspace_id, NEW.piece_id, 'status', 'aprobada', 'revision', 'sistema:aprobacion_invalidada', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  );
END;

CREATE TRIGGER IF NOT EXISTS trg_content_piece_media_break_client_approval_position
AFTER UPDATE OF position ON content_piece_media FOR EACH ROW
WHEN NEW.position IS NOT OLD.position AND EXISTS (
  SELECT 1 FROM content_pieces p
  WHERE p.workspace_id = NEW.workspace_id AND p.id = NEW.piece_id AND p.client_approved = 1 AND p.status = 'aprobada'
)
BEGIN
  UPDATE content_pieces
    SET client_approved = 0, status = 'revision', version = version + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE workspace_id = NEW.workspace_id AND id = NEW.piece_id;
  INSERT INTO content_piece_events (id, workspace_id, piece_id, kind, from_value, to_value, actor_id, at)
  VALUES (
    lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' ||
          substr('89ab', 1 + (random() & 3), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
    NEW.workspace_id, NEW.piece_id, 'status', 'aprobada', 'revision', 'sistema:aprobacion_invalidada', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  );
END;

CREATE TRIGGER IF NOT EXISTS trg_content_piece_media_break_client_approval_delete
AFTER DELETE ON content_piece_media FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM workspaces w WHERE w.id = OLD.workspace_id)
  AND EXISTS (
    SELECT 1 FROM content_pieces p
    WHERE p.workspace_id = OLD.workspace_id AND p.id = OLD.piece_id AND p.client_approved = 1 AND p.status = 'aprobada'
  )
BEGIN
  UPDATE content_pieces
    SET client_approved = 0, status = 'revision', version = version + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE workspace_id = OLD.workspace_id AND id = OLD.piece_id;
  INSERT INTO content_piece_events (id, workspace_id, piece_id, kind, from_value, to_value, actor_id, at)
  VALUES (
    lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' ||
          substr('89ab', 1 + (random() & 3), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
    OLD.workspace_id, OLD.piece_id, 'status', 'aprobada', 'revision', 'sistema:aprobacion_invalidada', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  );
END;

-- Medios de una pieza aprobada por el cliente y ya `publicada`: deja de contar como aprobada por el cliente.
CREATE TRIGGER IF NOT EXISTS trg_content_piece_media_clear_client_approval_published
AFTER INSERT ON content_piece_media FOR EACH ROW
WHEN EXISTS (
  SELECT 1 FROM content_pieces p
  WHERE p.workspace_id = NEW.workspace_id AND p.id = NEW.piece_id AND p.client_approved = 1 AND p.status = 'publicada'
)
BEGIN
  UPDATE content_pieces SET client_approved = 0 WHERE workspace_id = NEW.workspace_id AND id = NEW.piece_id;
END;

CREATE TRIGGER IF NOT EXISTS trg_content_piece_media_clear_client_approval_published_change
AFTER UPDATE OF position ON content_piece_media FOR EACH ROW
WHEN NEW.position IS NOT OLD.position AND EXISTS (
  SELECT 1 FROM content_pieces p
  WHERE p.workspace_id = NEW.workspace_id AND p.id = NEW.piece_id AND p.client_approved = 1 AND p.status = 'publicada'
)
BEGIN
  UPDATE content_pieces SET client_approved = 0 WHERE workspace_id = NEW.workspace_id AND id = NEW.piece_id;
END;

CREATE TRIGGER IF NOT EXISTS trg_content_piece_media_clear_client_approval_published_delete
AFTER DELETE ON content_piece_media FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM workspaces w WHERE w.id = OLD.workspace_id)
  AND EXISTS (
    SELECT 1 FROM content_pieces p
    WHERE p.workspace_id = OLD.workspace_id AND p.id = OLD.piece_id AND p.client_approved = 1 AND p.status = 'publicada'
  )
BEGIN
  UPDATE content_pieces SET client_approved = 0 WHERE workspace_id = OLD.workspace_id AND id = OLD.piece_id;
END;

-- =============================================================================
-- Historial (`content_piece_events`)
-- =============================================================================

-- Sin `INSERT OR REPLACE`: con `recursive_triggers` apagado, REPLACE sustituiría un evento sin pasar por `*_no_delete`.
CREATE TRIGGER IF NOT EXISTS trg_content_piece_events_no_replace
BEFORE INSERT ON content_piece_events FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM content_piece_events e WHERE e.id = NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'content_piece_events_immutable');
END;

-- Procedencia: un evento `cliente:<decisionId>` solo refleja una decisión real de esa pieza, ya aplicada, con el mismo
-- resultado y una sola vez; un evento `sistema:` solo una ruptura ya hecha. El historial que ve el equipo no miente.
CREATE TRIGGER IF NOT EXISTS trg_content_piece_events_actor_provenance
BEFORE INSERT ON content_piece_events FOR EACH ROW
WHEN substr(NEW.actor_id, 1, 8) = 'cliente:' OR substr(NEW.actor_id, 1, 8) = 'sistema:'
BEGIN
  SELECT CASE
    WHEN substr(NEW.actor_id, 1, 8) = 'cliente:' AND (
      NEW.kind <> 'status'
      OR NEW.from_value IS NOT 'aprobacion_cliente'
      OR NOT EXISTS (
        SELECT 1 FROM approval_decisions d
        JOIN approval_link_pieces lp ON lp.workspace_id = d.workspace_id AND lp.link_id = d.link_id AND lp.piece_id = d.piece_id
        WHERE d.id = substr(NEW.actor_id, 9) AND d.workspace_id = NEW.workspace_id AND d.piece_id = NEW.piece_id
          AND lp.state = d.decision
          AND NEW.to_value = CASE d.decision WHEN 'aprobada' THEN 'aprobada' ELSE 'borrador' END
      )
      OR EXISTS (
        SELECT 1 FROM content_piece_events e
        WHERE e.workspace_id = NEW.workspace_id AND e.piece_id = NEW.piece_id AND e.actor_id = NEW.actor_id
      )
    ) THEN RAISE(ABORT, 'client_actor_forged')
    WHEN substr(NEW.actor_id, 1, 8) = 'sistema:' AND (
      NEW.actor_id <> 'sistema:aprobacion_invalidada'
      OR NEW.kind <> 'status' OR NEW.from_value IS NOT 'aprobada' OR NEW.to_value IS NOT 'revision'
      OR NOT EXISTS (
        SELECT 1 FROM content_pieces p
        WHERE p.workspace_id = NEW.workspace_id AND p.id = NEW.piece_id
          AND p.status = 'revision' AND p.client_approved = 0
      )
      OR (
        SELECT count(*) FROM content_piece_events e
        WHERE e.workspace_id = NEW.workspace_id AND e.piece_id = NEW.piece_id
          AND e.actor_id = 'sistema:aprobacion_invalidada'
      ) >= (
        SELECT count(*) FROM approval_decisions d
        WHERE d.workspace_id = NEW.workspace_id AND d.piece_id = NEW.piece_id
          AND d.decision = 'aprobada'
      )
      OR (
        SELECT substr(e.actor_id, 1, 8) = 'cliente:' AND e.to_value = 'aprobada'
        FROM content_piece_events e
        WHERE e.workspace_id = NEW.workspace_id AND e.piece_id = NEW.piece_id AND e.kind = 'status'
        ORDER BY e.rowid DESC LIMIT 1
      ) IS NOT 1
    ) THEN RAISE(ABORT, 'client_actor_forged')
  END;
END;
