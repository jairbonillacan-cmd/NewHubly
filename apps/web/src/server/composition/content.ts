import "server-only";
import { ContentAccessError, createContentService, type BrandMediaAsset, type ContentPieceComment } from "@hubly/application";
import { safeIdentifierSchema } from "@hubly/contracts";
import { D1BrandMediaRepository, D1ContentRepository, D1WorkspaceRepository, TenantDb, type UserWorkspaceSummary } from "@hubly/db";
import { getVerifiedServerClaims, getVerifiedServerSession, resolveRuntimeEnv } from "./auth";
import { getD1Database } from "./d1-runtime";

/**
 * Comprueba si el piloto de calendario editorial está habilitado para el espacio indicado (ADR 0011).
 * Falla cerrado si la variable está vacía, ausente o no incluye el identificador normalizado.
 */
export function isContentEnabled(
  workspaceId: string,
  ...rest: [allowlist?: string | undefined]
): boolean {
  const allowlist = rest.length > 0 ? rest[0] : process.env.HUBLY_CONTENT_PILOT_WORKSPACE_IDS;
  const id = workspaceId.trim().toLowerCase();
  return Boolean(id) && (allowlist ?? "").split(",").some((entry) => entry.trim().toLowerCase() === id);
}

/** Resuelve la bandera del piloto leyendo el entorno fusionado (`process.env` + bindings de Cloudflare Workers). */
export async function isContentEnabledInRuntime(workspaceId: string): Promise<boolean> {
  const env = await resolveRuntimeEnv();
  return isContentEnabled(workspaceId, env.HUBLY_CONTENT_PILOT_WORKSPACE_IDS);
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

/**
 * Compone el servicio de calendario editorial sobre Cloudflare D1 para un espacio personal o de agencia (ADR 0011, ADR 0015).
 * Verifica sesión y lista blanca de piloto antes de tocar D1; jamás filtra identificadores en errores.
 */
export async function getContentService(
  workspaceId: string,
  { readOnly = false, requestHeaders }: GetContentServiceOptions = {},
) {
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
  return composeContentService(workspace, tenant, true);
}

export interface ContentExportExtras {
  mediaByPiece: Record<string, BrandMediaAsset[]>;
  commentsByPiece: Record<string, ContentPieceComment[]>;
}

/**
 * Carga metadatos públicos de medios (sin rutas R2 `objectPath`) y comentarios visibles para las piezas exportadas
 * en `/api/contenido` usando el mismo control de sesión, piloto y aislamiento `TenantDb` (ADR 0017 §3).
 */
export async function getContentExportExtras(
  workspaceId: string,
  pieceIds: readonly string[],
  requestHeaders?: Headers,
): Promise<ContentExportExtras> {
  if (pieceIds.length === 0) return { mediaByPiece: {}, commentsByPiece: {} };
  const session = await getVerifiedServerSession(requestHeaders);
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
  const workspace = (await new D1WorkspaceRepository(tenant).listUserWorkspaces()).find(
    (item) => item.id.toLowerCase() === normalizedId.toLowerCase(),
  );
  if (!workspace) throw new ContentAccessError("NOT_FOUND");
  const contentRepo = new D1ContentRepository(tenant);
  const mediaRepo = new D1BrandMediaRepository(tenant);
  const [rawLinksByPiece, commentsByPiece] = await Promise.all([
    mediaRepo.listMediaForPieces(workspace.id, pieceIds),
    contentRepo.listCommentsForPieces(workspace.id, pieceIds),
  ]);
  const mediaByPiece: Record<string, BrandMediaAsset[]> = {};
  for (const [pieceId, links] of Object.entries(rawLinksByPiece)) {
    mediaByPiece[pieceId] = links.map((link) => link.asset);
  }
  return { mediaByPiece, commentsByPiece };
}
