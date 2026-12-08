import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { POST as submitDecisionRoute } from "../src/app/api/aprobacion/decision/route";
import { GET as getPublicMediaRoute } from "../src/app/api/aprobacion/media/[linkId]/[assetId]/route";
import { POST as viewPortalRoute } from "../src/app/api/aprobacion/ver/route";
import { GET as exportContentRoute } from "../src/app/api/contenido/route";
import {
  issueApprovalLinkAction,
  listApprovalLinksAction,
  listPieceApprovalDecisionsAction,
  loadHubApprovalSummaryAction,
  revokeApprovalLinkAction,
  withdrawPieceFromApprovalAction,
} from "../src/actions/approval";
import {
  rescheduleContentPieceAction,
  transitionContentPieceStatusAction,
  updateContentPieceAction,
} from "../src/actions/content";
import {
  createInMemoryEmailAdapterForTests,
  createInMemoryStorageAdapterForTests,
  setCloudflareEnvForTests,
  setD1DatabaseForTests,
  setEmailPortForTests,
  setSessionResolverForTests,
  setStoragePortForTests,
  setTurnstileVerifierForTests,
} from "../src/server/composition";
import {
  APPROVAL_LINK_UNAVAILABLE_MESSAGE,
  setApprovalPublicClockForTests,
  setApprovalRateLimiterForTests,
} from "../src/server/composition/approval-public";
import { setApprovalEmailRateLimiterForTests } from "../src/server/composition/approval-team";
import { createTestD1Database, seedTestUser, type TestD1Handle } from "./helpers/test-d1";

const HOST = "https://hubly.mx";
const WS_A = "11111111-1111-4111-8111-111111111101";
const WS_B = "11111111-1111-4111-8111-111111111102";
const OWNER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const ADMIN_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
const EDITOR_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3";
const VIEWER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4";
const OUTSIDER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5";
const BRAND_1 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";
const BRAND_2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2";

// PNG mínimo válido de 1×1 píxel (magic bytes + IHDR + IDAT + IEND).
const SAMPLE_PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41,
  0x54, 0x08, 0xd7, 0x63, 0xf8, 0xff, 0xff, 0x3f,
  0x00, 0x05, 0xfe, 0x02, 0xfe, 0xdc, 0xcc, 0x59,
  0xe7, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
]);

const prevAllowlist = process.env.HUBLY_CONTENT_PILOT_WORKSPACE_IDS;

function expectPublicSecurityHeaders(res: Response) {
  expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  expect(res.headers.get("cache-control")).toBe("private, no-store");
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  expect(res.headers.get("set-cookie")).toBeNull();
}

