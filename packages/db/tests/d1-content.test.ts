import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { ContentAccessError, ContentRequestError, createContentService } from "@hubly/application";
import { D1ContentRepository, D1WorkspaceRepository, TenantAccessError, TenantDb } from "../src/index";

type TestEnv = { DB: D1Database; TEST_MIGRATIONS: D1Migration[] };
const testEnv = env as unknown as TestEnv;

const U_OWNER = "40000000-0000-4000-8000-000000000001";
const U_ADMIN = "40000000-0000-4000-8000-000000000002";
const U_EDITOR = "40000000-0000-4000-8000-000000000003";
const U_VIEWER = "40000000-0000-4000-8000-000000000004";
const U_OUTSIDER = "40000000-0000-4000-8000-000000000005";

const tenantOf = (userId: string) => new TenantDb(testEnv.DB, { userId, emailVerified: true });
const repoOf = (userId: string) => new D1ContentRepository(tenantOf(userId));
const svcOf = (userId: string, workspaceId: string, role: "owner" | "admin" | "editor" | "viewer", workspaceKind: "agency" | "personal" = "agency") =>
  createContentService({ userId, workspaceId, workspaceKind, role, enabled: true }, repoOf(userId));

async function createSeededAgency(name: string): Promise<string> {
  const wsId = await new D1WorkspaceRepository(tenantOf(U_OWNER)).createAgencyWorkspace(name);
  const ts = new Date().toISOString();
  await testEnv.DB.batch([
    testEnv.DB.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'admin', ?)").bind(wsId, U_ADMIN, ts),
    testEnv.DB.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'editor', ?)").bind(wsId, U_EDITOR, ts),
    testEnv.DB.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'viewer', ?)").bind(wsId, U_VIEWER, ts),
  ]);
  return wsId;
}

