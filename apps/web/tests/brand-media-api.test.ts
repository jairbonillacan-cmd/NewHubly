import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { GET as exportContent } from "../src/app/api/contenido/route";
import { GET as listMedia, POST as mutateMedia, PUT as uploadQuarantine } from "../src/app/api/media/brands/route";
import { DELETE as deleteMedia, GET as getMediaBinary } from "../src/app/api/media/brands/[assetId]/route";
import { createNoteAction, createTodoAction, createTodoFromNoteAction } from "../src/actions";
import {
  attachPieceMediaAction,
  createBrandAction,
  createContentCommentAction,
  createContentPieceAction,
  deleteBrandMediaAssetAction,
  deleteContentCommentAction,
  transitionContentPieceStatusAction,
} from "../src/actions/content";
import {
  createInMemoryStorageAdapterForTests,
  SessionExpiredError,
  setD1DatabaseForTests,
  setSessionResolverForTests,
  setStoragePortForTests,
} from "../src/server/composition";
import { createTestD1Database, seedTestUser, type TestD1Handle } from "./helpers/test-d1";

const HOST = "https://hubly.test";
const WS_ID = "22222222-2222-4222-8222-222222222201";
const OWNER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";
const VIEWER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2";
const OUTSIDER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3";

const asciiBytes = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((acc, p) => acc + p.length, 0));
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}
function makeBox(type: string, payload: Uint8Array): Uint8Array {
  const h = new Uint8Array(8);
  new DataView(h.buffer).setUint32(0, 8 + payload.length, false);
  h.set(asciiBytes(type), 4);
  return concatBytes(h, payload);
}
function makeSampleMp4(): Uint8Array {
  const ftyp = makeBox("ftyp", concatBytes(asciiBytes("isom"), Uint8Array.of(0, 0, 2, 0), asciiBytes("isom"), asciiBytes("mp41")));
  const moov = makeBox("moov", Uint8Array.of(10, 11, 12, 13, 14, 15, 16, 17));
  const mdat = makeBox("mdat", Uint8Array.from({ length: 64 }, (_, i) => i));
  return concatBytes(ftyp, moov, mdat);
}

const prevAllowlist = process.env.HUBLY_CONTENT_PILOT_WORKSPACE_IDS;

