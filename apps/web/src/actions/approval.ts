"use server";
import { redirect } from "next/navigation";
import {
  ApprovalAccessError,
  ApprovalRequestError,
  type ApprovalDecisionRecord,
  type ApprovalErrorCode,
  type ApprovalHubSummary,
  type ApprovalLinkSummary,
  type ContentPiece,
  type ListApprovalLinksOptions,
} from "@hubly/application";
import type {
  CreateApprovalLinkInput,
  RevokeApprovalLinkInput,
  WithdrawFromApprovalInput,
} from "@hubly/contracts";
import { isSessionExpiredError } from "../server/composition/auth";
import { getApprovalLinkService } from "../server/composition/approval-team";
import { resolveRuntimeEnv, resolveSiteUrl } from "../server/composition/runtime-env";

export type ApprovalActionErrorCode = Exclude<ApprovalErrorCode, "PILOT_DISABLED"> | "INTERNAL";
export type ApprovalActionResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: ApprovalActionErrorCode; message: string };

export interface IssuedApprovalLinkActionData {
  link: ApprovalLinkSummary;
  /** Ruta relativa `/aprobar#<token>` mostrada una sola vez al emitir el enlace. */
  approvalPath: string;
  /** URL absoluta lista para copiar una sola vez al emitir el enlace. */
  approvalUrl: string;
}

async function runApprovalAction<T>(task: () => Promise<T>): Promise<ApprovalActionResult<T>> {
  try {
    return { ok: true, data: await task() };
  } catch (error) {
    if (isSessionExpiredError(error)) redirect("/login");
    if (error instanceof ApprovalAccessError) {
      if (error.code === "UNAUTHENTICATED") redirect("/login");
      if (error.code === "PILOT_DISABLED" || error.code === "NOT_FOUND") {
        return { ok: false, code: "NOT_FOUND", message: "Aprobación del cliente no disponible en este espacio." };
      }
      return { ok: false, code: "FORBIDDEN", message: error.message };
    }
    if (error instanceof ApprovalRequestError) {
      return { ok: false, code: error.code, message: error.message };
    }
    console.error("[aprobacion/action] fallo inesperado", { name: (error as Error | null)?.name });
    return { ok: false, code: "INTERNAL", message: "No se pudo completar la operación de aprobación del cliente." };
  }
}

export async function issueApprovalLinkAction(
  workspaceId: string,
  input: CreateApprovalLinkInput,
): Promise<ApprovalActionResult<IssuedApprovalLinkActionData>> {
  return runApprovalAction(async () => {
    const service = await getApprovalLinkService(workspaceId, { readOnly: false });
    const issued = await service.issueLink(input);
    const siteUrl = resolveSiteUrl(await resolveRuntimeEnv());
    return {
      link: issued.link,
      approvalPath: issued.approvalPath,
      approvalUrl: `${siteUrl}${issued.approvalPath}`,
    };
  });
}

export async function listApprovalLinksAction(
  workspaceId: string,
  options?: ListApprovalLinksOptions,
): Promise<ApprovalActionResult<ApprovalLinkSummary[]>> {
  return runApprovalAction(async () => {
    const service = await getApprovalLinkService(workspaceId, { readOnly: true });
    return service.listLinks(options);
  });
}

export async function listPieceApprovalDecisionsAction(
  workspaceId: string,
  pieceId: string,
): Promise<ApprovalActionResult<ApprovalDecisionRecord[]>> {
  return runApprovalAction(async () => {
    const service = await getApprovalLinkService(workspaceId, { readOnly: true });
    return service.listPieceDecisions(pieceId);
  });
}

export async function revokeApprovalLinkAction(
  workspaceId: string,
  input: RevokeApprovalLinkInput,
): Promise<ApprovalActionResult<ApprovalLinkSummary>> {
  return runApprovalAction(async () => {
    const service = await getApprovalLinkService(workspaceId, { readOnly: false });
    return service.revokeLink(input);
  });
}

export async function withdrawPieceFromApprovalAction(
  workspaceId: string,
  input: WithdrawFromApprovalInput,
): Promise<ApprovalActionResult<ContentPiece>> {
  return runApprovalAction(async () => {
    const service = await getApprovalLinkService(workspaceId, { readOnly: false });
    return service.withdrawPiece(input);
  });
}

export async function loadHubApprovalSummaryAction(
  workspaceId: string,
): Promise<ApprovalActionResult<ApprovalHubSummary>> {
  return runApprovalAction(async () => {
    const service = await getApprovalLinkService(workspaceId, { readOnly: true });
    return service.listHubApprovalSummary();
  });
}
