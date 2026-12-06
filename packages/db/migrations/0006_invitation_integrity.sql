-- Integridad de invitaciones (#353, P2 de la revisión independiente de #347).
-- Reversión (SQLite): DROP TRIGGER IF EXISTS trg_workspace_members_revoke_invitations_on_delete; DROP TRIGGER IF EXISTS trg_workspace_members_revoke_invitations_on_role; DROP TRIGGER IF EXISTS trg_workspace_members_revoke_invitations_on_rekey; DROP TRIGGER IF EXISTS trg_workspace_invitations_ttl_insert; DROP TRIGGER IF EXISTS trg_workspace_invitations_ttl_update;
-- (la revocación retroactiva del paso 3 no se deshace: esas invitaciones ya no podían aceptarse).

-- 1) Si el emisor deja de ser miembro (expulsión, salida o borrado de su cuenta en cascada, por cualquier vía),
--    sus invitaciones pendientes se revocan: no se listan, no cuentan para el cupo de 20 y liberan el correo.
CREATE TRIGGER IF NOT EXISTS trg_workspace_members_revoke_invitations_on_delete
AFTER DELETE ON workspace_members FOR EACH ROW
BEGIN
  UPDATE workspace_invitations
    SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE workspace_id = OLD.workspace_id AND invited_by = OLD.user_id
    AND accepted_at IS NULL AND revoked_at IS NULL
    -- Al borrar el espacio completo (cascada) las invitaciones también desaparecen.
    AND EXISTS (SELECT 1 FROM workspaces w WHERE w.id = OLD.workspace_id);
END;

-- 2) Si el emisor pierde autoridad sobre el rol invitado (owner → admin revoca las de admin; → editor/viewer revoca todas).
CREATE TRIGGER IF NOT EXISTS trg_workspace_members_revoke_invitations_on_role
AFTER UPDATE OF role ON workspace_members FOR EACH ROW
WHEN NEW.role IS NOT OLD.role
BEGIN
  UPDATE workspace_invitations
    SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE workspace_id = NEW.workspace_id AND invited_by = NEW.user_id
    AND accepted_at IS NULL AND revoked_at IS NULL
    AND NOT (NEW.role = 'owner' OR (NEW.role = 'admin' AND role IN ('editor', 'viewer')));
END;

-- 2b) Si la membresía del emisor cambia de usuario o de espacio (SQL directo), sus invitaciones en el espacio de origen
--     se revocan igual que si hubiera salido.
CREATE TRIGGER IF NOT EXISTS trg_workspace_members_revoke_invitations_on_rekey
AFTER UPDATE OF user_id, workspace_id ON workspace_members FOR EACH ROW
WHEN NEW.user_id IS NOT OLD.user_id OR NEW.workspace_id IS NOT OLD.workspace_id
BEGIN
  UPDATE workspace_invitations
    SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE workspace_id = OLD.workspace_id AND invited_by = OLD.user_id
    AND accepted_at IS NULL AND revoked_at IS NULL;
END;

-- Nota: un INSERT OR REPLACE sobre workspace_members no dispara triggers de DELETE (recursive_triggers está apagado).
-- Ningún código lo usa; acceptInvitation vuelve a validar la autoridad del emisor en vivo como defensa en profundidad.

-- 3) Limpieza retroactiva: invitaciones pendientes cuyo emisor ya no tiene autoridad (no se podían aceptar).
UPDATE workspace_invitations
  SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE accepted_at IS NULL AND revoked_at IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM workspace_members m
    WHERE m.workspace_id = workspace_invitations.workspace_id
      AND m.user_id = workspace_invitations.invited_by
      AND (m.role = 'owner' OR (m.role = 'admin' AND workspace_invitations.role IN ('editor', 'viewer')))
  );

-- 4) Tope de 7 días en el esquema (antes solo en el repositorio): ni un INSERT/UPDATE directo puede guardar una
--    caducidad posterior a created_at + 7 días (1 s de holgura, igual que la aceptación). Solo se admite el formato ISO
--    canónico 'YYYY-MM-DDTHH:MM:SS.sssZ' (el de toISOString y strftime), porque el repositorio compara fechas como texto:
--    un número juliano u otro formato válido para julianday() quedaría «vigente» para siempre en listas y cupo.
CREATE TRIGGER IF NOT EXISTS trg_workspace_invitations_ttl_insert
BEFORE INSERT ON workspace_invitations FOR EACH ROW
WHEN NEW.expires_at IS NOT strftime('%Y-%m-%dT%H:%M:%fZ', NEW.expires_at)
  OR NEW.created_at IS NOT strftime('%Y-%m-%dT%H:%M:%fZ', NEW.created_at)
  OR NEW.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', NEW.created_at, '+7 days', '+1 second')
BEGIN
  SELECT RAISE(ABORT, 'invitation_ttl_exceeds_7_days');
END;

CREATE TRIGGER IF NOT EXISTS trg_workspace_invitations_ttl_update
BEFORE UPDATE OF expires_at, created_at ON workspace_invitations FOR EACH ROW
WHEN NEW.expires_at IS NOT strftime('%Y-%m-%dT%H:%M:%fZ', NEW.expires_at)
  OR NEW.created_at IS NOT strftime('%Y-%m-%dT%H:%M:%fZ', NEW.created_at)
  OR NEW.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', NEW.created_at, '+7 days', '+1 second')
BEGIN
  SELECT RAISE(ABORT, 'invitation_ttl_exceeds_7_days');
END;
