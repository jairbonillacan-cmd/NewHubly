// @vitest-environment happy-dom
import "@hubly/ui";
import type { Brand, ContentPiece, ContentPieceComment, ContentPieceEvent } from "@hubly/application";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({
  loadContentSnapshotAction: vi.fn(),
  loadContentPieceDetailAction: vi.fn(),
  loadBrandMediaLibraryAction: vi.fn(),
  createContentPieceAction: vi.fn(),
  updateContentPieceAction: vi.fn(),
  rescheduleContentPieceAction: vi.fn(),
  transitionContentPieceStatusAction: vi.fn(),
  deleteContentPieceAction: vi.fn(),
  attachPieceMediaAction: vi.fn(),
  detachPieceMediaAction: vi.fn(),
  createContentCommentAction: vi.fn(),
  deleteContentCommentAction: vi.fn(),
  updateBrandMediaAssetAction: vi.fn(),
  deleteBrandMediaAssetAction: vi.fn(),
}));
vi.mock("../src/actions/content", () => actions);

// Acciones del portal de aprobación (ADR 0018): el módulo real es `server-only`, así que la pantalla se prueba con dobles.
const approvalActions = vi.hoisted(() => ({
  issueApprovalLinkAction: vi.fn(),
  listApprovalLinksAction: vi.fn(),
  listPieceApprovalDecisionsAction: vi.fn(),
  revokeApprovalLinkAction: vi.fn(),
  withdrawPieceFromApprovalAction: vi.fn(),
}));
vi.mock("../src/actions/approval", () => approvalActions);

import { ContenidoScreen } from "../src/components/contenido/ContenidoScreen";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const WS = "11111111-1111-4111-8111-111111111111";
const ME = "44444444-4444-4444-8444-444444444444";
const BRAND_ID = "22222222-2222-4222-8222-222222222222";
const PIECE_ID = "33333333-3333-4333-8333-333333333333";
const ASSET_ID = "55555555-5555-4555-8555-555555555555";

const BRAND: Brand = {
  id: BRAND_ID,
  workspaceId: WS,
  createdBy: ME,
  name: "Café Aurora",
  color: "arena",
  visibility: "workspace",
  archivedAt: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
};

const makePiece = (over: Partial<ContentPiece> = {}): ContentPiece => ({
  id: PIECE_ID,
  workspaceId: WS,
  brandId: BRAND_ID,
  createdBy: ME,
  title: "Lanzamiento de temporada",
  brief: "Destacar notas de sabor",
  body: "Copy inicial para Instagram",
  campaign: "Invierno",
  channel: "instagram",
  status: "borrador",
  plannedDate: "2026-12-08",
  plannedTime: "10:00",
  publishedDate: null,
  assigneeId: ME,
  visibility: "workspace",
  version: 1,
  archivedAt: null,
  createdAt: "2026-12-07T10:00:00.000Z",
  updatedAt: "2026-12-07T10:00:00.000Z",
  ...over,
});

const ASSET = {
  id: ASSET_ID,
  workspaceId: WS,
  brandId: BRAND_ID,
  createdBy: ME,
  visibility: "workspace" as const,
  fileName: "cafe-hero.webp",
  mimeType: "image/webp" as const,
  byteSize: 120_000,
  width: 1080,
  height: 1080,
  tags: ["hero", "invierno"],
  usageCount: 0,
  archivedAt: null,
  createdAt: "2026-12-07T09:00:00.000Z",
  updatedAt: "2026-12-07T09:00:00.000Z",
  url: `/api/media/brands/${ASSET_ID}?workspaceId=${WS}`,
  downloadUrl: `/api/media/brands/${ASSET_ID}?workspaceId=${WS}&download=1`,
};

const COMMENT: ContentPieceComment = {
  id: "66666666-6666-4666-8666-666666666666",
  workspaceId: WS,
  pieceId: PIECE_ID,
  authorId: ME,
  body: "Primer comentario interno",
  createdAt: "2026-12-07T11:00:00.000Z",
};

const EVENT: ContentPieceEvent = {
  id: "77777777-7777-4777-8777-777777777777",
  workspaceId: WS,
  pieceId: PIECE_ID,
  actorId: ME,
  kind: "created",
  from: null,
  to: "borrador",
  at: "2026-12-07T10:00:00.000Z",
};

let root: Root | null = null;
let container: HTMLElement | null = null;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

