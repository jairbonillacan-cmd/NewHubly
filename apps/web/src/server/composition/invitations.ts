import "server-only";
import { createHash, randomBytes } from "node:crypto";
import type { D1Database } from "@cloudflare/workers-types";
import { acceptInvitationInputSchema, inviteMemberInputSchema, revokeInvitationInputSchema } from "@hubly/contracts";
import { D1WorkspaceRepository, TenantAccessError, TenantDb, type WorkspaceInvitationRecord, type WorkspaceKind, type WorkspaceRole } from "@hubly/db";
import { getVerifiedServerSession, persistActiveWorkspaceCookie, type UserClaims } from "./auth";
import { getD1Database } from "./d1-runtime";

export interface InvitationContext {
  claims: UserClaims;
  workspaceId: string;
  workspaceKind: WorkspaceKind;
  role: WorkspaceRole;
  tenant?: TenantDb;
}

async function resolveTenant(ctx: InvitationContext): Promise<TenantDb> {
  if (ctx.tenant) return ctx.tenant;
  return new TenantDb(await getD1Database(), {
    userId: ctx.claims.sub,
    email: ctx.claims.email ?? null,
  });
}

export async function issueWorkspaceInvitation(
  ctx: InvitationContext,
  input: { email: string; role: "admin" | "editor" | "viewer"; expiresAt?: Date | string },
): Promise<{ invitation: WorkspaceInvitationRecord; invitationPath: string }> {
  const parsed = inviteMemberInputSchema.parse({ workspaceId: ctx.workspaceId, email: input.email, role: input.role });
  if (ctx.workspaceKind !== "agency") throw new Error("Solo se permiten invitaciones en espacios de tipo agencia");
  if (ctx.role !== "owner" && ctx.role !== "admin") throw new Error("Solo propietarios y administradores pueden gestionar invitaciones");
  if (ctx.role === "admin" && parsed.role === "admin") throw new Error("Solo un propietario puede invitar o revocar administradores");
  const wsRepo = new D1WorkspaceRepository(await resolveTenant(ctx));
  const email = parsed.email.trim().toLowerCase();
  if ((await wsRepo.listPendingInvitations(ctx.workspaceId)).some((inv) => inv.email.trim().toLowerCase() === email)) {
    throw new Error("Ya existe una invitación pendiente activa para este correo");
  }
  const rawToken = randomBytes(32).toString("base64url");
  const token_hash = createHash("sha256").update(rawToken, "utf8").digest("hex");
  const invitation = await wsRepo.createInvitationWithTokenHash({
    workspaceId: ctx.workspaceId,
    email,
    role: parsed.role,
    tokenHash: token_hash,
    ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
  });
  return { invitation, invitationPath: `/invitacion#${rawToken}` };
}

export async function revokePendingWorkspaceInvitation(ctx: InvitationContext, invitationId: string): Promise<void> {
  const parsed = revokeInvitationInputSchema.parse({ workspaceId: ctx.workspaceId, invitationId });
  if (ctx.workspaceKind !== "agency" || (ctx.role !== "owner" && ctx.role !== "admin")) {
    throw new Error("Solo propietarios y administradores pueden gestionar invitaciones");
  }
  await new D1WorkspaceRepository(await resolveTenant(ctx)).revokeInvitation(ctx.workspaceId, parsed.invitationId);
}

export async function acceptWorkspaceInvitationByToken(rawInputToken: string, bindingOverride?: D1Database): Promise<{ workspaceId: string }> {
  const cleaned = typeof rawInputToken === "string"
    ? (rawInputToken.includes("#") ? rawInputToken.slice(rawInputToken.lastIndexOf("#") + 1) : rawInputToken)
    : rawInputToken;
  const { rawToken } = acceptInvitationInputSchema.parse({ rawToken: cleaned });
  const session = await getVerifiedServerSession();
  const tenant = new TenantDb(bindingOverride ?? (await getD1Database()), {
    userId: session.claims.sub,
    email: session.email,
    emailVerified: Boolean(session.emailVerified),
  });
  const wsRepo = new D1WorkspaceRepository(tenant);
  const workspaceId = await wsRepo.acceptInvitation(rawToken);
  await persistActiveWorkspaceCookie(workspaceId);
  // Garantiza un espacio personal para reubicar notas/pendientes privados si la persona sale de la agencia (NV-1).
  try {
    await wsRepo.ensurePersonalWorkspace();
  } catch (err) {
    console.error("No se pudo aprovisionar el espacio personal tras aceptar invitación", logSafeError(err));
  }
  return { workspaceId };
}

