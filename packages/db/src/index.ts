import "server-only";
import * as schema from "./schema";

export { sql } from "drizzle-orm";
export { schema };
export * from "./schema";
export { withUserContext, type DbTransaction, type UserClaims, type UserContext } from "./context";
export { DrizzleNoteRepository, DrizzleTodoRepository, DrizzleUserPreferencesRepository, DrizzleWorkspaceRepository, escapeLikePattern, type NoteSearchFilter, type UserWorkspaceSummary, type WorkspaceInvitationRecord, type WorkspaceRepository } from "./repositories";

export { DrizzleChatRepository } from "./repositories/chat";
export {
  betterAuthD1Schema,
  createBetterAuthD1Database,
  TenantAccessError,
  TenantDb,
  type BetterAuthD1Database,
  type BetterAuthD1Drizzle,
  type BetterAuthD1Schema,
  type TenantScope,
  type VerifiedUserSession,
} from "./tenant-db";
export {
  D1NoteRepository, D1TodoRepository, D1UserPreferencesRepository, D1UserPresenceRepository, D1WorkspaceRepository,
  type D1PresenceStatus,
} from "./repositories/d1-core";
export {
  D1ChatAttachmentRepository,
  D1ChatRepository,
  type ChatAttachmentPurgePaths,
  type ConfirmChatAttachmentInput,
  type D1ChatAttachmentMimeType,
  type D1ChatAttachmentRecord,
  type D1ChatAttachmentReservation,
  type ReserveChatAttachmentInput,
} from "./repositories/d1-chat";