function setNativeTextareaValue(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

function setupHappyMocks(piece: ContentPiece = makePiece()) {
  actions.loadContentSnapshotAction.mockResolvedValue({
    ok: true,
    data: {
      workspaceId: WS,
      brands: [BRAND],
      pieces: [piece],
      campaigns: ["Invierno"],
      members: [{ userId: ME, role: "owner", displayName: "Jair", email: "jair@hubly.test" }],
    },
  });
  actions.loadContentPieceDetailAction.mockResolvedValue({
    ok: true,
    data: { piece, events: [EVENT], comments: [COMMENT], media: [] },
  });
  actions.loadBrandMediaLibraryAction.mockResolvedValue({
    ok: true,
    data: { assets: [ASSET], usage: { usedBytes: 120_000, assetCount: 1 } },
  });
  approvalActions.listApprovalLinksAction.mockResolvedValue({ ok: true, data: [] });
  approvalActions.listPieceApprovalDecisionsAction.mockResolvedValue({ ok: true, data: [] });
}

async function mount(onContenidoCambio?: () => void) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <ContenidoScreen
        workspaceId={WS}
        todayDate="2026-12-07"
        currentUserId={ME}
        workspaceKind="agency"
        onContenidoCambio={onContenidoCambio}
      />,
    );
  });
  await flush();
  await flush();
}

beforeEach(() => {
  Object.values(actions).forEach((fn) => fn.mockReset());
  Object.values(approvalActions).forEach((fn) => fn.mockReset());
  window.history.replaceState({}, "", "/contenido");
});

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe("ContenidoScreen: flujo interactivo de compositor, concurrencia 409, comentarios y biblioteca", () => {
  it("carga la pieza, guarda el copy enviando expectedVersion y avisa al contenedor", async () => {
    const pieceV1 = makePiece({ version: 1 });
    const pieceV2 = makePiece({ body: "Nuevo copy final con CTA", version: 2 });
    setupHappyMocks(pieceV1);
    actions.updateContentPieceAction.mockResolvedValueOnce({ ok: true, data: pieceV2 });
    const onChange = vi.fn();

    await mount(onChange);
    expect(container!.textContent).toContain("Lanzamiento de temporada");
    expect(container!.textContent).toContain("Primer comentario interno");

    const copyArea = container!.querySelector<HTMLTextAreaElement>('textarea[name="body"]')!;
    await act(async () => { setNativeTextareaValue(copyArea, "Nuevo copy final con CTA"); });

    const editorForm = container!.querySelector<HTMLFormElement>('form[aria-label="Editor de pieza editorial"]')!;
    await act(async () => { editorForm.requestSubmit(); });
    await flush();

    expect(actions.updateContentPieceAction).toHaveBeenCalledWith(WS, {
      pieceId: PIECE_ID,
      expectedVersion: 1,
      body: "Nuevo copy final con CTA",
    });
    expect(container!.textContent).toContain("Cambios guardados.");
    expect(onChange).toHaveBeenCalled();
  });

  it("muestra el banner de conflicto 409 y recarga la pieza actualizada al pulsar Recargar pieza", async () => {
    const pieceV1 = makePiece({ version: 1 });
    const pieceV2 = makePiece({ body: "Versión guardada por otra persona", version: 2 });
    setupHappyMocks(pieceV1);
    actions.updateContentPieceAction.mockResolvedValueOnce({
      ok: false,
      code: "CONFLICT",
      message: "Alguien guardó una versión más reciente de esta pieza. Recarga antes de volver a guardar.",
    });

    await mount();
    const copyArea = container!.querySelector<HTMLTextAreaElement>('textarea[name="body"]')!;
    await act(async () => { setNativeTextareaValue(copyArea, "Edición local en conflicto"); });
    await act(async () => {
      container!.querySelector<HTMLFormElement>('form[aria-label="Editor de pieza editorial"]')!.requestSubmit();
    });
    await flush();

    expect(container!.textContent).toContain("Alguien guardó una versión más reciente de esta pieza");

    // Prepara versión fresca y pulsa Recargar pieza.
    setupHappyMocks(pieceV2);
    const recargarBtn = Array.from(container!.querySelectorAll("button")).find((b) => b.textContent === "Recargar pieza")!;
    await act(async () => { recargarBtn.click(); });
    await flush();
    await flush();

    expect(container!.querySelector<HTMLTextAreaElement>('textarea[name="body"]')!.value).toBe("Versión guardada por otra persona");
  });

  it("publica un comentario interno, avanza de estado y permite abrir la pestaña Biblioteca de medios", async () => {
    const piece = makePiece({ status: "borrador" });
    setupHappyMocks(piece);
    actions.createContentCommentAction.mockResolvedValueOnce({
      ok: true,
      data: {
        ...COMMENT,
        id: "88888888-8888-4888-8888-888888888888",
        body: "Listo para revisión del equipo",
      },
    });
    actions.transitionContentPieceStatusAction.mockResolvedValueOnce({
      ok: true,
      data: { ...piece, status: "revision" },
    });

    await mount();
    const commentArea = container!.querySelector<HTMLTextAreaElement>('textarea[name="commentBody"]')!;
    await act(async () => { setNativeTextareaValue(commentArea, "Listo para revisión del equipo"); });
    await act(async () => { commentArea.closest("form")!.requestSubmit(); });
    await flush();

    expect(actions.createContentCommentAction).toHaveBeenCalledWith(WS, {
      pieceId: PIECE_ID,
      body: "Listo para revisión del equipo",
    });
    expect(container!.textContent).toContain("Listo para revisión del equipo");

    const enviarRevisionBtn = Array.from(container!.querySelectorAll("button")).find((b) => b.textContent?.includes("Enviar a revisión"))!;
    await act(async () => { enviarRevisionBtn.click(); });
    await flush();
    expect(actions.transitionContentPieceStatusAction).toHaveBeenCalledWith(WS, {
      pieceId: PIECE_ID,
      status: "revision",
    });

    const tabMedios = Array.from(container!.querySelectorAll<HTMLElement>('[role="tab"]')).find((t) => t.textContent?.startsWith("Biblioteca de medios"))!;
    await act(async () => { tabMedios.click(); });
    await flush();
    expect(container!.textContent).toContain("Almacenamiento del espacio");
    expect(container!.textContent).toContain("cafe-hero");
    expect(container!.textContent).toContain("eliminan metadatos EXIF/GPS automáticamente");
  });
});

