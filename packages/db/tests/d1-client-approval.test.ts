// ADR 0018 (migración 0009): invariantes SQL del portal de aprobación del cliente, probados en D1 real (Miniflare).
// Los fixtures usan SQL directo a propósito: estas garantías deben sostenerse sea cual sea el camino de escritura.
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { D1ContentRepository, D1WorkspaceRepository, TenantDb } from "../src/index";

type TestEnv = { DB: D1Database; TEST_MIGRATIONS: D1Migration[] };
const db = (env as unknown as TestEnv).DB;

const U_OWNER = "18000000-0000-4000-8000-000000000001";
const U_ADMIN = "18000000-0000-4000-8000-000000000002";
const U_EDITOR = "18000000-0000-4000-8000-000000000003";
const U_SOLO = "18000000-0000-4000-8000-000000000004";

const DAY_MS = 24 * 60 * 60 * 1000;
const iso = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString();
const hash = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");
const uuid = () => crypto.randomUUID();

async function newWorkspace(kind: "agency" | "personal", members: Array<[string, string]>): Promise<string> {
  const id = uuid();
  await db.batch([
    db.prepare("INSERT INTO workspaces (id, name, slug, kind) VALUES (?, ?, ?, ?)").bind(id, `Espacio ${id.slice(0, 6)}`, `adr18-${id}`, kind),
    ...members.map(([userId, role]) =>
      db.prepare("INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, ?)").bind(id, userId, role),
    ),
  ]);
  return id;
}

async function newBrand(ws: string, createdBy = U_OWNER, visibility: "workspace" | "private" = "workspace"): Promise<string> {
  const id = uuid();
  await db.prepare("INSERT INTO brands (id, workspace_id, created_by, visibility, name) VALUES (?, ?, ?, ?, 'Café Aurora')")
    .bind(id, ws, createdBy, visibility).run();
  return id;
}

interface PieceOpts { brandId?: string | null; createdBy?: string; visibility?: "workspace" | "private"; status?: string; body?: string; archived?: boolean }
async function newPiece(ws: string, opts: PieceOpts = {}): Promise<string> {
  const id = uuid();
  await db.prepare(
    `INSERT INTO content_pieces (id, workspace_id, brand_id, created_by, visibility, title, body, planned_date, status, archived_at)
     VALUES (?, ?, ?, ?, ?, 'Pieza', ?, '2026-12-20', ?, ?)`,
  ).bind(
    id, ws, opts.brandId ?? null, opts.createdBy ?? U_OWNER, opts.visibility ?? "workspace",
    opts.body ?? "Copy listo", opts.status ?? "revision", opts.archived ? iso() : null,
  ).run();
  return id;
}

const insertLink = (ws: string, linkId: string, opts: { brandId?: string | null; issuer?: string; ttlMs?: number; tokenHash?: string; revoked?: boolean; createdOffsetMs?: number } = {}) => {
  const createdAt = iso(opts.createdOffsetMs ?? 0);
  return db.prepare(
    "INSERT INTO approval_links (id, workspace_id, brand_id, token_hash, created_by, created_at, expires_at, revoked_at, revoked_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).bind(
    linkId, ws, opts.brandId ?? null, opts.tokenHash ?? hash(), opts.issuer ?? U_OWNER, createdAt,
    new Date(Date.parse(createdAt) + (opts.ttlMs ?? 7 * DAY_MS)).toISOString(),
    opts.revoked ? createdAt : null, opts.revoked ? (opts.issuer ?? U_OWNER) : null,
  );
};

const statusEvent = (ws: string, pieceId: string, from: string, to: string, actor: string) =>
  db.prepare("INSERT INTO content_piece_events (id, workspace_id, piece_id, kind, from_value, to_value, actor_id) VALUES (?, ?, ?, 'status', ?, ?, ?)")
    .bind(uuid(), ws, pieceId, from, to, actor);

/** Batch de emisión del ADR §3.5: enlace → filas → piezas a `aprobacion_cliente` → eventos. */
async function issue(ws: string, pieceIds: string[], opts: { brandId?: string | null; issuer?: string } = {}): Promise<string> {
  const linkId = uuid();
  const issuer = opts.issuer ?? U_OWNER;
  await db.batch([
    insertLink(ws, linkId, { brandId: opts.brandId ?? null, issuer }),
    ...pieceIds.map((p) => db.prepare("INSERT INTO approval_link_pieces (workspace_id, link_id, piece_id) VALUES (?, ?, ?)").bind(ws, linkId, p)),
    ...pieceIds.map((p) =>
      db.prepare("UPDATE content_pieces SET status = 'aprobacion_cliente', version = version + 1 WHERE workspace_id = ? AND id = ? AND status = 'revision'").bind(ws, p),
    ),
    ...pieceIds.map((p) => statusEvent(ws, p, "revision", "aprobacion_cliente", issuer)),
  ]);
  return linkId;
}

/**
 * Batch de decisión del cliente: primero la decisión (sobre la fila pendiente de un enlace vivo) y luego la fila
 * decidida. El trigger `trg_approval_link_pieces_apply_decision` mueve la pieza y deja el evento `cliente:<id>`.
 */