describe("Calendario editorial D1: aislamiento multi-tenant, roles, visibilidad e invariantes #228 (ADR 0011, ADR 0015)", () => {
  let agencyA: string;
  let agencyB: string;
  let personalOwner: string;

  beforeAll(async () => {
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
    const ts = new Date().toISOString();
    const users = [
      [U_OWNER, "owner@hubly.mx", "Owner"],
      [U_ADMIN, "admin@hubly.mx", "Admin"],
      [U_EDITOR, "editor@hubly.mx", "Editor"],
      [U_VIEWER, "viewer@hubly.mx", "Viewer"],
      [U_OUTSIDER, "outsider@hubly.mx", "Outsider"],
    ] as const;
    await testEnv.DB.batch(
      users.map(([id, email, name]) =>
        testEnv.DB
          .prepare("INSERT OR IGNORE INTO user (id, name, display_name, email, email_verified, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)")
          .bind(id, name, name, email, ts, ts),
      ),
    );
    agencyA = await createSeededAgency("Agencia Contenido A");
    agencyB = await new D1WorkspaceRepository(tenantOf(U_OUTSIDER)).createAgencyWorkspace("Agencia Contenido B");
    personalOwner = await new D1WorkspaceRepository(tenantOf(U_OWNER)).ensurePersonalWorkspace(U_OWNER);
  });

  it("aisla completamente marcas, piezas, eventos y conteos entre agencias y espacio personal", async () => {
    const brandA = await svcOf(U_OWNER, agencyA, "owner").createBrand({ name: "Café Aurora", color: "arena" });
    const pieceA = await svcOf(U_OWNER, agencyA, "owner").createPiece({
      brandId: brandA.id,
      title: "Reel de lanzamiento",
      plannedDate: "2026-12-10",
      visibility: "workspace",
    });

    const brandPersonal = await svcOf(U_OWNER, personalOwner, "owner", "personal").createBrand({ name: "Mi Marca" });
    const piecePersonal = await svcOf(U_OWNER, personalOwner, "owner", "personal").createPiece({
      brandId: brandPersonal.id,
      title: "Post personal",
      plannedDate: "2026-12-10",
    });
    expect(piecePersonal.visibility).toBe("private");

    // Outsider (owner de agencia B) no puede ver ni modificar nada de agencia A.
    await expect(repoOf(U_OUTSIDER).listBrands(agencyA)).rejects.toThrow(TenantAccessError);
    await expect(repoOf(U_OUTSIDER).findPieceById(agencyA, pieceA.id)).rejects.toThrow(TenantAccessError);
    await expect(repoOf(U_OUTSIDER).listPieceEvents(agencyA, pieceA.id)).rejects.toThrow(TenantAccessError);
    await expect(repoOf(U_OUTSIDER).deletePiece(agencyA, pieceA.id)).rejects.toThrow(TenantAccessError);

    // No se permite vincular una marca de agencia A dentro de una pieza de agencia B ni asignar un miembro ajeno.
    await expect(
      repoOf(U_OUTSIDER).createPiece({
        workspaceId: agencyB,
        brandId: brandA.id,
        createdBy: U_OUTSIDER,
        title: "Cross-tenant brand",
        brief: "",
        campaign: "",
        channel: "instagram",
        plannedDate: "2026-12-10",
        plannedTime: null,
        assigneeId: null,
        status: "idea",
        visibility: "workspace",
      }),
    ).rejects.toThrow();

    await expect(
      svcOf(U_OWNER, agencyA, "owner").createPiece({
        title: "Asignado ajeno",
        plannedDate: "2026-12-10",
        assigneeId: U_OUTSIDER,
      }),
    ).rejects.toBeInstanceOf(ContentRequestError);
  });

  it("aplica visibilidad privada por defecto e impide a otros miembros (incluido owner) ver o tocar piezas privadas ajenas", async () => {
    const draft = await svcOf(U_EDITOR, agencyA, "editor").createPiece({
      title: "Borrador privado de editor",
      plannedDate: "2026-12-12",
    });
    expect(draft.visibility).toBe("private");

    // Ni el owner puede ver la pieza privada del editor, ni sus eventos, ni mutarla o borrarla.
    expect(await repoOf(U_OWNER).findPieceById(agencyA, draft.id)).toBeNull();
    expect(await repoOf(U_OWNER).listPieceEvents(agencyA, draft.id)).toEqual([]);
    await expect(svcOf(U_OWNER, agencyA, "owner").getPieceDetail(draft.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await repoOf(U_OWNER).reschedulePiece({ workspaceId: agencyA, pieceId: draft.id, plannedDate: "2026-12-20" })).toBeNull();
    expect(await repoOf(U_OWNER).deletePiece(agencyA, draft.id)).toBe(false);

    // El propio editor sí puede ver su detalle y compartirla explícitamente.
    const detail = await svcOf(U_EDITOR, agencyA, "editor").getPieceDetail(draft.id);
    expect(detail.piece.id).toBe(draft.id);
    expect(detail.events.map((e) => e.kind)).toEqual(["created"]);

    const shared = await svcOf(U_EDITOR, agencyA, "editor").updatePiece({ pieceId: draft.id, visibility: "workspace" });
    expect(shared.visibility).toBe("workspace");
    expect((await repoOf(U_VIEWER).findPieceById(agencyA, draft.id))?.id).toBe(draft.id);
  });

  it("refuerza invariantes #228: pieza workspace rechaza marca private y privatizar o borrar marca desvincula piezas atómicamente", async () => {
    const privateBrand = await svcOf(U_OWNER, agencyA, "owner").createBrand({
      name: "Marca Privada 228",
      color: "lila",
      visibility: "private",
    });
    await expect(
      svcOf(U_OWNER, agencyA, "owner").createPiece({
        brandId: privateBrand.id,
        title: "Pieza compartida con marca privada",
        plannedDate: "2026-12-15",
        visibility: "workspace",
      }),
    ).rejects.toBeInstanceOf(ContentRequestError);

    // También bloqueado a nivel de trigger SQL si alguien salta el servicio (pieza workspace y pieza private de otro autor).
    await expect(
      testEnv.DB
        .prepare("INSERT INTO content_pieces (id, workspace_id, brand_id, created_by, visibility, title, planned_date) VALUES (?, ?, ?, ?, 'workspace', 'Bypass', '2026-12-15')")
        .bind(crypto.randomUUID(), agencyA, privateBrand.id, U_OWNER)
        .run(),
    ).rejects.toThrow(/workspace_piece_requires_workspace_brand/);

    await expect(
      testEnv.DB
        .prepare("INSERT INTO content_pieces (id, workspace_id, brand_id, created_by, visibility, title, planned_date) VALUES (?, ?, ?, ?, 'private', 'Bypass ajeno', '2026-12-15')")
        .bind(crypto.randomUUID(), agencyA, privateBrand.id, U_EDITOR)
        .run(),
    ).rejects.toThrow(/workspace_piece_requires_workspace_brand/);

    // CHECK estricto de hora 00:00..23:59 rechaza valores fuera de rango como '25:00'.
    await expect(
      testEnv.DB
        .prepare("INSERT INTO content_pieces (id, workspace_id, created_by, visibility, title, planned_date, planned_time) VALUES (?, ?, ?, 'private', 'Hora inválida', '2026-12-15', '25:00')")
        .bind(crypto.randomUUID(), agencyA, U_OWNER)
        .run(),
    ).rejects.toThrow(/CHECK constraint failed/);

    // Marca compartida ligada a: (a) pieza workspace del owner, (b) pieza privada del owner, (c) pieza privada del editor.
    const sharedBrand = await svcOf(U_OWNER, agencyA, "owner").createBrand({
      name: "Marca Compartida 228",
      color: "verde",
      visibility: "workspace",
    });
    const wsPiece = await svcOf(U_OWNER, agencyA, "owner").createPiece({
      brandId: sharedBrand.id,
      title: "Pieza agencia",
      plannedDate: "2026-12-16",
      visibility: "workspace",
    });
    const ownerPrivatePiece = await svcOf(U_OWNER, agencyA, "owner").createPiece({
      brandId: sharedBrand.id,
      title: "Privada del dueño",
      plannedDate: "2026-12-16",
      visibility: "private",
    });
    const editorPrivatePiece = await svcOf(U_EDITOR, agencyA, "editor").createPiece({
      brandId: sharedBrand.id,
      title: "Privada del editor",
      plannedDate: "2026-12-16",
      visibility: "private",
    });

    // Al privatizar la marca, las piezas workspace y las privadas ajenas se desvinculan (brandId = null); la privada del dueño conserva su vínculo.
    await svcOf(U_OWNER, agencyA, "owner").updateBrand({ brandId: sharedBrand.id, visibility: "private" });
    expect((await repoOf(U_OWNER).findPieceById(agencyA, wsPiece.id))?.brandId).toBeNull();
    expect((await repoOf(U_EDITOR).findPieceById(agencyA, editorPrivatePiece.id))?.brandId).toBeNull();
    expect((await repoOf(U_OWNER).findPieceById(agencyA, ownerPrivatePiece.id))?.brandId).toBe(sharedBrand.id);

    // Al borrar la marca en SQL, las piezas sobrevivientes quedan con brand_id = NULL.
    await testEnv.DB.prepare("DELETE FROM brands WHERE id = ?").bind(sharedBrand.id).run();
    expect((await repoOf(U_OWNER).findPieceById(agencyA, ownerPrivatePiece.id))?.brandId).toBeNull();

    // Ediciones parciales concurrentes (renombrar/editar título en paralelo con privatizar) nunca restauran visibilidad previa.
    const raceBrand = await svcOf(U_OWNER, agencyA, "owner").createBrand({
      name: "Marca Concurrente",
      color: "azul",
      visibility: "workspace",
    });
    const racePiece = await svcOf(U_OWNER, agencyA, "owner").createPiece({
      title: "Pieza Concurrente",
      plannedDate: "2026-12-17",
      visibility: "workspace",
    });
    await Promise.all([
      repoOf(U_OWNER).updateBrand({ workspaceId: agencyA, brandId: raceBrand.id, visibility: "private" }),
      repoOf(U_OWNER).updateBrand({ workspaceId: agencyA, brandId: raceBrand.id, name: "Marca Renombrada" }),
    ]);
    expect(await repoOf(U_OWNER).findBrandById(agencyA, raceBrand.id)).toMatchObject({
      name: "Marca Renombrada",
      visibility: "private",
    });
    expect(await repoOf(U_ADMIN).findBrandById(agencyA, raceBrand.id)).toBeNull();

    await Promise.all([
      repoOf(U_OWNER).updatePiece({ workspaceId: agencyA, pieceId: racePiece.id, visibility: "private" }),
      repoOf(U_OWNER).updatePiece({ workspaceId: agencyA, pieceId: racePiece.id, title: "Pieza Renombrada" }),
    ]);
    expect(await repoOf(U_OWNER).findPieceById(agencyA, racePiece.id)).toMatchObject({
      title: "Pieza Renombrada",
      visibility: "private",
    });
    expect(await repoOf(U_ADMIN).findPieceById(agencyA, racePiece.id)).toBeNull();
  });

  it("audita ciclo de vida completo v1 en historial inmutable, respeta roles y pagina resultados", async () => {
    const piece = await svcOf(U_ADMIN, agencyA, "admin").createPiece({
      title: "Campaña de fin de año",
      body: "Copy definitivo para la campaña de fin de año.",
      campaign: "Cierre 2026",
      channel: "linkedin",
      plannedDate: "2026-12-18",
      plannedTime: "10:00",
      visibility: "workspace",
    });

    // Viewer no puede mutar ni crear marcas.
    await expect(svcOf(U_VIEWER, agencyA, "viewer").createBrand({ name: "No" })).rejects.toBeInstanceOf(ContentAccessError);
    await expect(svcOf(U_VIEWER, agencyA, "viewer").reschedulePiece({ pieceId: piece.id, plannedDate: "2026-12-19" })).rejects.toBeInstanceOf(ContentAccessError);
    // Editor no puede borrar una pieza workspace de otro autor, pero sí editar/reprogramar.
    await expect(svcOf(U_EDITOR, agencyA, "editor").deletePiece({ pieceId: piece.id })).rejects.toMatchObject({ code: "FORBIDDEN" });

    // Asignación + reprogramación + flujo completo idea -> borrador -> revision -> aprobada -> publicada.
    await svcOf(U_ADMIN, agencyA, "admin").updatePiece({ pieceId: piece.id, assigneeId: U_EDITOR });
    await svcOf(U_EDITOR, agencyA, "editor").reschedulePiece({ pieceId: piece.id, plannedDate: "2026-12-19", plannedTime: "11:30" });
    await svcOf(U_EDITOR, agencyA, "editor").transitionPieceStatus({ pieceId: piece.id, status: "borrador" });
    await svcOf(U_EDITOR, agencyA, "editor").transitionPieceStatus({ pieceId: piece.id, status: "revision" });
    await svcOf(U_ADMIN, agencyA, "admin").transitionPieceStatus({ pieceId: piece.id, status: "aprobada" });
    await svcOf(U_ADMIN, agencyA, "admin").transitionPieceStatus({ pieceId: piece.id, status: "publicada", publishedDate: "2026-12-19" });

    // Regresión tras publicar rechazada.
    await expect(
      svcOf(U_OWNER, agencyA, "owner").transitionPieceStatus({ pieceId: piece.id, status: "borrador" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    const { events } = await svcOf(U_VIEWER, agencyA, "viewer").getPieceDetail(piece.id);
    expect(events.map((e) => e.kind)).toEqual(["created", "assigned", "rescheduled", "status", "status", "status", "status"]);
    expect(events[1]).toMatchObject({ from: null, to: U_EDITOR, actorId: U_ADMIN });
    expect(events[2]).toMatchObject({ from: "2026-12-18 10:00", to: "2026-12-19 11:30", actorId: U_EDITOR });
    expect(events.at(-1)).toMatchObject({ from: "aprobada", to: "publicada", actorId: U_ADMIN });

    // Historial inmutable: UPDATE en content_piece_events falla por trigger SQL.
    await expect(
      testEnv.DB.prepare("UPDATE content_piece_events SET to_value = 'hacked' WHERE id = ?").bind(events[0]!.id).run(),
    ).rejects.toThrow(/content_piece_events_immutable/);

    // Paginación y conteo en rango.
    const page1 = await repoOf(U_OWNER).listPieces(agencyA, { from: "2026-12-01", to: "2026-12-31", limit: 2, offset: 0 });
    const page2 = await repoOf(U_OWNER).listPieces(agencyA, { from: "2026-12-01", to: "2026-12-31", limit: 2, offset: 2 });
    expect(page1).toHaveLength(2);
    expect(page2.length).toBeGreaterThanOrEqual(1);
    expect(page1.map((p) => p.id)).not.toContain(page2[0]!.id);
    expect(await svcOf(U_OWNER, agencyA, "owner").countPiecesForWeek("2026-12-18", "2026-12-20")).toBeGreaterThanOrEqual(1);

    // Owner sí puede borrar y los eventos caen en cascada.
    await expect(svcOf(U_OWNER, agencyA, "owner").deletePiece({ pieceId: piece.id })).resolves.toBeUndefined();
    const leftover = await testEnv.DB.prepare("SELECT count(*) AS n FROM content_piece_events WHERE piece_id = ?").bind(piece.id).first<{ n: number }>();
    expect(leftover?.n).toBe(0);
  });

  it("cierra los hallazgos adversarios: sin eventos fantasma, inmutabilidad de eventos/autor, fechas/longitudes SQL, oráculos, acentos ES y reubicación NV-1 al expulsar", async () => {
    // 1. Concurrencia sin eventos fantasma en transitionPieceStatus y updatePiece (hallazgo #1).
    const concurrentPiece = await svcOf(U_OWNER, agencyA, "owner").createPiece({
      title: "Pieza concurrencia eventos",
      plannedDate: "2026-12-20",
      visibility: "workspace",
    });
    const transitions = await Promise.allSettled([
      svcOf(U_ADMIN, agencyA, "admin").transitionPieceStatus({ pieceId: concurrentPiece.id, status: "borrador" }),
      svcOf(U_EDITOR, agencyA, "editor").transitionPieceStatus({ pieceId: concurrentPiece.id, status: "borrador" }),
    ]);
    expect(transitions.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(transitions.filter((r) => r.status === "rejected")).toHaveLength(1);
    const statusEvents = (await repoOf(U_OWNER).listPieceEvents(agencyA, concurrentPiece.id)).filter((e) => e.kind === "status");
    expect(statusEvents).toHaveLength(1);

    const ownerPrivateBrand = await svcOf(U_OWNER, agencyA, "owner").createBrand({
      name: "Marca Privada Oráculo",
      visibility: "private",
    });
    const assignRace = await Promise.allSettled([
      repoOf(U_OWNER).updatePiece({ workspaceId: agencyA, pieceId: concurrentPiece.id, assigneeId: U_EDITOR }),
      repoOf(U_ADMIN).updatePiece({ workspaceId: agencyA, pieceId: concurrentPiece.id, assigneeId: U_EDITOR, brandId: ownerPrivateBrand.id }),
    ]);
    expect(assignRace[0].status).toBe("fulfilled");
    expect(assignRace[1].status).toBe("rejected");
    const assignedEvents = (await repoOf(U_OWNER).listPieceEvents(agencyA, concurrentPiece.id)).filter((e) => e.kind === "assigned");
    expect(assignedEvents).toHaveLength(1);
    expect(assignedEvents[0]?.actorId).toBe(U_OWNER);

    // 2. Oráculo de existencia cerrado: marca privada ajena produce exactamente el mismo error que UUID inexistente (hallazgo #6).
    const errPrivate = await repoOf(U_ADMIN)
      .createPiece({
        workspaceId: agencyA,
        brandId: ownerPrivateBrand.id,
        createdBy: U_ADMIN,
        title: "Probe privada",
        brief: "",
        campaign: "",
        channel: "instagram",
        plannedDate: "2026-12-20",
        plannedTime: null,
        assigneeId: null,
        status: "idea",
        visibility: "private",
      })
      .catch((e: Error) => e.message);
    const errMissing = await repoOf(U_ADMIN)
      .createPiece({
        workspaceId: agencyA,
        brandId: crypto.randomUUID(),
        createdBy: U_ADMIN,
        title: "Probe inexistente",
        brief: "",
        campaign: "",
        channel: "instagram",
        plannedDate: "2026-12-20",
        plannedTime: null,
        assigneeId: null,
        status: "idea",
        visibility: "private",
      })
      .catch((e: Error) => e.message);
    expect(errPrivate).toBe("FOREIGN KEY constraint failed");
    expect(errMissing).toBe(errPrivate);

    // 3. Inmutabilidad de `created_by`, bloqueo de DELETE directo en `content_piece_events` y CHECKs estrictos (hallazgos #2 y #7).
    await expect(
      testEnv.DB.prepare("UPDATE brands SET created_by = ? WHERE id = ?").bind(U_ADMIN, ownerPrivateBrand.id).run(),
    ).rejects.toThrow(/brand_author_immutable/);
    await expect(
      testEnv.DB.prepare("UPDATE content_pieces SET created_by = ? WHERE id = ?").bind(U_EDITOR, concurrentPiece.id).run(),
    ).rejects.toThrow(/content_piece_author_immutable/);
    await expect(
      testEnv.DB.prepare("DELETE FROM content_piece_events WHERE piece_id = ?").bind(concurrentPiece.id).run(),
    ).rejects.toThrow(/content_piece_events_immutable/);
    await expect(
      testEnv.DB
        .prepare("INSERT INTO content_pieces (id, workspace_id, created_by, visibility, title, planned_date) VALUES (?, ?, ?, 'private', 'Fecha imposible', '2026-02-30')")
        .bind(crypto.randomUUID(), agencyA, U_OWNER)
        .run(),
    ).rejects.toThrow(/CHECK constraint failed/);
    await expect(
      testEnv.DB
        .prepare("INSERT INTO content_pieces (id, workspace_id, created_by, visibility, title, planned_date) VALUES (?, ?, ?, 'private', ?, '2026-12-20')")
        .bind(crypto.randomUUID(), agencyA, U_OWNER, `${" ".repeat(200)}a${" ".repeat(200)}`)
        .run(),
    ).rejects.toThrow(/CHECK constraint failed/);

    // 4. Filtro por campaña en español con acentos y Ñ insensible a mayúsculas (hallazgo #4).
    const esPiece = await svcOf(U_OWNER, agencyA, "owner").createPiece({
      title: "Campaña con acentos",
      campaign: "Éxito Año Nuevo",
      plannedDate: "2026-12-21",
      visibility: "workspace",
    });
    expect((await repoOf(U_OWNER).listPieces(agencyA, { campaign: "Éxito Año Nuevo" })).map((p) => p.id)).toContain(esPiece.id);
    expect((await repoOf(U_OWNER).listPieces(agencyA, { campaign: "éxito año nuevo" })).map((p) => p.id)).toContain(esPiece.id);
    expect((await repoOf(U_OWNER).listPieces(agencyA, { campaign: "ÉXITO AÑO NUEVO" })).map((p) => p.id)).toContain(esPiece.id);

    // 5. Reubicación NV-1 de marcas/piezas privadas y limpieza de `assignee_id` al remover miembro (hallazgo #3).
    const tempAgency = await createSeededAgency("Agencia Salida NV-1");
    const wsBrand = await svcOf(U_OWNER, tempAgency, "owner").createBrand({ name: "Marca Agencia", visibility: "workspace" });
    const adminPrivateBrand = await svcOf(U_ADMIN, tempAgency, "admin").createBrand({ name: "Marca Privada Admin", visibility: "private" });
    const adminPrivateWithOwnBrand = await svcOf(U_ADMIN, tempAgency, "admin").createPiece({
      brandId: adminPrivateBrand.id,
      title: "Privada con marca privada",
      plannedDate: "2026-12-22",
      visibility: "private",
    });
    const adminPrivateWithWsBrand = await svcOf(U_ADMIN, tempAgency, "admin").createPiece({
      brandId: wsBrand.id,
      title: "Privada con marca agencia",
      plannedDate: "2026-12-22",
      visibility: "private",
    });
    const agencyAssignedToAdmin = await svcOf(U_OWNER, tempAgency, "owner").createPiece({
      brandId: wsBrand.id,
      title: "Compartida asignada al admin saliente",
      plannedDate: "2026-12-22",
      assigneeId: U_ADMIN,
      visibility: "workspace",
    });

    await new D1WorkspaceRepository(tenantOf(U_OWNER)).removeMember(tempAgency, U_ADMIN);

    // La pieza compartida de la agencia limpia su `assignee_id` automáticamente.
    expect((await repoOf(U_OWNER).findPieceById(tempAgency, agencyAssignedToAdmin.id))?.assigneeId).toBeNull();
    // El admin saliente conserva su marca privada, ambas piezas privadas y sus eventos en su espacio personal (NV-1).
    const adminWorkspaces = await new D1WorkspaceRepository(tenantOf(U_ADMIN)).listUserWorkspaces();
    const adminPersonal = adminWorkspaces.find((w) => w.kind === "personal");
    expect(adminPersonal).toBeDefined();
    expect((await repoOf(U_ADMIN).findBrandById(adminPersonal!.id, adminPrivateBrand.id))?.name).toBe("Marca Privada Admin");
    expect((await repoOf(U_ADMIN).findPieceById(adminPersonal!.id, adminPrivateWithOwnBrand.id))?.brandId).toBe(adminPrivateBrand.id);
    expect((await repoOf(U_ADMIN).findPieceById(adminPersonal!.id, adminPrivateWithWsBrand.id))?.brandId).toBeNull();
    expect((await repoOf(U_ADMIN).listPieceEvents(adminPersonal!.id, adminPrivateWithOwnBrand.id)).map((e) => e.kind)).toEqual(["created"]);

    // Al borrar el espacio completo, las tablas y eventos caen en cascada sin que el trigger lo impida.
    await testEnv.DB.prepare("DELETE FROM workspaces WHERE id = ?").bind(tempAgency).run();
    const remaining = await testEnv.DB.prepare("SELECT count(*) AS n FROM content_piece_events WHERE workspace_id = ?").bind(tempAgency).first<{ n: number }>();
    expect(remaining?.n).toBe(0);
  });
  it("mantiene la coherencia de #354: responsable de piezas privadas, marcas archivadas y evento de desasignación (migración 0005)", async () => {
    const ws = await createSeededAgency("Agencia Coherencia 354");
    const owner = svcOf(U_OWNER, ws, "owner");
    const editor = svcOf(U_EDITOR, ws, "editor");

    // 1. Una pieza privada no puede tener como responsable a otra persona (crear, reasignar ni privatizar).
    await expect(
      editor.createPiece({ title: "Privada asignada al owner", plannedDate: "2026-12-23", visibility: "private", assigneeId: U_OWNER }),
    ).rejects.toMatchObject({ code: "VALIDATION", message: expect.stringContaining("solo puede tener como responsable a su autor") });
    // El propio autor sí puede ser responsable de su pieza privada.
    const ownPrivate = await editor.createPiece({ title: "Privada propia", plannedDate: "2026-12-23", visibility: "private", assigneeId: U_EDITOR });
    expect(ownPrivate.assigneeId).toBe(U_EDITOR);
    await expect(editor.updatePiece({ pieceId: ownPrivate.id, assigneeId: U_OWNER })).rejects.toMatchObject({ code: "VALIDATION" });
    expect((await repoOf(U_EDITOR).findPieceById(ws, ownPrivate.id))?.assigneeId).toBe(U_EDITOR);

    const shared = await editor.createPiece({ title: "Compartida asignada", plannedDate: "2026-12-23", visibility: "workspace", assigneeId: U_OWNER });
    await expect(editor.updatePiece({ pieceId: shared.id, visibility: "private" })).rejects.toMatchObject({ code: "VALIDATION" });
    const stillShared = await repoOf(U_EDITOR).findPieceById(ws, shared.id);
    expect(stillShared?.visibility).toBe("workspace");
    expect(stillShared?.assigneeId).toBe(U_OWNER);
    // Quitando primero el responsable, sí se puede privatizar.
    await editor.updatePiece({ pieceId: shared.id, assigneeId: null });
    expect((await editor.updatePiece({ pieceId: shared.id, visibility: "private" })).visibility).toBe("private");
    // La base lo impide aunque se salte el repositorio (carreras o SQL directo).
    await expect(
      testEnv.DB.prepare("UPDATE content_pieces SET assignee_id = ? WHERE workspace_id = ? AND id = ?").bind(U_OWNER, ws, shared.id).run(),
    ).rejects.toThrow(/private_piece_assignee_must_be_author/);

    // 2. Una marca archivada no recibe piezas nuevas ni piezas que cambian de marca; los vínculos previos se conservan.
    const brand = await owner.createBrand({ name: "Marca que se archiva", visibility: "workspace" });
    const linkedBefore = await owner.createPiece({ brandId: brand.id, title: "Vinculada antes", plannedDate: "2026-12-24", visibility: "workspace" });
    const unlinked = await owner.createPiece({ title: "Sin marca", plannedDate: "2026-12-24", visibility: "workspace" });
    await owner.updateBrand({ brandId: brand.id, archived: true });

    await expect(
      owner.createPiece({ brandId: brand.id, title: "Nueva en archivada", plannedDate: "2026-12-24", visibility: "workspace" }),
    ).rejects.toMatchObject({ code: "VALIDATION", message: expect.stringContaining("archivada") });
    await expect(owner.updatePiece({ pieceId: unlinked.id, brandId: brand.id })).rejects.toMatchObject({ code: "VALIDATION" });
    expect((await repoOf(U_OWNER).findPieceById(ws, unlinked.id))?.brandId).toBeNull();
    // Editar una pieza que ya estaba vinculada sigue funcionando y conserva su marca.
    const edited = await owner.updatePiece({ pieceId: linkedBefore.id, title: "Vinculada antes (editada)" });
    expect(edited.brandId).toBe(brand.id);
    // Al restaurar la marca vuelve a aceptar piezas.
    await owner.updateBrand({ brandId: brand.id, archived: false });
    expect((await owner.updatePiece({ pieceId: unlinked.id, brandId: brand.id })).brandId).toBe(brand.id);

    // 3. Al expulsar a un miembro, la desasignación automática queda en el historial.
    const assignedToEditor = await owner.createPiece({ title: "Asignada al editor", plannedDate: "2026-12-25", visibility: "workspace", assigneeId: U_EDITOR });
    await new D1WorkspaceRepository(tenantOf(U_OWNER)).removeMember(ws, U_EDITOR);
    expect((await repoOf(U_OWNER).findPieceById(ws, assignedToEditor.id))?.assigneeId).toBeNull();
    const assignedEvents = (await repoOf(U_OWNER).listPieceEvents(ws, assignedToEditor.id)).filter((e) => e.kind === "assigned");
    // Expulsado por el owner: el evento se atribuye a quien expulsa (Codex P2 en #360), y no se duplica con el trigger.
    expect(assignedEvents.at(-1)).toMatchObject({ from: U_EDITOR, to: null, actorId: U_OWNER });
    expect(assignedEvents.filter((e) => e.to === null)).toHaveLength(1);
    expect(assignedEvents.at(-1)?.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

    // Una baja fuera del repositorio (p. ej. cuenta borrada) la registra el trigger a nombre del miembro saliente.
    const assignedToViewer = await owner.createPiece({ title: "Asignada al viewer", plannedDate: "2026-12-26", visibility: "workspace", assigneeId: U_VIEWER });
    await testEnv.DB.prepare("DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?").bind(ws, U_VIEWER).run();
    const viewerEvents = (await repoOf(U_OWNER).listPieceEvents(ws, assignedToViewer.id)).filter((e) => e.kind === "assigned");
    expect(viewerEvents.at(-1)).toMatchObject({ from: U_VIEWER, to: null, actorId: U_VIEWER });

    // Borrar el espacio completo sigue cayendo en cascada sin que el nuevo trigger lo impida.
    await testEnv.DB.prepare("DELETE FROM workspaces WHERE id = ?").bind(ws).run();
    const left = await testEnv.DB.prepare("SELECT count(*) AS n FROM content_pieces WHERE workspace_id = ?").bind(ws).first<{ n: number }>();
    expect(left?.n).toBe(0);
  });
});