describe("API privada /api/media/brands y /api/media/brands/[assetId] sobre D1 + StoragePort reales (ADR 0017)", () => {
  let d1: TestD1Handle;
  let storage: ReturnType<typeof createInMemoryStorageAdapterForTests>;

  const asUser = (userId: string, email: string) => {
    setSessionResolverForTests(async () => ({
      claims: { sub: userId, email, role: "authenticated" },
      email,
      emailVerified: true,
      displayName: email.split("@")[0] ?? "Usuario",
      workspaceName: "Agencia Medios",
    }));
  };

  beforeEach(async () => {
    vi.restoreAllMocks();
    d1 = createTestD1Database();
    storage = createInMemoryStorageAdapterForTests();
    setD1DatabaseForTests(d1.binding);
    setStoragePortForTests(storage);
    process.env.HUBLY_CONTENT_PILOT_WORKSPACE_IDS = WS_ID;

    seedTestUser(d1, { id: OWNER_ID, email: "owner@hubly.mx", name: "Owner" });
    seedTestUser(d1, { id: VIEWER_ID, email: "viewer@hubly.mx", name: "Viewer" });
    seedTestUser(d1, { id: OUTSIDER_ID, email: "outsider@hubly.mx", name: "Outsider" });
    const ts = new Date().toISOString();
    await d1.binding.batch([
      d1.binding.prepare("INSERT INTO workspaces (id, name, slug, kind, created_at, updated_at) VALUES (?, 'Agencia Medios', 'ag-medios', 'agency', ?, ?)").bind(WS_ID, ts, ts),
      d1.binding.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)").bind(WS_ID, OWNER_ID, ts),
      d1.binding.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'viewer', ?)").bind(WS_ID, VIEWER_ID, ts),
    ]);
    asUser(OWNER_ID, "owner@hubly.mx");
  });

  afterEach(() => {
    setStoragePortForTests(null);
    setD1DatabaseForTests(null);
    setSessionResolverForTests(null);
    d1.close();
    if (prevAllowlist === undefined) delete process.env.HUBLY_CONTENT_PILOT_WORKSPACE_IDS;
    else process.env.HUBLY_CONTENT_PILOT_WORKSPACE_IDS = prevAllowlist;
  });

  it("exige CSRF mismo origen (403) y JSON (415) en mutaciones, y responde 401/403/404 sin oráculo", async () => {
    const fakeAsset = randomUUID();
    const noOrigin = await mutateMedia(
      new Request(`${HOST}/api/media/brands`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ op: "reserve" }),
      }),
    );
    expect(noOrigin.status).toBe(403);
    expect(noOrigin.headers.get("cache-control")).toBe("private, no-store");
    expect(noOrigin.headers.get("x-content-type-options")).toBe("nosniff");

    const crossOrigin = await mutateMedia(
      new Request(`${HOST}/api/media/brands`, {
        method: "POST",
        headers: { origin: "https://evil.example", "content-type": "application/json" },
        body: JSON.stringify({ op: "reserve" }),
      }),
    );
    expect(crossOrigin.status).toBe(403);

    const wrongCt = await mutateMedia(
      new Request(`${HOST}/api/media/brands`, {
        method: "POST",
        headers: { origin: HOST, "content-type": "text/plain" },
        body: "{}",
      }),
    );
    expect(wrongCt.status).toBe(415);

    const putNoOrigin = await uploadQuarantine(new Request(`${HOST}/api/media/brands?workspaceId=${WS_ID}`, { method: "PUT" }));
    expect(putNoOrigin.status).toBe(403);

    const delNoOrigin = await deleteMedia(
      new Request(`${HOST}/api/media/brands/${fakeAsset}?workspaceId=${WS_ID}`, { method: "DELETE" }),
      { params: Promise.resolve({ assetId: fakeAsset }) },
    );
    expect(delNoOrigin.status).toBe(403);

    // Sesión caducada -> 401
    setSessionResolverForTests(async () => {
      throw new SessionExpiredError();
    });
    expect((await listMedia(new Request(`${HOST}/api/media/brands?workspaceId=${WS_ID}`))).status).toBe(401);

    // Anti-oráculo: piloto desactivado y usuario sin membresía devuelven exactamente el mismo 404 JSON.
    asUser(OWNER_ID, "owner@hubly.mx");
    process.env.HUBLY_CONTENT_PILOT_WORKSPACE_IDS = "";
    const pilotRes = await listMedia(new Request(`${HOST}/api/media/brands?workspaceId=${WS_ID}`));
    process.env.HUBLY_CONTENT_PILOT_WORKSPACE_IDS = WS_ID;
    asUser(OUTSIDER_ID, "outsider@hubly.mx");
    const nonMemberRes = await listMedia(new Request(`${HOST}/api/media/brands?workspaceId=${WS_ID}`));
    expect(pilotRes.status).toBe(404);
    expect(nonMemberRes.status).toBe(404);
    expect(await pilotRes.json()).toEqual(await nonMemberRes.json());

    // Viewer intentando reservar subida -> 403
    asUser(VIEWER_ID, "viewer@hubly.mx");
    const viewerReserve = await mutateMedia(
      new Request(`${HOST}/api/media/brands`, {
        method: "POST",
        headers: { origin: HOST, "content-type": "application/json" },
        body: JSON.stringify({ op: "reserve", workspaceId: WS_ID, fileName: "foto.png", mimeType: "image/png", byteSize: 128 }),
      }),
    );
    expect(viewerReserve.status).toBe(403);
  });

  it("ejecuta ciclo completo reserve -> PUT cuarentena -> commit saneado -> streaming 200 / 206 (offset > 0 verificando 0..23) / 416", async () => {
    const mp4Bytes = makeSampleMp4();

    // 1. Reserve -> 201
    const reserveRes = await mutateMedia(
      new Request(`${HOST}/api/media/brands`, {
        method: "POST",
        headers: { origin: HOST, "content-type": "application/json" },
        body: JSON.stringify({
          op: "reserve",
          workspaceId: WS_ID,
          fileName: "reel lanzamiento.mp4",
          mimeType: "video/mp4",
          byteSize: mp4Bytes.length,
        }),
      }),
    );
    expect(reserveRes.status).toBe(201);
    const reservePayload = (await reserveRes.json()) as {
      reservation: Record<string, unknown> & { id: string; signedUrl: string };
    };
    const { reservation } = reservePayload;
    // P0 PR #385: jamás exponer `quarantinePath` en la respuesta JSON.
    expect("quarantinePath" in reservation).toBe(false);
    expect(JSON.stringify(reservePayload)).not.toContain("quarantine/");
    expect(reservation.signedUrl).toContain(`/api/media/brands?workspaceId=${WS_ID}&reservationId=${reservation.id}`);
    const quarantinePath = `quarantine/${WS_ID}/media/${reservation.id}`;

    // 2. PUT a cuarentena -> 200
    const putRes = await uploadQuarantine(
      new Request(`${HOST}${reservation.signedUrl}`, {
        method: "PUT",
        headers: { origin: HOST, "content-type": "video/mp4", "content-length": String(mp4Bytes.length) },
        body: new Uint8Array(mp4Bytes),
      }),
    );
    expect(putRes.status).toBe(200);
    expect(await storage.get(quarantinePath)).not.toBeNull();

    // 3. Commit -> 201, promueve a finalPath, limpia cuarentena y NO expone `objectPath` en JSON.
    const commitRes = await mutateMedia(
      new Request(`${HOST}/api/media/brands`, {
        method: "POST",
        headers: { origin: HOST, "content-type": "application/json" },
        body: JSON.stringify({ op: "commit", workspaceId: WS_ID, reservationId: reservation.id, tags: ["lanzamiento"] }),
      }),
    );
    expect(commitRes.status).toBe(201);
    const commitPayload = (await commitRes.json()) as { asset: Record<string, unknown> & { id: string; url: string; tags: string[] } };
    const { asset } = commitPayload;
    expect("objectPath" in asset).toBe(false);
    expect(JSON.stringify(commitPayload)).not.toContain(`media/${WS_ID}/`);
    expect(asset.id).toBe(reservation.id);
    expect(asset.url).toBe(`/api/media/brands/${reservation.id}?workspaceId=${WS_ID}`);
    expect(asset.tags).toEqual(["lanzamiento"]);
    const finalPath = `media/${WS_ID}/${asset.id}`;
    expect(await storage.get(finalPath)).not.toBeNull();
    expect(await storage.get(quarantinePath)).toBeNull();

    // 4. GET listado -> 200 con uso de cuota real
    const listRes = await listMedia(new Request(`${HOST}/api/media/brands?workspaceId=${WS_ID}`));
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { assets: Array<{ id: string }>; usage: { usedBytes: number; assetCount: number } };
    expect(listBody.assets.map((a) => a.id)).toEqual([asset.id]);
    expect(listBody.usage.usedBytes).toBe(mp4Bytes.length);
    expect(listBody.usage.assetCount).toBe(1);

    // 5. GET 200 OK completo en streaming
    const fullRes = await getMediaBinary(
      new Request(`${HOST}/api/media/brands/${asset.id}?workspaceId=${WS_ID}`),
      { params: Promise.resolve({ assetId: asset.id }) },
    );
    expect(fullRes.status).toBe(200);
    expect(fullRes.headers.get("content-type")).toBe("video/mp4");
    expect(fullRes.headers.get("cache-control")).toBe("private, no-store");
    expect(fullRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(fullRes.headers.get("content-security-policy")).toBe("sandbox");
    expect(fullRes.headers.get("accept-ranges")).toBe("bytes");
    expect(fullRes.headers.get("content-length")).toBe(String(mp4Bytes.length));
    expect(fullRes.headers.get("content-disposition")).toContain("inline");
    expect(new Uint8Array(await fullRes.arrayBuffer())).toEqual(mp4Bytes);

    // 6. GET 206 Partial Content con offset > 0 (verifica cabecera 0..23 antes de responder!)
    const partialRes = await getMediaBinary(
      new Request(`${HOST}/api/media/brands/${asset.id}?workspaceId=${WS_ID}`, {
        headers: { range: "bytes=32-47" },
      }),
      { params: Promise.resolve({ assetId: asset.id }) },
    );
    expect(partialRes.status).toBe(206);
    expect(partialRes.headers.get("content-range")).toBe(`bytes 32-47/${mp4Bytes.length}`);
    expect(partialRes.headers.get("content-length")).toBe("16");
    expect(partialRes.headers.get("content-security-policy")).toBe("sandbox");
    expect(new Uint8Array(await partialRes.arrayBuffer())).toEqual(mp4Bytes.subarray(32, 48));

    // 7. GET 416 Range Not Satisfiable
    const oobRes = await getMediaBinary(
      new Request(`${HOST}/api/media/brands/${asset.id}?workspaceId=${WS_ID}`, {
        headers: { range: `bytes=${mp4Bytes.length + 50}-` },
      }),
      { params: Promise.resolve({ assetId: asset.id }) },
    );
    expect(oobRes.status).toBe(416);
    expect(oobRes.headers.get("content-range")).toBe(`bytes */${mp4Bytes.length}`);

    // 8. Si el binario en R2 fue manipulado con otra firma, incluso un Range con offset > 0 se rechaza con 404!
    await storage.put(finalPath, asciiBytes("<html>not a video at all, padded past 64 bytes for range check!!!!</html>"), {
      contentType: "video/mp4",
    });
    const spoofedRange = await getMediaBinary(
      new Request(`${HOST}/api/media/brands/${asset.id}?workspaceId=${WS_ID}`, {
        headers: { range: "bytes=32-47" },
      }),
      { params: Promise.resolve({ assetId: asset.id }) },
    );
    expect(spoofedRange.status).toBe(404);
  });

  it("respeta orden estricto D1 -> R2 en DELETE real: aborta 409 sin tocar R2 en pieza protegida y tolera fallo transitorio R2 tras commit D1", async () => {
    const mp4Bytes = makeSampleMp4();
    const reserveRes = await mutateMedia(
      new Request(`${HOST}/api/media/brands`, {
        method: "POST",
        headers: { origin: HOST, "content-type": "application/json" },
        body: JSON.stringify({ op: "reserve", workspaceId: WS_ID, fileName: "protegido.mp4", mimeType: "video/mp4", byteSize: mp4Bytes.length }),
      }),
    );
    const { reservation } = (await reserveRes.json()) as { reservation: { id: string; signedUrl: string } };
    await uploadQuarantine(
      new Request(`${HOST}${reservation.signedUrl}`, {
        method: "PUT",
        headers: { origin: HOST, "content-type": "video/mp4", "content-length": String(mp4Bytes.length) },
        body: new Uint8Array(mp4Bytes),
      }),
    );
    const commitRes = await mutateMedia(
      new Request(`${HOST}/api/media/brands`, {
        method: "POST",
        headers: { origin: HOST, "content-type": "application/json" },
        body: JSON.stringify({ op: "commit", workspaceId: WS_ID, reservationId: reservation.id }),
      }),
    );
    const { asset } = (await commitRes.json()) as { asset: { id: string } };
    const finalPath = `media/${WS_ID}/${asset.id}`;

    // Vinculamos el activo a una pieza `workspace` vacía y la aprobamos: D1 debe bloquear DELETE con 409 (`brand_media_asset_protected`).
    const pieceRes = await createContentPieceAction(WS_ID, {
      title: "Pieza protegida solo medio",
      plannedDate: "2026-12-20",
      visibility: "workspace",
    });
    expect(pieceRes.ok).toBe(true);
    if (!pieceRes.ok) throw new Error(pieceRes.message);
    const attachRes = await attachPieceMediaAction(WS_ID, { pieceId: pieceRes.data.id, assetId: asset.id });
    expect(attachRes.ok).toBe(true);
    await transitionContentPieceStatusAction(WS_ID, { pieceId: pieceRes.data.id, status: "borrador" });
    await transitionContentPieceStatusAction(WS_ID, { pieceId: pieceRes.data.id, status: "revision" });
    const approved = await transitionContentPieceStatusAction(WS_ID, { pieceId: pieceRes.data.id, status: "aprobada" });
    expect(approved.ok).toBe(true);

    const deleteSpy = vi.spyOn(storage, "delete");
    const protectedDel = await deleteMedia(
      new Request(`${HOST}/api/media/brands/${asset.id}?workspaceId=${WS_ID}`, {
        method: "DELETE",
        headers: { origin: HOST },
      }),
      { params: Promise.resolve({ assetId: asset.id }) },
    );
    expect(protectedDel.status).toBe(409);
    expect(deleteSpy).not.toHaveBeenCalled();
    expect(await storage.get(finalPath)).not.toBeNull();

    // Regresamos la pieza a `revision` y simulamos fallo transitorio de R2 tras commit D1: responde 200 y el registro ya no existe en D1.
    await transitionContentPieceStatusAction(WS_ID, { pieceId: pieceRes.data.id, status: "revision" });
    deleteSpy.mockRejectedValueOnce(new Error("R2 transient failure"));
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const okDel = await deleteMedia(
      new Request(`${HOST}/api/media/brands/${asset.id}?workspaceId=${WS_ID}`, {
        method: "DELETE",
        headers: { origin: HOST },
      }),
      { params: Promise.resolve({ assetId: asset.id }) },
    );
    expect(okDel.status).toBe(200);
    expect(deleteSpy).toHaveBeenCalledWith(finalPath);
    expect(consoleSpy).toHaveBeenCalled();
    const listAfter = (await (await listMedia(new Request(`${HOST}/api/media/brands?workspaceId=${WS_ID}`))).json()) as {
      assets: unknown[];
    };
    expect(listAfter.assets).toEqual([]);
  });

  it("habilita vínculos de todos con brandId/pieceId solo con piloto activo y los rechaza fuera del piloto", async () => {
    const brandRes = await createBrandAction(WS_ID, { name: "Marca Todo", visibility: "workspace" });
    expect(brandRes.ok).toBe(true);
    if (!brandRes.ok) throw new Error(brandRes.message);
    const pieceRes = await createContentPieceAction(WS_ID, {
      brandId: brandRes.data.id,
      title: "Pieza vinculada",
      plannedDate: "2026-12-20",
      visibility: "workspace",
    });
    expect(pieceRes.ok).toBe(true);
    if (!pieceRes.ok) throw new Error(pieceRes.message);

    // Con piloto activo, el pendiente se vincula a marca y pieza.
    const linked = await createTodoAction(
      { title: "Aprobar artes", brandId: brandRes.data.id, pieceId: pieceRes.data.id, visibility: "workspace" },
      WS_ID,
    );
    expect(linked.brandId).toBe(brandRes.data.id);
    expect(linked.pieceId).toBe(pieceRes.data.id);

    // Con piloto apagado, cualquier intento de vincular brandId/pieceId se rechaza.
    process.env.HUBLY_CONTENT_PILOT_WORKSPACE_IDS = "";
    await expect(
      createTodoAction({ title: "Sin piloto", brandId: brandRes.data.id, visibility: "workspace" }, WS_ID),
    ).rejects.toThrow(/no está disponible/);
  });

  it("cierra hallazgos P0/P1/P2 de revisión PR 385: doble commit concurrente, payloads maliciosos, purga perezosa segura y exportación /api/contenido real en D1", async () => {
    const mp4Bytes = makeSampleMp4();

    // 1. P1: payloads con objetos `{toString: null}` o `fileName: ""` devuelven 400 limpio con cabeceras privadas (nunca 500).
    const hostilePayload = await mutateMedia(
      new Request(`${HOST}/api/media/brands`, {
        method: "POST",
        headers: { origin: HOST, "content-type": "application/json" },
        body: JSON.stringify({ op: "reserve", workspaceId: { toString: null } }),
      }),
    );
    expect(hostilePayload.status).toBe(400);
    expect(hostilePayload.headers.get("cache-control")).toBe("private, no-store");

    const emptyFileName = await mutateMedia(
      new Request(`${HOST}/api/media/brands`, {
        method: "POST",
        headers: { origin: HOST, "content-type": "application/json" },
        body: JSON.stringify({ op: "reserve", workspaceId: WS_ID, fileName: "   ", mimeType: "video/mp4", byteSize: 100 }),
      }),
    );
    expect(emptyFileName.status).toBe(400);

    // 2. P1: un viewer intentando reservar recibe 403 SIN ejecutar purga en R2; y la purga perezosa jamás borra `media/`.
    const preservedFinalKey = `media/${WS_ID}/${randomUUID()}`;
    await storage.put(preservedFinalKey, mp4Bytes, { contentType: "video/mp4" });
    const expiredId = randomUUID();
    const expiredQKey = `quarantine/${WS_ID}/media/${expiredId}`;
    await storage.put(expiredQKey, mp4Bytes, { contentType: "video/mp4" });
    await d1.binding
      .prepare(
        "INSERT INTO brand_media_reservations (id, workspace_id, author_id, visibility, file_name, mime_type, byte_size, quarantine_path, final_path, expires_at, created_at) VALUES (?, ?, ?, 'workspace', 'old.mp4', 'video/mp4', ?, ?, ?, '2020-01-01T00:00:00.000Z', '2019-12-31T23:45:00.000Z')",
      )
      .bind(expiredId, WS_ID, OWNER_ID, mp4Bytes.length, expiredQKey, `media/${WS_ID}/${expiredId}`)
      .run();
    const deleteManySpy = vi.spyOn(storage, "deleteMany");
    asUser(VIEWER_ID, "viewer@hubly.mx");
    const viewerRes = await mutateMedia(
      new Request(`${HOST}/api/media/brands`, {
        method: "POST",
        headers: { origin: HOST, "content-type": "application/json" },
        body: JSON.stringify({ op: "reserve", workspaceId: WS_ID, fileName: "v.mp4", mimeType: "video/mp4", byteSize: mp4Bytes.length }),
      }),
    );
    expect(viewerRes.status).toBe(403);
    expect(deleteManySpy).not.toHaveBeenCalled();

    // Al reservar como owner, solo se purga `quarantine/...` vencido y se conserva cualquier objeto en `media/`.
    asUser(OWNER_ID, "owner@hubly.mx");
    const resvRes = await mutateMedia(
      new Request(`${HOST}/api/media/brands`, {
        method: "POST",
        headers: { origin: HOST, "content-type": "application/json" },
        body: JSON.stringify({ op: "reserve", workspaceId: WS_ID, fileName: "race.mp4", mimeType: "video/mp4", byteSize: mp4Bytes.length }),
      }),
    );
    expect(resvRes.status).toBe(201);
    expect(await storage.get(expiredQKey)).toBeNull();
    expect(await storage.get(preservedFinalKey)).not.toBeNull();
    const { reservation } = (await resvRes.json()) as { reservation: { id: string; signedUrl: string } };

    // 3. P0: carrera de doble `commit` concurrente -> uno 201 y el otro 409 (nunca 500), sin borrar finalPath ni la fila D1.
    await uploadQuarantine(
      new Request(`${HOST}${reservation.signedUrl}`, {
        method: "PUT",
        headers: { origin: HOST, "content-type": "video/mp4", "content-length": String(mp4Bytes.length) },
        body: new Uint8Array(mp4Bytes),
      }),
    );
    const commitReq = () =>
      mutateMedia(
        new Request(`${HOST}/api/media/brands`, {
          method: "POST",
          headers: { origin: HOST, "content-type": "application/json" },
          body: JSON.stringify({ op: "commit", workspaceId: WS_ID, reservationId: reservation.id, tags: ["carrera"] }),
        }),
      );
    const [c1, c2] = await Promise.all([commitReq(), commitReq()]);
    const statuses = [c1.status, c2.status].sort((a, b) => a - b);
    expect(statuses[0]).toBe(201);
    expect([404, 409]).toContain(statuses[1]);
    expect(await storage.get(`media/${WS_ID}/${reservation.id}`)).not.toBeNull();

    // 4. P2: `deleteBrandMediaAssetAction` con input inválido devuelve VALIDATION (no INTERNAL).
    const badDelAction = await deleteBrandMediaAssetAction(WS_ID, null as unknown as { assetId: string });
    expect(badDelAction).toMatchObject({ ok: false, code: "VALIDATION" });

    // 5. P2: `createTodoFromNoteAction` propaga `brandId` con piloto activo.
    const brandRes = await createBrandAction(WS_ID, { name: "Marca Export Real", visibility: "workspace" });
    if (!brandRes.ok) throw new Error(brandRes.message);
    const note = await createNoteAction({ title: "Nota campaña", content: "Ideas", visibility: "workspace" }, WS_ID);
    const todoFromNote = await createTodoFromNoteAction(
      note.id,
      { title: "Seguimiento", brandId: brandRes.data.id, visibility: "workspace" },
      WS_ID,
    );
    expect(todoFromNote.brandId).toBe(brandRes.data.id);

    // 6. P2: exportación REAL `/api/contenido` sobre D1 (sin mocks) incluye `body`, `mediaByPiece` sin `objectPath` y solo comentarios activos.
    const pieceRes = await createContentPieceAction(WS_ID, {
      brandId: brandRes.data.id,
      title: "Pieza export real",
      body: "Copy real en D1",
      plannedDate: "2026-12-22",
      visibility: "workspace",
    });
    if (!pieceRes.ok) throw new Error(pieceRes.message);
    await attachPieceMediaAction(WS_ID, { pieceId: pieceRes.data.id, assetId: reservation.id });
    const keptComment = await createContentCommentAction(WS_ID, { pieceId: pieceRes.data.id, body: "Comentario visible" });
    const removedComment = await createContentCommentAction(WS_ID, { pieceId: pieceRes.data.id, body: "Comentario borrado" });
    if (!keptComment.ok || !removedComment.ok) throw new Error("No se crearon comentarios");
    await deleteContentCommentAction(WS_ID, { pieceId: pieceRes.data.id, commentId: removedComment.data.id });

    const exportJsonRes = await exportContent(new Request(`${HOST}/api/contenido?workspaceId=${WS_ID}&format=json`));
    expect(exportJsonRes.status).toBe(200);
    const exportJsonText = await exportJsonRes.text();
    expect(exportJsonText).not.toContain("objectPath");
    expect(exportJsonText).not.toContain(`media/${WS_ID}/`);
    expect(exportJsonText).toContain("Copy real en D1");
    expect(exportJsonText).toContain("Comentario visible");
    expect(exportJsonText).not.toContain("Comentario borrado");

    const exportMdRes = await exportContent(new Request(`${HOST}/api/contenido?workspaceId=${WS_ID}&format=md`));
    expect(exportMdRes.status).toBe(200);
    const exportMd = await exportMdRes.text();
    expect(exportMd).toContain("Copy real en D1");
    expect(exportMd).toContain("race.mp4 (video/mp4");
    expect(exportMd).toContain("Comentario visible");
    expect(exportMd).not.toContain("Comentario borrado");
  });
});
