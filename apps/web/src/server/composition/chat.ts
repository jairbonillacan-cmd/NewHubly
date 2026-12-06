import "server-only";
import { ChatAccessError, createChatService } from "@hubly/application";
import { D1ChatRepository, D1WorkspaceRepository, TenantDb, type UserWorkspaceSummary } from "@hubly/db";
import { getVerifiedServerClaims, getVerifiedServerSession } from "./auth";
import { getD1Database } from "./d1-runtime";

export function isChatEnabled(workspaceId: string, allowlist = process.env.HUBLY_CHAT_PILOT_WORKSPACE_IDS): boolean {
  const id = workspaceId.trim().toLowerCase();
  return Boolean(id) && (allowlist ?? "").split(",").some((entry) => entry.trim().toLowerCase() === id);
}

export function composeChatService(workspace: UserWorkspaceSummary, tenant: TenantDb) {
  return createChatService({
    workspaceId: workspace.id,
    userId: tenant.userId,
    workspaceKind: workspace.kind,
    role: workspace.role,
    enabled: isChatEnabled(workspace.id),
  }, new D1ChatRepository(tenant, workspace.id));
}

/** `readOnly` (sync, historial, directorio) valida con getVerifiedServerClaims; lo que escribe o exporta, con getVerifiedServerSession (issue 312). */
export async function getChatService(workspaceId: string, { readOnly = false }: { readOnly?: boolean } = {}) {
  const { claims } = await (readOnly ? getVerifiedServerClaims() : getVerifiedServerSession());
  if (!isChatEnabled(workspaceId)) throw new ChatAccessError();
  const tenant = new TenantDb(await getD1Database(), { userId: claims.sub });
  const repo = new D1WorkspaceRepository(tenant);
  const workspace = (await repo.listUserWorkspaces()).find((item) => item.id.toLowerCase() === workspaceId.toLowerCase());
  if (!workspace || workspace.kind !== "agency") throw new ChatAccessError();
  return composeChatService(workspace, tenant);
}
