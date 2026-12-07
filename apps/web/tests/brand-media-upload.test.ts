import { afterEach, describe, expect, it, vi } from "vitest";
import { uploadBrandMediaFile } from "../src/components/contenido/brand-media-upload";

describe("uploadBrandMediaFile (flujo de subida en 2 fases contra /api/media/brands)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("rechaza tipos no permitidos y archivos vacíos antes de llamar a la red", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const svg = new File(["<svg/>"], "malicioso.svg", { type: "image/svg+xml" });
    const badMime = await uploadBrandMediaFile({
      workspaceId: "ws-1",
      brandId: null,
      visibility: "private",
      file: svg,
      tags: [],
    });
    expect(badMime.ok).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();

    const empty = new File([], "vacio.png", { type: "image/png" });
    const badSize = await uploadBrandMediaFile({
      workspaceId: "ws-1",
      brandId: null,
      visibility: "private",
      file: empty,
      tags: [],
    });
    expect(badSize.ok).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("ejecuta reserve -> PUT signedUrl -> commit y devuelve el activo con URLs", async () => {
    const mockAsset = {
      id: "asset-1",
      workspaceId: "ws-1",
      brandId: "brand-1",
      createdBy: "u1",
      visibility: "workspace",
      fileName: "banner.png",
      mimeType: "image/png",
      byteSize: 4,
      width: 1,
      height: 1,
      tags: ["verano"],
      usageCount: 0,
      archivedAt: null,
      createdAt: "2026-12-07T00:00:00.000Z",
      updatedAt: "2026-12-07T00:00:00.000Z",
      url: "/api/media/brands/asset-1?workspaceId=ws-1",
      downloadUrl: "/api/media/brands/asset-1?workspaceId=ws-1&download=1",
    };

    const calls: Array<{ url: string; method?: string | undefined }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push({ url, method: init?.method });
      if (calls.length === 1) {
        return Response.json({
          reservation: { id: "res-1", signedUrl: "/api/media/brands?workspaceId=ws-1&reservationId=res-1" },
        }, { status: 201 });
      }
      if (calls.length === 2) {
        return Response.json({ ok: true, id: "res-1" }, { status: 200 });
      }
      return Response.json({ asset: mockAsset }, { status: 201 });
    });

    const file = new File([new Uint8Array([137, 80, 78, 71])], "banner.png", { type: "image/png" });
    const res = await uploadBrandMediaFile({
      workspaceId: "ws-1",
      brandId: "brand-1",
      visibility: "workspace",
      file,
      tags: ["verano"],
    });

    expect(res).toEqual({ ok: true, asset: mockAsset });
    expect(calls).toEqual([
      { url: "/api/media/brands", method: "POST" },
      { url: "/api/media/brands?workspaceId=ws-1&reservationId=res-1", method: "PUT" },
      { url: "/api/media/brands", method: "POST" },
    ]);
  });

  it("propaga el error del servidor cuando falla la fase de commit", async () => {
    let step = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      step += 1;
      if (step === 1) return Response.json({ reservation: { id: "res-2", signedUrl: "/api/media/brands?r=2" } }, { status: 201 });
      if (step === 2) return Response.json({ ok: true }, { status: 200 });
      return Response.json({ error: "El archivo no coincide con el formato declarado." }, { status: 400 });
    });

    const file = new File([new Uint8Array([1, 2, 3, 4])], "falso.png", { type: "image/png" });
    const res = await uploadBrandMediaFile({
      workspaceId: "ws-1",
      brandId: null,
      visibility: "private",
      file,
      tags: [],
    });
    expect(res).toEqual({ ok: false, message: "El archivo no coincide con el formato declarado." });
  });
});
