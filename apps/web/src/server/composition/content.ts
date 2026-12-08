import "server-only";
import {
  ContentAccessError,
  createContentService,
  type ApprovalDecisionRecord,
  type ApprovalLinkSummary,
  type BrandMediaAsset,
  type ContentPieceComment,
} from "@hubly/application";
import { safeIdentifierSchema } from "@hubly/contracts";
import {
  D1ApprovalLinkRepository,
  D1BrandMediaRepository,
  D1ContentRepository,
  D1WorkspaceRepository,
  TenantDb,
  type UserWorkspaceSummary,
} from "@hubly/db";
import { getVerifiedServerClaims, getVerifiedServerSession, resolveRuntimeEnv } from "./auth";
import { getD1Database } from "./d1-runtime";
import { isWorkspaceInPilot } from "./pilot";

/**
 * Comprueba si el módulo de contenido (calendario, marcas y compositor) está activo para el espacio (ADR 0011,
 * PRD 2.5). Falla cerrado si la lista está vacía o ausente y no hay lanzamiento general (`pilot.ts`).
 * Con argumentos explícitos no lee `process.env`: `allowlist` y `rollout` ausentes cuentan como vacíos.
 */
export function isContentEnabled(
  workspaceId: string,
  ...rest: [allowlist?: string | undefined, rollout?: string | undefined]
): boolean {
  if (rest.length > 0) return isWorkspaceInPilot(workspaceId, rest[0], rest[1]);
  return isWorkspaceInPilot(workspaceId, process.env.HUBLY_CONTENT_PILOT_WORKSPACE_IDS, process.env.HUBLY_CONTENT_ROLLOUT);
}

/** Resuelve la bandera leyendo el entorno fusionado (`process.env` + bindings de Cloudflare Workers). */
export async function isContentEnabledInRuntime(workspaceId: string): Promise<boolean> {
  const env = await resolveRuntimeEnv();
  return isContentEnabled(workspaceId, env.HUBLY_CONTENT_PILOT_WORKSPACE_IDS, env.HUBLY_CONTENT_ROLLOUT);
}

export function composeContentService(
  workspace: UserWorkspaceSummary,
  tenant: TenantDb,
  enabled = isContentEnabled(workspace.id),
) {
  return createContentService(
    {
      workspaceId: workspace.id,
      userId: tenant.userId,
      workspaceKind: workspace.kind,
      role: workspace.role,
      enabled,
    },
    new D1ContentRepository(tenant),
  );
}

export interface GetContentServiceOptions {
  /** Las lecturas usan `getVerifiedServerClaims`; mutaciones y exportación exigen `getVerifiedServerSession`. */
  readOnly?: boolean;
  requestHeaders?: Headers | undefined;
}

export async function resolveAuthorizedContentContext(
  workspaceId: string,
  { readOnly = false, requestHeaders }: GetContentServiceOptions = {},
): Promise<{ workspace: UserWorkspaceSummary; tenant: TenantDb }> {
  const session = readOnly
    ? { ...(await getVerifiedServerClaims(requestHeaders)), email: null, emailVerified: true }
    : await getVerifiedServerSession(requestHeaders);

  const parsedId = safeIdentifierSchema.safeParse(workspaceId);
  if (!parsedId.success) throw new ContentAccessError("NOT_FOUND");
  const normalizedId = parsedId.data;

  if (!(await isContentEnabledInRuntime(normalizedId))) {
    throw new ContentAccessError("PILOT_DISABLED");
  }

  const tenant = new TenantDb(await getD1Database(), {
    userId: session.claims.sub,
    email: session.email,
    emailVerified: Boolean(session.emailVerified),
  });
  const wsRepo = new D1WorkspaceRepository(tenant);
  const workspace = (await wsRepo.listUserWorkspaces()).find(
    (item) => item.id.toLowerCase() === normalizedId.toLowerCase(),
  );
  if (!workspace) throw new ContentAccessError("NOT_FOUND");
  return { workspace, tenant };
}

/**
 * Compone el servicio de calendario editorial sobre Cloudflare D1 para un espacio personal o de agencia (ADR 0011, ADR 0015).
 * Verifica sesión y lista blanca de piloto antes de tocar D1; jamás filtra identificadores en errores.
 */
export async function getContentService(
  workspaceId: string,
  options: GetContentServiceOptions = {},
) {
  const { workspace, tenant } = await resolveAuthorizedContentContext(workspaceId, options);
  return composeContentService(workspace, tenant, true);
}

export interface ContentExportExtras {
  mediaByPiece: Record<string, BrandMediaAsset[]>;
  commentsByPiece: Record<string, ContentPieceComment[]>;
  approvalDecisionsByPiece?: Record<string, ApprovalDecisionRecord[]>;
  approvalLinks?: ApprovalLinkSummary[];
}

/**
 * Compone una única sesión verificada para `/api/contenido`, reutilizando `TenantDb` tanto para el snapshot
 * como para metadatos públicos de medios (sin `objectPath`), comentarios visibles e historial/enlaces de aprobación
 * del cliente sin `token_hash` ni URLs firmadas (ADR 0017 §3, ADR 0018 §4).
 */
export async function getContentExportContext(
  workspaceId: string,
  requestHeaders?: Headers,
): Promise<{
  service: ReturnType<typeof composeContentService>;
  loadExtras: (pieceIds: readonly string[]) => Promise<ContentExportExtras>;
}> {
  const { workspace, tenant } = await resolveAuthorizedContentContext(workspaceId, { readOnly: false, requestHeaders });
  const service = composeContentService(workspace, tenant, true);
  const loadExtras = async (pieceIds: readonly string[]): Promise<ContentExportExtras> => {
    if (pieceIds.length === 0) {
      return { mediaByPiece: {}, commentsByPiece: {}, approvalDecisionsByPiece: {}, approvalLinks: [] };
    }
    const contentRepo = new D1ContentRepository(tenant);
    const mediaRepo = new D1BrandMediaRepository(tenant);
    const approvalRepo = new D1ApprovalLinkRepository(tenant);
    const [rawLinksByPiece, commentsByPiece, approvalDecisionsByPiece, approvalLinks] = await Promise.all([
      mediaRepo.listMediaForPieces(workspace.id, pieceIds),
      contentRepo.listCommentsForPieces(workspace.id, pieceIds),
      approvalRepo.listDecisionsForPieces(workspace.id, pieceIds),
      approvalRepo.listLinksForPieces(workspace.id, pieceIds),
    ]);
    const mediaByPiece: Record<string, BrandMediaAsset[]> = {};
    for (const [pieceId, links] of Object.entries(rawLinksByPiece)) {
      mediaByPiece[pieceId] = links.map((link) => link.asset);
    }
    return { mediaByPiece, commentsByPiece, approvalDecisionsByPiece, approvalLinks };
  };
  return { service, loadExtras };
}
