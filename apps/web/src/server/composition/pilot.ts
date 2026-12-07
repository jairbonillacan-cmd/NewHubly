import "server-only";

/**
 * Activación de los pilotos (`/calendario`, `/clientes`, `/contenido` y `/chat`), única para ambos módulos.
 *
 * - Por defecto, **lista de espacios** (`HUBLY_*_PILOT_WORKSPACE_IDS`, UUID separados por comas). Falla cerrado si
 *   está vacía o ausente (ADR 0010 y 0011).
 * - Lanzamiento general (PRD Módulo 2.5): `HUBLY_*_ROLLOUT=general` abre el módulo a todos los espacios. Cualquier
 *   otro valor, vacío o ausente, vuelve a la lista. Revertir es quitar la variable: no hay despliegue de código.
 *
 * Abrir el módulo no cambia permisos: roles, visibilidad y `TenantDb` siguen decidiendo qué ve cada persona, y el chat
 * sigue limitado a espacios `agency` en `getChatService` y en el carril.
 */
export const PILOT_ROLLOUT_GENERAL = "general";

export function isGeneralRollout(rollout: string | undefined): boolean {
  return (rollout ?? "").trim().toLowerCase() === PILOT_ROLLOUT_GENERAL;
}

export function isWorkspaceInPilot(workspaceId: string, allowlist: string | undefined, rollout?: string | undefined): boolean {
  const id = workspaceId.trim().toLowerCase();
  if (!id) return false;
  if (isGeneralRollout(rollout)) return true;
  return (allowlist ?? "").split(",").some((entry) => entry.trim().toLowerCase() === id);
}