describe("ContenidoScreen: aprobación del cliente (ADR 0018)", () => {
  it("muestra el enlace vivo y la respuesta del cliente de la pieza seleccionada", async () => {
    setupHappyMocks(makePiece({ status: "aprobacion_cliente" }));
    approvalActions.listApprovalLinksAction.mockResolvedValue({
      ok: true,
      data: [{
        id: "66666666-6666-4666-8666-666666666666",
        workspaceId: WS,
        brandId: BRAND_ID,
        label: "Entrega de diciembre",
        createdBy: ME,
        createdAt: "2026-12-07T10:00:00.000Z",
        expiresAt: "2099-12-14T10:00:00.000Z",
        revokedAt: null,
        revokedBy: null,
        pieces: [{ linkId: "66666666-6666-4666-8666-666666666666", pieceId: PIECE_ID, state: "cambios", decidedAt: "2026-12-07T11:00:00.000Z" }],
      }],
    });
    approvalActions.listPieceApprovalDecisionsAction.mockResolvedValue({
      ok: true,
      data: [{
        id: "77777777-7777-4777-8777-777777777777",
        workspaceId: WS,
        linkId: "66666666-6666-4666-8666-666666666666",
        pieceId: PIECE_ID,
        decision: "cambios",
        reviewerName: "Lucía",
        comment: "Cambia la foto",
        createdAt: "2026-12-07T11:00:00.000Z",
      }],
    });

    await mount();

    expect(approvalActions.listApprovalLinksAction).toHaveBeenCalledWith(WS, { pieceId: PIECE_ID });
    expect(approvalActions.listPieceApprovalDecisionsAction).toHaveBeenCalledWith(WS, PIECE_ID);
    expect(container!.textContent).toContain("Aprobación del cliente");
    expect(container!.textContent).toContain("Entrega de diciembre");
    expect(container!.textContent).toContain("Cambia la foto");
    expect(Array.from(container!.querySelectorAll("button")).some((b) => b.textContent === "Revocar enlace")).toBe(true);
  });

  it("oculta la sección cuando el piloto de aprobación no está activo en el espacio (NOT_FOUND)", async () => {
    setupHappyMocks(makePiece({ status: "revision" }));
    approvalActions.listApprovalLinksAction.mockResolvedValue({ ok: false, code: "NOT_FOUND", message: "No disponible" });

    await mount();
    await flush();

    expect(container!.textContent).not.toContain("Aprobación del cliente");
    expect(container!.textContent).not.toContain("No disponible");
  });
});