function makePost(path: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`${HOST}${path}`, {
    method: "POST",
    headers: {
      origin: HOST,
      "content-type": "application/json",
      "cf-connecting-ip": "198.51.100.10",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("Portal público de aprobación del cliente, acciones del equipo y exportación (ADR 0018 PR 4)", () => {
  let d1: TestD1Handle;
  let storage: ReturnType<typeof createInMemoryStorageAdapterForTests>;

  const asUser = (userId: string, email: string) => {
    setSessionResolverForTests(async () => ({
      claims: { sub: userId, email, role: "authenticated" },
      email,
      emailVerified: true,
      displayName: email.split("@")[0] ?? "Usuario",
      workspaceName: "Agencia A",
    }));
  };

  async function seedPiece(opts: {
    workspaceId?: string;
    brandId?: string | null;
    title?: string;
    body?: string;
    brief?: string;
    campaign?: string;
    status?: string;
    withMedia?: boolean;
  } = {}): Promise<{ pieceId: string; assetId?: string; objectPath?: string }> {
    const ws = opts.workspaceId ?? WS_A;
    const pieceId = randomUUID();
    const ts = new Date().toISOString();
    await d1.binding
      .prepare(
        `INSERT INTO content_pieces (
           id, workspace_id, brand_id, created_by, title, brief, body, campaign, channel,
           planned_date, planned_time, assignee_id, status, visibility, version, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'instagram', '2026-12-20', '10:00', ?, ?, 'workspace', 1, ?, ?)`,
      )
      .bind(
        pieceId,
        ws,
        opts.brandId === undefined ? BRAND_1 : opts.brandId,
        OWNER_ID,
        opts.title ?? "Lanzamiento de invierno",
        opts.brief ?? "Brief interno confidencial",
        opts.body ?? "Descubre el nuevo menú de temporada.",
        opts.campaign ?? "Campaña secreta Q4",
        EDITOR_ID,
        opts.status ?? "revision",
        ts,
        ts,
      )
      .run();

    // Comentario interno que jamás debe filtrarse al cliente externo.
    await d1.binding
      .prepare(
        `INSERT INTO content_piece_comments (id, workspace_id, piece_id, author_id, body, created_at)
         VALUES (?, ?, ?, ?, 'Comentario interno solo equipo', ?)`,
      )
      .bind(randomUUID(), ws, pieceId, EDITOR_ID, ts)
      .run();

    if (!opts.withMedia) return { pieceId };

    const assetId = randomUUID();
    const objectPath = `media/${ws}/${assetId}.png`;
    await storage.put(objectPath, SAMPLE_PNG, { contentType: "image/png" });
    await d1.binding.batch([
      d1.binding
        .prepare(
          `INSERT INTO brand_media_assets (
             id, workspace_id, brand_id, created_by, visibility, file_name, mime_type, byte_size,
             width, height, tags_json, object_path, created_at, updated_at
           ) VALUES (?, ?, ?, ?, 'workspace', 'portada.png', 'image/png', ?, 1, 1, '[]', ?, ?, ?)`,
        )
        .bind(assetId, ws, opts.brandId === undefined ? BRAND_1 : opts.brandId, OWNER_ID, SAMPLE_PNG.byteLength, objectPath, ts, ts),
      d1.binding
        .prepare(
          `INSERT INTO content_piece_media (workspace_id, piece_id, asset_id, position, created_at)
           VALUES (?, ?, ?, 0, ?)`,
        )
        .bind(ws, pieceId, assetId, ts),
    ]);
    return { pieceId, assetId, objectPath };
  }

  beforeEach(async () => {
    vi.restoreAllMocks();
    d1 = createTestD1Database();
    storage = createInMemoryStorageAdapterForTests();
    setD1DatabaseForTests(d1.binding);
    setStoragePortForTests(storage);
    setCloudflareEnvForTests(null);
    setApprovalRateLimiterForTests(null);
    setApprovalEmailRateLimiterForTests(null);
    setApprovalPublicClockForTests(null);
    setTurnstileVerifierForTests(null);
    setEmailPortForTests(null);
    process.env.HUBLY_CONTENT_PILOT_WORKSPACE_IDS = WS_A;

    seedTestUser(d1, { id: OWNER_ID, email: "owner@hubly.mx", name: "Owner" });
    seedTestUser(d1, { id: ADMIN_ID, email: "admin@hubly.mx", name: "Admin" });
    seedTestUser(d1, { id: EDITOR_ID, email: "editor@hubly.mx", name: "Editor" });
    seedTestUser(d1, { id: VIEWER_ID, email: "viewer@hubly.mx", name: "Viewer" });
    seedTestUser(d1, { id: OUTSIDER_ID, email: "outsider@hubly.mx", name: "Outsider" });

    const ts = new Date().toISOString();
    await d1.binding.batch([
      d1.binding.prepare("INSERT INTO workspaces (id, name, slug, kind, created_at, updated_at) VALUES (?, 'Agencia A', 'agencia-a', 'agency', ?, ?)").bind(WS_A, ts, ts),
      d1.binding.prepare("INSERT INTO workspaces (id, name, slug, kind, created_at, updated_at) VALUES (?, 'Agencia B', 'agencia-b', 'agency', ?, ?)").bind(WS_B, ts, ts),
      d1.binding.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)").bind(WS_A, OWNER_ID, ts),
      d1.binding.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'admin', ?)").bind(WS_A, ADMIN_ID, ts),
      d1.binding.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'editor', ?)").bind(WS_A, EDITOR_ID, ts),
      d1.binding.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'viewer', ?)").bind(WS_A, VIEWER_ID, ts),
      d1.binding.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)").bind(WS_B, OUTSIDER_ID, ts),
      d1.binding.prepare("INSERT INTO brands (id, workspace_id, created_by, name, color, visibility, created_at, updated_at) VALUES (?, ?, ?, 'Café Aurora', 'arena', 'workspace', ?, ?)").bind(BRAND_1, WS_A, OWNER_ID, ts, ts),
      d1.binding.prepare("INSERT INTO brands (id, workspace_id, created_by, name, color, visibility, created_at, updated_at) VALUES (?, ?, ?, 'Taller Norte', 'verde', 'workspace', ?, ?)").bind(BRAND_2, WS_A, OWNER_ID, ts, ts),
    ]);
    asUser(OWNER_ID, "owner@hubly.mx");
  });

  afterEach(() => {
    setApprovalRateLimiterForTests(null);
    setApprovalEmailRateLimiterForTests(null);
    setApprovalPublicClockForTests(null);
    setTurnstileVerifierForTests(null);
    setEmailPortForTests(null);
    setCloudflareEnvForTests(null);
    setStoragePortForTests(null);
    setD1DatabaseForTests(null);
    setSessionResolverForTests(null);
    d1.close();
    if (prevAllowlist === undefined) delete process.env.HUBLY_CONTENT_PILOT_WORKSPACE_IDS;
    else process.env.HUBLY_CONTENT_PILOT_WORKSPACE_IDS = prevAllowlist;
  });

  it("flujo completo de ver, medios firmados (200/206/416/403/404), decidir (aprobada y cambios) y exportación /api/contenido", async () => {
    const p1 = await seedPiece({ title: "Reel Café", body: "Copy 1 para cliente", withMedia: true });
    const p2 = await seedPiece({ title: "Carrusel Café", body: "Copy 2 para cliente" });
    const pBrand2 = await seedPiece({ brandId: BRAND_2, title: "Pieza otra marca", body: "Copy otra marca" });

    // Emitir enlace desde acción del equipo (owner).
    const issued = await issueApprovalLinkAction(WS_A, {
      pieceIds: [p1.pieceId, p2.pieceId],
      ttlDays: 7,
      label: "Entrega Semana 1",
    });
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;
    const rawToken = issued.data.approvalPath.split("#")[1]!;
    expect(rawToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(issued.data.approvalUrl).toContain(`/aprobar#${rawToken}`);
    expect(JSON.stringify(issued.data.link)).not.toContain(rawToken);
    expect(JSON.stringify(issued.data.link)).not.toContain("tokenHash");
    expect(JSON.stringify(issued.data.link)).not.toContain("token_hash");

    // Emitir enlace en Marca 2 para comprobar aislamiento en exportación filtrada por marca.
    const issuedB2 = await issueApprovalLinkAction(WS_A, {
      pieceIds: [pBrand2.pieceId],
      ttlDays: 7,
      label: "Entrega Marca 2",
    });
    expect(issuedB2.ok).toBe(true);

    // 1. POST /api/aprobacion/ver (incluso con cookie de sesión interna: sin Set-Cookie y datos mínimos).
    const verRes = await viewPortalRoute(
      makePost("/api/aprobacion/ver", { token: rawToken }, { cookie: "better-auth.session_token=interna" }),
    );
    expect(verRes.status).toBe(200);
    expectPublicSecurityHeaders(verRes);
    const verJson = (await verRes.json()) as {
      linkId: string;
      workspaceName: string;
      brand: { name: string; color: string } | null;
      label: string | null;
      pieces: Array<{
        id: string;
        title: string;
        body: string;
        media: Array<{ assetId: string; url: string }>;
      }>;
    };
    expect(verJson.workspaceName).toBe("Agencia A");
    expect(verJson.brand).toEqual({ name: "Café Aurora", color: "arena" });
    expect(verJson.label).toBe("Entrega Semana 1");
    expect(verJson.pieces).toHaveLength(2);

    const rawVerText = JSON.stringify(verJson);
    expect(rawVerText).not.toContain("Brief interno confidencial");
    expect(rawVerText).not.toContain("Campaña secreta Q4");
    expect(rawVerText).not.toContain("Comentario interno solo equipo");
    expect(rawVerText).not.toContain(WS_A);
    expect(rawVerText).not.toContain(OWNER_ID);
    expect(rawVerText).not.toContain(EDITOR_ID);
    expect(rawVerText).not.toContain(p1.objectPath!);
    expect(rawVerText).not.toContain(rawToken);
    expect(rawVerText).not.toContain("token_hash");

    // 2. GET /api/aprobacion/media/[linkId]/[assetId] con URL firmada: 200, 206, 416, firma alterada 403, caducada 403.
    const signedUrl = verJson.pieces.find((p) => p.id === p1.pieceId)!.media[0]!.url;
    expect(signedUrl).toContain(`/api/aprobacion/media/${verJson.linkId}/${p1.assetId}?exp=`);
    const mediaParams = Promise.resolve({ linkId: verJson.linkId, assetId: p1.assetId! });

    const mediaFull = await getPublicMediaRoute(new Request(`${HOST}${signedUrl}`), { params: mediaParams });
    expect(mediaFull.status).toBe(200);
    expectPublicSecurityHeaders(mediaFull);
    expect(mediaFull.headers.get("content-security-policy")).toBe("sandbox");
    expect(mediaFull.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(mediaFull.headers.get("accept-ranges")).toBe("bytes");
    expect(mediaFull.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await mediaFull.arrayBuffer())).toEqual(SAMPLE_PNG);

    // Range 206 Partial Content
    const mediaPartial = await getPublicMediaRoute(
      new Request(`${HOST}${signedUrl}`, { headers: { range: "bytes=0-15" } }),
      { params: mediaParams },
    );
    expect(mediaPartial.status).toBe(206);
    expectPublicSecurityHeaders(mediaPartial);
    expect(mediaPartial.headers.get("content-range")).toBe(`bytes 0-15/${SAMPLE_PNG.byteLength}`);
    expect(new Uint8Array(await mediaPartial.arrayBuffer())).toEqual(SAMPLE_PNG.subarray(0, 16));

    // Range inválido 416
    const media416 = await getPublicMediaRoute(
      new Request(`${HOST}${signedUrl}`, { headers: { range: "bytes=9999-10000" } }),
      { params: mediaParams },
    );
    expect(media416.status).toBe(416);
    expectPublicSecurityHeaders(media416);
    expect(media416.headers.get("content-range")).toBe(`bytes */${SAMPLE_PNG.byteLength}`);

    // Firma alterada -> 403
    const alteredUrl = new URL(`${HOST}${signedUrl}`);
    const origSig = alteredUrl.searchParams.get("sig")!;
    alteredUrl.searchParams.set("sig", `${origSig[0] === "A" ? "B" : "A"}${origSig.slice(1)}`);
    const mediaAltered = await getPublicMediaRoute(new Request(alteredUrl.toString()), { params: mediaParams });
    expect(mediaAltered.status).toBe(403);
    expectPublicSecurityHeaders(mediaAltered);

    // Firma caducada (+16 min) -> 403
    setApprovalPublicClockForTests(() => new Date(Date.now() + 16 * 60 * 1000));
    const mediaExpired = await getPublicMediaRoute(new Request(`${HOST}${signedUrl}`), { params: mediaParams });
    expect(mediaExpired.status).toBe(403);
    expectPublicSecurityHeaders(mediaExpired);
    setApprovalPublicClockForTests(null);

    // 3. POST /api/aprobacion/decision con Turnstile obligatorio (action = approval_decision).
    const turnstileSpy = vi.fn().mockResolvedValue({ ok: true });
    setTurnstileVerifierForTests(turnstileSpy);

    const approveRes = await submitDecisionRoute(
      makePost("/api/aprobacion/decision", {
        token: rawToken,
        pieceId: p1.pieceId,
        decision: "aprobada",
        reviewerName: "Sofía Cliente",
        comment: "Lista para publicar",
        turnstileToken: "cf-ts-ok-1",
      }),
    );
    expect(approveRes.status).toBe(200);
    expectPublicSecurityHeaders(approveRes);
    expect(turnstileSpy).toHaveBeenCalledWith({
      token: "cf-ts-ok-1",
      expectedAction: "approval_decision",
      remoteIp: "198.51.100.10",
    });
    const approveJson = (await approveRes.json()) as Record<string, unknown>;
    expect(approveJson).toEqual({
      ok: true,
      pieceId: p1.pieceId,
      pieceStatus: "aprobada",
      decision: expect.objectContaining({
        decision: "aprobada",
        reviewerName: "Sofía Cliente",
        comment: "Lista para publicar",
      }),
    });
    // Cero fuga de workspaceId ni IDs internos.
    expect(JSON.stringify(approveJson)).not.toContain(WS_A);

    // Reenvío sobre pieza ya decidida -> 409 idempotente.
    const dupRes = await submitDecisionRoute(
      makePost("/api/aprobacion/decision", {
        token: rawToken,
        pieceId: p1.pieceId,
        decision: "aprobada",
        reviewerName: "Sofía Cliente",
        turnstileToken: "cf-ts-ok-2",
      }),
    );
    expect(dupRes.status).toBe(409);
    expectPublicSecurityHeaders(dupRes);

    // Pedir cambios sin comentario -> 400; con comentario -> 200 (pasa a borrador).
    const badChanges = await submitDecisionRoute(
      makePost("/api/aprobacion/decision", {
        token: rawToken,
        pieceId: p2.pieceId,
        decision: "cambios",
        reviewerName: "Sofía Cliente",
        comment: "   ",
        turnstileToken: "cf-ts-ok-3",
      }),
    );
    expect(badChanges.status).toBe(400);
    expectPublicSecurityHeaders(badChanges);

    const changesRes = await submitDecisionRoute(
      makePost("/api/aprobacion/decision", {
        token: rawToken,
        pieceId: p2.pieceId,
        decision: "cambios",
        reviewerName: "Sofía Cliente",
        comment: "Ajustar el horario a las 18:00",
        turnstileToken: "cf-ts-ok-4",
      }),
    );
    expect(changesRes.status).toBe(200);
    expect((await changesRes.json()) as { pieceStatus: string }).toMatchObject({ pieceStatus: "borrador" });

    // 4. Exportación /api/contenido (JSON y MD) con decisiones y metadatos de enlaces, sin token_hash ni URLs firmadas.
    const exportJsonRes = await exportContentRoute(
      new Request(`${HOST}/api/contenido?workspaceId=${WS_A}&format=json&brandId=${BRAND_1}`),
    );
    expect(exportJsonRes.status).toBe(200);
    const exportJsonText = await exportJsonRes.text();
    const exportJson = JSON.parse(exportJsonText) as {
      approvalDecisionsByPiece: Record<string, Array<{ reviewerName: string; decision: string }>>;
      approvalLinks: Array<{ id: string; label: string | null }>;
    };
    expect(exportJson.approvalDecisionsByPiece[p1.pieceId]).toHaveLength(1);
    expect(exportJson.approvalDecisionsByPiece[p2.pieceId]).toHaveLength(1);
    // Aislamiento de filtro por marca: solo incluye el enlace de Café Aurora, jamás el de Taller Norte.
    expect(exportJson.approvalLinks.map((l) => l.label)).toEqual(["Entrega Semana 1"]);
    expect(exportJsonText).not.toContain("token_hash");
    expect(exportJsonText).not.toContain("tokenHash");
    expect(exportJsonText).not.toContain(rawToken);
    expect(exportJsonText).not.toContain("/api/aprobacion/media");
    expect(exportJsonText).not.toContain(p1.objectPath!);

    const exportMdRes = await exportContentRoute(
      new Request(`${HOST}/api/contenido?workspaceId=${WS_A}&format=md&brandId=${BRAND_1}`),
    );
    expect(exportMdRes.status).toBe(200);
    const exportMd = await exportMdRes.text();
    expect(exportMd).toContain("Aprobada por cliente");
    expect(exportMd).toContain("#### Decisiones del cliente");
    expect(exportMd).toContain("Sofía Cliente — Aprobada: Lista para publicar");
    expect(exportMd).toContain("Sofía Cliente — Cambios pedidos: Ajustar el horario a las 18:00");
    expect(exportMd).toContain("## Enlaces de aprobación");
    expect(exportMd).toContain("**Entrega Semana 1**");
    expect(exportMd).not.toContain("Entrega Marca 2");
    expect(exportMd).not.toContain("token_hash");
    expect(exportMd).not.toContain(rawToken);
    expect(exportMd).not.toContain("/api/aprobacion/media");

    // 5. Revocar el enlace corta el acceso a medios firmados aunque la firma HMAC siga vigente (-> 404).
    const revokeRes = await revokeApprovalLinkAction(WS_A, { linkId: verJson.linkId });
    expect(revokeRes.ok).toBe(true);
    const mediaAfterRevoke = await getPublicMediaRoute(new Request(`${HOST}${signedUrl}`), { params: mediaParams });
    expect(mediaAfterRevoke.status).toBe(404);
    expectPublicSecurityHeaders(mediaAfterRevoke);
  });

  it("aplica CSRF (403), JSON (415), 404 uniforme sin oráculo, Turnstile previo a D1 y APPROVAL_LIMITER (429 / fail-closed 503)", async () => {
    const p1 = await seedPiece({ title: "Pieza seguridad", body: "Copy seguridad" });
    const issued = await issueApprovalLinkAction(WS_A, { pieceIds: [p1.pieceId], ttlDays: 7 });
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;
    const rawToken = issued.data.approvalPath.split("#")[1]!;
    const linkId = issued.data.link.id;

    // CSRF mismo origen y Content-Type JSON en ambos POST.
    for (const [path, handler] of [
      ["/api/aprobacion/ver", viewPortalRoute],
      ["/api/aprobacion/decision", submitDecisionRoute],
    ] as const) {
      const noOrigin = await handler(
        new Request(`${HOST}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }),
      );
      expect(noOrigin.status, path).toBe(403);
      expectPublicSecurityHeaders(noOrigin);

      const badOrigin = await handler(makePost(path, {}, { origin: "https://evil.example" }));
      expect(badOrigin.status, path).toBe(403);
      expectPublicSecurityHeaders(badOrigin);

      const badType = await handler(makePost(path, "{}", { "content-type": "text/plain" }));
      expect(badType.status, path).toBe(415);
      expectPublicSecurityHeaders(badType);
    }

    // 404 uniforme para token con formato inválido, inexistente, revocado y caducado.
    const badFormatRes = await viewPortalRoute(makePost("/api/aprobacion/ver", { token: "muy-corto" }));
    const nonexistentRes = await viewPortalRoute(makePost("/api/aprobacion/ver", { token: "a".repeat(43) }));
    expect(badFormatRes.status).toBe(404);
    expect(nonexistentRes.status).toBe(404);
    expect(await badFormatRes.json()).toEqual({ error: APPROVAL_LINK_UNAVAILABLE_MESSAGE });
    expect(await nonexistentRes.json()).toEqual({ error: APPROVAL_LINK_UNAVAILABLE_MESSAGE });

    // NB2 de #406: un cuerpo inválido devuelve 400 con mensaje propio en español, nunca el texto crudo de Zod.
    const missingTurnstile = await submitDecisionRoute(
      makePost("/api/aprobacion/decision", { token: rawToken, pieceId: p1.pieceId, decision: "aprobada", reviewerName: "Ana" }),
    );
    expect(missingTurnstile.status).toBe(400);
    expect(await missingTurnstile.json()).toEqual({ error: "Completa la verificación de seguridad e inténtalo de nuevo." });

    // Turnstile rechazado bloquea /decision con 403 SIN escribir nada en D1.
    setTurnstileVerifierForTests(async () => ({ ok: false, reason: "verification-failed" }));
    const blockedTurnstile = await submitDecisionRoute(
      makePost("/api/aprobacion/decision", {
        token: rawToken,
        pieceId: p1.pieceId,
        decision: "aprobada",
        reviewerName: "Bot",
        turnstileToken: "bad-ts",
      }),
    );
    expect(blockedTurnstile.status).toBe(403);
    expectPublicSecurityHeaders(blockedTurnstile);
    const decisionsAfterBot = await listPieceApprovalDecisionsAction(WS_A, p1.pieceId);
    expect(decisionsAfterBot).toEqual({ ok: true, data: [] });

    // APPROVAL_LIMITER por IP (ignora x-forwarded-for falsificado) y por link:<linkId> antes de escribir D1.
    setTurnstileVerifierForTests(async () => ({ ok: true }));
    const seenKeys: string[] = [];
    setApprovalRateLimiterForTests(({ key }) => {
      seenKeys.push(key);
      if (key === `link:${linkId}`) return { success: false };
      return { success: true };
    });

    const limitedDecision = await submitDecisionRoute(
      makePost(
        "/api/aprobacion/decision",
        {
          token: rawToken,
          pieceId: p1.pieceId,
          decision: "aprobada",
          reviewerName: "Cliente",
          turnstileToken: "ok-ts",
        },
        {
          "cf-connecting-ip": "203.0.113.55",
          "x-forwarded-for": "1.2.3.4",
        },
      ),
    );
    expect(limitedDecision.status).toBe(429);
    expect(limitedDecision.headers.get("retry-after")).toBe("60");
    expectPublicSecurityHeaders(limitedDecision);
    expect(seenKeys).toEqual(["ip:203.0.113.55", `link:${linkId}`]);
    // Confirmar que ninguna escritura ocurrió en D1 cuando link:<linkId> limitó.
    expect(await listPieceApprovalDecisionsAction(WS_A, p1.pieceId)).toEqual({ ok: true, data: [] });

    // En producción sin binding APPROVAL_LIMITER falla cerrado con 503.
    setApprovalRateLimiterForTests(null);
    setCloudflareEnvForTests({ NODE_ENV: "production", DB: d1.binding });
    const prodNoLimiter = await viewPortalRoute(makePost("/api/aprobacion/ver", { token: rawToken }));
    expect(prodNoLimiter.status).toBe(503);
    expectPublicSecurityHeaders(prodNoLimiter);
    setCloudflareEnvForTests(null);

    // Revocar enlace -> ver devuelve el mismo 404 uniforme que inexistente.
    await revokeApprovalLinkAction(WS_A, { linkId });
    const revokedRes = await viewPortalRoute(makePost("/api/aprobacion/ver", { token: rawToken }));
    expect(revokedRes.status).toBe(404);
    expect(await revokedRes.json()).toEqual({ error: APPROVAL_LINK_UNAVAILABLE_MESSAGE });
  });

  it("RBAC en acciones del equipo y transición aprobacion_cliente -> revision (editor/viewer bloqueados, sin oráculo de piloto)", async () => {
    const p1 = await seedPiece({ title: "Pieza RBAC", body: "Copy RBAC" });

    // Editor y viewer no pueden emitir enlaces.
    for (const [uid, email] of [
      [EDITOR_ID, "editor@hubly.mx"],
      [VIEWER_ID, "viewer@hubly.mx"],
    ] as const) {
      asUser(uid, email);
      const res = await issueApprovalLinkAction(WS_A, { pieceIds: [p1.pieceId], ttlDays: 7 });
      expect(res).toMatchObject({ ok: false, code: "FORBIDDEN" });
    }

    // Admin sí puede emitir.
    asUser(ADMIN_ID, "admin@hubly.mx");
    const issued = await issueApprovalLinkAction(WS_A, { pieceIds: [p1.pieceId], ttlDays: 7 });
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;

    // Editor y viewer pueden listar enlaces, decisiones y resumen de /hub, pero no revocar ni retirar.
    for (const [uid, email] of [
      [EDITOR_ID, "editor@hubly.mx"],
      [VIEWER_ID, "viewer@hubly.mx"],
    ] as const) {
      asUser(uid, email);
      const links = await listApprovalLinksAction(WS_A);
      expect(links.ok).toBe(true);
      if (links.ok) expect(links.data).toHaveLength(1);
      expect((await loadHubApprovalSummaryAction(WS_A)).ok).toBe(true);
      expect(await revokeApprovalLinkAction(WS_A, { linkId: issued.data.link.id })).toMatchObject({
        ok: false,
        code: "FORBIDDEN",
      });
      expect(await withdrawPieceFromApprovalAction(WS_A, { pieceId: p1.pieceId })).toMatchObject({
        ok: false,
        code: "FORBIDDEN",
      });
    }

    // Editor tampoco puede retirar por la vía de transición general `transitionContentPieceStatusAction`.
    asUser(EDITOR_ID, "editor@hubly.mx");
    expect(
      await transitionContentPieceStatusAction(WS_A, { pieceId: p1.pieceId, status: "revision" }),
    ).toMatchObject({ ok: false, code: "FORBIDDEN" });

    // Regresión B1 de #406 (ADR 0018 §1): el editor sí puede reprogramar y reasignar sin retirar la pieza;
    // el título sigue congelado por D1 para todos los roles.
    const rescheduled = await rescheduleContentPieceAction(WS_A, { pieceId: p1.pieceId, plannedDate: "2026-12-28" });
    expect(rescheduled).toMatchObject({ ok: true, data: { status: "aprobacion_cliente", plannedDate: "2026-12-28" } });
    expect(await updateContentPieceAction(WS_A, { pieceId: p1.pieceId, assigneeId: EDITOR_ID })).toMatchObject({
      ok: true,
      data: { status: "aprobacion_cliente", assigneeId: EDITOR_ID },
    });
    expect(await updateContentPieceAction(WS_A, { pieceId: p1.pieceId, title: "Título cambiado" })).toMatchObject({ ok: false });

    // Owner sí puede retirar y la pieza regresa a revision.
    asUser(OWNER_ID, "owner@hubly.mx");
    const withdrawn = await withdrawPieceFromApprovalAction(WS_A, { pieceId: p1.pieceId });
    expect(withdrawn.ok).toBe(true);
    if (withdrawn.ok) expect(withdrawn.data.status).toBe("revision");

    // Outsider o espacio sin piloto reciben el mismo NOT_FOUND uniforme.
    asUser(OUTSIDER_ID, "outsider@hubly.mx");
    const outsiderRes = await listApprovalLinksAction(WS_A);
    const pilotOffRes = await listApprovalLinksAction(WS_B);
    expect(outsiderRes).toEqual(pilotOffRes);
    expect(outsiderRes).toMatchObject({ ok: false, code: "NOT_FOUND" });
  });

  it("envío opcional del enlace por correo vía EmailPort: éxito, validación previa, RBAC, fallo seguro y cero secretos en logs (ADR 0018 v1.1)", async () => {
    const emailAdapter = createInMemoryEmailAdapterForTests();
    setEmailPortForTests(emailAdapter);
    const p1 = await seedPiece({ title: "Pieza con correo", body: "Copy para cliente" });
    const p2 = await seedPiece({ title: "Pieza correo fallido", body: "Copy 2 para cliente" });

    // 1. Editor y viewer no pueden emitir ni disparar envío de correo.
    for (const [uid, email] of [
      [EDITOR_ID, "editor@hubly.mx"],
      [VIEWER_ID, "viewer@hubly.mx"],
    ] as const) {
      asUser(uid, email);
      const denied = await issueApprovalLinkAction(WS_A, {
        pieceIds: [p1.pieceId],
        ttlDays: 7,
        recipientEmail: "cliente@ejemplo.com",
      });
      expect(denied).toMatchObject({ ok: false, code: "FORBIDDEN" });
    }
    expect(emailAdapter.sent).toHaveLength(0);

    // 2. Correo inválido (o inyección CRLF) se rechaza antes de escribir en D1 o enviar correo.
    asUser(OWNER_ID, "owner@hubly.mx");
    for (const badEmail of ["no-es-correo", "cliente@ejemplo.com\r\nBcc:extra@ejemplo.com"]) {
      const invalid = await issueApprovalLinkAction(WS_A, {
        pieceIds: [p1.pieceId],
        ttlDays: 7,
        recipientEmail: badEmail,
      });
      expect(invalid).toMatchObject({ ok: false, code: "VALIDATION" });
    }
    expect(emailAdapter.sent).toHaveLength(0);
    expect(await listApprovalLinksAction(WS_A)).toEqual({ ok: true, data: [] });

    // 3. Sin correo -> no envía nada y marca not_requested.
    const noEmailPiece = await seedPiece({ title: "Sin correo", body: "Copy sin correo" });
    const issuedNoEmail = await issueApprovalLinkAction(WS_A, {
      pieceIds: [noEmailPiece.pieceId],
      ttlDays: 7,
      recipientEmail: "   ",
    });
    expect(issuedNoEmail.ok).toBe(true);
    if (!issuedNoEmail.ok) return;
    expect(issuedNoEmail.data.emailDelivery).toEqual({ status: "not_requested" });
    expect(emailAdapter.sent).toHaveLength(0);

    // 4. Con correo válido -> envía enlace exacto con marca/espacio y el enlace funciona en el portal público.
    const issuedWithEmail = await issueApprovalLinkAction(WS_A, {
      pieceIds: [p1.pieceId],
      ttlDays: 7,
      label: "Entrega <diciembre>",
      recipientEmail: "  cliente@ejemplo.com  ",
    });
    expect(issuedWithEmail.ok).toBe(true);
    if (!issuedWithEmail.ok) return;
    expect(issuedWithEmail.data.emailDelivery).toEqual({
      status: "sent",
      recipientEmail: "cliente@ejemplo.com",
    });
    expect(emailAdapter.sent).toHaveLength(1);
    const sent = emailAdapter.sent[0]!;
    expect(sent.to).toBe("cliente@ejemplo.com");
    expect(sent.subject).toContain("Agencia A");
    expect(sent.subject).toContain("Café Aurora");
    expect(sent.html).toContain("Entrega &lt;diciembre&gt;");
    expect(sent.html).not.toContain("<diciembre>");
    expect(sent.html).toContain(issuedWithEmail.data.approvalUrl);
    expect(sent.text).toContain(issuedWithEmail.data.approvalUrl);

    // El correo destinatario no se persiste ni se expone en listApprovalLinksAction.
    const linksList = await listApprovalLinksAction(WS_A);
    expect(linksList.ok).toBe(true);
    expect(JSON.stringify(linksList)).not.toContain("cliente@ejemplo.com");

    // El enlace enviado por correo abre el portal público sin cuenta.
    const tokenFromEmail = issuedWithEmail.data.approvalUrl.split("#")[1]!;
    const portalRes = await viewPortalRoute(makePost("/api/aprobacion/ver", { token: tokenFromEmail }));
    expect(portalRes.status).toBe(200);

    // 5. Si EmailPort falla, devuelve igualmente el enlace único y jamás registra token ni correo en console.error.
    const secretMarker = "SECRET-EMAIL-ERR-PAYLOAD";
    setEmailPortForTests({
      send: async () => {
        const err = new Error(`fallo SMTP para fallo@ejemplo.com con ${secretMarker}`);
        (err as Error & { code?: string }).code = "ECONNRESET";
        throw err;
      },
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const issuedWhenFailed = await issueApprovalLinkAction(WS_A, {
      pieceIds: [p2.pieceId],
      ttlDays: 7,
      recipientEmail: "fallo@ejemplo.com",
    });
    expect(issuedWhenFailed.ok).toBe(true);
    if (!issuedWhenFailed.ok) return;
    expect(issuedWhenFailed.data.approvalUrl).toContain("/aprobar#");
    expect(issuedWhenFailed.data.emailDelivery).toEqual({
      status: "failed",
      recipientEmail: "fallo@ejemplo.com",
    });
    expect(errorSpy).toHaveBeenCalledWith("[aprobacion/correo] fallo al enviar enlace", {
      name: "Error",
      code: "ECONNRESET",
    });
    const logged = JSON.stringify(errorSpy.mock.calls);
    expect(logged).not.toContain("fallo@ejemplo.com");
    expect(logged).not.toContain(secretMarker);
    expect(logged).not.toContain(issuedWhenFailed.data.approvalPath);
  });

  it("anti-abuso en envíos de correo (ADR 0020): bloquea bucle emitir→revocar→reemitir en D1, limita por hash de destinatario y falla cerrado en producción", async () => {
    const emailAdapter = createInMemoryEmailAdapterForTests();
    setEmailPortForTests(emailAdapter);
    const p1 = await seedPiece({ title: "Pieza bucle", body: "Copy anti-bucle" });

    // 1. Workers Rate Limiter: comprueba claves ws/user/mail:<sha256> (jamás el correo en claro) y corta sin perder el enlace.
    const seenKeys: string[] = [];
    setApprovalEmailRateLimiterForTests({
      limit: async ({ key }) => {
        seenKeys.push(key);
        return { success: !key.startsWith("mail:to:") };
      },
    });
    const limitedByWorker = await issueApprovalLinkAction(WS_A, {
      pieceIds: [p1.pieceId],
      ttlDays: 7,
      recipientEmail: "victima@ejemplo.com",
    });
    expect(limitedByWorker.ok).toBe(true);
    if (!limitedByWorker.ok) return;
    expect(limitedByWorker.data.approvalUrl).toContain("/aprobar#");
    expect(limitedByWorker.data.emailDelivery).toEqual({
      status: "rate_limited",
      recipientEmail: "victima@ejemplo.com",
    });
    expect(emailAdapter.sent).toHaveLength(0);
    expect(seenKeys).toHaveLength(3);
    expect(seenKeys[0]).toBe(`mail:ws:${WS_A}`);
    expect(seenKeys[1]).toBe(`mail:user:${OWNER_ID}`);
    expect(seenKeys[2]).toMatch(/^mail:to:[0-9a-f]{64}$/);
    expect(JSON.stringify(seenKeys)).not.toContain("victima@ejemplo.com");
    await revokeApprovalLinkAction(WS_A, { linkId: limitedByWorker.data.link.id });

    // 2. Fail-closed en producción cuando falta el binding del limitador: no envía y devuelve `failed` (H2, no `rate_limited`).
    setApprovalEmailRateLimiterForTests(null);
    setCloudflareEnvForTests({ NODE_ENV: "production", SITE_URL: HOST, DB: d1.binding });
    const prodNoLimiter = await issueApprovalLinkAction(WS_A, {
      pieceIds: [p1.pieceId],
      ttlDays: 7,
      recipientEmail: "cliente@ejemplo.com",
    });
    setCloudflareEnvForTests(null);
    expect(prodNoLimiter.ok).toBe(true);
    if (!prodNoLimiter.ok) return;
    expect(prodNoLimiter.data.approvalUrl).toContain("/aprobar#");
    expect(prodNoLimiter.data.emailDelivery).toEqual({
      status: "failed",
      recipientEmail: "cliente@ejemplo.com",
    });
    expect(emailAdapter.sent).toHaveLength(0);
    await revokeApprovalLinkAction(WS_A, { linkId: prodNoLimiter.data.link.id });

    // 2b. Precedencia real desde el entorno Cloudflare (`AUTH_EMAIL_LIMITER ?? APPROVAL_LIMITER`) y fallo del limitador -> `failed` (H2/H3).
    const authLimiterKeys: string[] = [];
    const approvalLimiterKeys: string[] = [];
    setCloudflareEnvForTests({
      DB: d1.binding,
      AUTH_EMAIL_LIMITER: {
        limit: async ({ key }: { key: string }) => {
          authLimiterKeys.push(key);
          return { success: true };
        },
      },
      APPROVAL_LIMITER: {
        limit: async ({ key }: { key: string }) => {
          approvalLimiterKeys.push(key);
          return { success: true };
        },
      },
    });
    const usedAuthLimiter = await issueApprovalLinkAction(WS_A, {
      pieceIds: [p1.pieceId],
      ttlDays: 7,
      recipientEmail: "cf-env@ejemplo.com",
    });
    expect(usedAuthLimiter.ok).toBe(true);
    if (!usedAuthLimiter.ok) return;
    expect(usedAuthLimiter.data.emailDelivery.status).toBe("sent");
    expect(authLimiterKeys).toHaveLength(3);
    expect(approvalLimiterKeys).toHaveLength(0);
    await revokeApprovalLinkAction(WS_A, { linkId: usedAuthLimiter.data.link.id });

    // Cuando el limitador lanza error, falla cerrado sin enviar y devuelve `failed` (H2/H3).
    setCloudflareEnvForTests({
      DB: d1.binding,
      APPROVAL_LIMITER: {
        limit: async () => {
          throw new Error("worker limiter timeout");
        },
      },
    });
    const limiterThrew = await issueApprovalLinkAction(WS_A, {
      pieceIds: [p1.pieceId],
      ttlDays: 7,
      recipientEmail: "error-limiter@ejemplo.com",
    });
    setCloudflareEnvForTests(null);
    expect(limiterThrew.ok).toBe(true);
    if (!limiterThrew.ok) return;
    expect(limiterThrew.data.emailDelivery).toEqual({
      status: "failed",
      recipientEmail: "error-limiter@ejemplo.com",
    });
    expect(emailAdapter.sent).toHaveLength(1);
    await revokeApprovalLinkAction(WS_A, { linkId: limiterThrew.data.link.id });

    // 3. Regresión B1: el ciclo emitir -> revocar -> reemitir choca con la cuota móvil en D1 (10/hora en total en el espacio).
    // Ya existen 4 enlaces revocados creados hace instantes en este espacio; 6 más completan los 10 permitidos en 1 hora.
    setApprovalEmailRateLimiterForTests({ limit: async () => ({ success: true }) });
    for (let i = 0; i < 6; i += 1) {
      const okRes = await issueApprovalLinkAction(WS_A, {
        pieceIds: [p1.pieceId],
        ttlDays: 7,
        recipientEmail: `cliente${i}@ejemplo.com`,
      });
      expect(okRes.ok).toBe(true);
      if (!okRes.ok) return;
      expect(okRes.data.emailDelivery.status).toBe("sent");
      await revokeApprovalLinkAction(WS_A, { linkId: okRes.data.link.id });
    }
    expect(emailAdapter.sent).toHaveLength(7);

    // Intento #11 en la última hora (aunque todos los anteriores se revocaron): bloqueado por cuota móvil en D1.
    const blockedByD1Quota = await issueApprovalLinkAction(WS_A, {
      pieceIds: [p1.pieceId],
      ttlDays: 7,
      recipientEmail: "spam@ejemplo.com",
    });
    expect(blockedByD1Quota.ok).toBe(true);
    if (!blockedByD1Quota.ok) return;
    expect(blockedByD1Quota.data.approvalUrl).toContain("/aprobar#");
    expect(blockedByD1Quota.data.emailDelivery).toEqual({
      status: "rate_limited",
      recipientEmail: "spam@ejemplo.com",
    });
    expect(emailAdapter.sent).toHaveLength(7);
  });

  it("regresión H1/H2/H3 (ADR 0020): cuota horaria por usuario bloquea rotación entre agencias y falla cerrado ante error D1", async () => {
    const emailAdapter = createInMemoryEmailAdapterForTests();
    setEmailPortForTests(emailAdapter);
    setApprovalEmailRateLimiterForTests({ limit: async () => ({ success: true }) });
    process.env.HUBLY_CONTENT_PILOT_WORKSPACE_IDS = `${WS_A},${WS_B}`;

    // OWNER_ID también es propietario de WS_B (rotación entre 2 agencias).
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    await d1.binding
      .prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)")
      .bind(WS_B, OWNER_ID, nowIso)
      .run();
    const pA = await seedPiece({ workspaceId: WS_A, brandId: BRAND_1, title: "Pieza A", body: "Copy A" });
    const pB = await seedPiece({ workspaceId: WS_B, brandId: null, title: "Pieza B", body: "Copy B" });

    // 1. Rotación entre agencias: 6 envíos en WS_A + 4 envíos en WS_B = 10 enlaces de OWNER_ID en la última hora.
    for (let i = 0; i < 6; i += 1) {
      const res = await issueApprovalLinkAction(WS_A, { pieceIds: [pA.pieceId], ttlDays: 7, recipientEmail: `a${i}@ejemplo.com` });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.data.emailDelivery.status).toBe("sent");
      await revokeApprovalLinkAction(WS_A, { linkId: res.data.link.id });
    }
    for (let i = 0; i < 4; i += 1) {
      const res = await issueApprovalLinkAction(WS_B, { pieceIds: [pB.pieceId], ttlDays: 7, recipientEmail: `b${i}@ejemplo.com` });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.data.emailDelivery.status).toBe("sent");
      await revokeApprovalLinkAction(WS_B, { linkId: res.data.link.id });
    }
    expect(emailAdapter.sent).toHaveLength(10);

    // Enlace #5 de WS_B (por debajo del tope de 10 por espacio), pero #11 de OWNER_ID en 1 hora -> BLOQUEADO únicamente por userHourCount.
    const blockedCrossWs = await issueApprovalLinkAction(WS_B, {
      pieceIds: [pB.pieceId],
      ttlDays: 7,
      recipientEmail: "rotacion@ejemplo.com",
    });
    expect(blockedCrossWs.ok).toBe(true);
    if (!blockedCrossWs.ok) return;
    expect(blockedCrossWs.data.emailDelivery).toEqual({ status: "rate_limited", recipientEmail: "rotacion@ejemplo.com" });
    expect(emailAdapter.sent).toHaveLength(10);
    await revokeApprovalLinkAction(WS_B, { linkId: blockedCrossWs.data.link.id });

    // 3. Fallo de consulta de cuota en D1 -> falla cerrado sin enviar y devuelve `failed` (H2/H3).
    const origPrepare = d1.binding.prepare.bind(d1.binding);
    setD1DatabaseForTests({
      ...d1.binding,
      prepare(sql: string) {
        if (sql.includes("SELECT COUNT(*) AS total FROM approval_links")) {
          return {
            bind() {
              return {
                first: async () => {
                  throw new Error("D1_ERROR transient");
                },
              };
            },
          } as unknown as ReturnType<typeof origPrepare>;
        }
        return origPrepare(sql);
      },
    } as typeof d1.binding);
    const quotaQueryFailed = await issueApprovalLinkAction(WS_A, {
      pieceIds: [pA.pieceId],
      ttlDays: 7,
      recipientEmail: "fallo-d1@ejemplo.com",
    });
    setD1DatabaseForTests(d1.binding);
    expect(quotaQueryFailed.ok).toBe(true);
    if (!quotaQueryFailed.ok) return;
    expect(quotaQueryFailed.data.approvalUrl).toContain("/aprobar#");
    expect(quotaQueryFailed.data.emailDelivery).toEqual({
      status: "failed",
      recipientEmail: "fallo-d1@ejemplo.com",
    });
    expect(emailAdapter.sent).toHaveLength(10);
  });

  it("regresión B1 (ADR 0020): aísla cada uno de los 3 topes restantes en D1 (wsHour, wsDay y userDay) sin solapamiento", async () => {
    const emailAdapter = createInMemoryEmailAdapterForTests();
    setEmailPortForTests(emailAdapter);
    setApprovalEmailRateLimiterForTests({ limit: async () => ({ success: true }) });
    process.env.HUBLY_CONTENT_PILOT_WORKSPACE_IDS = `${WS_A},${WS_B}`;

    const seedRevokedLink = async (workspaceId: string, brandId: string | null, createdBy: string, createdAt: string, hashSeed: string) => {
      const linkId = randomUUID();
      const expiresAt = new Date(Date.parse(createdAt) + 5 * 24 * 60 * 60 * 1000).toISOString();
      await d1.binding
        .prepare(
          `INSERT INTO approval_links (id, workspace_id, brand_id, token_hash, label, created_by, created_at, expires_at)
           VALUES (?, ?, ?, ?, NULL, ?, ?, ?)`,
        )
        .bind(linkId, workspaceId, brandId, hashSeed.padStart(64, "b"), createdBy, createdAt, expiresAt)
        .run();
      await d1.binding
        .prepare("UPDATE approval_links SET revoked_at = ?, revoked_by = ? WHERE id = ?")
        .bind(createdAt, createdBy, linkId)
        .run();
    };

    const now = Date.now();
    const tenMinAgo = new Date(now - 10 * 60 * 1000).toISOString();
    const threeHoursAgo = new Date(now - 3 * 60 * 60 * 1000).toISOString();
    const pA = await seedPiece({ workspaceId: WS_A, brandId: BRAND_1, title: "Pieza Aislada A", body: "Copy A" });

    // Caso 1 — Aísla SOLO `wsHourCount > 10`: 5 de OWNER_ID + 5 de ADMIN_ID en WS_A hace 10 min; intento 11 de OWNER_ID ->
    // wsHour=11 (>10), wsDay=11 (<=25), userHour=6 (<=10), userDay=6 (<=25).
    for (let i = 0; i < 5; i += 1) {
      await seedRevokedLink(WS_A, BRAND_1, OWNER_ID, tenMinAgo, `1a${i}`);
      await seedRevokedLink(WS_A, BRAND_1, ADMIN_ID, tenMinAgo, `1b${i}`);
    }
    asUser(OWNER_ID, "owner@hubly.mx");
    const blockedWsHour = await issueApprovalLinkAction(WS_A, { pieceIds: [pA.pieceId], ttlDays: 7, recipientEmail: "wshour@ejemplo.com" });
    expect(blockedWsHour.ok).toBe(true);
    if (!blockedWsHour.ok) return;
    expect(blockedWsHour.data.emailDelivery).toEqual({ status: "rate_limited", recipientEmail: "wshour@ejemplo.com" });
    expect(emailAdapter.sent).toHaveLength(0);

    // Caso 2 — Aísla SOLO `wsDayCount > 25`: espacio nuevo WS_B con OWNER_ID y ADMIN_ID, 13 enlaces de OWNER_ID + 12 de ADMIN_ID hace 3 h;
    // intento de ADMIN_ID -> wsHour=1 (<=10), wsDay=26 (>25), userHour=1 (<=10), userDay=13 (<=25).
    const nowIso = new Date(now).toISOString();
    await d1.binding
      .prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?), (?, ?, 'admin', ?)")
      .bind(WS_B, OWNER_ID, nowIso, WS_B, ADMIN_ID, nowIso)
      .run();
    const pB = await seedPiece({ workspaceId: WS_B, brandId: null, title: "Pieza Aislada B", body: "Copy B" });
    // Limpia enlaces de ADMIN_ID del caso 1 usando un tercer usuario admin limpio no es necesario si creamos un segundo admin,
    // así garantizamos userHour=1 y userDay=13 exactos para ADMIN_2.
    const admin2Id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa9";
    seedTestUser(d1, { id: admin2Id, email: "admin2@hubly.mx", name: "Admin 2" });
    await d1.binding
      .prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'admin', ?)")
      .bind(WS_B, admin2Id, nowIso)
      .run();
    for (let i = 0; i < 13; i += 1) await seedRevokedLink(WS_B, null, OUTSIDER_ID, threeHoursAgo, `2a${i.toString(16)}`);
    for (let i = 0; i < 12; i += 1) await seedRevokedLink(WS_B, null, admin2Id, threeHoursAgo, `2b${i.toString(16)}`);
    asUser(admin2Id, "admin2@hubly.mx");
    const blockedWsDay = await issueApprovalLinkAction(WS_B, { pieceIds: [pB.pieceId], ttlDays: 7, recipientEmail: "wsday@ejemplo.com" });
    expect(blockedWsDay.ok).toBe(true);
    if (!blockedWsDay.ok) return;
    expect(blockedWsDay.data.emailDelivery).toEqual({ status: "rate_limited", recipientEmail: "wsday@ejemplo.com" });
    expect(emailAdapter.sent).toHaveLength(0);

    // Caso 3 — Aísla SOLO `userDayCount > 25`: usuario nuevo MULTI_OWNER con 2 espacios limpios (WS_C y WS_D),
    // 13 enlaces en WS_C + 12 enlaces en WS_D hace 3 h; intento en WS_D -> wsHour=1 (<=10), wsDay=13 (<=25), userHour=1 (<=10), userDay=26 (>25).
    const multiOwnerId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa8";
    const wsC = "11111111-1111-4111-8111-111111111103";
    const wsD = "11111111-1111-4111-8111-111111111104";
    seedTestUser(d1, { id: multiOwnerId, email: "multi@hubly.mx", name: "Multi" });
    await d1.binding.batch([
      d1.binding.prepare("INSERT INTO workspaces (id, name, slug, kind, created_at, updated_at) VALUES (?, 'Agencia C', 'agencia-c', 'agency', ?, ?)").bind(wsC, nowIso, nowIso),
      d1.binding.prepare("INSERT INTO workspaces (id, name, slug, kind, created_at, updated_at) VALUES (?, 'Agencia D', 'agencia-d', 'agency', ?, ?)").bind(wsD, nowIso, nowIso),
      d1.binding.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?), (?, ?, 'owner', ?)").bind(wsC, multiOwnerId, nowIso, wsD, multiOwnerId, nowIso),
    ]);
    process.env.HUBLY_CONTENT_PILOT_WORKSPACE_IDS = `${wsC},${wsD}`;
    const pD = await seedPiece({ workspaceId: wsD, brandId: null, title: "Pieza Aislada D", body: "Copy D" });
    for (let i = 0; i < 13; i += 1) await seedRevokedLink(wsC, null, multiOwnerId, threeHoursAgo, `3a${i.toString(16)}`);
    for (let i = 0; i < 12; i += 1) await seedRevokedLink(wsD, null, multiOwnerId, threeHoursAgo, `3b${i.toString(16)}`);
    asUser(multiOwnerId, "multi@hubly.mx");
    const blockedUserDay = await issueApprovalLinkAction(wsD, { pieceIds: [pD.pieceId], ttlDays: 7, recipientEmail: "userday@ejemplo.com" });
    expect(blockedUserDay.ok).toBe(true);
    if (!blockedUserDay.ok) return;
    expect(blockedUserDay.data.emailDelivery).toEqual({ status: "rate_limited", recipientEmail: "userday@ejemplo.com" });
    expect(emailAdapter.sent).toHaveLength(0);
  });
});
