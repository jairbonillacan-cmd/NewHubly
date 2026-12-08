// Puerto de correo transaccional y plantillas puras en español para hubly.mx (ADR 0015).
import { APPROVAL_LINK_MAX_PIECES, APPROVAL_TOKEN_LENGTH, type InvitationRole } from "@hubly/domain";

export type EmailProvider = "resend" | "cloudflare" | "memory";
export type EmailTemplateKind = "verification" | "magic_link" | "password_reset" | "workspace_invitation" | "client_approval";

export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
  from?: string;
}

export interface EmailSendResult { id: string; provider: EmailProvider; }
export interface EmailPort { send(message: EmailMessage): Promise<EmailSendResult>; }

export const DEFAULT_EMAIL_FROM = "Hubly <no-responder@send.hubly.mx>";

const CONTROL_RE = /[\u0000-\u001F\u007F-\u009F]/;
const CONTROL_GLOBAL_RE = /[\u0000-\u001F\u007F-\u009F]+/g;
const EMAIL_LOCAL_RE = /^[a-zA-Z0-9._%+-]+$/;
const DOMAIN_LABEL_RE = /^[a-zA-Z0-9-]+$/;
const EMAIL_TLD_RE = /^[a-zA-Z]{2,63}$/;
const ACTION_URL_RE = /^([a-z][a-z0-9+.-]*):\/\/([^/?#\s<>"\\]+)([/?#][^\s<>"\\]*)?$/i;
const PORT_RE = /^\d{1,5}$/;
const APPROVAL_ACTION_PATH_RE = new RegExp(`^/aprobar#[A-Za-z0-9_-]{${APPROVAL_TOKEN_LENGTH}}$`);

const ROLE_LABELS: Record<InvitationRole, string> = {
  admin: "Administrador",
  editor: "Editor",
  viewer: "Lector",
};

const HTML_ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch] ?? ch);
}

export function isValidHostname(host: string): boolean {
  if (host.length === 0 || host.length > 253) return false;
  const labels = host.split(".");
  for (const label of labels) {
    if (
      label.length === 0 ||
      label.length > 63 ||
      label.startsWith("-") ||
      label.endsWith("-") ||
      !DOMAIN_LABEL_RE.test(label)
    ) {
      return false;
    }
  }
  return true;
}

export function isValidEmailAddress(email: string): boolean {
  if (email.length === 0 || email.length > 254 || CONTROL_RE.test(email)) return false;
  const at = email.indexOf("@");
  if (at <= 0 || at !== email.lastIndexOf("@")) return false;
  const local = email.slice(0, at);
  if (
    local.length > 64 ||
    local.startsWith(".") ||
    local.endsWith(".") ||
    local.includes("..") ||
    !EMAIL_LOCAL_RE.test(local)
  ) {
    return false;
  }
  const domain = email.slice(at + 1);
  if (domain.length < 3 || !isValidHostname(domain)) return false;
  const lastDot = domain.lastIndexOf(".");
  if (lastDot <= 0) return false;
  return EMAIL_TLD_RE.test(domain.slice(lastDot + 1));
}

export function assertSafeEmailActionUrl(rawUrl: string): string {
  if (CONTROL_RE.test(rawUrl)) throw new Error("La URL de acción del correo no es válida");
  const trimmed = rawUrl.trim();
  if (!trimmed) throw new Error("La URL de acción del correo no es válida");
  const match = ACTION_URL_RE.exec(trimmed);
  if (!match?.[1] || !match[2] || match[2].includes("@")) throw new Error("La URL de acción del correo no es válida");
  const scheme = match[1].toLowerCase();
  const authority = match[2];
  const colon = authority.indexOf(":");
  let rawHost: string;
  let port: string | undefined;
  if (colon === -1) {
    rawHost = authority;
  } else {
    if (authority.indexOf(":", colon + 1) !== -1) throw new Error("La URL de acción del correo no es válida");
    rawHost = authority.slice(0, colon);
    port = authority.slice(colon + 1);
    if (!PORT_RE.test(port) || Number(port) < 1 || Number(port) > 65535) {
      throw new Error("La URL de acción del correo no es válida");
    }
  }
  const host = rawHost.toLowerCase();
  if (!isValidHostname(host)) throw new Error("La URL de acción del correo no es válida");
  const isHttps = scheme === "https" && (host.includes(".") || host === "localhost");
  const isLocalHttp = scheme === "http" && (host === "localhost" || host === "127.0.0.1");
  if (!isHttps && !isLocalHttp) throw new Error("La URL de acción del correo debe usar HTTPS o localhost");
  return `${scheme}://${host}${port ? `:${port}` : ""}${match[3] ?? ""}`;
}

