import "server-only";
// Composición autenticada del equipo para gestionar enlaces de aprobación del cliente (ADR 0018 §2 y §4, ADR 0020).
import {
  APPROVAL_EMAIL_MAX_PER_DAY,
  APPROVAL_EMAIL_MAX_PER_HOUR,
  APPROVAL_EMAIL_USER_MAX_PER_DAY,
  APPROVAL_EMAIL_USER_MAX_PER_HOUR,
  ApprovalAccessError,
  buildClientApprovalEmail,
  ContentAccessError,
  createApprovalLinkService,
  hashApprovalToken,
  type ApprovalLinkSummary,
} from "@hubly/application";
import { D1ApprovalLinkRepository, D1ContentRepository, type TenantDb, type UserWorkspaceSummary } from "@hubly/db";
import { resolveEmailPort } from "./better-auth";
import { isContentEnabled, resolveAuthorizedContentContext, type GetContentServiceOptions } from "./content";
import { resolveCloudflareEnv } from "./d1-runtime";
import { logSafeError } from "./invitations";
import { resolveRuntimeEnv, resolveSiteUrl } from "./runtime-env";

export type ApprovalEmailDelivery =
  | { status: "not_requested" }
  | { status: "sent"; recipientEmail: string }
  | { status: "rate_limited"; recipientEmail: string }
  | { status: "failed"; recipientEmail: string };

export interface IssuedApprovalLinkWithEmail {
  link: ApprovalLinkSummary;
  approvalPath: string;
  approvalUrl: string;
  emailDelivery: ApprovalEmailDelivery;
}

export interface ApprovalEmailRateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

let testEmailRateLimiterOverride: ApprovalEmailRateLimiter | null = null;

export function setApprovalEmailRateLimiterForTests(limiter: ApprovalEmailRateLimiter | null): void {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("Solo permitido en entorno de pruebas");
  }
  testEmailRateLimiterOverride = limiter;
}

function isRateLimiterLike(value: unknown): value is ApprovalEmailRateLimiter {
  return Boolean(value && typeof value === "object" && typeof (value as ApprovalEmailRateLimiter).limit === "function");
}

async function resolveApprovalEmailRateLimiter(isProduction: boolean): Promise<ApprovalEmailRateLimiter | null | "missing_in_prod"> {
  if (process.env.NODE_ENV === "test" && testEmailRateLimiterOverride) {
    return testEmailRateLimiterOverride;
  }
  const cfEnv = await resolveCloudflareEnv();
  const candidate = cfEnv?.AUTH_EMAIL_LIMITER ?? cfEnv?.APPROVAL_LIMITER;
  if (isRateLimiterLike(candidate)) return candidate;
  return isProduction ? "missing_in_prod" : null;
}