/**
 * Datos de un error aptos para registros: solo `name` y `code`. El `message`, el `stack` o la `cause` de un error de
 * D1 o Better Auth pueden arrastrar el correo de la sesión o fragmentos del token (regla 6 de `boundaries-report.mjs`).
 */
export function logSafeError(err: unknown): { name?: string; code?: string | number } {
  const e = err as { name?: unknown; code?: unknown } | null;
  return {
    ...(typeof e?.name === "string" ? { name: e.name } : {}),
    ...(typeof e?.code === "string" || typeof e?.code === "number" ? { code: e.code } : {}),
  };
}

export type AcceptInvitationErrorCode = "SIN_SESION" | "CORREO_NO_COINCIDE" | "YA_MIEMBRO" | "INVALIDA" | "ERROR";
export type AcceptInvitationResult = { ok: true; workspaceId: string } | { ok: false; code: AcceptInvitationErrorCode; message: string };

const ACCEPT_MESSAGES: Record<AcceptInvitationErrorCode, string> = {
  SIN_SESION: "Inicia sesión con el correo al que llegó la invitación y vuelve a abrir el enlace.",
  CORREO_NO_COINCIDE: "Tu cuenta no coincide con el correo de la invitación. Inicia sesión con ese correo y vuelve a abrir el enlace.",
  YA_MIEMBRO: "Ya formas parte de esta agencia.",
  INVALIDA: "La invitación no es válida, ya se usó, se revocó o venció. Pide un enlace nuevo a quien administra la agencia.",
  ERROR: "No se pudo aceptar la invitación. Inténtalo de nuevo en unos minutos.",
};

/** Traduce el fallo a un código estable: en producción Next.js no deja pasar el mensaje de un error lanzado al cliente. */
export function classifyInvitationError(err: unknown): AcceptInvitationErrorCode {
  const e = err as { code?: unknown; message?: unknown; name?: unknown } | null;
  const message = typeof e?.message === "string" ? e.message : "";
  if (message.includes("Sesión caducada") || message.includes("Usuario no autenticado")) return "SIN_SESION";
  if (e?.name === "ZodError") return "INVALIDA";
  if (err instanceof TenantAccessError) {
    return message.toLowerCase().includes("correo") ? "CORREO_NO_COINCIDE" : "SIN_SESION";
  }
  if (message.includes("ya es miembro")) return "YA_MIEMBRO";
  if (message.includes("Invitación inválida") || message.includes("Token de invitación requerido")) return "INVALIDA";
  switch (e?.code) {
    case "23505": return "YA_MIEMBRO";
    case "22023": return "INVALIDA";
    case "42501": return message.includes("correo") ? "CORREO_NO_COINCIDE" : "SIN_SESION";
    default: return "ERROR";
  }
}

export async function acceptWorkspaceInvitationSafely(rawInputToken: string, bindingOverride?: D1Database): Promise<AcceptInvitationResult> {
  try {
    return { ok: true, ...(await acceptWorkspaceInvitationByToken(rawInputToken, bindingOverride)) };
  } catch (err) {
    const code = classifyInvitationError(err);
    if (code === "ERROR") console.error("Fallo inesperado al aceptar una invitación", logSafeError(err));
    return { ok: false, code, message: ACCEPT_MESSAGES[code] };
  }
}

/** Correo de la sesión actual, o null si no hay sesión válida. Para que /invitacion avise antes de intentar aceptar. */
export async function currentSessionEmail(): Promise<string | null> {
  try { return (await getVerifiedServerSession()).email ?? ""; } catch { return null; }
}