function assertRecipient(rawTo: string): string {
  if (CONTROL_RE.test(rawTo)) throw new Error("La dirección de correo destinataria no es válida");
  const to = rawTo.trim();
  if (!isValidEmailAddress(to)) throw new Error("La dirección de correo destinataria no es válida");
  return to;
}

const sanitizeInline = (value: string): string => value.replace(CONTROL_GLOBAL_RE, " ").replace(/\s{2,}/g, " ").trim();

function renderTemplate(opts: { to: string; subject: string; heading: string; paragraphs: readonly string[]; ctaLabel: string; actionUrl: string }): EmailMessage {
  const to = assertRecipient(opts.to);
  const safeUrl = assertSafeEmailActionUrl(opts.actionUrl);
  const subject = sanitizeInline(opts.subject);
  const escapedUrl = escapeHtml(safeUrl);
  const body = opts.paragraphs.map((p) => `<p style="margin:0 0 14px;color:#3F424A;font-size:15px;line-height:1.55;">${escapeHtml(p)}</p>`).join("");
  const html = `<!doctype html><html lang="es"><body style="margin:0;padding:24px;background:#F7F7F8;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#111316;"><div style="max-width:540px;margin:0 auto;background:#FFFFFF;border:1px solid #E4E4E7;border-radius:10px;padding:28px;"><p style="margin:0 0 18px;font-size:14px;font-weight:600;color:#1D4ED8;">Hubly</p><h1 style="margin:0 0 16px;font-size:20px;line-height:1.3;color:#111316;">${escapeHtml(opts.heading)}</h1>${body}<p style="margin:22px 0;"><a href="${escapedUrl}" style="display:inline-block;padding:12px 20px;background:#1D4ED8;color:#FFFFFF;text-decoration:none;border-radius:8px;font-size:15px;font-weight:600;">${escapeHtml(opts.ctaLabel)}</a></p><p style="margin:0 0 16px;color:#5A5D66;font-size:13px;line-height:1.5;word-break:break-all;">Si el botón no abre, copia y pega este enlace en tu navegador:<br /><a href="${escapedUrl}" style="color:#1D4ED8;">${escapedUrl}</a></p><p style="margin:18px 0 0;padding-top:14px;border-top:1px solid #ECECEF;color:#5A5D66;font-size:12px;">Hubly · Espacio de trabajo para marketing · hubly.mx</p></div></body></html>`;
  const text = [opts.heading, "", ...opts.paragraphs, "", `${opts.ctaLabel}: ${safeUrl}`, "", "Hubly · hubly.mx"].join("\n");
  return { to, subject, html, text };
}

export interface VerificationEmailInput { to: string; actionUrl: string; workspaceName?: string; }
export function buildVerificationEmail(input: VerificationEmailInput): EmailMessage {
  const ws = input.workspaceName ? sanitizeInline(input.workspaceName) : "";
  const intro = ws.length > 0
    ? `Confirma esta dirección para activar tu cuenta y entrar al espacio «${ws}» en Hubly.`
    : "Confirma esta dirección para activar tu cuenta y entrar a tu espacio en Hubly.";
  return renderTemplate({ to: input.to, subject: "Confirma tu correo en Hubly", heading: "Confirma tu correo", paragraphs: [intro, "Si no creaste esta cuenta, puedes ignorar este correo."], ctaLabel: "Confirmar correo", actionUrl: input.actionUrl });
}

export interface MagicLinkEmailInput { to: string; actionUrl: string; }
export function buildMagicLinkEmail(input: MagicLinkEmailInput): EmailMessage {
  return renderTemplate({ to: input.to, subject: "Tu enlace para entrar a Hubly", heading: "Entra a tu espacio en Hubly", paragraphs: ["Usa este enlace para iniciar sesión en Hubly sin escribir contraseña.", "El enlace es personal y caduca pronto. Si no lo pediste, puedes ignorar este correo."], ctaLabel: "Entrar a Hubly", actionUrl: input.actionUrl });
}

export interface PasswordResetEmailInput { to: string; actionUrl: string; }
export function buildPasswordResetEmail(input: PasswordResetEmailInput): EmailMessage {
  return renderTemplate({ to: input.to, subject: "Restablece tu contraseña en Hubly", heading: "Cambia tu contraseña", paragraphs: ["Recibimos una solicitud para restablecer la contraseña de tu cuenta en Hubly.", "Si no hiciste esta solicitud, ignora este correo y tu contraseña seguirá igual."], ctaLabel: "Restablecer contraseña", actionUrl: input.actionUrl });
}