async function checkApprovalEmailRateLimit(
  limiter: ApprovalEmailRateLimiter,
  params: { workspaceId: string; userId: string; recipientEmail: string },
): Promise<boolean> {
  const recipientHash = await hashApprovalToken(params.recipientEmail.trim().toLowerCase());
  const keys = [
    `mail:ws:${params.workspaceId}`,
    `mail:user:${params.userId}`,
    `mail:to:${recipientHash}`,
  ];
  for (const key of keys) {
    const outcome = await limiter.limit({ key });
    if (!outcome.success) return false;
  }
  return true;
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
 * Emite un enlace de aprobación en D1 y, si la persona escribió correo del cliente, lo envía vía `EmailPort`
 * protegido por cuota móvil en D1 (cierra el bucle emitir→revocar→reemitir) y limitador de Workers con fallo
 * cerrado en producción (ADR 0020). Si el límite salta o el proveedor falla, devuelve igualmente el enlace único
 * para copiarlo a mano y jamás registra el token ni el correo destinatario (regla 6).
 */
export async function issueApprovalLinkWithEmail(
  workspaceId: string,
  input: unknown,
): Promise<IssuedApprovalLinkWithEmail> {
  const { workspace, tenant } = await resolveAuthorizedApprovalContext(workspaceId, { readOnly: false });
  const approvalRepo = new D1ApprovalLinkRepository(tenant);
  const service = createApprovalLinkService(
    {
      workspaceId: workspace.id,
      userId: tenant.userId,
      workspaceKind: workspace.kind,
      role: workspace.role,
      enabled: true,
    },
    approvalRepo,
  );
  const runtimeEnv = await resolveRuntimeEnv();
  const siteUrl = resolveSiteUrl(runtimeEnv);
  const issued = await service.issueLink(input);
  const approvalUrl = `${siteUrl}${issued.approvalPath}`;

  if (!issued.recipientEmail) {
    return {
      link: issued.link,
      approvalPath: issued.approvalPath,
      approvalUrl,
      emailDelivery: { status: "not_requested" },
    };
  }

  // 1. Cuota móvil en D1 por espacio y por persona (cuenta incluso revocados y cierra rotación entre agencias).
  const createdMs = Date.parse(issued.link.createdAt);
  const baseMs = Number.isFinite(createdMs) ? createdMs : Date.now();
  const hourAgoIso = new Date(baseMs - HOUR_MS).toISOString();
  const dayAgoIso = new Date(baseMs - DAY_MS).toISOString();
  try {
    const [wsHourCount, wsDayCount, userHourCount, userDayCount] = await Promise.all([
      approvalRepo.countLinksCreatedSince(workspace.id, hourAgoIso),
      approvalRepo.countLinksCreatedSince(workspace.id, dayAgoIso),
      approvalRepo.countLinksCreatedByCurrentUserSince(hourAgoIso),
      approvalRepo.countLinksCreatedByCurrentUserSince(dayAgoIso),
    ]);
    if (
      wsHourCount > APPROVAL_EMAIL_MAX_PER_HOUR
      || wsDayCount > APPROVAL_EMAIL_MAX_PER_DAY
      || userHourCount > APPROVAL_EMAIL_USER_MAX_PER_HOUR
      || userDayCount > APPROVAL_EMAIL_USER_MAX_PER_DAY
    ) {
      return {
        link: issued.link,
        approvalPath: issued.approvalPath,
        approvalUrl,
        emailDelivery: { status: "rate_limited", recipientEmail: issued.recipientEmail },
      };
    }
  } catch (error) {
    console.error("[aprobacion/correo] fallo al verificar cuota móvil", logSafeError(error));
    return {
      link: issued.link,
      approvalPath: issued.approvalPath,
      approvalUrl,
      emailDelivery: { status: "failed", recipientEmail: issued.recipientEmail },
    };
  }

  // 2. Limitador de Workers por espacio, actor y hash del destinatario (falla cerrado en producción).
  const isProduction = runtimeEnv.NODE_ENV !== "development" && runtimeEnv.NODE_ENV !== "test";
  const limiter = await resolveApprovalEmailRateLimiter(isProduction);
  if (limiter === "missing_in_prod") {
    console.error("[aprobacion/correo] limitador de envíos no configurado en producción; bloqueando fail-closed");
    return {
      link: issued.link,
      approvalPath: issued.approvalPath,
      approvalUrl,
      emailDelivery: { status: "failed", recipientEmail: issued.recipientEmail },
    };
  }
  if (limiter !== null) {
    try {
      const allowed = await checkApprovalEmailRateLimit(limiter, {
        workspaceId: workspace.id,
        userId: tenant.userId,
        recipientEmail: issued.recipientEmail,
      });
      if (!allowed) {
        return {
          link: issued.link,
          approvalPath: issued.approvalPath,
          approvalUrl,
          emailDelivery: { status: "rate_limited", recipientEmail: issued.recipientEmail },
        };
      }
    } catch (error) {
      console.error("[aprobacion/correo] fallo al consultar limitador de envíos", logSafeError(error));
      return {
        link: issued.link,
        approvalPath: issued.approvalPath,
        approvalUrl,
        emailDelivery: { status: "failed", recipientEmail: issued.recipientEmail },
      };
    }
  }

  let brandName: string | null = null;
  if (issued.link.brandId) {
    try {
      brandName = (await new D1ContentRepository(tenant).findBrandById(workspace.id, issued.link.brandId))?.name ?? null;
    } catch (error) {
      console.error("[aprobacion/correo] fallo al leer marca", logSafeError(error));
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
