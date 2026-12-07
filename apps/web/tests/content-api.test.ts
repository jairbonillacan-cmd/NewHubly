import { randomUUID } from "node:crypto";
import { ContentAccessError, ContentRequestError } from "@hubly/application";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "../src/app/api/contenido/route";
import { buildContentExportUrl, CONTENT_EXPORT_API_PATH } from "../src/lib/content-export";
import { SessionExpiredError } from "../src/server/composition/auth";
import { getContentExportContext } from "../src/server/composition/content";

vi.mock("server-only", () => ({}));
vi.mock("../src/server/composition/content", () => ({
  getContentExportContext: vi.fn(),
}));

const host = "https://hubly.test";
const workspaceId = randomUUID();
const brandId = randomUUID();
const pieceId = randomUUID();
const userId = randomUUID();

const sampleSnapshot = {
  workspaceId,
  brands: [
    {
      id: brandId,
      workspaceId,
      createdBy: userId,
      name: "Café Aurora",
      color: "arena" as const,
      visibility: "workspace" as const,
      archivedAt: null,
      createdAt: "2026-12-01T10:00:00.000Z",
      updatedAt: "2026-12-01T10:00:00.000Z",
    },
  ],
  pieces: [
    {
      id: pieceId,
      workspaceId,
      brandId,
      createdBy: userId,
      title: "Reel de temporada",
      brief: "Grabar en barra principal",
      body: "Descubre el nuevo espresso de temporada.",
      version: 2,
      campaign: "Invierno",
      channel: "instagram" as const,
      plannedDate: "2026-12-20",
      plannedTime: "09:30",
      assigneeId: userId,
      status: "aprobada" as const,
      publishedDate: null,
      visibility: "workspace" as const,
      archivedAt: null,
      createdAt: "2026-12-01T10:05:00.000Z",
      updatedAt: "2026-12-01T10:05:00.000Z",
    },
  ],
  campaigns: ["Invierno"],
  members: [{ userId, role: "owner" as const, displayName: "Ana" }],
};

const makeGet = (query: string, cookie?: string) =>
  new Request(`${host}/api/contenido?${query}`, cookie ? { headers: { cookie } } : undefined);

