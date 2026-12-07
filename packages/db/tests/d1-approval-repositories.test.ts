// ADR 0018 (PR 3b): pruebas reales contra Cloudflare D1 local (Miniflare) de D1ApprovalLinkRepository y D1ApprovalPublicRepository.
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { ApprovalAccessError, ApprovalRequestError } from "@hubly/application";
import * as dbExports from "../src/index";
import {
  D1ApprovalLinkRepository,
  D1ApprovalPublicRepository,
  D1ContentRepository,
  PublicApprovalDb,
  TenantAccessError,
  TenantDb,
} from "../src/index";

type TestEnv = { DB: D1Database; TEST_MIGRATIONS: D1Migration[] };
const db = (env as unknown as TestEnv).DB;

const U_OWNER = "19000000-0000-4000-8000-000000000001";
const U_ADMIN = "19000000-0000-4000-8000-000000000002";
const U_EDITOR = "19000000-0000-4000-8000-000000000003";
const U_VIEWER = "19000000-0000-4000-8000-000000000004";
const U_OUTSIDER = "19000000-0000-4000-8000-000000000005";
const U_SOLO = "19000000-0000-4000-8000-000000000006";

const DAY_MS = 24 * 60 * 60 * 1000;
const uuid = () => crypto.randomUUID();
const iso = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString();
const hashHex = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");

const teamRepo = (userId: string) => new D1ApprovalLinkRepository(new TenantDb(db, { userId, emailVerified: true }));
const contentRepo = (userId: string) => new D1ContentRepository(new TenantDb(db, { userId, emailVerified: true }));
const publicRepo = () => new D1ApprovalPublicRepository(new PublicApprovalDb(db));

async function newWorkspace(kind: "agency" | "personal", name: string, members: Array<[string, string]>): Promise<string> {
  const id = uuid();
  await db.batch([
    db.prepare("INSERT INTO workspaces (id, name, slug, kind) VALUES (?, ?, ?, ?)").bind(id, name, `apr3b-${id}`, kind),
    ...members.map(([userId, role]) =>
      db.prepare("INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, ?)").bind(id, userId, role),
    ),
  ]);
  return id;
}

