import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import {
  createBrandMediaService,
  createContentService,
  createTodo,
  updateTodo,
  type Clock,
  type IdGenerator,
  type TodoContentLinkOptions,
} from "@hubly/application";
import { BRAND_MEDIA_WORKSPACE_MAX_BYTES, BRAND_MEDIA_WORKSPACE_MAX_COUNT } from "@hubly/domain";
import {
  D1BrandMediaRepository,
  D1ContentRepository,
  D1NoteRepository,
  D1TodoRepository,
  D1WorkspaceRepository,
  TenantAccessError,
  TenantDb,
} from "../src/index";

type TestEnv = { DB: D1Database; TEST_MIGRATIONS: D1Migration[] };
const testEnv = env as unknown as TestEnv;

const U_OWNER = "60000000-0000-4000-8000-000000000001";
const U_ADMIN = "60000000-0000-4000-8000-000000000002";
const U_EDITOR = "60000000-0000-4000-8000-000000000003";
const U_VIEWER = "60000000-0000-4000-8000-000000000004";
const U_OUTSIDER = "60000000-0000-4000-8000-000000000005";
const U_LEAVER = "60000000-0000-4000-8000-000000000006";
const U_ORPHAN = "60000000-0000-4000-8000-000000000007";

const tenantOf = (userId: string) => new TenantDb(testEnv.DB, { userId, emailVerified: true });
const contentRepoOf = (userId: string) => new D1ContentRepository(tenantOf(userId));
const mediaRepoOf = (userId: string) => new D1BrandMediaRepository(tenantOf(userId));
const contentSvcOf = (userId: string, workspaceId: string, role: "owner" | "admin" | "editor" | "viewer", workspaceKind: "agency" | "personal" = "agency") =>
  createContentService({ userId, workspaceId, workspaceKind, role, enabled: true }, contentRepoOf(userId));
const mediaSvcOf = (userId: string, workspaceId: string, role: "owner" | "admin" | "editor" | "viewer", workspaceKind: "agency" | "personal" = "agency") =>
  createBrandMediaService({ userId, workspaceId, workspaceKind, role, enabled: true }, mediaRepoOf(userId));

const clock: Clock = { now: () => new Date("2026-12-10T12:00:00.000Z"), todayString: () => "2026-12-10" };
const idGen: IdGenerator = { generate: () => crypto.randomUUID() };

async function createSeededAgency(name: string, extraMembers: Array<[string, "admin" | "editor" | "viewer"]> = []): Promise<string> {
  const wsId = await new D1WorkspaceRepository(tenantOf(U_OWNER)).createAgencyWorkspace(name);
  const ts = new Date().toISOString();
  const members: Array<[string, string]> = [
    [U_ADMIN, "admin"],
    [U_EDITOR, "editor"],
    [U_VIEWER, "viewer"],
    ...extraMembers,
  ];
  await testEnv.DB.batch(
    members.map(([uid, role]) =>
      testEnv.DB.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?)").bind(wsId, uid, role, ts),
    ),
  );
  return wsId;
}

async function uploadMediaAsset(
  userId: string,
  workspaceId: string,
  role: "owner" | "admin" | "editor",
  opts: { brandId?: string | null; visibility?: "private" | "workspace"; fileName?: string; mimeType?: "image/png" | "video/mp4"; byteSize?: number; tags?: string[] } = {},
) {
  const svc = mediaSvcOf(userId, workspaceId, role);
  const mimeType = opts.mimeType ?? "image/png";
  const byteSize = opts.byteSize ?? 4096;
  const fileName = opts.fileName ?? (mimeType === "video/mp4" ? "reel.mp4" : "portada.png");
  const resv = await svc.reserveUpload({
    brandId: opts.brandId ?? null,
    visibility: opts.visibility ?? "workspace",
    fileName,
    mimeType,
    byteSize,
  });
  return await svc.commitUpload({
    reservationId: resv.id,
    fileName,
    mimeType,
    byteSize,
    width: mimeType === "video/mp4" ? null : 1080,
    height: mimeType === "video/mp4" ? null : 1080,
    tags: opts.tags ?? ["campaña"],
  });
}