describe("API privada /api/contenido y helper de exportación (ADR 0011)", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("construye URLs limpias de exportación con buildContentExportUrl", () => {
    expect(CONTENT_EXPORT_API_PATH).toBe("/api/contenido");
    const url = buildContentExportUrl({
      workspaceId,
      format: "ics",
      from: "2026-12-01",
      to: "2026-12-31",
      brandId,
      campaign: "  Invierno  ",
      includeArchived: false,
      limit: 50,
    });
    const parsed = new URL(`${host}${url}`);
    expect(parsed.pathname).toBe("/api/contenido");
    expect(parsed.searchParams.get("workspaceId")).toBe(workspaceId);
    expect(parsed.searchParams.get("format")).toBe("ics");
    expect(parsed.searchParams.get("campaign")).toBe("Invierno");
    expect(parsed.searchParams.get("includeArchived")).toBe("false");
    expect(parsed.searchParams.get("limit")).toBe("50");
  });

  it("rechaza parámetros inválidos con 400 antes de tocar sesión o D1", async () => {
    for (const q of [
      "",
      "workspaceId=ws%0Ainyeccion",
      `workspaceId=${workspaceId}&format=csv`,
      `workspaceId=${workspaceId}&includeArchived=talvez`,
      `workspaceId=${workspaceId}&limit=-1`,
      `workspaceId=${workspaceId}&limit=abc`,
      `workspaceId=${workspaceId}&offset=1.5`,
      `workspaceId=${workspaceId}&from=2026-12-31&to=2026-12-01`,
    ]) {
      const res = await GET(makeGet(q));
      expect(res.status, `query=${q}`).toBe(400);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(res.headers.get("pragma")).toBe("no-cache");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    }
    expect(getContentExportContext).not.toHaveBeenCalled();
  });

  it("mapea sesión caducada (401), piloto/not-found sin oráculo (404), permisos (403) y conflictos (409)", async () => {
    vi.mocked(getContentExportContext)
      .mockRejectedValueOnce(new SessionExpiredError())
      .mockRejectedValueOnce(new ContentAccessError("PILOT_DISABLED"))
      .mockRejectedValueOnce(new ContentAccessError("NOT_FOUND"))
      .mockRejectedValueOnce(new ContentAccessError("FORBIDDEN"))
      .mockRejectedValueOnce(new ContentRequestError("CONFLICT", "Conflicto"));

    expect((await GET(makeGet(`workspaceId=${workspaceId}`))).status).toBe(401);

    const disabled = await GET(makeGet(`workspaceId=${workspaceId}`));
    const missing = await GET(makeGet(`workspaceId=${workspaceId}`));
    expect(disabled.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(await disabled.json()).toEqual(await missing.json());

    expect((await GET(makeGet(`workspaceId=${workspaceId}`))).status).toBe(403);
    expect((await GET(makeGet(`workspaceId=${workspaceId}`))).status).toBe(409);
  });

  it("exporta JSON (sin miembros ni objectPath), Markdown (con copy, medios y comentarios) y RFC 5545 ICS con cabeceras privadas", async () => {
    const getSnapshot = vi.fn().mockResolvedValue(sampleSnapshot);
    const loadExtras = vi.fn().mockResolvedValue({
      mediaByPiece: {
        [pieceId]: [
          {
            id: randomUUID(),
            workspaceId,
            brandId,
            createdBy: userId,
            visibility: "workspace",
            fileName: "portada.png",
            mimeType: "image/png",
            byteSize: 4096,
            width: 1080,
            height: 1080,
            tags: ["invierno"],
            usageCount: 1,
            archivedAt: null,
            createdAt: "2026-12-01T10:02:00.000Z",
            updatedAt: "2026-12-01T10:02:00.000Z",
          },
        ],
      },
      commentsByPiece: {
        [pieceId]: [
          {
            id: randomUUID(),
            workspaceId,
            pieceId,
            authorId: userId,
            body: "Aprobado por dirección creativa.",
            createdAt: "2026-12-01T11:00:00.000Z",
          },
        ],
      },
    });
    vi.mocked(getContentExportContext).mockResolvedValue({
      service: { getSnapshot } as unknown as Awaited<ReturnType<typeof getContentExportContext>>["service"],
      loadExtras,
    });

    // JSON
    const jsonRes = await GET(
      makeGet(
        `workspaceId=${workspaceId}&format=json&from=2026-12-01&to=2026-12-31&brandId=${brandId}&channel=instagram&status=aprobada&campaign=Invierno&includeArchived=true&limit=25&offset=0`,
        "better-auth.session_token=ok",
      ),
    );
    expect(jsonRes.status).toBe(200);
    expect(jsonRes.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(jsonRes.headers.get("content-disposition")).toBe('attachment; filename="hubly-calendario.json"');
    expect(jsonRes.headers.get("cache-control")).toBe("private, no-store");
    expect(jsonRes.headers.get("pragma")).toBe("no-cache");
    expect(jsonRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(getContentExportContext).toHaveBeenLastCalledWith(workspaceId, expect.any(Headers));
    expect(getSnapshot).toHaveBeenLastCalledWith(
      expect.objectContaining({
        from: "2026-12-01",
        to: "2026-12-31",
        brandId,
        channel: "instagram",
        status: "aprobada",
        campaign: "Invierno",
        includeArchived: true,
        limit: 25,
        offset: 0,
      }),
    );
    const jsonBody = (await jsonRes.json()) as Record<string, unknown>;
    expect(jsonBody).toMatchObject({
      version: 1,
      workspaceId,
      brands: sampleSnapshot.brands,
      pieces: sampleSnapshot.pieces,
      campaigns: ["Invierno"],
    });
    expect(jsonBody).not.toHaveProperty("members");
    expect(JSON.stringify(jsonBody)).not.toContain("objectPath");
    expect((jsonBody.mediaByPiece as Record<string, unknown[]>)[pieceId]).toHaveLength(1);
    expect((jsonBody.commentsByPiece as Record<string, unknown[]>)[pieceId]).toHaveLength(1);

    // Markdown
    const mdRes = await GET(makeGet(`workspaceId=${workspaceId}&format=md`));
    expect(mdRes.status).toBe(200);
    expect(mdRes.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(mdRes.headers.get("content-disposition")).toBe('attachment; filename="hubly-calendario.md"');
    const mdText = await mdRes.text();
    expect(mdText).toContain("# Calendario editorial");
    expect(mdText).toContain("**Café Aurora** (arena)");
    expect(mdText).toContain("### Reel de temporada");
    expect(mdText).toContain("Descubre el nuevo espresso de temporada.");
    expect(mdText).toContain("    Grabar en barra principal");
    expect(mdText).toContain("portada.png (image/png, 4096 B · invierno)");
    expect(mdText).toContain("Aprobado por dirección creativa.");

    // ICS
    const icsRes = await GET(makeGet(`workspaceId=${workspaceId}&format=ics`));
    expect(icsRes.status).toBe(200);
    expect(icsRes.headers.get("content-type")).toBe("text/calendar; charset=utf-8");
    expect(icsRes.headers.get("content-disposition")).toBe('attachment; filename="hubly-calendario.ics"');
    const icsText = await icsRes.text();
    expect(icsText).toContain("BEGIN:VCALENDAR\r\n");
    expect(icsText).toContain(`UID:${pieceId}@hubly.mx\r\n`);
    expect(icsText).toContain("DTSTART:20261220T093000\r\n");
    expect(icsText).toContain("SUMMARY:[Café Aurora] Reel de temporada\r\n");
    expect(icsText).toContain("STATUS:CONFIRMED\r\n");
    expect(icsText).toContain("END:VCALENDAR\r\n");
  });

  it("pagina automáticamente exportaciones sin limit (>500 piezas) y expone cabeceras de continuación si se corta", async () => {
    const makePiece = (idx: number) => ({
      ...sampleSnapshot.pieces[0]!,
      id: `00000000-0000-4000-8000-${String(idx).padStart(12, "0")}`,
      title: `Pieza ${idx}`,
      campaign: idx <= 500 ? "Lanzamiento" : "Seguimiento",
    });
    const page1 = Array.from({ length: 500 }, (_, i) => makePiece(i + 1));
    const page2 = Array.from({ length: 120 }, (_, i) => makePiece(501 + i));

    const getSnapshot = vi
      .fn()
      .mockResolvedValueOnce({ ...sampleSnapshot, pieces: page1, campaigns: ["Lanzamiento"] })
      .mockResolvedValueOnce({ ...sampleSnapshot, pieces: page2, campaigns: ["Seguimiento"] });
    vi.mocked(getContentExportContext).mockResolvedValue({
      service: { getSnapshot } as unknown as Awaited<ReturnType<typeof getContentExportContext>>["service"],
      loadExtras: vi.fn().mockResolvedValue({ mediaByPiece: {}, commentsByPiece: {} }),
    });

    const fullRes = await GET(makeGet(`workspaceId=${workspaceId}&format=json`));
    expect(fullRes.status).toBe(200);
    expect(fullRes.headers.get("x-hubly-truncated")).toBeNull();
    expect(getSnapshot).toHaveBeenNthCalledWith(1, { limit: 500, offset: 0 });
    expect(getSnapshot).toHaveBeenNthCalledWith(2, { limit: 500, offset: 500 });
    const fullBody = (await fullRes.json()) as { pieces: unknown[]; campaigns: string[]; truncated?: boolean };
    expect(fullBody.pieces).toHaveLength(620);
    expect(fullBody.campaigns).toEqual(["Lanzamiento", "Seguimiento"]);
    expect(fullBody.truncated).toBeUndefined();

    // Con limit explícito lleno y más filas disponibles, informa X-Hubly-Truncated y X-Hubly-Next-Offset.
    const pagedSnapshot = vi
      .fn()
      .mockResolvedValueOnce({ ...sampleSnapshot, pieces: [makePiece(1), makePiece(2)] })
      .mockResolvedValueOnce({ ...sampleSnapshot, pieces: [makePiece(3)] });
    vi.mocked(getContentExportContext).mockResolvedValue({
      service: { getSnapshot: pagedSnapshot } as unknown as Awaited<ReturnType<typeof getContentExportContext>>["service"],
      loadExtras: vi.fn().mockResolvedValue({ mediaByPiece: {}, commentsByPiece: {} }),
    });

    const partialRes = await GET(makeGet(`workspaceId=${workspaceId}&format=ics&limit=2&offset=0`));
    expect(partialRes.status).toBe(200);
    expect(partialRes.headers.get("x-hubly-truncated")).toBe("true");
    expect(partialRes.headers.get("x-hubly-next-offset")).toBe("2");
    expect(pagedSnapshot).toHaveBeenNthCalledWith(1, { limit: 2, offset: 0 });
    expect(pagedSnapshot).toHaveBeenNthCalledWith(2, { limit: 1, offset: 2 });
  });
});
