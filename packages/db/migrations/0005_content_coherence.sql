-- Coherencia del calendario editorial (#354, P2 de la revisión independiente de #350).
-- Reversión (SQLite): DROP TRIGGER IF EXISTS trg_content_pieces_private_assignee_insert; DROP TRIGGER IF EXISTS trg_content_pieces_private_assignee_update; DROP TRIGGER IF EXISTS trg_content_pieces_archived_brand_insert; DROP TRIGGER IF EXISTS trg_content_pieces_archived_brand_update; y recrear trg_workspace_members_clear_content_assignee tal como está en 0004 (la limpieza de datos 1b no se deshace).

-- 1) Una pieza privada solo la ve su autor: no puede tener como responsable a otra persona (no vería la pieza
--    asignada y una vista «asignadas a mí» revelaría que existe). Cubre crear, reasignar y privatizar.
CREATE TRIGGER IF NOT EXISTS trg_content_pieces_private_assignee_insert
BEFORE INSERT ON content_pieces FOR EACH ROW
WHEN NEW.visibility = 'private' AND NEW.assignee_id IS NOT NULL AND NEW.assignee_id <> NEW.created_by
BEGIN
  SELECT RAISE(ABORT, 'private_piece_assignee_must_be_author');
END;

CREATE TRIGGER IF NOT EXISTS trg_content_pieces_private_assignee_update
BEFORE UPDATE OF visibility, assignee_id, created_by ON content_pieces FOR EACH ROW
WHEN NEW.visibility = 'private' AND NEW.assignee_id IS NOT NULL AND NEW.assignee_id <> NEW.created_by
BEGIN
  SELECT RAISE(ABORT, 'private_piece_assignee_must_be_author');
END;

-- 1b) Datos previos: una pieza privada con responsable ajeno pierde ese responsable y queda en el historial.
INSERT INTO content_piece_events (id, workspace_id, piece_id, kind, from_value, to_value, actor_id, at)
SELECT
  lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' ||
        substr('89ab', 1 + (random() & 3), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
  p.workspace_id, p.id, 'assigned', p.assignee_id, NULL, p.created_by, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM content_pieces p
WHERE p.visibility = 'private' AND p.assignee_id IS NOT NULL AND p.assignee_id <> p.created_by;

UPDATE content_pieces SET assignee_id = NULL
WHERE visibility = 'private' AND assignee_id IS NOT NULL AND assignee_id <> created_by;

-- 2) Una marca archivada no recibe piezas nuevas ni piezas que cambian de marca. Los vínculos que ya existían
--    se conservan (archivar no reescribe el historial ni bloquea editar esas piezas).
CREATE TRIGGER IF NOT EXISTS trg_content_pieces_archived_brand_insert
BEFORE INSERT ON content_pieces FOR EACH ROW
WHEN NEW.brand_id IS NOT NULL AND EXISTS (
  SELECT 1 FROM brands b
  WHERE b.workspace_id = NEW.workspace_id AND b.id = NEW.brand_id AND b.archived_at IS NOT NULL
)
BEGIN
  SELECT RAISE(ABORT, 'content_piece_brand_archived');
END;

CREATE TRIGGER IF NOT EXISTS trg_content_pieces_archived_brand_update
BEFORE UPDATE OF brand_id ON content_pieces FOR EACH ROW
WHEN NEW.brand_id IS NOT NULL AND NEW.brand_id IS NOT OLD.brand_id AND EXISTS (
  SELECT 1 FROM brands b
  WHERE b.workspace_id = NEW.workspace_id AND b.id = NEW.brand_id AND b.archived_at IS NOT NULL
)
BEGIN
  SELECT RAISE(ABORT, 'content_piece_brand_archived');
END;

-- 3) Al salir o ser expulsado un miembro, la desasignación automática queda en el historial (`assigned` → NULL)
--    para que el último evento coincida con el estado real. El actor es el miembro saliente: el trigger no conoce
--    a quien ejecutó la expulsión y este cambio lo provoca su salida.
DROP TRIGGER IF EXISTS trg_workspace_members_clear_content_assignee;
CREATE TRIGGER trg_workspace_members_clear_content_assignee
AFTER DELETE ON workspace_members FOR EACH ROW
BEGIN
  INSERT INTO content_piece_events (id, workspace_id, piece_id, kind, from_value, to_value, actor_id, at)
  SELECT
    lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' ||
          substr('89ab', 1 + (random() & 3), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
    p.workspace_id, p.id, 'assigned', OLD.user_id, NULL, OLD.user_id,
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  FROM content_pieces p
  WHERE p.workspace_id = OLD.workspace_id AND p.assignee_id = OLD.user_id
    -- Al borrar el espacio completo (cascada) no hay historial que conservar.
    AND EXISTS (SELECT 1 FROM workspaces w WHERE w.id = OLD.workspace_id);

  UPDATE content_pieces
    SET assignee_id = NULL
  WHERE workspace_id = OLD.workspace_id AND assignee_id = OLD.user_id;
END;