async function newBrand(ws: string, name: string, color = "verde", createdBy = U_OWNER, visibility: "workspace" | "private" = "workspace"): Promise<string> {
  const id = uuid();
  await db
    .prepare("INSERT INTO brands (id, workspace_id, created_by, visibility, name, color) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(id, ws, createdBy, visibility, name, color)
    .run();
  return id;
}

async function newPiece(
  ws: string,
  opts: {
    brandId?: string | null;
    createdBy?: string;
    visibility?: "workspace" | "private";
    status?: string;
    title?: string;
    brief?: string;
    body?: string;
    campaign?: string;
    assigneeId?: string | null;
    archived?: boolean;
  } = {},
): Promise<string> {
  const id = uuid();
  await db
    .prepare(
      `INSERT INTO content_pieces (id, workspace_id, brand_id, created_by, visibility, title, brief, body, campaign, channel, planned_date, planned_time, assignee_id, status, archived_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'instagram', '2026-12-20', '09:30', ?, ?, ?)`,
    )
    .bind(
      id,
      ws,
      opts.brandId ?? null,
      opts.createdBy ?? U_OWNER,
      opts.visibility ?? "workspace",
      opts.title ?? "Lanzamiento de invierno",
      opts.brief ?? "Brief interno confidencial NO EXPONER",
      opts.body ?? "Texto final listo para el cliente",
      opts.campaign ?? "Campaña secreta Q4",
      opts.assigneeId !== undefined ? opts.assigneeId : opts.visibility === "private" ? (opts.createdBy ?? U_OWNER) : U_EDITOR,
      opts.status ?? "revision",
      opts.archived ? iso() : null,
    )
    .run();
  return id;
}

async function attachMedia(ws: string, pieceId: string, opts: { fileName?: string; position?: number; createdBy?: string; visibility?: "workspace" | "private" } = {}): Promise<string> {
  const assetId = uuid();
  const objectPath = `media/${ws}/${assetId}`;
  await db.batch([
    db
      .prepare(
        `INSERT INTO brand_media_assets (id, workspace_id, created_by, visibility, object_path, file_name, mime_type, byte_size, width, height, tags_json)
         VALUES (?, ?, ?, ?, ?, ?, 'image/png', 2048, 1080, 1350, '["interno-secreto"]')`,
      )
      .bind(assetId, ws, opts.createdBy ?? U_OWNER, opts.visibility ?? "workspace", objectPath, opts.fileName ?? "portada.png"),
    db
      .prepare("INSERT INTO content_piece_media (workspace_id, piece_id, asset_id, position) VALUES (?, ?, ?, ?)")
      .bind(ws, pieceId, assetId, opts.position ?? 0),
  ]);
  return assetId;
}

describe("ADR 0018 PR 3b: D1ApprovalLinkRepository y D1ApprovalPublicRepository en D1 real", () => {
  let agencyA: string;
  let agencyB: string;
  let personal: string;
  let brandA1: string;
  let brandA2: string;
  let brandB1: string;

  beforeAll(async () => {
    await applyD1Migrations(db, (env as unknown as TestEnv).TEST_MIGRATIONS);
    await db.batch(
      [U_OWNER, U_ADMIN, U_EDITOR, U_VIEWER, U_OUTSIDER, U_SOLO].map((id, i) =>
        db
          .prepare("INSERT OR IGNORE INTO user (id, name, display_name, email, email_verified, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)")
          .bind(id, `Miembro ${i}`, `Miembro ${i}`, `pr3b-${i}@hubly.mx`, iso(), iso()),
      ),
    );
    agencyA = await newWorkspace("agency", "Agencia Norte", [
      [U_OWNER, "owner"],
      [U_ADMIN, "admin"],
      [U_EDITOR, "editor"],
      [U_VIEWER, "viewer"],
    ]);
    agencyB = await newWorkspace("agency", "Agencia Sur", [[U_OUTSIDER, "owner"]]);
    personal = await newWorkspace("personal", "Tu marca", [[U_SOLO, "owner"]]);
    brandA1 = await newBrand(agencyA, "Café Aurora", "arena");
    brandA2 = await newBrand(agencyA, "Lumen Studio", "lila");
    brandB1 = await newBrand(agencyB, "Marca Ajena", "azul", U_OUTSIDER);
  });

  describe("frontera cerrada PublicApprovalDb", () => {
    it("no exporta getPublicApprovalExecutor ni d1-client y rechaza instancias falsificadas", async () => {
      expect("getPublicApprovalExecutor" in dbExports).toBe(false);
      expect("getTenantExecutor" in dbExports).toBe(false);
      expect("createRawD1Database" in dbExports).toBe(false);
      expect(() => new PublicApprovalDb(null as unknown as D1Database)).toThrow(TenantAccessError);
      const fakeDb = Object.create(PublicApprovalDb.prototype) as PublicApprovalDb;
      const forgedRepo = new D1ApprovalPublicRepository(fakeDb);
      await expect(forgedRepo.findLiveLinkByTokenHash(hashHex())).rejects.toThrow(TenantAccessError);
      await expect(forgedRepo.resolveLiveMediaObject(uuid(), uuid())).rejects.toThrow(TenantAccessError);
    });
  });

  describe("D1ApprovalLinkRepository (equipo)", () => {
    it("owner/admin emiten enlaces atómicos, mueven piezas a aprobacion_cliente y dejan eventos; editor/viewer/outsider son rechazados", async () => {
      const p1 = await newPiece(agencyA, { brandId: brandA1 });
      const p2 = await newPiece(agencyA, { brandId: brandA1 });
      const createdAt = iso();
      const expiresAt = iso(7 * DAY_MS);

      // Roles sin permiso (editor, viewer) y usuario ajeno a la agencia.
      for (const actor of [U_EDITOR, U_VIEWER, U_OUTSIDER]) {
        await expect(
          teamRepo(actor).issueLink({
            workspaceId: agencyA,
            linkId: uuid(),
            tokenHash: hashHex(),
            label: "Semana 1",
            createdAt,
            expiresAt,
            pieceIds: [p1],
          }),
        ).rejects.toThrow(TenantAccessError);
      }

      // Admin emite el enlace con las dos piezas.
      const linkId = uuid();
      const tokenHash = hashHex();
      const link = await teamRepo(U_ADMIN).issueLink({
        workspaceId: agencyA,
        linkId,
        tokenHash,
        label: "  Entrega viernes  ",
        createdAt,
        expiresAt,
        pieceIds: [p1, p2],
      });

      expect(link.id).toBe(linkId);
      expect(link.workspaceId).toBe(agencyA);
      expect(link.brandId).toBe(brandA1);
      expect(link.label).toBe("Entrega viernes");
      expect(link.createdBy).toBe(U_ADMIN);
      expect(link.revokedAt).toBeNull();
      expect(link.pieces).toEqual([
        { linkId, pieceId: p1, state: "pendiente", decidedAt: null },
        { linkId, pieceId: p2, state: "pendiente", decidedAt: null },
      ]);
      // Jamás expone tokenHash en el resumen.
      expect(JSON.stringify(link)).not.toContain(tokenHash);

      const piece1 = await contentRepo(U_ADMIN).findPieceById(agencyA, p1);
      expect(piece1?.status).toBe("aprobacion_cliente");
      expect(piece1?.clientApproved).toBe(false);
      const events1 = await contentRepo(U_ADMIN).listPieceEvents(agencyA, p1);
      expect(events1.some((e) => e.kind === "status" && e.from === "revision" && e.to === "aprobacion_cliente" && e.actorId === U_ADMIN)).toBe(true);

      // Viewer sí puede listar enlaces y nunca recibe tokenHash.
      const listed = await teamRepo(U_VIEWER).listLinks(agencyA, { pieceId: p1 });
      expect(listed.some((l) => l.id === linkId)).toBe(true);
      expect(JSON.stringify(listed)).not.toContain(tokenHash);
    });

    it("rechaza atómicamente piezas privadas en agencia, marcas mezcladas, cross-tenant, sin contenido, duplicados y > 20 piezas", async () => {
      const ownPrivate = await newPiece(agencyA, { visibility: "private", createdBy: U_OWNER });
      const otherPrivate = await newPiece(agencyA, { visibility: "private", createdBy: U_ADMIN });
      const draft = await newPiece(agencyA, { status: "borrador" });
      const empty = await newPiece(agencyA, { body: "   " });
      const archived = await newPiece(agencyA, { archived: true });
      const m1 = await newPiece(agencyA, { brandId: brandA1 });
      const m2 = await newPiece(agencyA, { brandId: brandA2 });
      const foreignPiece = await newPiece(agencyB, { brandId: brandB1, createdBy: U_OUTSIDER });
      const now = iso();
      const exp = iso(7 * DAY_MS);

      await expect(
        teamRepo(U_OWNER).issueLink({ workspaceId: agencyA, linkId: uuid(), tokenHash: hashHex(), label: null, createdAt: now, expiresAt: exp, pieceIds: [ownPrivate] }),
      ).rejects.toThrow(ApprovalRequestError);
      // Anti-oráculo: pieza privada ajena y pieza de otro espacio dan NOT_FOUND idéntico.
      await expect(
        teamRepo(U_OWNER).issueLink({ workspaceId: agencyA, linkId: uuid(), tokenHash: hashHex(), label: null, createdAt: now, expiresAt: exp, pieceIds: [otherPrivate] }),
      ).rejects.toThrow(ApprovalAccessError);
      await expect(
        teamRepo(U_OWNER).issueLink({ workspaceId: agencyA, linkId: uuid(), tokenHash: hashHex(), label: null, createdAt: now, expiresAt: exp, pieceIds: [foreignPiece] }),
      ).rejects.toThrow(ApprovalAccessError);
      // Mezcla de marcas, borrador, sin contenido, archivada, duplicada y TTL > 14 días.
      await expect(
        teamRepo(U_OWNER).issueLink({ workspaceId: agencyA, linkId: uuid(), tokenHash: hashHex(), label: null, createdAt: now, expiresAt: exp, pieceIds: [m1, m2] }),
      ).rejects.toThrow(ApprovalRequestError);
      await expect(
        teamRepo(U_OWNER).issueLink({ workspaceId: agencyA, linkId: uuid(), tokenHash: hashHex(), label: null, createdAt: now, expiresAt: exp, pieceIds: [draft] }),
      ).rejects.toThrow(ApprovalRequestError);
      await expect(
        teamRepo(U_OWNER).issueLink({ workspaceId: agencyA, linkId: uuid(), tokenHash: hashHex(), label: null, createdAt: now, expiresAt: exp, pieceIds: [empty] }),
      ).rejects.toThrow(ApprovalRequestError);
      await expect(
        teamRepo(U_OWNER).issueLink({ workspaceId: agencyA, linkId: uuid(), tokenHash: hashHex(), label: null, createdAt: now, expiresAt: exp, pieceIds: [archived] }),
      ).rejects.toThrow(ApprovalRequestError);
      await expect(
        teamRepo(U_OWNER).issueLink({ workspaceId: agencyA, linkId: uuid(), tokenHash: hashHex(), label: null, createdAt: now, expiresAt: exp, pieceIds: [m1, m1] }),
      ).rejects.toThrow(ApprovalRequestError);
      await expect(
        teamRepo(U_OWNER).issueLink({ workspaceId: agencyA, linkId: uuid(), tokenHash: hashHex(), label: null, createdAt: now, expiresAt: iso(15 * DAY_MS), pieceIds: [m1] }),
      ).rejects.toThrow(ApprovalRequestError);
      // Más de 20 piezas rechaza VALIDATION antes de escribir nada.
      const twentyOne = Array.from({ length: 21 }, () => uuid());
      await expect(
        teamRepo(U_OWNER).issueLink({ workspaceId: agencyA, linkId: uuid(), tokenHash: hashHex(), label: null, createdAt: now, expiresAt: exp, pieceIds: twentyOne }),
      ).rejects.toThrow(ApprovalRequestError);
      // En espacio personal sí entra la pieza privada de su propio owner (junto a su medio privado) y el portal la sirve.
      const soloPiece = await newPiece(personal, { visibility: "private", createdBy: U_SOLO });
      const soloAsset = await attachMedia(personal, soloPiece, { createdBy: U_SOLO, visibility: "private", fileName: "solo.png" });
      const soloTokenHash = hashHex();
      const soloLink = await teamRepo(U_SOLO).issueLink({
        workspaceId: personal,
        linkId: uuid(),
        tokenHash: soloTokenHash,
        label: "Mi cliente",
        createdAt: now,
        expiresAt: exp,
        pieceIds: [soloPiece],
      });
      expect(soloLink.pieces[0]?.state).toBe("pendiente");
      const soloView = await publicRepo().findLiveLinkByTokenHash(soloTokenHash);
      expect(soloView?.pieces.map((p) => p.id)).toEqual([soloPiece]);
      expect(soloView?.pieces[0]?.media.map((m) => m.assetId)).toEqual([soloAsset]);
      expect((await publicRepo().resolveLiveMediaObject(soloLink.id, soloAsset))?.assetId).toBe(soloAsset);
    });

    it("respeta el tope de 50 enlaces vivos por espacio (51.º devuelve CONFLICT) y libera hueco al revocar", async () => {
      const wsCap = await newWorkspace("agency", "Agencia Tope", [[U_OWNER, "owner"]]);
      const now = iso();
      const exp = iso(7 * DAY_MS);
      const links: string[] = [];
      for (let i = 0; i < 50; i += 1) {
        const piece = await newPiece(wsCap);
        const link = await teamRepo(U_OWNER).issueLink({
          workspaceId: wsCap,
          linkId: uuid(),
          tokenHash: hashHex(),
          label: null,
          createdAt: now,
          expiresAt: exp,
          pieceIds: [piece],
        });
        links.push(link.id);
      }
      const extraPiece = await newPiece(wsCap);
      await expect(
        teamRepo(U_OWNER).issueLink({
          workspaceId: wsCap,
          linkId: uuid(),
          tokenHash: hashHex(),
          label: null,
          createdAt: now,
          expiresAt: exp,
          pieceIds: [extraPiece],
        }),
      ).rejects.toThrow(ApprovalRequestError);
      // Al revocar uno se libera hueco y la pieza 51 sí entra.
      await teamRepo(U_OWNER).revokeLink({ workspaceId: wsCap, linkId: links[0]!, revokedAt: iso(20) });
      const ok51 = await teamRepo(U_OWNER).issueLink({
        workspaceId: wsCap,
        linkId: uuid(),
        tokenHash: hashHex(),
        label: null,
        createdAt: iso(30),
        expiresAt: iso(7 * DAY_MS),
        pieceIds: [extraPiece],
      });
      expect(ok51.pieces[0]?.pieceId).toBe(extraPiece);
    });

    it("revokeLink devuelve piezas pendientes a revision, respeta las decididas, es idempotente y rechaza editor/cross-tenant", async () => {
      const pPending = await newPiece(agencyA, { brandId: brandA1 });
      const pDecided = await newPiece(agencyA, { brandId: brandA1 });
      const tokenHash = hashHex();
      const link = await teamRepo(U_OWNER).issueLink({
        workspaceId: agencyA,
        linkId: uuid(),
        tokenHash,
        label: null,
        createdAt: iso(),
        expiresAt: iso(7 * DAY_MS),
        pieceIds: [pPending, pDecided],
      });

      // El cliente aprueba una pieza antes de revocar el enlace.
      const decRes = await publicRepo().recordDecision({
        tokenHash,
        pieceId: pDecided,
        decisionId: uuid(),
        decision: "aprobada",
        reviewerName: "Clara",
        comment: null,
        decidedAt: iso(),
      });
      expect(decRes.status).toBe("recorded");

      // Editor no puede revocar; otro tenant ve null.
      await expect(teamRepo(U_EDITOR).revokeLink({ workspaceId: agencyA, linkId: link.id, revokedAt: iso() })).rejects.toThrow(TenantAccessError);
      expect(await teamRepo(U_OUTSIDER).revokeLink({ workspaceId: agencyB, linkId: link.id, revokedAt: iso() })).toBeNull();

      // Owner revoca: pPending vuelve a revision con evento y state='retirada'; pDecided sigue aprobada.
      const revokedAt = iso(50);
      const revoked = await teamRepo(U_OWNER).revokeLink({ workspaceId: agencyA, linkId: link.id, revokedAt });
      expect(revoked?.revokedAt).toBe(revokedAt);
      expect(revoked?.revokedBy).toBe(U_OWNER);
      expect(revoked?.pieces.find((p) => p.pieceId === pPending)?.state).toBe("retirada");
      expect(revoked?.pieces.find((p) => p.pieceId === pDecided)?.state).toBe("aprobada");

      expect((await contentRepo(U_OWNER).findPieceById(agencyA, pPending))?.status).toBe("revision");
      expect((await contentRepo(U_OWNER).findPieceById(agencyA, pDecided))?.status).toBe("aprobada");
      const pendingEvents = await contentRepo(U_OWNER).listPieceEvents(agencyA, pPending);
      expect(pendingEvents.filter((e) => e.from === "aprobacion_cliente" && e.to === "revision" && e.actorId === U_OWNER)).toHaveLength(1);

      // Idempotente: revocar por segunda vez no duplica eventos ni falla.
      const again = await teamRepo(U_ADMIN).revokeLink({ workspaceId: agencyA, linkId: link.id, revokedAt: iso(100) });
      expect(again?.revokedAt).toBe(revokedAt);
      const pendingEventsAfter = await contentRepo(U_OWNER).listPieceEvents(agencyA, pPending);
      expect(pendingEventsAfter.filter((e) => e.from === "aprobacion_cliente" && e.to === "revision")).toHaveLength(1);
    });

    it("withdrawPiece solo permite owner/admin, marca retirada, escribe evento y devuelve CONFLICT si ya no está pendiente", async () => {
      const piece = await newPiece(agencyA, { brandId: brandA1 });
      const tokenHash = hashHex();
      const link = await teamRepo(U_OWNER).issueLink({
        workspaceId: agencyA,
        linkId: uuid(),
        tokenHash,
        label: null,
        createdAt: iso(),
        expiresAt: iso(7 * DAY_MS),
        pieceIds: [piece],
      });

      await expect(teamRepo(U_EDITOR).withdrawPiece({ workspaceId: agencyA, pieceId: piece, withdrawnAt: iso() })).rejects.toThrow(TenantAccessError);
      await expect(teamRepo(U_VIEWER).withdrawPiece({ workspaceId: agencyA, pieceId: piece, withdrawnAt: iso() })).rejects.toThrow(TenantAccessError);
      expect(await teamRepo(U_OUTSIDER).withdrawPiece({ workspaceId: agencyB, pieceId: piece, withdrawnAt: iso() })).toBeNull();

      const withdrawn = await teamRepo(U_ADMIN).withdrawPiece({ workspaceId: agencyA, pieceId: piece, withdrawnAt: iso() });
      expect(withdrawn?.status).toBe("revision");
      expect(withdrawn?.clientApproved).toBe(false);

      const events = await contentRepo(U_ADMIN).listPieceEvents(agencyA, piece);
      expect(events.some((e) => e.kind === "status" && e.from === "aprobacion_cliente" && e.to === "revision" && e.actorId === U_ADMIN)).toBe(true);

      // Una segunda retirada devuelve CONFLICT.
      await expect(teamRepo(U_ADMIN).withdrawPiece({ workspaceId: agencyA, pieceId: piece, withdrawnAt: iso() })).rejects.toThrow(ApprovalRequestError);
      // Y la pieza retirada ya no se expone en el portal público.
      const view = await publicRepo().findLiveLinkByTokenHash(tokenHash);
      expect(view?.linkId).toBe(link.id);
      expect(view?.pieces).toEqual([]);
    });
  });

  describe("D1ApprovalPublicRepository (portal público sin sesión)", () => {
    it("expone únicamente datos mínimos de la marca/piezas/medios del enlace y oculta secretos internos, brief, campaña y rutas R2", async () => {
      const piece = await newPiece(agencyA, {
        brandId: brandA1,
        title: "Carrusel diciembre",
        brief: "BRIEF_INTERNO_NO_FILTRAR",
        body: "Copy público para aprobar",
        campaign: "CAMPANA_INTERNA_SECRETA",
      });
      const otherPieceInSameBrand = await newPiece(agencyA, { brandId: brandA1, title: "OTRA_PIEZA_NO_ENVIADA" });
      const asset2 = await attachMedia(agencyA, piece, { fileName: "slide-2.png", position: 1 });
      const asset1 = await attachMedia(agencyA, piece, { fileName: "slide-1.png", position: 0 });
      const unrelatedAsset = await attachMedia(agencyA, otherPieceInSameBrand, { fileName: "ajeno.png", position: 0 });
      await db
        .prepare("INSERT INTO content_piece_comments (id, workspace_id, piece_id, author_id, body) VALUES (?, ?, ?, ?, 'COMENTARIO_INTERNO_SECRETO')")
        .bind(uuid(), agencyA, piece, U_EDITOR)
        .run();

      const tokenHash = hashHex();
      const link = await teamRepo(U_OWNER).issueLink({
        workspaceId: agencyA,
        linkId: uuid(),
        tokenHash,
        label: "Lote 1",
        createdAt: iso(),
        expiresAt: iso(5 * DAY_MS),
        pieceIds: [piece],
      });

      const view = await publicRepo().findLiveLinkByTokenHash(tokenHash);
      expect(view).not.toBeNull();
      expect(view?.linkId).toBe(link.id);
      expect(view?.workspaceName).toBe("Agencia Norte");
      expect(view?.brand).toEqual({ name: "Café Aurora", color: "arena" });
      expect(view?.pieces).toHaveLength(1);
      expect(view?.pieces[0]?.media.map((m) => m.assetId)).toEqual([asset1, asset2]);

      const serialized = JSON.stringify(view);
      for (const forbidden of [
        tokenHash,
        agencyA,
        U_OWNER,
        U_EDITOR,
        "pr3b-0@hubly.mx",
        "BRIEF_INTERNO_NO_FILTRAR",
        "CAMPANA_INTERNA_SECRETA",
        "COMENTARIO_INTERNO_SECRETO",
        "OTRA_PIEZA_NO_ENVIADA",
        "interno-secreto",
        `media/${agencyA}/`,
      ]) {
        expect(serialized, `No debe filtrarse "${forbidden}" en la vista pública`).not.toContain(forbidden);
      }

      // resolveLiveMediaObject sirve los activos vinculados a piezas del enlace y rechaza el resto.
      const resolved = await publicRepo().resolveLiveMediaObject(link.id, asset1);
      expect(resolved?.objectPath).toBe(`media/${agencyA}/${asset1}`);
      expect(await publicRepo().resolveLiveMediaObject(link.id, unrelatedAsset)).toBeNull();
      expect(await publicRepo().resolveLiveMediaObject(uuid(), asset1)).toBeNull();
    });

    it("devuelve null uniforme para token inexistente, malformado, caducado o revocado (anti-oráculo)", async () => {
      const pRevoked = await newPiece(agencyA, { brandId: brandA1 });
      const asset = await attachMedia(agencyA, pRevoked);
      const revokedHash = hashHex();
      const revokedLink = await teamRepo(U_OWNER).issueLink({
        workspaceId: agencyA,
        linkId: uuid(),
        tokenHash: revokedHash,
        label: null,
        createdAt: iso(),
        expiresAt: iso(7 * DAY_MS),
        pieceIds: [pRevoked],
      });
      await teamRepo(U_OWNER).revokeLink({ workspaceId: agencyA, linkId: revokedLink.id, revokedAt: iso(20) });

      // Enlace caducado (insertado en SQL con fechas pasadas válidas para probar el filtro de reloj de D1).
      const expiredHash = hashHex();
      const expiredLinkId = uuid();
      await db
        .prepare("INSERT INTO approval_links (id, workspace_id, token_hash, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(expiredLinkId, agencyA, expiredHash, U_OWNER, iso(-5 * DAY_MS), iso(-1 * DAY_MS))
        .run();

      for (const badHash of [hashHex(), "no-es-hash", revokedHash, expiredHash]) {
        expect(await publicRepo().findLiveLinkByTokenHash(badHash)).toBeNull();
        expect(
          await publicRepo().recordDecision({
            tokenHash: badHash,
            pieceId: pRevoked,
            decisionId: uuid(),
            decision: "aprobada",
            reviewerName: "Ana",
            comment: null,
            decidedAt: iso(),
          }),
        ).toEqual({ status: "link_unavailable" });
      }
      expect(await publicRepo().resolveLiveMediaObject(revokedLink.id, asset)).toBeNull();
      expect(await publicRepo().resolveLiveMediaObject(expiredLinkId, asset)).toBeNull();
    });

    it("registra aprobada y cambios, resiste doble envío concurrente, aísla tenants y refleja ruptura en D1ContentRepository", async () => {
      const pApprove = await newPiece(agencyA, { brandId: brandA1 });
      const pChanges = await newPiece(agencyA, { brandId: brandA1 });
      const foreignPiece = await newPiece(agencyB, { brandId: brandB1, createdBy: U_OUTSIDER });
      const tokenHash = hashHex();
      const link = await teamRepo(U_OWNER).issueLink({
        workspaceId: agencyA,
        linkId: uuid(),
        tokenHash,
        label: "Revisión semanal",
        createdAt: iso(),
        expiresAt: iso(7 * DAY_MS),
        pieceIds: [pApprove, pChanges],
      });

      // Intentar decidir sobre una pieza de otro espacio devuelve piece_not_found.
      expect(
        await publicRepo().recordDecision({
          tokenHash,
          pieceId: foreignPiece,
          decisionId: uuid(),
          decision: "aprobada",
          reviewerName: "Atacante",
          comment: null,
          decidedAt: iso(),
        }),
      ).toEqual({ status: "piece_not_found" });

      // Doble envío concurrente sobre la misma pieza: exactamente 1 recorded y 1 already_decided.
      const [r1, r2] = await Promise.all([
        publicRepo().recordDecision({
          tokenHash,
          pieceId: pApprove,
          decisionId: uuid(),
          decision: "aprobada",
          reviewerName: "Sofía Cliente",
          comment: "Perfecto",
          decidedAt: iso(),
        }),
        publicRepo().recordDecision({
          tokenHash,
          pieceId: pApprove,
          decisionId: uuid(),
          decision: "cambios",
          reviewerName: "Sofía Cliente",
          comment: "Espera",
          decidedAt: iso(),
        }),
      ]);
      const statuses = [r1.status, r2.status].sort();
      expect(statuses).toEqual(["already_decided", "recorded"]);

      const decisionsApprove = await teamRepo(U_VIEWER).listPieceDecisions(agencyA, pApprove);
      expect(decisionsApprove).toHaveLength(1);
      // Confirmar que la decisión ganadora se refleja en la pieza y en listDecisionsForPieces.
      const afterApprove = await contentRepo(U_OWNER).findPieceById(agencyA, pApprove);
      if (decisionsApprove[0]!.decision === "aprobada") {
        expect(afterApprove?.status).toBe("aprobada");
        expect(afterApprove?.clientApproved).toBe(true);
        // Editar el copy rompe la aprobación y D1ContentRepository devuelve status='revision' y clientApproved=false.
        const broken = await contentRepo(U_OWNER).updatePiece({
          workspaceId: agencyA,
          pieceId: pApprove,
          body: "Copy cambiado tras aprobación",
        });
        expect(broken?.status).toBe("revision");
        expect(broken?.clientApproved).toBe(false);
      } else {
        expect(afterApprove?.status).toBe("borrador");
        expect(afterApprove?.clientApproved).toBe(false);
      }

      // Pedir cambios sin comentario falla VALIDATION; con comentario pasa a borrador y aparece en /hub.
      await expect(
        publicRepo().recordDecision({
          tokenHash,
          pieceId: pChanges,
          decisionId: uuid(),
          decision: "cambios",
          reviewerName: "Diego Cliente",
          comment: "   ",
          decidedAt: iso(),
        }),
      ).rejects.toThrow(ApprovalRequestError);

      const changesRes = await publicRepo().recordDecision({
        tokenHash,
        pieceId: pChanges,
        decisionId: uuid(),
        decision: "cambios",
        reviewerName: "Diego Cliente",
        comment: "Cambia el precio a $299",
        decidedAt: iso(),
      });
      expect(changesRes.status).toBe("recorded");
      expect((await contentRepo(U_OWNER).findPieceById(agencyA, pChanges))?.status).toBe("borrador");

      // Consulta agrupada para exportación y resumen de /hub (incluye cambios pedidos y excluye otro espacio).
      const batchDecisions = await teamRepo(U_VIEWER).listDecisionsForPieces(agencyA, [pApprove, pChanges, foreignPiece]);
      expect(batchDecisions[pApprove]).toHaveLength(1);
      expect(batchDecisions[pChanges]).toHaveLength(1);
      expect(batchDecisions[foreignPiece]).toBeUndefined();

      const hubA = await teamRepo(U_OWNER).listHubApprovalSummary(agencyA, iso());
      expect(hubA.recentChangesRequested.some((c) => c.pieceId === pChanges && c.comment === "Cambia el precio a $299" && c.linkId === link.id)).toBe(true);
      const hubB = await teamRepo(U_OUTSIDER).listHubApprovalSummary(agencyB, iso());
      expect(hubB.recentChangesRequested.some((c) => c.pieceId === pChanges)).toBe(false);

      // Si una pieza está en aprobacion_cliente cuyo enlace vence en el futuro indicado a listHubApprovalSummary, aparece como vencida.
      const pWillExpire = await newPiece(agencyA, { brandId: brandA1 });
      const expiringLink = await teamRepo(U_OWNER).issueLink({
        workspaceId: agencyA,
        linkId: uuid(),
        tokenHash: hashHex(),
        label: null,
        createdAt: iso(),
        expiresAt: iso(2 * DAY_MS),
        pieceIds: [pWillExpire],
      });
      const hubFuture = await teamRepo(U_OWNER).listHubApprovalSummary(agencyA, iso(3 * DAY_MS));
      expect(hubFuture.expiredPending.some((e) => e.pieceId === pWillExpire && e.linkId === expiringLink.id)).toBe(true);
    });
  });
});