export interface WorkspaceInvitationEmailInput { to: string; actionUrl: string; workspaceName: string; role: InvitationRole; }
export function buildWorkspaceInvitationEmail(input: WorkspaceInvitationEmailInput): EmailMessage {
  const ws = sanitizeInline(input.workspaceName);
  if (ws.length === 0) throw new Error("El nombre del espacio es obligatorio para la invitación");
  if (typeof input.role !== "string" || !Object.hasOwn(ROLE_LABELS, input.role)) {
    throw new Error("Rol de invitación inválido");
  }
  const roleLabel = ROLE_LABELS[input.role];
  return renderTemplate({ to: input.to, subject: `Te invitaron a «${ws}» en Hubly`, heading: `Invitación a ${ws}`, paragraphs: [`Te invitaron a colaborar en el espacio «${ws}» en Hubly con el rol de ${roleLabel}.`, "Abre el enlace para aceptar la invitación y unirte al equipo. Si no esperabas este correo, puedes ignorarlo."], ctaLabel: "Aceptar invitación", actionUrl: input.actionUrl });
}

export interface ClientApprovalEmailInput {
  to: string;
  actionUrl: string;
  workspaceName: string;
  brandName?: string | null;
  label?: string | null;
  pieceCount: number;
  /** Fecha de caducidad en ISO UTC (p. ej. `link.expiresAt`). */
  expiresAt: string;
}

function formatApprovalExpiryForEmail(expiresAtIso: string): string {
  const parsedMs = Date.parse(expiresAtIso);
  if (!Number.isFinite(parsedMs)) throw new Error("La caducidad del enlace de aprobación no es válida");
  return new Intl.DateTimeFormat("es-MX", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(parsedMs));
}

function assertApprovalActionUrl(rawUrl: string): string {
  const safeUrl = assertSafeEmailActionUrl(rawUrl);
  const schemeEnd = safeUrl.indexOf("://");
  const pathStart = safeUrl.indexOf("/", schemeEnd + 3);
  const pathAndFragment = pathStart === -1 ? "" : safeUrl.slice(pathStart);
  if (!APPROVAL_ACTION_PATH_RE.test(pathAndFragment)) {
    throw new Error("El enlace de aprobación del correo debe apuntar a /aprobar con un token válido");
  }
  return safeUrl;
}

/** Plantilla pura en español para enviar el enlace de aprobación del cliente sin cuenta (ADR 0018 v1.1). */
export function buildClientApprovalEmail(input: ClientApprovalEmailInput): EmailMessage {
  const ws = sanitizeInline(input.workspaceName);
  if (ws.length === 0) throw new Error("El nombre del espacio es obligatorio para enviar la aprobación");
  if (!Number.isSafeInteger(input.pieceCount) || input.pieceCount < 1 || input.pieceCount > APPROVAL_LINK_MAX_PIECES) {
    throw new Error("La cantidad de piezas del enlace de aprobación no es válida");
  }
  const safeUrl = assertApprovalActionUrl(input.actionUrl);
  const expiresLabel = formatApprovalExpiryForEmail(input.expiresAt);
  const brand = input.brandName ? sanitizeInline(input.brandName) : "";
  const label = input.label ? sanitizeInline(input.label) : "";
  const piecesPhrase = input.pieceCount === 1 ? "1 pieza" : `${input.pieceCount} piezas`;
  const intro = brand.length > 0
    ? `${ws} te envió ${piecesPhrase} de «${brand}» para revisar y aprobar.`
    : `${ws} te envió ${piecesPhrase} para revisar y aprobar.`;
  const subject = brand.length > 0
    ? `${ws}: contenido de ${brand} listo para tu aprobación`
    : `${ws}: contenido listo para tu aprobación`;
  const heading = label.length > 0 ? label : "Contenido listo para tu aprobación";
  return renderTemplate({
    to: input.to,
    subject,
    heading,
    paragraphs: [
      intro,
      "Puedes ver los textos y medios, aprobar cada pieza o pedir cambios desde este enlace, sin crear una cuenta.",
      `El enlace funciona hasta el ${expiresLabel}. Si no esperabas este correo, puedes ignorarlo.`,
    ],
    ctaLabel: "Revisar contenido",
    actionUrl: safeUrl,
  });
}
