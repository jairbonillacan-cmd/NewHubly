import "server-only";
// Composición autenticada del equipo para gestionar enlaces de aprobación del cliente (ADR 0018 §2 y §4).
import {
  ApprovalAccessError,
  buildClientApprovalEmail,
  ContentAccessError,
  createApprovalLinkService,
  type ApprovalLinkSummary,
} from "@hubly/application";
import { D1ApprovalLinkRepository, D1ContentRepository, type TenantDb, type UserWorkspaceSummary } from "@hubly/db";
import { resolveEmailPort } from "./better-auth";
import { isContentEnabled, resolveAuthorizedContentContext, type GetContentServiceOptions } from "./content";
import { logSafeError } from "./invitations";
import { resolveRuntimeEnv, resolveSiteUrl } from "./runtime-env";

export type ApprovalEmailDelivery =
  | { status: "not_requested" }
  | { status: "sent"; recipientEmail: string }
  | { status: "failed"; recipientEmail: string };

export interface IssuedApprovalLinkWithEmail {
  link: ApprovalLinkSummary;
  approvalPath: string;
  approvalUrl: string;
  emailDelivery: ApprovalEmailDelivery;
}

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

async function resolveAuthorizedApprovalContext(
  workspaceId: string,
  options: GetContentServiceOptions = {},
): Promise<{ workspace: UserWorkspaceSummary; tenant: TenantDb }> {
  try {
    return await resolveAuthorizedContentContext(workspaceId, options);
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

/**
 * Compone el servicio de enlaces de aprobación sobre `TenantDb` exigiendo sesión verificada y piloto editorial activo.
 */
export async function getApprovalLinkService(
  workspaceId: string,
  options: GetContentServiceOptions = {},
) {
  const { workspace, tenant } = await resolveAuthorizedApprovalContext(workspaceId, options);
  return composeApprovalLinkService(workspace, tenant, true);
}

/**
 * Emite un enlace de aprobación en D1 y, si la persona escribió correo del cliente, lo envía vía `EmailPort`.
 * Si el proveedor de correo falla, el enlace ya emitido se devuelve igualmente para poder copiarlo a mano,
 * y el registro nunca incluye el token en claro ni la dirección destinataria (ADR 0018 v1.1, regla 6).
 */
export async function issueApprovalLinkWithEmail(
  workspaceId: string,
  input: unknown,
): Promise<IssuedApprovalLinkWithEmail> {
  const { workspace, tenant } = await resolveAuthorizedApprovalContext(workspaceId, { readOnly: false });
  const service = composeApprovalLinkService(workspace, tenant, true);
  const issued = await service.issueLink(input);
  const runtimeEnv = await resolveRuntimeEnv();
  const siteUrl = resolveSiteUrl(runtimeEnv);
  const approvalUrl = `${siteUrl}${issued.approvalPath}`;

  if (!issued.recipientEmail) {
    return {
      link: issued.link,
      approvalPath: issued.approvalPath,
      approvalUrl,
      emailDelivery: { status: "not_requested" },
    };
  }

  let brandName: string | null = null;
  if (issued.link.brandId) {
    try {
      brandName = (await new D1ContentRepository(tenant).findBrandById(workspace.id, issued.link.brandId))?.name ?? null;
    } catch {
      brandName = null;
    }
  }

  try {
    const message = buildClientApprovalEmail({
      to: issued.recipientEmail,
      actionUrl: approvalUrl,
      workspaceName: workspace.name.trim() || "Hubly",
      brandName,
      label: issued.link.label,
      pieceCount: issued.link.pieces.length,
      expiresAt: issued.link.expiresAt,
    });
    const emailPort = await resolveEmailPort(runtimeEnv);
    await emailPort.send(message);
    return {
      link: issued.link,
      approvalPath: issued.approvalPath,
      approvalUrl,
      emailDelivery: { status: "sent", recipientEmail: issued.recipientEmail },
    };
  } catch (error) {
    console.error("[aprobacion/correo] fallo al enviar enlace", logSafeError(error));
    return {
      link: issued.link,
      approvalPath: issued.approvalPath,
      approvalUrl,
      emailDelivery: { status: "failed", recipientEmail: issued.recipientEmail },
    };
  }
}
