import "server-only";
// Composición autenticada del equipo para gestionar enlaces de aprobación del cliente (ADR 0018 §2 y §4).
import { ApprovalAccessError, ContentAccessError, createApprovalLinkService } from "@hubly/application";
import { D1ApprovalLinkRepository, type TenantDb, type UserWorkspaceSummary } from "@hubly/db";
import { isContentEnabled, resolveAuthorizedContentContext, type GetContentServiceOptions } from "./content";

export function composeApprovalLinkService(
  workspace: UserWorkspaceSummary,
  tenant: TenantDb,
  enabled = isContentEnabled(workspace.id),
) {
  return createApprovalLinkService(
    {
      workspaceId: workspace.id,
      userId: tenant.userId,
      workspaceKind: workspace.kind,
      role: workspace.role,
      enabled,
    },
    new D1ApprovalLinkRepository(tenant),
  );
}

/**
 * Compone el servicio de enlaces de aprobación sobre `TenantDb` exigiendo sesión verificada y piloto editorial activo.
 */
export async function getApprovalLinkService(
  workspaceId: string,
  options: GetContentServiceOptions = {},
) {
  try {
    const { workspace, tenant } = await resolveAuthorizedContentContext(workspaceId, options);
    return composeApprovalLinkService(workspace, tenant, true);
  } catch (error) {
    if (error instanceof ContentAccessError) {
      if (error.code === "UNAUTHENTICATED") throw new ApprovalAccessError("UNAUTHENTICATED", error.message);
      if (error.code === "PILOT_DISABLED") throw new ApprovalAccessError("PILOT_DISABLED");
      if (error.code === "FORBIDDEN") throw new ApprovalAccessError("FORBIDDEN", error.message);
      throw new ApprovalAccessError("NOT_FOUND");
    }
    throw error;
  }
}
