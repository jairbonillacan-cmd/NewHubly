import "server-only";
import { signUpWithPasswordSchema } from "@hubly/contracts";

/** Solo «registro» cambia el destino: nunca se acepta una ruta libre en la URL, para no abrir una redirección. */
export const SIGNUP_FLOW = "registro";
export const HUB_PATH = "/hub";
export const HUB_WELCOME_PATH = "/hub?bienvenida=1";

export const destinationAfterEmailLink = (flow: string | null): string =>
  flow === SIGNUP_FLOW ? HUB_WELCOME_PATH : HUB_PATH;

/** Errores que /login sabe explicar; cualquier otro valor se ignora. */
export const EMAIL_LINK_ERRORS = { invalid: "enlace-invalido", expired: "enlace-caducado" } as const;

/**
 * Comprueba si un parámetro `callbackURL` apunta estrictamente al destino de bienvenida del registro
 * (`/hub?bienvenida=1` en el mismo origen), rechazando rutas arbitrarias u orígenes externos.
 */
export function isSignupCallbackDestination(rawCallbackUrl: string | null, siteUrl: string): boolean {
  if (!rawCallbackUrl) return false;
  const trimmed = rawCallbackUrl.trim();
  if (!trimmed || trimmed.startsWith("//") || trimmed.includes("\\")) return false;
  try {
    const base = new URL(siteUrl);
    const parsed = trimmed.startsWith("/") ? new URL(trimmed, base.origin) : new URL(trimmed);
    if (parsed.origin !== base.origin) return false;
    return parsed.pathname === HUB_PATH && parsed.searchParams.get("bienvenida") === "1";
  } catch {
    return false;
  }
}

/**
 * Resuelve el único destino permitido tras verificar un enlace de correo en `/api/auth/[...all]`:
 * `/hub?bienvenida=1` solo para el flujo `registro`, y `/hub` en cualquier otro caso (sin redirecciones abiertas).
 */
export function resolveSafeEmailCallbackDestination(requestUrl: URL, siteUrl: string): string {
  const flow = requestUrl.searchParams.get("flujo");
  if (flow === SIGNUP_FLOW) return HUB_WELCOME_PATH;
  const callbackUrl = requestUrl.searchParams.get("callbackURL");
  if (isSignupCallbackDestination(callbackUrl, siteUrl)) return HUB_WELCOME_PATH;
  return HUB_PATH;
}

/**
 * El nombre del espacio elegido al registrarse se guarda en el usuario de D1 (columna `workspace_name`)
 * para sobrevivir a la confirmación en otro navegador o dispositivo. Siempre se valida con el esquema del formulario.
 */
export function workspaceNameFromMetadata(metadata: unknown): string | undefined {
  const obj = metadata as { workspace_name?: unknown; workspaceName?: unknown } | null | undefined;
  const raw = obj?.workspace_name ?? obj?.workspaceName;
  const parsed = signUpWithPasswordSchema.shape.workspaceName.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

export const DISPLAY_NAME_MAX = 60;

/** Limpia caracteres de control/bidi/invisibles y espacios repetidos, corta al máximo y rechaza vacíos. */
export function normalizeDisplayName(input: string): string | null {
  const sanitized = input
    .replace(/\s+/g, " ")
    .replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, DISPLAY_NAME_MAX);
  return sanitized || null;
}