async function decide(ws: string, linkId: string, pieceId: string, decision: "aprobada" | "cambios", comment: string | null = null, reviewer = "Ana Cliente") {
  const decisionId = uuid();
  const at = iso();
  await db.batch([
    db.prepare("INSERT INTO approval_decisions (id, workspace_id, link_id, piece_id, decision, reviewer_name, comment, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(decisionId, ws, linkId, pieceId, decision, reviewer, comment, at),
    db.prepare("UPDATE approval_link_pieces SET state = ?, decided_at = ? WHERE workspace_id = ? AND link_id = ? AND piece_id = ? AND state = 'pendiente'")
      .bind(decision, at, ws, linkId, pieceId),
  ]);
  return decisionId;
}

const pieceStatus = async (ws: string, id: string) =>
  (await db.prepare("SELECT status FROM content_pieces WHERE workspace_id = ? AND id = ?").bind(ws, id).first<{ status: string }>())?.status;
const linkPieceState = async (ws: string, linkId: string, id: string) =>
  (await db.prepare("SELECT state FROM approval_link_pieces WHERE workspace_id = ? AND link_id = ? AND piece_id = ?").bind(ws, linkId, id).first<{ state: string }>())?.state;
const count = async (sql: string, ...params: unknown[]) =>
  (await db.prepare(sql).bind(...params).first<{ n: number }>())?.n ?? -1;

describe("ADR 0018 D1: portal de aprobación del cliente (migración 0009)", () => {
  let agency: string;
  let brand: string;
  let legacyOrphanPiece: string;

  beforeAll(async () => {
    const allMigrations = (env as unknown as TestEnv).TEST_MIGRATIONS;
    const pre0009 = allMigrations.filter((m) => !m.name.startsWith("0009_"));
    await applyD1Migrations(db, pre0009);
    await db.batch(
      [U_OWNER, U_ADMIN, U_EDITOR, U_SOLO].map((id, i) =>
        db.prepare("INSERT OR IGNORE INTO user (id, name, display_name, email, email_verified, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)")
          .bind(id, `Usuario ${i}`, `Usuario ${i}`, `adr18-${i}@hubly.mx`, iso(), iso()),
      ),
    );
    agency = await newWorkspace("agency", [[U_OWNER, "owner"], [U_ADMIN, "admin"], [U_EDITOR, "editor"]]);
    brand = await newBrand(agency);
    // Pieza heredada pre-0009 en `aprobacion_cliente` (permitida desde 0004 sin enlace) para probar la migración y B7.
    legacyOrphanPiece = await newPiece(agency, { status: "aprobacion_cliente" });
    await applyD1Migrations(db, allMigrations);
  });

  describe("enlaces", () => {
    it("solo guarda un hash hexadecimal de 64 caracteres y limita la caducidad a 14 días en SQL", async () => {
      await expect(insertLink(agency, uuid(), { tokenHash: "A".repeat(64) }).run()).rejects.toThrow(/CHECK/);
      await expect(insertLink(agency, uuid(), { tokenHash: "a".repeat(63) }).run()).rejects.toThrow(/CHECK/);
      await expect(insertLink(agency, uuid(), { ttlMs: 15 * DAY_MS }).run()).rejects.toThrow(/CHECK|approval_link_invalid/);
      await expect(insertLink(agency, uuid(), { ttlMs: -1000 }).run()).rejects.toThrow(/CHECK/);
      await insertLink(agency, uuid(), { ttlMs: 14 * DAY_MS }).run();
    });

    it("regresión (2.ª revisión de #400): ni created_at futuro ni fechas en otro formato alargan la vida del enlace", async () => {
      await expect(insertLink(agency, uuid(), { createdOffsetMs: 365 * DAY_MS, ttlMs: 13 * DAY_MS }).run()).rejects.toThrow(/approval_link_invalid/);
      await expect(
        db.prepare("INSERT INTO approval_links (id, workspace_id, token_hash, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, '2026-12-07 23:00:00', '2026-12-07T01:00:00Z')")
          .bind(uuid(), agency, hash(), U_OWNER).run(),
      ).rejects.toThrow(/CHECK|approval_link_invalid/);
      await expect(
        db.prepare("INSERT INTO approval_links (id, workspace_id, token_hash, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, '2099-01-01')")
          .bind(uuid(), agency, hash(), U_OWNER, iso()).run(),
      ).rejects.toThrow(/CHECK|approval_link_invalid/);
    });

    it("regresión (6.ª revisión de #400): fechas no parseables no sortean CHECK por NULL en SQLite y revocar exige owner/admin y cronología", async () => {
      // B1: cadenas basura en approval_links (created_at / expires_at / revoked_at)
      await expect(
        db.prepare("INSERT INTO approval_links (id, workspace_id, token_hash, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, 'basura', 'zzzz')")
          .bind(uuid(), agency, hash(), U_OWNER).run(),
      ).rejects.toThrow(/CHECK|approval_link_invalid/);
      await expect(
        db.prepare("INSERT INTO approval_links (id, workspace_id, token_hash, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, 'zzzz')")
          .bind(uuid(), agency, hash(), U_OWNER, iso()).run(),
      ).rejects.toThrow(/CHECK|approval_link_invalid/);

      const linkId = uuid();
      await insertLink(agency, linkId).run();
      await expect(
        db.prepare("UPDATE approval_links SET revoked_at = 'basura', revoked_by = ? WHERE id = ?").bind(U_OWNER, linkId).run(),
      ).rejects.toThrow(/CHECK/);
      // NB2: revocar con editor, actor vacío o fecha anterior a created_at aborta.
      await expect(
        db.prepare("UPDATE approval_links SET revoked_at = ?, revoked_by = ? WHERE id = ?").bind(iso(), U_EDITOR, linkId).run(),
      ).rejects.toThrow(/approval_link_revoker_forbidden/);
      await expect(
        db.prepare("UPDATE approval_links SET revoked_at = ?, revoked_by = '' WHERE id = ?").bind(iso(), linkId).run(),
      ).rejects.toThrow(/approval_link_revoker_forbidden|CHECK/);
      await expect(
        db.prepare("UPDATE approval_links SET revoked_at = '1970-01-01T00:00:00.000Z', revoked_by = ? WHERE id = ?").bind(U_OWNER, linkId).run(),
      ).rejects.toThrow(/CHECK/);

      // B1 en approval_decisions y approval_link_pieces sobre una pieza viva en `aprobacion_cliente`.
      const livePiece = await newPiece(agency);
      const liveLink = await issue(agency, [livePiece]);
      await expect(
        db.prepare("INSERT INTO approval_decisions (id, workspace_id, link_id, piece_id, decision, reviewer_name, created_at) VALUES (?, ?, ?, ?, 'aprobada', 'Ana', 'ayer')")
          .bind(uuid(), agency, liveLink, livePiece).run(),
      ).rejects.toThrow(/CHECK/);
      await expect(
        db.batch([
          db.prepare("INSERT INTO approval_decisions (id, workspace_id, link_id, piece_id, decision, reviewer_name, created_at) VALUES (?, ?, ?, ?, 'aprobada', 'Ana', ?)")
            .bind(uuid(), agency, liveLink, livePiece, iso()),
          db.prepare("UPDATE approval_link_pieces SET state = 'aprobada', decided_at = 'basura' WHERE workspace_id = ? AND link_id = ? AND piece_id = ?")
            .bind(agency, liveLink, livePiece),
        ]),
      ).rejects.toThrow(/CHECK/);
      expect(await pieceStatus(agency, livePiece)).toBe("aprobacion_cliente");
    });

    it("regresión (6.ª revisión de #400): no se pueden mezclar marcas desvinculando brand_id del enlace", async () => {
      const brandA = await newBrand(agency);
      const p1 = await newPiece(agency, { brandId: brandA });
      const p2NoBrand = await newPiece(agency, { brandId: null });
      const linkId = await issue(agency, [p1], { brandId: brandA });
      // Mientras haya una pieza pendiente, desvincular la marca del enlace aborta.
      await expect(db.prepare("UPDATE approval_links SET brand_id = NULL WHERE id = ?").bind(linkId).run())
        .rejects.toThrow(/piece_awaiting_client_decision/);
      // Incluso tras decidir p1 y limpiar brand_id del enlace, no puede entrar una pieza de otra marca/sin marca.
      await decide(agency, linkId, p1, "aprobada");
      await db.prepare("UPDATE approval_links SET brand_id = NULL WHERE id = ?").bind(linkId).run();
      await expect(
        db.prepare("INSERT INTO approval_link_pieces (workspace_id, link_id, piece_id) VALUES (?, ?, ?)").bind(agency, linkId, p2NoBrand).run(),
      ).rejects.toThrow(/approval_piece_not_eligible/);
    });

    it("solo un owner/admin vivo emite, y el enlace nace sin revocar", async () => {
      await expect(insertLink(agency, uuid(), { issuer: U_EDITOR }).run()).rejects.toThrow(/approval_link_issuer_forbidden/);
      await expect(insertLink(agency, uuid(), { issuer: U_SOLO }).run()).rejects.toThrow(/approval_link_issuer_forbidden/);
      await expect(insertLink(agency, uuid(), { revoked: true }).run()).rejects.toThrow(/approval_link_invalid/);
      await insertLink(agency, uuid(), { issuer: U_ADMIN }).run();
    });

    it("tope de 50 enlaces vivos por espacio", async () => {
      const ws = await newWorkspace("agency", [[U_OWNER, "owner"]]);
      await db.batch(Array.from({ length: 50 }, () => insertLink(ws, uuid())));
      await expect(insertLink(ws, uuid()).run()).rejects.toThrow(/approval_links_live_limit/);
      // Revocar uno libera un hueco.
      await db.prepare("UPDATE approval_links SET revoked_at = ?, revoked_by = ? WHERE id = (SELECT id FROM approval_links WHERE workspace_id = ? LIMIT 1)")
        .bind(iso(), U_OWNER, ws).run();
      await insertLink(ws, uuid()).run();
    });

    it("hash, fechas y etiqueta son inmutables; la revocación no se deshace; no se borra", async () => {
      const linkId = uuid();
      await insertLink(agency, linkId).run();
      await expect(db.prepare("UPDATE approval_links SET token_hash = ? WHERE id = ?").bind(hash(), linkId).run()).rejects.toThrow(/approval_link_immutable/);
      await expect(db.prepare("UPDATE approval_links SET expires_at = ? WHERE id = ?").bind(iso(13 * DAY_MS), linkId).run()).rejects.toThrow(/approval_link_immutable/);
      await expect(db.prepare("UPDATE approval_links SET label = 'x' WHERE id = ?").bind(linkId).run()).rejects.toThrow(/approval_link_immutable/);
      await expect(db.prepare("UPDATE approval_links SET revoked_at = ? WHERE id = ?").bind(iso(), linkId).run()).rejects.toThrow(/CHECK/);
      await db.prepare("UPDATE approval_links SET revoked_at = ?, revoked_by = ? WHERE id = ?").bind(iso(), U_OWNER, linkId).run();
      await expect(db.prepare("UPDATE approval_links SET revoked_at = NULL, revoked_by = NULL WHERE id = ?").bind(linkId).run()).rejects.toThrow(/approval_link_immutable/);
      await expect(db.prepare("DELETE FROM approval_links WHERE id = ?").bind(linkId).run()).rejects.toThrow(/approval_link_immutable/);
    });
  });

  describe("elegibilidad de piezas", () => {
    it("una pieza private nunca entra en una agencia, ni la del propio emisor", async () => {
      const ajena = await newPiece(agency, { visibility: "private", createdBy: U_ADMIN });
      const propia = await newPiece(agency, { visibility: "private", createdBy: U_OWNER });
      await expect(issue(agency, [ajena])).rejects.toThrow(/approval_piece_not_eligible/);
      await expect(issue(agency, [propia])).rejects.toThrow(/approval_piece_not_eligible/);
      // El batch es atómico: no queda ningún enlace a medias ni la pieza cambia de estado.
      expect(await pieceStatus(agency, propia)).toBe("revision");
      expect(await count("SELECT count(*) AS n FROM approval_link_pieces WHERE piece_id = ?", propia)).toBe(0);
    });

    it("en el espacio personal entra la pieza private de su owner", async () => {
      const personal = await newWorkspace("personal", [[U_SOLO, "owner"]]);
      const privada = await newPiece(personal, { visibility: "private", createdBy: U_SOLO });
      await issue(personal, [privada], { issuer: U_SOLO });
      expect(await pieceStatus(personal, privada)).toBe("aprobacion_cliente");
    });

    it("rechaza piezas archivadas, fuera de revision, sin contenido, de otra marca o de otro espacio", async () => {
      const otra = await newWorkspace("agency", [[U_OWNER, "owner"]]);
      const cases: Array<[string, Promise<string>]> = [
        ["archivada", newPiece(agency, { archived: true })],
        ["borrador", newPiece(agency, { status: "borrador" })],
        ["sin contenido", newPiece(agency, { body: "   " })],
        ["otra marca", newPiece(agency, { brandId: brand })],
      ];
      for (const [, pending] of cases) {
        await expect(issue(agency, [await pending])).rejects.toThrow(/approval_piece_not_eligible/);
      }
      const ajenaDeEspacio = await newPiece(otra);
      await expect(issue(agency, [ajenaDeEspacio])).rejects.toThrow(/approval_piece_not_eligible|FOREIGN KEY/);
      // Mezclar marcas en un enlace aborta.
      const conMarca = await newPiece(agency, { brandId: brand });
      const sinMarca = await newPiece(agency);
      await expect(issue(agency, [conMarca, sinMarca], { brandId: brand })).rejects.toThrow(/approval_piece_not_eligible/);
    });

    it("acepta una pieza sin copy si tiene un medio vinculado", async () => {
      const piece = await newPiece(agency, { body: "" });
      const asset = uuid();
      await db.batch([
        db.prepare("INSERT INTO brand_media_assets (id, workspace_id, created_by, object_path, file_name, mime_type, byte_size) VALUES (?, ?, ?, ?, 'a.png', 'image/png', 10)")
          .bind(asset, agency, U_OWNER, `media/${agency}/${asset}`),
        db.prepare("INSERT INTO content_piece_media (workspace_id, piece_id, asset_id) VALUES (?, ?, ?)").bind(agency, piece, asset),
      ]);
      await issue(agency, [piece]);
      expect(await pieceStatus(agency, piece)).toBe("aprobacion_cliente");
    });

    it("máximo 20 piezas por enlace y una pieza en un solo enlace pendiente", async () => {
      const pieces = await Promise.all(Array.from({ length: 21 }, () => newPiece(agency)));
      await expect(issue(agency, pieces)).rejects.toThrow(/approval_link_pieces_limit/);
      await issue(agency, pieces.slice(0, 20));
      const [first] = pieces;
      // La pieza ya no está en `revision`, y aunque lo estuviera el índice parcial impide otra fila pendiente.
      await expect(issue(agency, [first!])).rejects.toThrow(/approval_piece_already_pending/);
      const linkId = uuid();
      await insertLink(agency, linkId).run();
      await expect(
        db.prepare("INSERT INTO approval_link_pieces (workspace_id, link_id, piece_id) VALUES (?, ?, ?)").bind(agency, linkId, first!).run(),
      ).rejects.toThrow(/approval_piece_already_pending/);
    });
  });

  describe("máquina de estados en la base", () => {
    it("nadie entra a aprobacion_cliente sin enlace, ni al crear la pieza", async () => {
      const piece = await newPiece(agency);
      await expect(db.prepare("UPDATE content_pieces SET status = 'aprobacion_cliente' WHERE id = ?").bind(piece).run()).rejects.toThrow(/client_approval_requires_link/);
      await expect(newPiece(agency, { status: "aprobacion_cliente" })).rejects.toThrow(/client_approval_requires_link/);
    });

    it("el equipo no puede fingir la decisión del cliente ni saltar a otro estado", async () => {
      const piece = await newPiece(agency);
      await issue(agency, [piece]);
      for (const to of ["aprobada", "borrador"]) {
        await expect(db.prepare("UPDATE content_pieces SET status = ? WHERE id = ?").bind(to, piece).run()).rejects.toThrow(/client_decision_required/);
      }
      for (const to of ["publicada", "idea", "programada"]) {
        await expect(db.prepare("UPDATE content_pieces SET status = ? WHERE id = ?").bind(to, piece).run()).rejects.toThrow(/client_approval_invalid_exit/);
      }
      // Decidir la fila sin decisión del cliente, o retirarla sin sacar la pieza, aborta.
      const linkId = (await db.prepare("SELECT link_id FROM approval_link_pieces WHERE piece_id = ?").bind(piece).first<{ link_id: string }>())!.link_id;
      await expect(db.prepare("UPDATE approval_link_pieces SET state = 'aprobada', decided_at = ? WHERE link_id = ? AND piece_id = ?").bind(iso(), linkId, piece).run())
        .rejects.toThrow(/client_decision_required/);
      await expect(db.prepare("UPDATE approval_link_pieces SET state = 'retirada', decided_at = ? WHERE link_id = ? AND piece_id = ?").bind(iso(), linkId, piece).run())
        .rejects.toThrow(/client_approval_withdraw_via_status/);
      expect(await pieceStatus(agency, piece)).toBe("aprobacion_cliente");
    });

    it("regresión (revisión de #400): una decisión vieja no se reutiliza ni fijando el rowid", async () => {
      const piece = await newPiece(agency);
      const first = await issue(agency, [piece]);
      await decide(agency, first, piece, "aprobada");
      await db.batch([
        db.prepare("UPDATE content_pieces SET status = 'revision' WHERE id = ?").bind(piece),
        statusEvent(agency, piece, "aprobada", "revision", U_OWNER),
      ]);
      // Segundo ciclo con un rowid menor que el del primero.
      const second = uuid();
      await db.batch([
        insertLink(agency, second),
        db.prepare("INSERT INTO approval_link_pieces (rowid, workspace_id, link_id, piece_id) VALUES (-5, ?, ?, ?)").bind(agency, second, piece),
        db.prepare("UPDATE content_pieces SET status = 'aprobacion_cliente' WHERE id = ?").bind(piece),
      ]);
      await expect(db.prepare("UPDATE approval_link_pieces SET state = 'retirada', decided_at = ? WHERE link_id = ?").bind(iso(), second).run())
        .rejects.toThrow(/client_approval_withdraw_via_status/);
      await expect(db.prepare("UPDATE approval_link_pieces SET state = 'cambios', decided_at = ? WHERE link_id = ?").bind(iso(), second).run())
        .rejects.toThrow(/client_decision_required/);
      await expect(db.prepare("UPDATE content_pieces SET status = 'aprobada' WHERE id = ?").bind(piece).run())
        .rejects.toThrow(/client_decision_required/);
      expect(await pieceStatus(agency, piece)).toBe("aprobacion_cliente");
    });

    it("contenido congelado mientras el cliente decide; fecha y responsable sí cambian", async () => {
      const piece = await newPiece(agency);
      await issue(agency, [piece]);
      for (const set of ["title = 'Otro'", "body = 'Otro copy'", "channel = 'x'", `archived_at = '${iso()}'`]) {
        await expect(db.prepare(`UPDATE content_pieces SET ${set} WHERE id = ?`).bind(piece).run()).rejects.toThrow(/piece_awaiting_client_decision/);
      }
      // En una agencia también lo bloquea la regla de historial; en el espacio personal solo el congelado.
      await expect(db.prepare("UPDATE content_pieces SET visibility = 'private' WHERE id = ?").bind(piece).run())
        .rejects.toThrow(/piece_awaiting_client_decision|piece_has_client_approval_history/);
      const personal = await newWorkspace("personal", [[U_SOLO, "owner"]]);
      const shared = await newPiece(personal, { createdBy: U_SOLO });
      await issue(personal, [shared], { issuer: U_SOLO });
      await expect(db.prepare("UPDATE content_pieces SET visibility = 'private' WHERE id = ?").bind(shared).run())
        .rejects.toThrow(/piece_awaiting_client_decision/);
      const asset = uuid();
      await db.prepare("INSERT INTO brand_media_assets (id, workspace_id, created_by, object_path, file_name, mime_type, byte_size) VALUES (?, ?, ?, ?, 'b.png', 'image/png', 10)")
        .bind(asset, agency, U_OWNER, `media/${agency}/${asset}`).run();
      await expect(db.prepare("INSERT INTO content_piece_media (workspace_id, piece_id, asset_id) VALUES (?, ?, ?)").bind(agency, piece, asset).run())
        .rejects.toThrow(/piece_awaiting_client_decision/);
      await db.prepare("UPDATE content_pieces SET planned_date = '2026-12-24', assignee_id = ? WHERE id = ?").bind(U_EDITOR, piece).run();
      expect(await pieceStatus(agency, piece)).toBe("aprobacion_cliente");
    });

    it("regresión (6.ª revisión de #400): una pieza heredada pre-0009 en aprobacion_cliente no puede forjar aprobación sin enlace", async () => {
      await expect(
        db.prepare("UPDATE content_pieces SET status = 'aprobada', client_approved = 1 WHERE id = ?").bind(legacyOrphanPiece).run(),
      ).rejects.toThrow(/client_decision_required/);
      await expect(
        db.prepare("UPDATE content_pieces SET status = 'borrador' WHERE id = ?").bind(legacyOrphanPiece).run(),
      ).rejects.toThrow(/client_decision_required/);
      // Sí puede rescatarse devolviéndola a `revision`.
      await db.prepare("UPDATE content_pieces SET status = 'revision' WHERE id = ?").bind(legacyOrphanPiece).run();
      const rescued = await db.prepare("SELECT status, client_approved FROM content_pieces WHERE id = ?")
        .bind(legacyOrphanPiece).first<{ status: string; client_approved: number }>();
      expect(rescued).toEqual({ status: "revision", client_approved: 0 });
    });

    it("retirar (aprobacion_cliente → revision) marca la fila como retirada y permite reenviar", async () => {
      const piece = await newPiece(agency);
      const linkId = await issue(agency, [piece]);
      await db.prepare("UPDATE content_pieces SET status = 'revision' WHERE id = ?").bind(piece).run();
      expect(await linkPieceState(agency, linkId, piece)).toBe("retirada");
      // Tras retirar, el equipo no puede aprobar por el cliente usando una decisión vieja.
      const second = await issue(agency, [piece]);
      expect(await linkPieceState(agency, second, piece)).toBe("pendiente");
    });
  });

  describe("decisiones del cliente", () => {
    it("aprobar y pedir cambios mueven la pieza y dejan una decisión inmutable", async () => {
      const a = await newPiece(agency);
      const b = await newPiece(agency);
      const linkId = await issue(agency, [a, b]);
      await decide(agency, linkId, a, "aprobada");
      await decide(agency, linkId, b, "cambios", "Cambia el cierre");
      expect(await pieceStatus(agency, a)).toBe("aprobada");
      expect(await pieceStatus(agency, b)).toBe("borrador");
      expect(await linkPieceState(agency, linkId, a)).toBe("aprobada");
      expect(await linkPieceState(agency, linkId, b)).toBe("cambios");
      await expect(db.prepare("UPDATE approval_decisions SET comment = 'x' WHERE piece_id = ?").bind(b).run()).rejects.toThrow(/approval_decisions_immutable/);
      await expect(db.prepare("DELETE FROM approval_decisions WHERE piece_id = ?").bind(b).run()).rejects.toThrow(/approval_decisions_immutable/);
      await expect(db.prepare("DELETE FROM approval_link_pieces WHERE piece_id = ?").bind(b).run()).rejects.toThrow(/approval_link_pieces_immutable/);
    });

    it("pedir cambios exige comentario y el nombre rechaza caracteres de control", async () => {
      const piece = await newPiece(agency);
      const linkId = await issue(agency, [piece]);
      await expect(decide(agency, linkId, piece, "cambios", "   ")).rejects.toThrow(/CHECK/);
      await expect(decide(agency, linkId, piece, "aprobada", null, "Ana\u001b[31m")).rejects.toThrow(/CHECK/);
      await expect(decide(agency, linkId, piece, "aprobada", null, "   ")).rejects.toThrow(/CHECK/);
      expect(await linkPieceState(agency, linkId, piece)).toBe("pendiente");
      expect(await pieceStatus(agency, piece)).toBe("aprobacion_cliente");
    });

    it("decidir dos veces deja una sola decisión y un solo evento", async () => {
      const piece = await newPiece(agency);
      const linkId = await issue(agency, [piece]);
      await decide(agency, linkId, piece, "aprobada");
      await expect(decide(agency, linkId, piece, "cambios", "Otra cosa")).rejects.toThrow();
      expect(await count("SELECT count(*) AS n FROM approval_decisions WHERE piece_id = ?", piece)).toBe(1);
      expect(await count("SELECT count(*) AS n FROM content_piece_events WHERE piece_id = ? AND actor_id LIKE 'cliente:%'", piece)).toBe(1);
      expect(await pieceStatus(agency, piece)).toBe("aprobada");
    });

    it("decidir tras revocar el enlace no cambia nada", async () => {
      const piece = await newPiece(agency);
      const linkId = await issue(agency, [piece]);
      await db.prepare("UPDATE approval_links SET revoked_at = ?, revoked_by = ? WHERE id = ?").bind(iso(), U_OWNER, linkId).run();
      await expect(decide(agency, linkId, piece, "aprobada")).rejects.toThrow(/approval_link_not_live/);
      expect(await count("SELECT count(*) AS n FROM approval_decisions WHERE piece_id = ?", piece)).toBe(0);
      expect(await pieceStatus(agency, piece)).toBe("aprobacion_cliente");

      // NB1 (6.ª revisión): incluso en batch dividido (decisión insertada antes de revocar), aplicar la fila tras revocar aborta.
      const splitPiece = await newPiece(agency);
      const splitLink = await issue(agency, [splitPiece]);
      await db.prepare("INSERT INTO approval_decisions (id, workspace_id, link_id, piece_id, decision, reviewer_name, created_at) VALUES (?, ?, ?, ?, 'aprobada', 'Ana', ?)")
        .bind(uuid(), agency, splitLink, splitPiece, iso()).run();
      await db.prepare("UPDATE approval_links SET revoked_at = ?, revoked_by = ? WHERE id = ?").bind(iso(), U_OWNER, splitLink).run();
      await expect(
        db.prepare("UPDATE approval_link_pieces SET state = 'aprobada', decided_at = ? WHERE workspace_id = ? AND link_id = ? AND piece_id = ?")
          .bind(iso(), agency, splitLink, splitPiece).run(),
      ).rejects.toThrow(/client_decision_required/);
      expect(await pieceStatus(agency, splitPiece)).toBe("aprobacion_cliente");
    });

    it("regresión (2.ª revisión de #400): no se decide sobre una pieza que el cliente aún no ve", async () => {
      const piece = await newPiece(agency);
      const linkId = uuid();
      // Fila pendiente con la pieza todavía en `revision` (contenido aún editable).
      await db.batch([
        insertLink(agency, linkId),
        db.prepare("INSERT INTO approval_link_pieces (workspace_id, link_id, piece_id) VALUES (?, ?, ?)").bind(agency, linkId, piece),
      ]);
      await expect(
        db.prepare("INSERT INTO approval_decisions (id, workspace_id, link_id, piece_id, decision, reviewer_name, created_at) VALUES (?, ?, ?, ?, 'aprobada', 'Ana', ?)")
          .bind(uuid(), agency, linkId, piece, iso()).run(),
      ).rejects.toThrow(/approval_decision_without_link_piece/);
      await expect(db.prepare("UPDATE approval_link_pieces SET state = 'aprobada', decided_at = ? WHERE link_id = ?").bind(iso(), linkId).run())
        .rejects.toThrow(/client_decision_required/);
      // Tras cambiar el copy y enviarla de verdad, la única decisión válida es la que llega ahora.
      await db.prepare("UPDATE content_pieces SET body = 'Copy definitivo' WHERE id = ?").bind(piece).run();
      await db.prepare("UPDATE content_pieces SET status = 'aprobacion_cliente' WHERE id = ?").bind(piece).run();
      await decide(agency, linkId, piece, "aprobada");
      expect(await pieceStatus(agency, piece)).toBe("aprobada");
    });

    it("regresión (revisiones de #400): un enlace caducado no admite piezas ni decisiones, aunque se envíe una fecha falsa", async () => {
      const piece = await newPiece(agency);
      const linkId = uuid();
      await insertLink(agency, linkId, { createdOffsetMs: -10 * DAY_MS, ttlMs: 7 * DAY_MS }).run();
      await expect(
        db.prepare("INSERT INTO approval_link_pieces (workspace_id, link_id, piece_id) VALUES (?, ?, ?)").bind(agency, linkId, piece).run(),
      ).rejects.toThrow(/approval_piece_not_eligible/);
      await expect(
        db.prepare("INSERT INTO approval_decisions (id, workspace_id, link_id, piece_id, decision, reviewer_name, created_at) VALUES (?, ?, ?, ?, 'aprobada', 'Ana', '2000-01-01T00:00:00.000Z')")
          .bind(uuid(), agency, linkId, piece).run(),
      ).rejects.toThrow(/approval_decision_without_link_piece|approval_link_not_live/);
      await expect(
        db.prepare("INSERT INTO approval_decisions (id, workspace_id, link_id, piece_id, decision, reviewer_name, created_at) VALUES (?, ?, ?, ?, 'aprobada', 'Ana', 'ayer')")
          .bind(uuid(), agency, linkId, piece).run(),
      ).rejects.toThrow(/CHECK|approval_decision_without_link_piece/);
      expect(await pieceStatus(agency, piece)).toBe("revision");
    });

    it("regresión (3.ª revisión de #400): INSERT OR REPLACE no sobrescribe filas, decisiones ni enlaces", async () => {
      const piece = await newPiece(agency);
      const linkId = await issue(agency, [piece]);
      const decisionId = await decide(agency, linkId, piece, "aprobada");
      await db.batch([
        db.prepare("UPDATE content_pieces SET status = 'revision' WHERE id = ?").bind(piece),
        statusEvent(agency, piece, "aprobada", "revision", U_OWNER),
      ]);
      await db.prepare("UPDATE content_pieces SET body = 'Copy que el cliente nunca vio' WHERE id = ?").bind(piece).run();
      await expect(
        db.prepare("INSERT OR REPLACE INTO approval_link_pieces (workspace_id, link_id, piece_id) VALUES (?, ?, ?)").bind(agency, linkId, piece).run(),
      ).rejects.toThrow(/approval_link_pieces_immutable/);
      await expect(
        db.prepare("INSERT OR REPLACE INTO approval_decisions (id, workspace_id, link_id, piece_id, decision, reviewer_name, comment, created_at) VALUES (?, ?, ?, ?, 'cambios', 'X', 'y', ?)")
          .bind(decisionId, agency, linkId, piece, iso()).run(),
      ).rejects.toThrow(/approval_decisions_immutable/);
      const token = (await db.prepare("SELECT token_hash FROM approval_links WHERE id = ?").bind(linkId).first<{ token_hash: string }>())!.token_hash;
      await expect(
        db.prepare("INSERT OR REPLACE INTO approval_links (id, workspace_id, token_hash, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)")
          .bind(uuid(), agency, token, U_OWNER, iso(), iso(DAY_MS)).run(),
      ).rejects.toThrow(/approval_link_immutable/);
      expect(await linkPieceState(agency, linkId, piece)).toBe("aprobada");
      expect(await count("SELECT count(*) AS n FROM approval_decisions WHERE id = ? AND decision = 'aprobada'", decisionId)).toBe(1);
      await expect(db.prepare("UPDATE content_pieces SET status = 'aprobacion_cliente' WHERE id = ?").bind(piece).run())
        .rejects.toThrow(/client_approval_requires_link/);
    });

    it("regresión (4.ª revisión de #400): nadie escribe a mano un evento cliente: ni sistema:", async () => {
      const piece = await newPiece(agency);
      const linkId = await issue(agency, [piece]);
      const decisionId = await decide(agency, linkId, piece, "cambios", "Más corto");
      // Aprobación interna con un copy nuevo y un evento falso a nombre del cliente.
      await db.prepare("UPDATE content_pieces SET body = 'Copy que el cliente nunca vio', status = 'revision' WHERE id = ?").bind(piece).run();
      await db.prepare("UPDATE content_pieces SET status = 'aprobada' WHERE id = ?").bind(piece).run();
      for (const [from, to] of [["aprobacion_cliente", "aprobada"], ["aprobacion_cliente", "borrador"], ["revision", "aprobada"]] as const) {
        await expect(statusEvent(agency, piece, from, to, `cliente:${decisionId}`).run()).rejects.toThrow(/client_actor_forged/);
      }
      await expect(statusEvent(agency, piece, "aprobacion_cliente", "aprobada", `cliente:${uuid()}`).run()).rejects.toThrow(/client_actor_forged/);
      await expect(statusEvent(agency, piece, "aprobada", "revision", "sistema:aprobacion_invalidada").run()).rejects.toThrow(/client_actor_forged/);
      await expect(statusEvent(agency, piece, "revision", "aprobada", "sistema:otro").run()).rejects.toThrow(/client_actor_forged/);
      // Editar la pieza aprobada internamente no la rompe: la base no la considera aprobada por el cliente.
      await db.prepare("UPDATE content_pieces SET title = 'Otro título' WHERE id = ?").bind(piece).run();
      expect(await pieceStatus(agency, piece)).toBe("aprobada");
    });

    it("regresión (4.ª revisión de #400): una fila pendiente no se mueve ni se pierde con REPLACE o IGNORE", async () => {
      const piece = await newPiece(agency);
      const linkA = uuid();
      const linkB = uuid();
      await db.batch([
        insertLink(agency, linkA),
        insertLink(agency, linkB),
        db.prepare("INSERT INTO approval_link_pieces (workspace_id, link_id, piece_id) VALUES (?, ?, ?)").bind(agency, linkA, piece),
      ]);
      for (const verb of ["INSERT OR REPLACE", "INSERT OR IGNORE"]) {
        await expect(
          db.prepare(`${verb} INTO approval_link_pieces (workspace_id, link_id, piece_id) VALUES (?, ?, ?)`).bind(agency, linkB, piece).run(),
        ).rejects.toThrow(/approval_piece_already_pending/);
      }
      expect(await linkPieceState(agency, linkA, piece)).toBe("pendiente");
    });

    it("privatizar una marca con piezas pendientes aborta (contenido congelado)", async () => {
      const sharedBrand = await newBrand(agency);
      const piece = await newPiece(agency, { brandId: sharedBrand });
      await issue(agency, [piece], { brandId: sharedBrand });
      await expect(db.prepare("UPDATE brands SET visibility = 'private' WHERE id = ?").bind(sharedBrand).run())
        .rejects.toThrow(/piece_awaiting_client_decision/);
    });

    it("regresión (3.ª revisión de #400): al entrar a aprobacion_cliente se revalida la elegibilidad", async () => {
      const brandA = await newBrand(agency);
      const brandB = await newBrand(agency);
      const piece = await newPiece(agency, { brandId: brandA });
      const linkId = uuid();
      // Fila pendiente fuera del batch de emisión; después la pieza cambia de marca.
      await db.batch([
        insertLink(agency, linkId, { brandId: brandA }),
        db.prepare("INSERT INTO approval_link_pieces (workspace_id, link_id, piece_id) VALUES (?, ?, ?)").bind(agency, linkId, piece),
      ]);
      await db.prepare("UPDATE content_pieces SET brand_id = ? WHERE id = ?").bind(brandB, piece).run();
      await expect(db.prepare("UPDATE content_pieces SET status = 'aprobacion_cliente' WHERE id = ?").bind(piece).run())
        .rejects.toThrow(/client_approval_requires_link/);
      // Vaciar el copy también invalida la entrada.
      await db.prepare("UPDATE content_pieces SET brand_id = ?, body = '' WHERE id = ?").bind(brandA, piece).run();
      await expect(db.prepare("UPDATE content_pieces SET status = 'aprobacion_cliente' WHERE id = ?").bind(piece).run())
        .rejects.toThrow(/client_approval_requires_link/);
    });
  });

  describe("ruptura de la aprobación del cliente", () => {
    it("editar copy, título, canal o medios de una pieza aprobada por el cliente la devuelve a revision", async () => {
      for (const set of ["body = 'Copy nuevo'", "title = 'Título nuevo'", "channel = 'linkedin'"]) {
        const piece = await newPiece(agency);
        const linkId = await issue(agency, [piece]);
        await decide(agency, linkId, piece, "aprobada");
        await db.prepare(`UPDATE content_pieces SET ${set} WHERE id = ?`).bind(piece).run();
        expect(await pieceStatus(agency, piece)).toBe("revision");
        const last = await db.prepare("SELECT actor_id, from_value, to_value FROM content_piece_events WHERE piece_id = ? ORDER BY rowid DESC LIMIT 1")
          .bind(piece).first<{ actor_id: string; from_value: string; to_value: string }>();
        expect(last).toEqual({ actor_id: "sistema:aprobacion_invalidada", from_value: "aprobada", to_value: "revision" });
      }
      const piece = await newPiece(agency);
      const linkId = await issue(agency, [piece]);
      await decide(agency, linkId, piece, "aprobada");
      const asset = uuid();
      await db.batch([
        db.prepare("INSERT INTO brand_media_assets (id, workspace_id, created_by, object_path, file_name, mime_type, byte_size) VALUES (?, ?, ?, ?, 'c.png', 'image/png', 10)")
          .bind(asset, agency, U_OWNER, `media/${agency}/${asset}`),
        db.prepare("INSERT INTO content_piece_media (workspace_id, piece_id, asset_id) VALUES (?, ?, ?)").bind(agency, piece, asset),
      ]);
      expect(await pieceStatus(agency, piece)).toBe("revision");
    });

    it("regresión (4.ª revisión de #400): reordenar los medios de una pieza aprobada por el cliente la rompe", async () => {
      const piece = await newPiece(agency);
      const [a1, a2] = [uuid(), uuid()];
      await db.batch([
        ...[a1, a2].map((asset) =>
          db.prepare("INSERT INTO brand_media_assets (id, workspace_id, created_by, object_path, file_name, mime_type, byte_size) VALUES (?, ?, ?, ?, 'e.png', 'image/png', 10)")
            .bind(asset, agency, U_OWNER, `media/${agency}/${asset}`),
        ),
        db.prepare("INSERT INTO content_piece_media (workspace_id, piece_id, asset_id, position) VALUES (?, ?, ?, 0)").bind(agency, piece, a1),
        db.prepare("INSERT INTO content_piece_media (workspace_id, piece_id, asset_id, position) VALUES (?, ?, ?, 1)").bind(agency, piece, a2),
      ]);
      const linkId = await issue(agency, [piece]);
      await expect(db.prepare("UPDATE content_piece_media SET position = 5 WHERE piece_id = ? AND asset_id = ?").bind(piece, a1).run())
        .rejects.toThrow(/piece_awaiting_client_decision/);
      await decide(agency, linkId, piece, "aprobada");
      await db.batch([
        db.prepare("UPDATE content_piece_media SET position = 1 WHERE piece_id = ? AND asset_id = ?").bind(piece, a1),
        db.prepare("UPDATE content_piece_media SET position = 0 WHERE piece_id = ? AND asset_id = ?").bind(piece, a2),
      ]);
      expect(await pieceStatus(agency, piece)).toBe("revision");
    });

    it("regresión (5.ª revisión de #400): «aprobada por el cliente» es un estado de la pieza que solo la base gestiona", async () => {
      const clientApproved = async (id: string) =>
        (await db.prepare("SELECT client_approved AS v FROM content_pieces WHERE id = ?").bind(id).first<{ v: number }>())?.v;

      // Nadie lo enciende a mano, ni al crear la pieza.
      const manual = await newPiece(agency, { status: "aprobada" });
      await expect(db.prepare("UPDATE content_pieces SET client_approved = 1 WHERE id = ?").bind(manual).run()).rejects.toThrow(/client_actor_forged/);
      await expect(
        db.prepare("INSERT INTO content_pieces (id, workspace_id, created_by, visibility, title, planned_date, status, client_approved) VALUES (?, ?, ?, 'workspace', 'X', '2026-12-20', 'aprobada', 1)")
          .bind(uuid(), agency, U_OWNER).run(),
      ).rejects.toThrow(/client_actor_forged/);

      // Publicar sin cambios conserva la aprobación del cliente.
      const published = await newPiece(agency);
      await decide(agency, await issue(agency, [published]), published, "aprobada");
      expect(await clientApproved(published)).toBe(1);
      await db.prepare("UPDATE content_pieces SET status = 'publicada', published_date = '2026-12-20' WHERE id = ?").bind(published).run();
      expect(await clientApproved(published)).toBe(1);

      // A3: publicar con el copy cambiado en el mismo UPDATE la apaga.
      const changedOnPublish = await newPiece(agency);
      await decide(agency, await issue(agency, [changedOnPublish]), changedOnPublish, "aprobada");
      await db.prepare("UPDATE content_pieces SET body = 'Copy publicado distinto', status = 'publicada', published_date = '2026-12-20' WHERE id = ?")
        .bind(changedOnPublish).run();
      expect(await clientApproved(changedOnPublish)).toBe(0);

      // A2: ir a revision, editar y volver a aprobada sin eventos deja de contar como del cliente.
      const silent = await newPiece(agency);
      await decide(agency, await issue(agency, [silent]), silent, "aprobada");
      await db.batch([
        db.prepare("UPDATE content_pieces SET status = 'revision' WHERE id = ?").bind(silent),
        db.prepare("UPDATE content_pieces SET body = 'Otro copy' WHERE id = ?").bind(silent),
        db.prepare("UPDATE content_pieces SET status = 'aprobada' WHERE id = ?").bind(silent),
      ]);
      expect(await clientApproved(silent)).toBe(0);
      expect(await pieceStatus(agency, silent)).toBe("aprobada");

      // A1: un evento no se sustituye con REPLACE.
      const anyEvent = (await db.prepare("SELECT id FROM content_piece_events WHERE piece_id = ? LIMIT 1").bind(silent).first<{ id: string }>())!.id;
      await expect(
        db.prepare("INSERT OR REPLACE INTO content_piece_events (id, workspace_id, piece_id, kind, actor_id) VALUES (?, ?, ?, 'assigned', ?)")
          .bind(anyEvent, agency, silent, U_OWNER).run(),
      ).rejects.toThrow(/content_piece_events_immutable/);

      // A6: una pieza no se sustituye con REPLACE ni con UPDATE OR REPLACE SET id (borraría su historial del cliente).
      await expect(
        db.prepare("INSERT OR REPLACE INTO content_pieces (id, workspace_id, created_by, visibility, title, planned_date) VALUES (?, ?, ?, 'workspace', 'X', '2026-12-20')")
          .bind(published, agency, U_OWNER).run(),
      ).rejects.toThrow(/content_piece_no_replace/);
      const decoy = await newPiece(agency);
      await expect(
        db.prepare("UPDATE OR REPLACE content_pieces SET id = ? WHERE id = ?").bind(published, decoy).run(),
      ).rejects.toThrow(/content_piece_id_immutable/);
      expect(await count("SELECT count(*) AS n FROM approval_decisions WHERE piece_id = ?", published)).toBe(1);
    });

    it("regresión (6.ª revisión de #400): no se puede apagar client_approved a mano, ni falsificar sistema:aprobacion_invalidada, ni perder eventos en D1ContentRepository", async () => {
      // B3: apagar client_approved a mano en `aprobada` (con o sin cambio de copy/estado) aborta.
      const guarded = await newPiece(agency);
      await decide(agency, await issue(agency, [guarded]), guarded, "aprobada");
      await expect(
        db.prepare("UPDATE content_pieces SET client_approved = 0, body = 'Copy alterado sin romper' WHERE id = ?").bind(guarded).run(),
      ).rejects.toThrow(/client_actor_forged/);
      await expect(
        db.prepare("UPDATE content_pieces SET client_approved = 0 WHERE id = ?").bind(guarded).run(),
      ).rejects.toThrow(/client_actor_forged/);
      await expect(
        db.prepare("UPDATE content_pieces SET client_approved = 0, status = 'publicada', published_date = '2026-12-20' WHERE id = ?").bind(guarded).run(),
      ).rejects.toThrow(/client_actor_forged/);
      expect(await pieceStatus(agency, guarded)).toBe("aprobada");

      // B4: no se falsifica `sistema:aprobacion_invalidada` en piezas en `revision` sin aprobación previa ni repetido tras ruptura.
      const freshInReview = await newPiece(agency);
      await expect(statusEvent(agency, freshInReview, "aprobada", "revision", "sistema:aprobacion_invalidada").run())
        .rejects.toThrow(/client_actor_forged/);
      await db.prepare("UPDATE content_pieces SET body = 'Ruptura legítima' WHERE id = ?").bind(guarded).run();
      expect(await pieceStatus(agency, guarded)).toBe("revision");
      await expect(statusEvent(agency, guarded, "aprobada", "revision", "sistema:aprobacion_invalidada").run())
        .rejects.toThrow(/client_actor_forged/);

      // B2: D1ContentRepository conserva todos los eventos (`status` y `assigned`) y devuelve estado/versión reales tras ruptura.
      const repo = new D1ContentRepository(new TenantDb(db, { userId: U_OWNER, emailVerified: true }));
      for (let i = 0; i < 3; i += 1) {
        const p = await newPiece(agency);
        await decide(agency, await issue(agency, [p]), p, "aprobada");
        const moved = await repo.transitionPieceStatus({ workspaceId: agency, pieceId: p, status: "revision", publishedDate: null });
        expect(moved?.status).toBe("revision");
        const evs = await repo.listPieceEvents(agency, p);
        expect(evs.some((e) => e.kind === "status" && e.from === "aprobada" && e.to === "revision" && e.actorId === U_OWNER)).toBe(true);
        // Tras transición legítima del equipo, tampoco se puede inyectar `sistema:aprobacion_invalidada`.
        await expect(statusEvent(agency, p, "aprobada", "revision", "sistema:aprobacion_invalidada").run())
          .rejects.toThrow(/client_actor_forged/);
      }

      const edited = await newPiece(agency);
      await decide(agency, await issue(agency, [edited]), edited, "aprobada");
      const updated = await repo.updatePiece({ workspaceId: agency, pieceId: edited, title: "Título editado", assigneeId: U_EDITOR });
      const dbRow = await db.prepare("SELECT status, version, client_approved FROM content_pieces WHERE id = ?")
        .bind(edited).first<{ status: string; version: number; client_approved: number }>();
      expect(updated?.status).toBe("revision");
      expect(updated?.version).toBe(dbRow?.version);
      expect(dbRow?.client_approved).toBe(0);
      const editEvents = await repo.listPieceEvents(agency, edited);
      expect(editEvents.some((e) => e.kind === "status" && e.actorId === "sistema:aprobacion_invalidada")).toBe(true);
      expect(editEvents.some((e) => e.kind === "assigned" && e.to === U_EDITOR && e.actorId === U_OWNER)).toBe(true);
    });

    it("reprogramar no rompe, y la aprobación interna no se ve afectada", async () => {
      const client = await newPiece(agency);
      const linkId = await issue(agency, [client]);
      await decide(agency, linkId, client, "aprobada");
      await db.prepare("UPDATE content_pieces SET planned_date = '2026-12-30', planned_time = '10:00' WHERE id = ?").bind(client).run();
      expect(await pieceStatus(agency, client)).toBe("aprobada");

      const internal = await newPiece(agency);
      await db.batch([
        db.prepare("UPDATE content_pieces SET status = 'aprobada' WHERE id = ?").bind(internal),
        statusEvent(agency, internal, "revision", "aprobada", U_EDITOR),
      ]);
      await db.prepare("UPDATE content_pieces SET body = 'Ajuste interno' WHERE id = ?").bind(internal).run();
      expect(await pieceStatus(agency, internal)).toBe("aprobada");
    });

    it("tras una reaprobación interna posterior, editar ya no rompe nada", async () => {
      const piece = await newPiece(agency);
      const linkId = await issue(agency, [piece]);
      await decide(agency, linkId, piece, "aprobada");
      await db.batch([
        db.prepare("UPDATE content_pieces SET status = 'revision' WHERE id = ?").bind(piece),
        statusEvent(agency, piece, "aprobada", "revision", U_OWNER),
        db.prepare("UPDATE content_pieces SET status = 'aprobada' WHERE id = ?").bind(piece),
        statusEvent(agency, piece, "revision", "aprobada", U_OWNER),
      ]);
      await db.prepare("UPDATE content_pieces SET body = 'Ajuste tras aprobación interna' WHERE id = ?").bind(piece).run();
      expect(await pieceStatus(agency, piece)).toBe("aprobada");
    });
  });

  describe("marcas, NV-1 y borrado del espacio", () => {
    it("una pieza con historial de aprobación no se privatiza en una agencia", async () => {
      const piece = await newPiece(agency);
      const linkId = await issue(agency, [piece]);
      await decide(agency, linkId, piece, "cambios", "Más corto");
      await expect(db.prepare("UPDATE content_pieces SET visibility = 'private' WHERE id = ?").bind(piece).run())
        .rejects.toThrow(/piece_has_client_approval_history/);
    });

    it("borrar una marca con piezas pendientes aborta; con piezas decididas desvincula el enlace", async () => {
      const pendingBrand = await newBrand(agency);
      const pending = await newPiece(agency, { brandId: pendingBrand });
      await issue(agency, [pending], { brandId: pendingBrand });
      await expect(db.prepare("DELETE FROM brands WHERE id = ?").bind(pendingBrand).run()).rejects.toThrow(/piece_awaiting_client_decision/);

      const doneBrand = await newBrand(agency);
      const done = await newPiece(agency, { brandId: doneBrand });
      const linkId = await issue(agency, [done], { brandId: doneBrand });
      await decide(agency, linkId, done, "cambios", "Otra foto");
      await db.prepare("DELETE FROM brands WHERE id = ?").bind(doneBrand).run();
      const link = await db.prepare("SELECT brand_id FROM approval_links WHERE id = ?").bind(linkId).first<{ brand_id: string | null }>();
      expect(link?.brand_id).toBeNull();
    });

    it("regresión (revisión de #400): privatizar la marca desvincula el enlace y NV-1 sigue funcionando", async () => {
      const ws = await newWorkspace("agency", [[U_OWNER, "owner"], [U_ADMIN, "admin"]]);
      const adminBrand = await newBrand(ws, U_ADMIN);
      const piece = await newPiece(ws, { brandId: adminBrand, createdBy: U_ADMIN });
      const linkId = await issue(ws, [piece], { brandId: adminBrand });
      await decide(ws, linkId, piece, "cambios", "Otra foto");
      await db.prepare("UPDATE brands SET visibility = 'private' WHERE id = ?").bind(adminBrand).run();
      const link = await db.prepare("SELECT brand_id FROM approval_links WHERE id = ?").bind(linkId).first<{ brand_id: string | null }>();
      expect(link?.brand_id).toBeNull();
      // La salida del admin reubica su marca privada (NV-1) sin chocar con el enlace.
      await new D1WorkspaceRepository(new TenantDb(db, { userId: U_OWNER, emailVerified: true })).removeMember(ws, U_ADMIN);
      expect(await count("SELECT count(*) AS n FROM workspace_members WHERE workspace_id = ? AND user_id = ?", ws, U_ADMIN)).toBe(0);
    });

    it("regresión (revisión de #400): el enlace no puede llevar la marca privada de otro miembro", async () => {
      const privateBrand = await newBrand(agency, U_ADMIN, "private");
      await expect(insertLink(agency, uuid(), { brandId: privateBrand }).run()).rejects.toThrow(/approval_link_brand_invalid/);
      const ownPrivate = await newBrand(agency, U_OWNER, "private");
      await expect(insertLink(agency, uuid(), { brandId: ownPrivate }).run()).rejects.toThrow(/approval_link_brand_invalid/);
      const personal = await newWorkspace("personal", [[U_SOLO, "owner"]]);
      const soloBrand = await newBrand(personal, U_SOLO, "private");
      await insertLink(personal, uuid(), { brandId: soloBrand, issuer: U_SOLO }).run();
    });

    it("borrar un medio usado por una pieza pendiente aborta (contenido congelado), también en el espacio personal", async () => {
      const personal = await newWorkspace("personal", [[U_SOLO, "owner"]]);
      const piece = await newPiece(personal, { visibility: "private", createdBy: U_SOLO });
      const asset = uuid();
      await db.batch([
        db.prepare("INSERT INTO brand_media_assets (id, workspace_id, created_by, object_path, file_name, mime_type, byte_size) VALUES (?, ?, ?, ?, 'd.png', 'image/png', 10)")
          .bind(asset, personal, U_SOLO, `media/${personal}/${asset}`),
        db.prepare("INSERT INTO content_piece_media (workspace_id, piece_id, asset_id) VALUES (?, ?, ?)").bind(personal, piece, asset),
      ]);
      await issue(personal, [piece], { issuer: U_SOLO });
      await expect(db.prepare("DELETE FROM brand_media_assets WHERE id = ?").bind(asset).run())
        .rejects.toThrow(/brand_media_asset_protected/);
      expect(await pieceStatus(personal, piece)).toBe("aprobacion_cliente");
    });

    it("privatizar una marca con una pieza aprobada por el cliente rompe la aprobación sin abortar", async () => {
      const sharedBrand = await newBrand(agency);
      const piece = await newPiece(agency, { brandId: sharedBrand });
      const linkId = await issue(agency, [piece], { brandId: sharedBrand });
      await decide(agency, linkId, piece, "aprobada");
      await db.prepare("UPDATE brands SET visibility = 'private' WHERE id = ?").bind(sharedBrand).run();
      expect(await pieceStatus(agency, piece)).toBe("revision");
      const link = await db.prepare("SELECT brand_id FROM approval_links WHERE id = ?").bind(linkId).first<{ brand_id: string | null }>();
      expect(link?.brand_id).toBeNull();
    });

    it("se puede comentar una pieza pendiente y borrar una pieza con historial", async () => {
      const pending = await newPiece(agency);
      await issue(agency, [pending]);
      await db.prepare("INSERT INTO content_piece_comments (id, workspace_id, piece_id, author_id, body) VALUES (?, ?, ?, ?, 'Revisar la foto')")
        .bind(uuid(), agency, pending, U_EDITOR).run();
      const decided = await newPiece(agency);
      const linkId = await issue(agency, [decided]);
      await decide(agency, linkId, decided, "cambios", "Más corto");
      await db.prepare("DELETE FROM content_pieces WHERE id = ?").bind(decided).run();
      await db.prepare("DELETE FROM content_pieces WHERE id = ?").bind(pending).run();
      for (const table of ["approval_link_pieces", "approval_decisions"]) {
        expect(await count(`SELECT count(*) AS n FROM ${table} WHERE piece_id IN (?, ?)`, decided, pending)).toBe(0);
      }
    });

    it("borrar el espacio completo limpia enlaces, filas y decisiones sin abortar", async () => {
      const ws = await newWorkspace("agency", [[U_OWNER, "owner"]]);
      const wsBrand = await newBrand(ws);
      const a = await newPiece(ws, { brandId: wsBrand });
      const b = await newPiece(ws, { brandId: wsBrand });
      const linkId = await issue(ws, [a, b], { brandId: wsBrand });
      await decide(ws, linkId, a, "aprobada");
      await db.prepare("DELETE FROM workspaces WHERE id = ?").bind(ws).run();
      for (const table of ["approval_links", "approval_link_pieces", "approval_decisions", "content_pieces"]) {
        expect(await count(`SELECT count(*) AS n FROM ${table} WHERE workspace_id = ?`, ws)).toBe(0);
      }
    });
  });
});