describe("ADR 0017 D1: compositor /contenido, biblioteca de medios privada, NV-1 y vínculos /hub", () => {
  let agencyA: string;
  let agencyB: string;

  beforeAll(async () => {
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
    const ts = new Date().toISOString();
    const users = [
      [U_OWNER, "adr17-owner@hubly.mx", "Owner 17"],
      [U_ADMIN, "adr17-admin@hubly.mx", "Admin 17"],
      [U_EDITOR, "adr17-editor@hubly.mx", "Editor 17"],
      [U_VIEWER, "adr17-viewer@hubly.mx", "Viewer 17"],
      [U_OUTSIDER, "adr17-outsider@hubly.mx", "Outsider 17"],
      [U_LEAVER, "adr17-leaver@hubly.mx", "Leaver 17"],
      [U_ORPHAN, "adr17-orphan@hubly.mx", "Orphan 17"],
    ] as const;
    await testEnv.DB.batch(
      users.map(([id, email, name]) =>
        testEnv.DB
          .prepare("INSERT OR IGNORE INTO user (id, name, display_name, email, email_verified, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)")
          .bind(id, name, name, email, ts, ts),
      ),
    );
    agencyA = await createSeededAgency("Agencia ADR 0017 A");
    agencyB = await new D1WorkspaceRepository(tenantOf(U_OUTSIDER)).createAgencyWorkspace("Agencia ADR 0017 B");
  });

  it("refuerza concurrencia optimista (409), readiness en D1 y compatibilidad con piezas heredadas pre-0007", async () => {
    const owner = contentSvcOf(U_OWNER, agencyA, "owner");
    const editor = contentSvcOf(U_EDITOR, agencyA, "editor");

    const piece = await owner.createPiece({
      title: "Post de lanzamiento",
      plannedDate: "2026-12-10",
      visibility: "workspace",
    });
    expect(piece.body).toBe("");
    expect(piece.version).toBe(1);

    // Concurrencia optimista: versión actual pasa y sube a 2; versión obsoleta devuelve CONFLICT (409), nunca null.
    const saved = await editor.updatePiece({ pieceId: piece.id, body: "Copy inicial", expectedVersion: 1 });
    expect(saved.version).toBe(2);
    expect(saved.body).toBe("Copy inicial");

    await expect(
      owner.updatePiece({ pieceId: piece.id, body: "Sobreescritura obsoleta", expectedVersion: 1 }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      contentRepoOf(U_OWNER).updatePiece({ workspaceId: agencyA, pieceId: piece.id, title: "Repo obsoleto", expectedVersion: 1 }),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    // Readiness: no permite aprobar ni publicar una pieza sin copy ni medios.
    const emptyPiece = await owner.createPiece({
      title: "Pieza vacía",
      plannedDate: "2026-12-11",
      visibility: "workspace",
    });
    await owner.transitionPieceStatus({ pieceId: emptyPiece.id, status: "borrador" });
    await owner.transitionPieceStatus({ pieceId: emptyPiece.id, status: "revision" });
    await expect(owner.transitionPieceStatus({ pieceId: emptyPiece.id, status: "aprobada" })).rejects.toMatchObject({
      code: "VALIDATION",
    });
    // Incluso llamando directamente al repositorio SQL vivo, bloquea por readiness.
    await expect(
      contentRepoOf(U_OWNER).transitionPieceStatus({ workspaceId: agencyA, pieceId: emptyPiece.id, status: "aprobada", publishedDate: null }),
    ).rejects.toThrow(/piece_missing_content/);

    // Si tiene copy, sí aprueba; luego vaciar `body` a vacío sin medios falla tanto en servicio como en trigger SQL.
    await owner.updatePiece({ pieceId: emptyPiece.id, body: "Copy mínimo" });
    const approved = await owner.transitionPieceStatus({ pieceId: emptyPiece.id, status: "aprobada" });
    expect(approved.status).toBe("aprobada");
    await expect(owner.updatePiece({ pieceId: emptyPiece.id, body: "   " })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(
      testEnv.DB.prepare("UPDATE content_pieces SET body = '' WHERE id = ?").bind(emptyPiece.id).run(),
    ).rejects.toThrow(/piece_missing_content/);

    // Compatibilidad heredada pre-0007: una pieza que ya estaba en `aprobada` con `body = ''` permite editar título/campaña.
    const legacyId = crypto.randomUUID();
    await testEnv.DB
      .prepare(
        "INSERT INTO content_pieces (id, workspace_id, created_by, visibility, title, body, status, planned_date) VALUES (?, ?, ?, 'workspace', 'Heredada', '', 'aprobada', '2026-12-11')",
      )
      .bind(legacyId, agencyA, U_OWNER)
      .run();
    const renamedLegacy = await owner.updatePiece({ pieceId: legacyId, title: "Heredada renombrada" });
    expect(renamedLegacy.title).toBe("Heredada renombrada");
    expect(renamedLegacy.body).toBe("");
  });

  it("gestiona comentarios internos con borrado lógico, inmutabilidad, aislamiento, roles (incl. viewer degradado) y bloqueo de privatización", async () => {
    const ws = await createSeededAgency("Agencia Comentarios 17");
    const owner = contentSvcOf(U_OWNER, ws, "owner");
    const editor = contentSvcOf(U_EDITOR, ws, "editor");
    const viewer = contentSvcOf(U_VIEWER, ws, "viewer");

    const wsPiece = await editor.createPiece({
      title: "Pieza con discusión",
      body: "Copy para revisar",
      plannedDate: "2026-12-12",
      visibility: "workspace",
    });

    // Viewer no puede comentar; outsider bloqueado por TenantDb.
    await expect(viewer.createPieceComment({ pieceId: wsPiece.id, body: "No debo poder" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(contentRepoOf(U_OUTSIDER).listPieceComments(ws, wsPiece.id)).rejects.toThrow(TenantAccessError);

    const cEditor = await editor.createPieceComment({ pieceId: wsPiece.id, body: "Listo para revisión @owner" });
    const cOwner = await owner.createPieceComment({ pieceId: wsPiece.id, body: "Ajusta el CTA final" });
    expect(cEditor.authorId).toBe(U_EDITOR);

    // Privatizar pieza con comentario activo de otro autor aborta con `piece_has_shared_comments` (CONFLICT).
    await expect(editor.updatePiece({ pieceId: wsPiece.id, visibility: "private" })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      testEnv.DB.prepare("UPDATE content_pieces SET visibility = 'private' WHERE id = ?").bind(wsPiece.id).run(),
    ).rejects.toThrow(/piece_has_shared_comments/);

    // Editor no puede borrar comentario del owner; owner sí puede borrar el suyo.
    await expect(editor.deletePieceComment({ pieceId: wsPiece.id, commentId: cOwner.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await owner.deletePieceComment({ pieceId: wsPiece.id, commentId: cOwner.id });

    // En D1 el borrado lógico limpia `body` a NULL e impide re-editar el comentario borrado.
    const deletedRow = await testEnv.DB
      .prepare("SELECT body, deleted_at AS deletedAt FROM content_piece_comments WHERE id = ?")
      .bind(cOwner.id)
      .first<{ body: string | null; deletedAt: string | null }>();
    expect(deletedRow?.body).toBeNull();
    expect(deletedRow?.deletedAt).not.toBeNull();
    await expect(
      testEnv.DB.prepare("UPDATE content_piece_comments SET body = 'resucitado', deleted_at = NULL WHERE id = ?").bind(cOwner.id).run(),
    ).rejects.toThrow(/content_piece_comments_immutable/);

    // Ya sin comentarios activos ajenos, el editor puede privatizar la pieza y se purgan los borrados ajenos.
    const privatized = await editor.updatePiece({ pieceId: wsPiece.id, visibility: "private" });
    expect(privatized.visibility).toBe("private");
    const purged = await testEnv.DB
      .prepare("SELECT count(*) AS n FROM content_piece_comments WHERE id = ?")
      .bind(cOwner.id)
      .first<{ n: number }>();
    expect(purged?.n).toBe(0);

    // Viewer degradado conserva lectura y borrado de sus propios comentarios en piezas `private` previas, pero 403 en `workspace`.
    const wsPiece2 = await owner.createPiece({ title: "Compartida", body: "Texto", plannedDate: "2026-12-12", visibility: "workspace" });
    const cEditorShared = await editor.createPieceComment({ pieceId: wsPiece2.id, body: "Antes de degradar" });
    await new D1WorkspaceRepository(tenantOf(U_OWNER)).updateMemberRole(ws, U_EDITOR, "viewer");
    const demoted = contentSvcOf(U_EDITOR, ws, "viewer");

    expect((await demoted.listPieceComments(wsPiece.id)).map((c) => c.id)).toEqual([cEditor.id]);
    await expect(demoted.deletePieceComment({ pieceId: wsPiece2.id, commentId: cEditorShared.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(demoted.deletePieceComment({ pieceId: wsPiece.id, commentId: cEditor.id })).resolves.toBeUndefined();
    expect(await demoted.listPieceComments(wsPiece.id)).toEqual([]);
  });

  it("refuerza biblioteca de medios R2: aislamiento, cuotas atómicas (incl. archivados), roles (incl. viewer degradado), anti-oráculo y anti-bypass", async () => {
    const ws = await createSeededAgency("Agencia Medios 17");
    const ownerContent = contentSvcOf(U_OWNER, ws, "owner");
    const editorContent = contentSvcOf(U_EDITOR, ws, "editor");
    const ownerMedia = mediaSvcOf(U_OWNER, ws, "owner");
    const editorMedia = mediaSvcOf(U_EDITOR, ws, "editor");
    const viewerMedia = mediaSvcOf(U_VIEWER, ws, "viewer");

    const brand = await ownerContent.createBrand({ name: "Marca Alfa", visibility: "workspace" });
    const archivedBrand = await ownerContent.createBrand({ name: "Marca Archivada", visibility: "workspace" });
    await ownerContent.updateBrand({ brandId: archivedBrand.id, archived: true });

    // Viewer no puede reservar/subir; marca archivada se rechaza; outsider bloqueado.
    await expect(
      viewerMedia.reserveUpload({ brandId: brand.id, visibility: "workspace", fileName: "a.png", mimeType: "image/png", byteSize: 512 }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      ownerMedia.reserveUpload({ brandId: archivedBrand.id, visibility: "workspace", fileName: "a.png", mimeType: "image/png", byteSize: 512 }),
    ).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(mediaRepoOf(U_OUTSIDER).listAssets(ws)).rejects.toThrow(TenantAccessError);

    // Subir activo `workspace` y activo `private` del editor.
    const wsAsset = await uploadMediaAsset(U_OWNER, ws, "owner", { brandId: brand.id, visibility: "workspace", byteSize: 8192 });
    const editorWsAsset = await uploadMediaAsset(U_EDITOR, ws, "editor", { brandId: brand.id, visibility: "workspace", byteSize: 4096 });
    const editorPrivAsset = await uploadMediaAsset(U_EDITOR, ws, "editor", { brandId: brand.id, visibility: "private", byteSize: 2048 });

    // `object_path` es inmutable en SQL.
    await expect(
      testEnv.DB.prepare("UPDATE brand_media_assets SET object_path = 'media/hack/1' WHERE id = ?").bind(wsAsset.id).run(),
    ).rejects.toThrow(/brand_media_object_path_immutable/);

    // Anti-oráculo 1: `editor` vincula el activo `workspace` del owner a dos piezas `private` suyas:
    //   (a) una en `programada` con copy NO vacío, y (b) otra en `aprobada` con `body = ''`.
    const privProg = await editorContent.createPiece({
      title: "Privada programada",
      body: "Copy NO vacío en programada",
      plannedDate: "2026-12-13",
      visibility: "private",
    });
    const privEmptyApproved = await editorContent.createPiece({
      title: "Privada aprobada solo medio",
      body: "",
      plannedDate: "2026-12-13",
      visibility: "private",
    });
    await editorMedia.attachToPiece({ pieceId: privProg.id, assetId: wsAsset.id });
    await editorMedia.attachToPiece({ pieceId: privEmptyApproved.id, assetId: wsAsset.id });
    await testEnv.DB.prepare("UPDATE content_pieces SET status = 'programada' WHERE id = ?").bind(privProg.id).run();
    await testEnv.DB.prepare("UPDATE content_pieces SET status = 'aprobada' WHERE id = ?").bind(privEmptyApproved.id).run();

    // `usageCount` y `filter.usage` para el owner NO revelan las piezas `private` del editor (anti-oráculo).
    const ownerAssetView = await ownerMedia.getAccessibleAsset(wsAsset.id);
    expect(ownerAssetView.usageCount).toBe(0);
    expect((await ownerMedia.listAssets({ usage: "unused" })).map((a) => a.id)).toContain(wsAsset.id);

    // Owner privatiza su activo `workspace`: NO se bloquea ni revela las piezas `private` del editor; ambas se degradan a `borrador` y se desvinculan.
    const privatizedAsset = await ownerMedia.updateAsset({ assetId: wsAsset.id, visibility: "private" });
    expect(privatizedAsset.visibility).toBe("private");
    expect((await contentRepoOf(U_EDITOR).findPieceById(ws, privProg.id))?.status).toBe("borrador");
    expect((await contentRepoOf(U_EDITOR).findPieceById(ws, privEmptyApproved.id))?.status).toBe("borrador");
    expect(await contentRepoOf(U_EDITOR).countPieceMedia(ws, privProg.id)).toBe(0);
    expect(await contentRepoOf(U_EDITOR).countPieceMedia(ws, privEmptyApproved.id)).toBe(0);
    expect((await contentRepoOf(U_EDITOR).listPieceEvents(ws, privProg.id)).at(-1)).toMatchObject({
      kind: "status",
      from: "programada",
      to: "borrador",
    });

    // Repetimos anti-oráculo para `DELETE`: owner borra un activo `workspace` ligado a pieza `private` `programada` con body no vacío del editor.
    const wsAssetToDelete = await uploadMediaAsset(U_OWNER, ws, "owner", { brandId: brand.id, visibility: "workspace", byteSize: 4096 });
    const privProg2 = await editorContent.createPiece({
      title: "Privada programada 2",
      body: "Tengo copy pero igual no debo bloquear DELETE del owner",
      plannedDate: "2026-12-13",
      visibility: "private",
    });
    await editorMedia.attachToPiece({ pieceId: privProg2.id, assetId: wsAssetToDelete.id });
    await testEnv.DB.prepare("UPDATE content_pieces SET status = 'programada' WHERE id = ?").bind(privProg2.id).run();
    const deletedRes = await ownerMedia.deleteAsset({ assetId: wsAssetToDelete.id });
    expect(deletedRes.deleted).toBe(true);
    expect(deletedRes.objectPath).toBe(`media/${ws}/${wsAssetToDelete.id}`);
    expect((await contentRepoOf(U_EDITOR).findPieceById(ws, privProg2.id))?.status).toBe("borrador");

    // Anti-bypass en pieza `workspace`: pieza `workspace` en `aprobada` con `body = ''` y 1 medio bloquea privatizar, desvincular y borrar.
    const wsProtectedPiece = await ownerContent.createPiece({
      title: "Pieza agencia protegida",
      body: "",
      plannedDate: "2026-12-14",
      visibility: "workspace",
    });
    await ownerMedia.attachToPiece({ pieceId: wsProtectedPiece.id, assetId: editorWsAsset.id });
    await ownerContent.transitionPieceStatus({ pieceId: wsProtectedPiece.id, status: "borrador" });
    await ownerContent.transitionPieceStatus({ pieceId: wsProtectedPiece.id, status: "revision" });
    await ownerContent.transitionPieceStatus({ pieceId: wsProtectedPiece.id, status: "aprobada" });

    await expect(editorMedia.updateAsset({ assetId: editorWsAsset.id, visibility: "private" })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(ownerMedia.detachFromPiece({ pieceId: wsProtectedPiece.id, assetId: editorWsAsset.id })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(ownerMedia.deleteAsset({ assetId: editorWsAsset.id })).rejects.toMatchObject({ code: "CONFLICT" });

    // Si añadimos copy y publicamos, el `editor` autor sigue bloqueado de borrar un medio usado en pieza `workspace` publicada (ADR 0017 §3),
    // pero el `owner` sí podría borrarlo porque la pieza ya tiene copy.
    await ownerContent.updatePiece({ pieceId: wsProtectedPiece.id, body: "Copy publicado" });
    await ownerContent.transitionPieceStatus({ pieceId: wsProtectedPiece.id, status: "publicada", publishedDate: "2026-12-14" });
    await expect(editorMedia.deleteAsset({ assetId: editorWsAsset.id })).rejects.toMatchObject({ code: "CONFLICT" });

    // Activo archivado sigue contando en cuota y no se puede adjuntar a nuevas piezas.
    await editorMedia.updateAsset({ assetId: editorPrivAsset.id, archived: true });
    const usageWithArchived = await ownerMedia.getWorkspaceUsage();
    expect(usageWithArchived.usedBytes).toBeGreaterThanOrEqual(8192 + 4096 + 2048);
    await expect(editorMedia.attachToPiece({ pieceId: privProg.id, assetId: editorPrivAsset.id })).rejects.toMatchObject({ code: "VALIDATION" });

    // Degradamos editor a viewer: puede borrar su propio activo `private` (libera cuota), pero 403 al borrar `workspace` o subir.
    await new D1WorkspaceRepository(tenantOf(U_OWNER)).updateMemberRole(ws, U_EDITOR, "viewer");
    const demotedMedia = mediaSvcOf(U_EDITOR, ws, "viewer");
    await expect(demotedMedia.deleteAsset({ assetId: editorWsAsset.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(demotedMedia.deleteAsset({ assetId: editorPrivAsset.id })).resolves.toMatchObject({ deleted: true });

    // Cuota atómica: reserva con tamaño > cuota disponible falla `brand_media_quota_exceeded` (CONFLICT),
    // y commit con byteSize > reservado o tras caducar/degradar falla sin insertar el activo.
    const bigQuotaWs = await createSeededAgency("Agencia Cuota 17");
    const tsNow = new Date().toISOString();
    // Insertamos 16 activos de 15 MiB = 240 MiB (en el límite de 250 MiB).
    await testEnv.DB.batch(
      Array.from({ length: 16 }, (_, idx) => {
        const id = crypto.randomUUID();
        return testEnv.DB
          .prepare(
            "INSERT INTO brand_media_assets (id, workspace_id, created_by, visibility, object_path, file_name, mime_type, byte_size, archived_at, created_at, updated_at) VALUES (?, ?, ?, 'workspace', ?, ?, 'video/mp4', ?, ?, ?, ?)",
          )
          .bind(id, bigQuotaWs, U_OWNER, `media/${bigQuotaWs}/${id}`, `v-${idx}.mp4`, 15 * 1024 * 1024, idx === 0 ? tsNow : null, tsNow, tsNow);
      }),
    );
    // Quedan exactamente 10 MiB libres (incluyendo el archivado #0). Una reserva de 11 MiB debe fallar con CONFLICT.
    await expect(
      mediaSvcOf(U_OWNER, bigQuotaWs, "owner").reserveUpload({
        brandId: null,
        visibility: "workspace",
        fileName: "overflow.mp4",
        mimeType: "video/mp4",
        byteSize: 11 * 1024 * 1024,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    // Una reserva de 8 MiB sí entra; intentar confirmar con 9 MiB (> reservado) falla VALIDATION.
    const rOk = await mediaSvcOf(U_OWNER, bigQuotaWs, "owner").reserveUpload({
      brandId: null,
      visibility: "workspace",
      fileName: "ok.mp4",
      mimeType: "video/mp4",
      byteSize: 8 * 1024 * 1024,
    });
    await expect(
      mediaSvcOf(U_OWNER, bigQuotaWs, "owner").commitUpload({
        reservationId: rOk.id,
        fileName: "ok.mp4",
        mimeType: "video/mp4",
        byteSize: 9 * 1024 * 1024,
        width: null,
        height: null,
        tags: [],
      }),
    ).rejects.toMatchObject({ code: "VALIDATION" });
    // Commit con tamaño <= reservado entra, y un segundo commit concurrente sobre la misma reserva falla NOT_FOUND.
    const committed = await mediaSvcOf(U_OWNER, bigQuotaWs, "owner").commitUpload({
      reservationId: rOk.id,
      fileName: "ok.mp4",
      mimeType: "video/mp4",
      byteSize: 7 * 1024 * 1024,
      width: null,
      height: null,
      tags: ["video", "Video"],
    });
    expect(committed.tags).toEqual(["video"]);
    await expect(
      mediaSvcOf(U_OWNER, bigQuotaWs, "owner").commitUpload({
        reservationId: rOk.id,
        fileName: "ok.mp4",
        mimeType: "video/mp4",
        byteSize: 7 * 1024 * 1024,
        width: null,
        height: null,
        tags: [],
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await mediaSvcOf(U_OWNER, bigQuotaWs, "owner").getWorkspaceUsage()).maxBytes).toBe(BRAND_MEDIA_WORKSPACE_MAX_BYTES);
    expect((await mediaSvcOf(U_OWNER, bigQuotaWs, "owner").getWorkspaceUsage()).maxCount).toBe(BRAND_MEDIA_WORKSPACE_MAX_COUNT);

    // Cascada limpia al borrar un workspace completo que tiene activos vinculados a piezas en `aprobacion_cliente`/`programada`.
    await testEnv.DB.prepare("UPDATE content_pieces SET status = 'programada', published_date = NULL WHERE id = ?").bind(wsProtectedPiece.id).run();
    await testEnv.DB.prepare("DELETE FROM workspaces WHERE id = ?").bind(ws).run();
    const leftAssets = await testEnv.DB.prepare("SELECT count(*) AS n FROM brand_media_assets WHERE workspace_id = ?").bind(ws).first<{ n: number }>();
    expect(leftAssets?.n).toBe(0);
  });

  it("ejecuta reubicación NV-1 completa al remover miembro (incluyendo medios privados, piezas protegidas, todos y rama defensiva sin fila user)", async () => {
    const ws = await createSeededAgency("Agencia NV-1 ADR 0017", [
      [U_LEAVER, "admin"],
      [U_ORPHAN, "editor"],
    ]);
    const ownerContent = contentSvcOf(U_OWNER, ws, "owner");
    const leaverContent = contentSvcOf(U_LEAVER, ws, "admin");
    const leaverMedia = mediaSvcOf(U_LEAVER, ws, "admin");

    const wsBrand = await ownerContent.createBrand({ name: "Marca Agencia", visibility: "workspace" });
    const wsPiece = await ownerContent.createPiece({ brandId: wsBrand.id, title: "Pieza Agencia", body: "Copy", plannedDate: "2026-12-15", visibility: "workspace" });
    const wsAsset = await uploadMediaAsset(U_OWNER, ws, "owner", { brandId: wsBrand.id, visibility: "workspace", byteSize: 4096 });

    // Recursos privados del miembro saliente (`U_LEAVER`):
    const privBrand = await leaverContent.createBrand({ name: "Marca Privada Saliente", visibility: "private" });
    const privAssetOwnBrand = await uploadMediaAsset(U_LEAVER, ws, "admin", { brandId: privBrand.id, visibility: "private", byteSize: 16384 });
    const privAssetWsBrand = await uploadMediaAsset(U_LEAVER, ws, "admin", { brandId: wsBrand.id, visibility: "private", byteSize: 8192 });
    const pendingResv = await leaverMedia.reserveUpload({ brandId: privBrand.id, visibility: "private", fileName: "temp.png", mimeType: "image/png", byteSize: 4096 });

    // Pieza `private` en `aprobada` con `body = ''` + 1 medio `workspace`, y pieza `private` en `programada` con body no vacío + 1 medio `private`.
    const privEmptyApproved = await leaverContent.createPiece({
      brandId: privBrand.id,
      title: "Privada aprobada sin copy",
      body: "",
      plannedDate: "2026-12-15",
      visibility: "private",
    });
    const privScheduled = await leaverContent.createPiece({
      brandId: wsBrand.id,
      title: "Privada programada",
      body: "Copy presente",
      plannedDate: "2026-12-15",
      visibility: "private",
    });
    await leaverMedia.attachToPiece({ pieceId: privEmptyApproved.id, assetId: wsAsset.id });
    await leaverMedia.attachToPiece({ pieceId: privScheduled.id, assetId: privAssetOwnBrand.id });
    const privComment = await leaverContent.createPieceComment({ pieceId: privEmptyApproved.id, body: "Mi nota privada" });
    await testEnv.DB.prepare("UPDATE content_pieces SET status = 'aprobada' WHERE id = ?").bind(privEmptyApproved.id).run();
    await testEnv.DB.prepare("UPDATE content_pieces SET status = 'programada' WHERE id = ?").bind(privScheduled.id).run();

    // Notas y `todos` privados ligados simultáneamente a `note_id`, `brand_id`, `piece_id` (privados y de agencia).
    const noteRepo = new D1NoteRepository(tenantOf(U_LEAVER), ws);
    const todoRepo = new D1TodoRepository(tenantOf(U_LEAVER), ws);
    const privNoteId = crypto.randomUUID();
    const ts = clock.now().toISOString();
    await noteRepo.save({
      id: privNoteId, workspaceId: ws, createdBy: U_LEAVER, title: "Nota privada", content: "Detalle",
      isPinned: false, isArchived: false, visibility: "private", version: 1, createdAt: ts, updatedAt: ts,
    });
    const linkOpts: TodoContentLinkOptions = {
      enabled: true,
      findBrand: (id) => contentRepoOf(U_LEAVER).findBrandById(ws, id),
      findPiece: (id) => contentRepoOf(U_LEAVER).findPieceById(ws, id),
    };
    const todoAllPrivate = await createTodo(
      todoRepo, clock, idGen,
      { title: "Todo todo privado", noteId: privNoteId, brandId: privBrand.id, pieceId: privEmptyApproved.id, visibility: "private" },
      { workspaceId: ws, userId: U_LEAVER, role: "admin" }, noteRepo, linkOpts,
    );
    const todoMixed = await createTodo(
      todoRepo, clock, idGen,
      { title: "Todo mixto", noteId: privNoteId, brandId: wsBrand.id, pieceId: wsPiece.id, visibility: "private" },
      { workspaceId: ws, userId: U_LEAVER, role: "admin" }, noteRepo, linkOpts,
    );

    // Expulsamos a `U_LEAVER`: debe completar atómicamente sin error FK ni bloqueo de triggers.
    await new D1WorkspaceRepository(tenantOf(U_OWNER)).removeMember(ws, U_LEAVER);

    // La agencia recuperó 100 % de la cuota de los activos y reservas privadas del ex-miembro.
    const agencyUsageAfter = await mediaSvcOf(U_OWNER, ws, "owner").getWorkspaceUsage();
    expect(agencyUsageAfter.usedBytes).toBe(4096);
    expect(agencyUsageAfter.assetCount).toBe(1);
    expect(await testEnv.DB.prepare("SELECT count(*) AS n FROM brand_media_reservations WHERE id = ?").bind(pendingResv.id).first<{ n: number }>()).toEqual({ n: 0 });

    // El miembro saliente conserva todo en su espacio personal (sin fugar nada de `workspace`).
    const leaverWs = (await new D1WorkspaceRepository(tenantOf(U_LEAVER)).listUserWorkspaces()).find((w) => w.kind === "personal")!;
    expect(leaverWs).toBeDefined();

    const movedAssetOwn = await mediaRepoOf(U_LEAVER).findAssetById(leaverWs.id, privAssetOwnBrand.id);
    const movedAssetWs = await mediaRepoOf(U_LEAVER).findAssetById(leaverWs.id, privAssetWsBrand.id);
    expect(movedAssetOwn?.brandId).toBe(privBrand.id);
    expect(movedAssetOwn?.objectPath).toBe(`media/${ws}/${privAssetOwnBrand.id}`); // Inmutable NV-1!
    expect(movedAssetWs?.brandId).toBeNull();

    const movedEmptyPiece = await contentRepoOf(U_LEAVER).findPieceById(leaverWs.id, privEmptyApproved.id);
    const movedSchedPiece = await contentRepoOf(U_LEAVER).findPieceById(leaverWs.id, privScheduled.id);
    expect(movedEmptyPiece?.status).toBe("borrador");
    expect(movedEmptyPiece?.brandId).toBe(privBrand.id);
    expect(movedSchedPiece?.status).toBe("borrador");
    expect(movedSchedPiece?.brandId).toBeNull();
    expect((await contentRepoOf(U_LEAVER).listPieceComments(leaverWs.id, privEmptyApproved.id)).map((c) => c.id)).toEqual([privComment.id]);

    const leaverPersonalTodos = new D1TodoRepository(tenantOf(U_LEAVER), leaverWs.id);
    const movedTodoPriv = await leaverPersonalTodos.findById(todoAllPrivate.id);
    const movedTodoMixed = await leaverPersonalTodos.findById(todoMixed.id);
    expect(movedTodoPriv).toMatchObject({ noteId: privNoteId, brandId: privBrand.id, pieceId: privEmptyApproved.id });
    expect(movedTodoMixed).toMatchObject({ noteId: privNoteId, brandId: null, pieceId: null });

    // Rama defensiva sin fila `user` (`todos -> notes -> content_pieces -> brand_media_assets -> brands`):
    // demuestra en D1 real que borrar `brand_media_assets` antes que `content_pieces` abortaría por `brand_media_asset_protected`,
    // mientras el orden defensivo de `removeMember` completa limpio con `PRAGMA foreign_keys = ON`.
    const orphanBrand = await contentSvcOf(U_OWNER, ws, "owner").createBrand({ name: "Marca Huérfana", visibility: "workspace" });
    const orphanPiece = await contentSvcOf(U_ORPHAN, ws, "editor").createPiece({
      brandId: orphanBrand.id,
      title: "Huérfana protegida",
      body: "",
      plannedDate: "2026-12-16",
      visibility: "private",
    });
    const orphanAsset = await uploadMediaAsset(U_ORPHAN, ws, "editor", { visibility: "private", byteSize: 2048 });
    await mediaSvcOf(U_ORPHAN, ws, "editor").attachToPiece({ pieceId: orphanPiece.id, assetId: orphanAsset.id });
    await testEnv.DB.prepare("UPDATE content_pieces SET status = 'programada' WHERE id = ?").bind(orphanPiece.id).run();
    await testEnv.DB.prepare("DELETE FROM user WHERE id = ?").bind(U_ORPHAN).run();
    // Si intentáramos borrar el activo `private` antes que la pieza `programada`, el trigger aborta:
    await expect(
      testEnv.DB.prepare("DELETE FROM brand_media_assets WHERE workspace_id = ? AND created_by = ? AND visibility = 'private'").bind(ws, U_ORPHAN).run(),
    ).rejects.toThrow(/brand_media_asset_protected/);
    // En el orden exacto de la rama defensiva (`todos -> notes -> content_pieces -> brand_media_assets -> brands`), completa limpio:
    await testEnv.DB.batch([
      testEnv.DB.prepare("DELETE FROM todos WHERE workspace_id = ? AND created_by = ? AND visibility = 'private' AND NOT EXISTS (SELECT 1 FROM user WHERE id = ?)").bind(ws, U_ORPHAN, U_ORPHAN),
      testEnv.DB.prepare("DELETE FROM notes WHERE workspace_id = ? AND created_by = ? AND visibility = 'private' AND NOT EXISTS (SELECT 1 FROM user WHERE id = ?)").bind(ws, U_ORPHAN, U_ORPHAN),
      testEnv.DB.prepare("DELETE FROM content_pieces WHERE workspace_id = ? AND created_by = ? AND visibility = 'private' AND NOT EXISTS (SELECT 1 FROM user WHERE id = ?)").bind(ws, U_ORPHAN, U_ORPHAN),
      testEnv.DB.prepare("DELETE FROM brand_media_assets WHERE workspace_id = ? AND created_by = ? AND visibility = 'private' AND NOT EXISTS (SELECT 1 FROM user WHERE id = ?)").bind(ws, U_ORPHAN, U_ORPHAN),
      testEnv.DB.prepare("DELETE FROM brands WHERE workspace_id = ? AND created_by = ? AND visibility = 'private' AND NOT EXISTS (SELECT 1 FROM user WHERE id = ?)").bind(ws, U_ORPHAN, U_ORPHAN),
    ]);
    const orphanLeft = await testEnv.DB.prepare("SELECT count(*) AS n FROM brand_media_assets WHERE id = ?").bind(orphanAsset.id).first<{ n: number }>();
    expect(orphanLeft?.n).toBe(0);
  });

  it("valida vínculos independientes de `todos` con marcas/piezas, desvinculación limpia y resumen acotado de `/hub`", async () => {
    const ws = await createSeededAgency("Agencia Hub Todos 17");
    const ownerContent = contentSvcOf(U_OWNER, ws, "owner");
    const brand = await ownerContent.createBrand({ name: "Marca Hub", visibility: "workspace" });
    const pieceToday = await ownerContent.createPiece({
      brandId: brand.id,
      title: "Pieza vence hoy",
      body: "Copy hoy",
      plannedDate: "2026-12-10",
      visibility: "workspace",
    });
    const pieceReview = await ownerContent.createPiece({
      brandId: brand.id,
      title: "Pieza en revisión",
      body: "Copy revisión",
      plannedDate: "2026-12-20",
      visibility: "workspace",
    });
    await ownerContent.transitionPieceStatus({ pieceId: pieceReview.id, status: "borrador" });
    await ownerContent.transitionPieceStatus({ pieceId: pieceReview.id, status: "revision" });

    // `getHubContentSummary`: en agencia para editor/owner incluye `pendingReview`; para viewer no incluye `pendingReview`.
    const ownerHub = await ownerContent.getHubContentSummary("2026-12-10");
    expect(ownerHub.dueTodayOrOverdue.map((p) => p.id)).toEqual([pieceToday.id]);
    expect(ownerHub.pendingReview.map((p) => p.id)).toEqual([pieceReview.id]);
    const viewerHub = await contentSvcOf(U_VIEWER, ws, "viewer").getHubContentSummary("2026-12-10");
    expect(viewerHub.dueTodayOrOverdue.map((p) => p.id)).toEqual([pieceToday.id]);
    expect(viewerHub.pendingReview).toEqual([]);

    // `todos` con `brandId` + `pieceId`: se rechaza si el piloto está desactivado, funciona con piloto activo y se desvincula al privatizar/borrar.
    const todoRepo = new D1TodoRepository(tenantOf(U_OWNER), ws);
    const noteRepo = new D1NoteRepository(tenantOf(U_OWNER), ws);
    const ctx = { workspaceId: ws, userId: U_OWNER, role: "owner" as const };
    const linkOpts: TodoContentLinkOptions = {
      enabled: true,
      findBrand: (id) => contentRepoOf(U_OWNER).findBrandById(ws, id),
      findPiece: (id) => contentRepoOf(U_OWNER).findPieceById(ws, id),
    };

    await expect(
      createTodo(todoRepo, clock, idGen, { title: "Sin piloto", brandId: brand.id }, ctx, noteRepo, { enabled: false }),
    ).rejects.toThrow(/no está disponible/);

    const linkedTodo = await createTodo(
      todoRepo, clock, idGen,
      { title: "Revisar arte", brandId: brand.id, pieceId: pieceToday.id, visibility: "workspace" },
      ctx, noteRepo, linkOpts,
    );
    expect(linkedTodo.brandId).toBe(brand.id);
    expect(linkedTodo.pieceId).toBe(pieceToday.id);
    expect((await todoRepo.findByWorkspace(ws, U_OWNER, { brandId: brand.id })).map((t) => t.id)).toEqual([linkedTodo.id]);
    expect((await todoRepo.findByWorkspace(ws, U_OWNER, { pieceId: pieceToday.id })).map((t) => t.id)).toEqual([linkedTodo.id]);

    // Archivar la marca impide vincular un todo NUEVO a esa marca, pero permite editar el todo YA vinculado.
    await ownerContent.updateBrand({ brandId: brand.id, archived: true });
    await expect(
      createTodo(todoRepo, clock, idGen, { title: "En archivada", brandId: brand.id }, ctx, noteRepo, linkOpts),
    ).rejects.toThrow();
    const editedLinked = await updateTodo(todoRepo, clock, { id: linkedTodo.id, title: "Revisar arte urgente" }, ctx, noteRepo, linkOpts);
    expect(editedLinked.brandId).toBe(brand.id);

    // Al borrar la pieza y privatizar la marca, el todo sobrevive con `pieceId = null` y `brandId = null`.
    await ownerContent.deletePiece({ pieceId: pieceToday.id });
    await ownerContent.updateBrand({ brandId: brand.id, archived: false, visibility: "private" });
    const afterCleanup = await todoRepo.findById(linkedTodo.id);
    expect(afterCleanup?.title).toBe("Revisar arte urgente");
    expect(afterCleanup?.pieceId).toBeNull();
    expect(afterCleanup?.brandId).toBeNull();

    // Cross-tenant en SQL directo en `todos` bloqueado por trigger.
    const foreignBrand = await contentSvcOf(U_OUTSIDER, agencyB, "owner").createBrand({ name: "Ajena", visibility: "workspace" });
    await expect(
      testEnv.DB
        .prepare("INSERT INTO todos (id, workspace_id, created_by, brand_id, visibility, title) VALUES (?, ?, ?, ?, 'workspace', 'Cross')")
        .bind(crypto.randomUUID(), ws, U_OWNER, foreignBrand.id)
        .run(),
    ).rejects.toThrow(/todo_brand_link_invalid/);
  });

  it("cierra regresiones de revisión PR #382: usageCount tras privatizar, pieceIds vacíos en TenantDb, tope 500, commit caducado/MIME/degradado y bloqueo private->workspace", async () => {
    const ws = await createSeededAgency("Agencia Regresiones 382");
    const ownerContent = contentSvcOf(U_OWNER, ws, "owner");
    const ownerMedia = mediaSvcOf(U_OWNER, ws, "owner");

    // 1. P1: `updateAsset` al privatizar activo `workspace` ligado a pieza `workspace` en borrador devuelve `usageCount === 0`
    //    (y `1` cuando además está ligado a una pieza `private` propia).
    const asset1 = await uploadMediaAsset(U_OWNER, ws, "owner", { visibility: "workspace", byteSize: 1024 });
    const wsDraft = await ownerContent.createPiece({ title: "Borrador agencia", plannedDate: "2026-12-18", visibility: "workspace" });
    await ownerMedia.attachToPiece({ pieceId: wsDraft.id, assetId: asset1.id });
    const priv1 = await ownerMedia.updateAsset({ assetId: asset1.id, visibility: "private" });
    expect(priv1.usageCount).toBe(0);

    const asset2 = await uploadMediaAsset(U_OWNER, ws, "owner", { visibility: "workspace", byteSize: 1024 });
    const ownPrivDraft = await ownerContent.createPiece({ title: "Borrador propio", plannedDate: "2026-12-18", visibility: "private" });
    await ownerMedia.attachToPiece({ pieceId: wsDraft.id, assetId: asset2.id });
    await ownerMedia.attachToPiece({ pieceId: ownPrivDraft.id, assetId: asset2.id });
    const priv2 = await ownerMedia.updateAsset({ assetId: asset2.id, visibility: "private" });
    expect(priv2.usageCount).toBe(1);

    // 2. P2: `listMediaForPieces` y `listCommentsForPieces` con array vacío validan pertenencia al workspace en TenantDb.
    await expect(mediaRepoOf(U_OUTSIDER).listMediaForPieces(ws, [])).rejects.toThrow(TenantAccessError);
    await expect(contentRepoOf(U_OUTSIDER).listCommentsForPieces(ws, [])).rejects.toThrow(TenantAccessError);
    expect(await mediaRepoOf(U_OWNER).listMediaForPieces(ws, [])).toEqual({});
    expect(await contentRepoOf(U_OWNER).listCommentsForPieces(ws, [])).toEqual({});

    // 3. P2: bloqueo de DELETE sobre activo `private` ligado a pieza `private` propia protegida,
    //    y bloqueo al compartir (`private -> workspace`) una pieza `aprobada` que dependía de un medio `private`.
    await ownerContent.transitionPieceStatus({ pieceId: ownPrivDraft.id, status: "borrador" });
    await ownerContent.transitionPieceStatus({ pieceId: ownPrivDraft.id, status: "revision" });
    await ownerContent.transitionPieceStatus({ pieceId: ownPrivDraft.id, status: "aprobada" });
    await expect(ownerMedia.deleteAsset({ assetId: asset2.id })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(ownerContent.updatePiece({ pieceId: ownPrivDraft.id, visibility: "workspace" })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(ownerContent.updatePiece({ pieceId: ownPrivDraft.id, visibility: "workspace", body: "" })).rejects.toMatchObject({ code: "CONFLICT" });

    // 4. P2: `commitAsset` rechaza reserva caducada (NOT_FOUND), MIME distinto (VALIDATION) y degradación concurrente a viewer (FORBIDDEN).
    const rExpired = await ownerMedia.reserveUpload({ brandId: null, visibility: "workspace", fileName: "exp.png", mimeType: "image/png", byteSize: 2048 });
    await testEnv.DB.prepare("UPDATE brand_media_reservations SET expires_at = '2020-01-01T00:00:00.000Z', created_at = '2019-12-31T23:45:00.000Z' WHERE id = ?").bind(rExpired.id).run();
    await expect(
      ownerMedia.commitUpload({ reservationId: rExpired.id, fileName: "exp.png", mimeType: "image/png", byteSize: 2048, width: 100, height: 100, tags: [] }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    const rMime = await ownerMedia.reserveUpload({ brandId: null, visibility: "workspace", fileName: "m.png", mimeType: "image/png", byteSize: 2048 });
    await expect(
      ownerMedia.commitUpload({ reservationId: rMime.id, fileName: "m.mp4", mimeType: "video/mp4", byteSize: 2048, width: null, height: null, tags: [] }),
    ).rejects.toMatchObject({ code: "VALIDATION" });

    const rDemote = await mediaSvcOf(U_EDITOR, ws, "editor").reserveUpload({ brandId: null, visibility: "workspace", fileName: "d.png", mimeType: "image/png", byteSize: 2048 });
    await new D1WorkspaceRepository(tenantOf(U_OWNER)).updateMemberRole(ws, U_EDITOR, "viewer");
    // Incluso llamando directamente al repositorio con el rol previo en caché del servicio, SQL vivo rechaza con FORBIDDEN.
    await expect(
      mediaSvcOf(U_EDITOR, ws, "editor").commitUpload({ reservationId: rDemote.id, fileName: "d.png", mimeType: "image/png", byteSize: 2048, width: 100, height: 100, tags: [] }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // 5. P2: tope de 500 activos (incluyendo activos archivados y reservas activas).
    const countWs = await createSeededAgency("Agencia Tope 500");
    const tsNow = new Date().toISOString();
    // Insertamos 499 activos (100 archivados + 399 activos) en lotes de 100.
    for (let batchStart = 0; batchStart < 499; batchStart += 100) {
      const chunkLen = Math.min(100, 499 - batchStart);
      await testEnv.DB.batch(
        Array.from({ length: chunkLen }, (_, offset) => {
          const idx = batchStart + offset;
          const id = crypto.randomUUID();
          return testEnv.DB
            .prepare(
              "INSERT INTO brand_media_assets (id, workspace_id, created_by, visibility, object_path, file_name, mime_type, byte_size, archived_at, created_at, updated_at) VALUES (?, ?, ?, 'workspace', ?, ?, 'image/png', 100, ?, ?, ?)",
            )
            .bind(id, countWs, U_OWNER, `media/${countWs}/${id}`, `f-${idx}.png`, idx < 100 ? tsNow : null, tsNow, tsNow);
        }),
      );
    }
    // La reserva #500 entra; la #501 debe fallar con CONFLICT (brand_media_quota_exceeded).
    const r500 = await mediaSvcOf(U_OWNER, countWs, "owner").reserveUpload({
      brandId: null,
      visibility: "workspace",
      fileName: "500.png",
      mimeType: "image/png",
      byteSize: 100,
    });
    await expect(
      mediaSvcOf(U_OWNER, countWs, "owner").reserveUpload({
        brandId: null,
        visibility: "workspace",
        fileName: "501.png",
        mimeType: "image/png",
        byteSize: 100,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    // Confirmar la reserva #500 excluyéndose a sí misma sí pasa, y al llegar a 500 activos ya no cabe ninguna reserva más.
    await expect(
      mediaSvcOf(U_OWNER, countWs, "owner").commitUpload({
        reservationId: r500.id,
        fileName: "500.png",
        mimeType: "image/png",
        byteSize: 100,
        width: 10,
        height: 10,
        tags: [],
      }),
    ).resolves.toMatchObject({ id: r500.id });
    expect((await mediaSvcOf(U_OWNER, countWs, "owner").getWorkspaceUsage()).assetCount).toBe(500);
    await expect(
      mediaSvcOf(U_OWNER, countWs, "owner").reserveUpload({
        brandId: null,
        visibility: "workspace",
        fileName: "502.png",
        mimeType: "image/png",
        byteSize: 100,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
});
