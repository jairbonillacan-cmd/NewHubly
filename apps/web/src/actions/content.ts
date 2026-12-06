"use server";
import { redirect } from "next/navigation";
import {
  ContentAccessError,
  ContentRequestError,
  type Brand,
  type ContentBrandsOverview,
  type ContentErrorCode,
  type ContentPiece,
  type ContentPieceEvent,
  type ContentWorkspaceSnapshot,
} from "@hubly/application";
import {
  type ContentRangeFilterInput,
  type CreateBrandInput,
  type CreateContentPieceInput,
  type DeleteContentPieceInput,
  type RescheduleContentPieceInput,
  type TransitionContentPieceStatusInput,
  type UpdateBrandInput,
  type UpdateContentPieceInput,
} from "@hubly/contracts";
import { isSessionExpiredError } from "../server/composition/auth";
import { getContentService } from "../server/composition/content";

export type ContentActionErrorCode = Exclude<ContentErrorCode, "PILOT_DISABLED"> | "INTERNAL";
export type ContentActionResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: ContentActionErrorCode; message: string };

/**
 * Envuelve cada Server Action del calendario editorial:
 * - Si la sesión caducó, redirige a `/login` (issue 92).
 * - Devuelve errores tipados como dato (Next.js oculta mensajes de errores lanzados en producción).
 * - Unifica `PILOT_DISABLED` y `NOT_FOUND` para evitar oráculos de existencia/piloto de espacios ajenos.
 */
async function runContentAction<T>(task: () => Promise<T>): Promise<ContentActionResult<T>> {
  try {
    return { ok: true, data: await task() };
  } catch (error) {
    if (isSessionExpiredError(error)) redirect("/login");
    if (error instanceof ContentAccessError) {
      if (error.code === "UNAUTHENTICATED") redirect("/login");
      if (error.code === "PILOT_DISABLED" || error.code === "NOT_FOUND") {
        return { ok: false, code: "NOT_FOUND", message: "Calendario editorial no disponible en este espacio." };
      }
      return { ok: false, code: "FORBIDDEN", message: error.message };
    }
    if (error instanceof ContentRequestError) {
      return { ok: false, code: error.reason === "conflict" ? "CONFLICT" : "VALIDATION", message: error.message };
    }
    console.error("[contenido/action] fallo inesperado", { name: (error as Error | null)?.name });
    return { ok: false, code: "INTERNAL", message: "No se pudo completar la operación del calendario editorial." };
  }
}

export async function loadContentSnapshotAction(
  workspaceId: string,
  filter?: ContentRangeFilterInput,
): Promise<ContentActionResult<ContentWorkspaceSnapshot>> {
  return runContentAction(async () => {
    const service = await getContentService(workspaceId, { readOnly: true });
    return service.getSnapshot(filter);
  });
}

export async function loadContentPieceDetailAction(
  workspaceId: string,
  pieceId: string,
): Promise<ContentActionResult<{ piece: ContentPiece; events: ContentPieceEvent[] }>> {
  return runContentAction(async () => {
    const service = await getContentService(workspaceId, { readOnly: true });
    return service.getPieceDetail(pieceId);
  });
}

export async function countWeekContentPiecesAction(
  workspaceId: string,
  from: string,
  to: string,
): Promise<ContentActionResult<number>> {
  return runContentAction(async () => {
    const service = await getContentService(workspaceId, { readOnly: true });
    return service.countPiecesForWeek(from, to);
  });
}

/** Marcas del espacio (incluidas archivadas) para la pantalla de Clientes, y si la persona puede gestionarlas. */
export async function loadBrandsOverviewAction(workspaceId: string): Promise<ContentActionResult<ContentBrandsOverview>> {
  return runContentAction(async () => {
    const service = await getContentService(workspaceId, { readOnly: true });
    return service.getBrandsOverview();
  });
}

export async function createBrandAction(
  workspaceId: string,
  input: CreateBrandInput,
): Promise<ContentActionResult<Brand>> {
  return runContentAction(async () => {
    const service = await getContentService(workspaceId);
    return service.createBrand(input);
  });
}

export async function updateBrandAction(
  workspaceId: string,
  input: UpdateBrandInput,
): Promise<ContentActionResult<Brand>> {
  return runContentAction(async () => {
    const service = await getContentService(workspaceId);
    return service.updateBrand(input);
  });
}

export async function createContentPieceAction(
  workspaceId: string,
  input: CreateContentPieceInput,
): Promise<ContentActionResult<ContentPiece>> {
  return runContentAction(async () => {
    const service = await getContentService(workspaceId);
    return service.createPiece(input);
  });
}

export async function updateContentPieceAction(
  workspaceId: string,
  input: UpdateContentPieceInput,
): Promise<ContentActionResult<ContentPiece>> {
  return runContentAction(async () => {
    const service = await getContentService(workspaceId);
    return service.updatePiece(input);
  });
}

export async function transitionContentPieceStatusAction(
  workspaceId: string,
  input: TransitionContentPieceStatusInput,
): Promise<ContentActionResult<ContentPiece>> {
  return runContentAction(async () => {
    const service = await getContentService(workspaceId);
    return service.transitionPieceStatus(input);
  });
}

export async function rescheduleContentPieceAction(
  workspaceId: string,
  input: RescheduleContentPieceInput,
): Promise<ContentActionResult<ContentPiece>> {
  return runContentAction(async () => {
    const service = await getContentService(workspaceId);
    return service.reschedulePiece(input);
  });
}

export async function deleteContentPieceAction(
  workspaceId: string,
  input: DeleteContentPieceInput,
): Promise<ContentActionResult<{ deleted: true }>> {
  return runContentAction(async () => {
    const service = await getContentService(workspaceId);
    await service.deletePiece(input);
    return { deleted: true as const };
  });
}
