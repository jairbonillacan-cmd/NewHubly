import "server-only";
import { ChatAccessError, createChatService } from "@hubly/application";
import { D1ChatRepository, D1WorkspaceRepository, TenantDb, type UserWorkspaceSummary } from "@hubly/db";
import { getVerifiedServerClaims, getVerifiedServerSession, resolveRuntimeEnv } from "./auth";
import { getD1Database } from "./d1-runtime";
import { isWorkspaceInPilot } from "./pilot";

/**
 * Chat activo para el espacio (ADR 0010, PRD 2.5): lista de espacios o `HUBLY_CHAT_ROLLOUT=general` (`pilot.ts`).
 * No basta por sí solo: el chat exige además un espacio `agency` (`getChatService` y el carril en `actions`).
 */
export function isChatEnabled(
  workspaceId: string,
  allowlist = process.env.HUBLY_CHAT_PILOT_WORKSPACE_IDS,
  rollout = process.env.HUBLY_CHAT_ROLLOUT,
): boolean {
  return isWorkspaceInPilot(workspaceId, allowlist, rollout);
}

/**
 * Igual que `isChatEnabled`, pero leyendo el entorno fusionado (`process.env` + bindings del Worker), como
 * `isContentEnabledInRuntime`: no depende implícitamente de que `nodejs_compat` rellene `process.env`.
 */
export async function isChatEnabledInRuntime(workspaceId: string): Promise<boolean> {
  const env = await resolveRuntimeEnv();
  return isChatEnabled(workspaceId, env.HUBLY_CHAT_PILOT_WORKSPACE_IDS, env.HUBLY_CHAT_ROLLOUT);
}

export function composeChatService(workspace: UserWorkspaceSummary, tenant: TenantDb, enabled = isChatEnabled(workspace.id)) {
  return createChatService({
    workspaceId: workspace.id,
    userId: tenant.userId,
    workspaceKind: workspace.kind,
    role: workspace.role,
    enabled,
  }, new D1ChatRepository(tenant, workspace.id));
}

/** `readOnly` (sync, historial, directorio) valida con getVerifiedServerClaims; lo que escribe o exporta, con getVerifiedServerSession (issue 312). */
export async function getChatService(workspaceId: string, { readOnly = false }: { readOnly?: boolean } = {}) {
  const { claims } = await (readOnly ? getVerifiedServerClaims() : getVerifiedServerSession());
  if (!(await isChatEnabledInRuntime(workspaceId))) throw new ChatAccessError();
  const tenant = new TenantDb(await getD1Database(), { userId: claims.sub });
  const repo = new D1WorkspaceRepository(tenant);
  const workspace = (await repo.listUserWorkspaces()).find((item) => item.id.toLowerCase() === workspaceId.toLowerCase());
  if (!workspace || workspace.kind !== "agency") throw new ChatAccessError();
  return composeChatService(workspace, tenant, true);
}
