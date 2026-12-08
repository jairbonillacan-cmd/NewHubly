// Puertos y errores del portal de aprobación del cliente sin cuenta (ADR 0018 §2).
import type {
  ApprovalDecision,
  ApprovalDecisionRecord,
  ApprovalHubSummary,
  ApprovalLinkPieceState,
  ApprovalLinkSummary,
  ContentPiece,
  ContentPieceStatus,
  PublicApprovalMediaObject,
  PublicApprovalPortalView,
} from '@hubly/domain';

export type {
  ApprovalDecision,
  ApprovalDecisionRecord,
  ApprovalHubChangesItem,
  ApprovalHubExpiredItem,
  ApprovalHubSummary,
  ApprovalLinkPieceRecord,
  ApprovalLinkPieceState,
  ApprovalLinkSummary,
  PublicApprovalMediaItem,
  PublicApprovalMediaObject,
  PublicApprovalPiece,
  PublicApprovalPieceDecision,
  PublicApprovalPortalView,
} from '@hubly/domain';

export type ApprovalErrorCode = 'UNAUTHENTICATED' | 'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT' | 'VALIDATION';

export class ApprovalAccessError extends Error {
  readonly code: ApprovalErrorCode;
  constructor(code: 'UNAUTHENTICATED' | 'FORBIDDEN' | 'NOT_FOUND' = 'FORBIDDEN', message?: string) {
    super(
      message ??
        (code === 'UNAUTHENTICATED'
          ? 'Sesión no autenticada.'
          : code === 'NOT_FOUND'
            ? 'El recurso de aprobación solicitado no está disponible.'
            : 'No tienes permisos para gestionar enlaces de aprobación del cliente.'),
    );
    this.name = 'ApprovalAccessError';
    this.code = code;
  }
}

export class ApprovalRequestError extends Error {
  readonly code: 'VALIDATION' | 'CONFLICT';
  constructor(code: 'VALIDATION' | 'CONFLICT' = 'VALIDATION', message?: string) {
    super(
      message ??
        (code === 'CONFLICT'
          ? 'Conflicto con el estado actual de la aprobación del cliente.'
          : 'Datos inválidos para la operación de aprobación del cliente.'),
    );
    this.name = 'ApprovalRequestError';
    this.code = code;
  }
}

export interface IssueApprovalLinkRepoInput {
  workspaceId: string;
  linkId: string;
  tokenHash: string;
  label: string | null;
  createdAt: string;
  expiresAt: string;
  pieceIds: readonly string[];
}

export interface ListApprovalLinksOptions {
  pieceId?: string;
  onlyLive?: boolean;
  limit?: number;
}

export interface ApprovalLinkRepository {
  issueLink(input: IssueApprovalLinkRepoInput): Promise<ApprovalLinkSummary>;
  listLinks(workspaceId: string, options?: ListApprovalLinksOptions): Promise<ApprovalLinkSummary[]>;
  listPieceDecisions(workspaceId: string, pieceId: string): Promise<ApprovalDecisionRecord[]>;
  listDecisionsForPieces(workspaceId: string, pieceIds: readonly string[]): Promise<Record<string, ApprovalDecisionRecord[]>>;
  listHubApprovalSummary(workspaceId: string, nowIso: string, limit?: number): Promise<ApprovalHubSummary>;
  revokeLink(input: { workspaceId: string; linkId: string; revokedAt: string }): Promise<ApprovalLinkSummary | null>;
  withdrawPiece(input: { workspaceId: string; pieceId: string; withdrawnAt: string }): Promise<ContentPiece | null>;
}

export interface RecordPublicApprovalDecisionInput {
  tokenHash: string;
  pieceId: string;
  decisionId: string;
  decision: ApprovalDecision;
  reviewerName: string;
  comment: string | null;
  decidedAt: string;
}

export type RecordPublicApprovalDecisionResult =
  | { status: 'recorded'; linkId: string; decision: ApprovalDecisionRecord; pieceStatus: ContentPieceStatus }
  | { status: 'link_unavailable' }
  | { status: 'piece_not_found' }
  | { status: 'already_decided'; currentState: ApprovalLinkPieceState };

export interface ApprovalPublicRepository {
  findLiveLinkByTokenHash(tokenHash: string): Promise<PublicApprovalPortalView | null>;
  recordDecision(input: RecordPublicApprovalDecisionInput): Promise<RecordPublicApprovalDecisionResult>;
  resolveLiveMediaObject(linkId: string, assetId: string): Promise<PublicApprovalMediaObject | null>;
}
