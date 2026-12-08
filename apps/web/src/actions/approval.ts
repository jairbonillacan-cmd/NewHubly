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
import {
  getApprovalLinkService,
  issueApprovalLinkWithEmail,
  type ApprovalEmailDelivery,
} from "../server/composition/approval-team";

export type ApprovalActionErrorCode = Exclude<ApprovalErrorCode, "PILOT_DISABLED"> | "INTERNAL";
export type ApprovalActionResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: ApprovalActionErrorCode; message: string };

export type { ApprovalEmailDelivery };

export interface IssuedApprovalLinkActionData {
  link: ApprovalLinkSummary;
  /** Ruta relativa `/aprobar#<token>` mostrada una sola vez al emitir el enlace. */
  approvalPath: string;
  /** URL absoluta lista para copiar una sola vez al emitir el enlace. */
  approvalUrl: string;
  /** Resultado del envío opcional del enlace por correo (ADR 0018 v1.1). */
  emailDelivery: ApprovalEmailDelivery;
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
  return runApprovalAction(() => issueApprovalLinkWithEmail(workspaceId, input));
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
