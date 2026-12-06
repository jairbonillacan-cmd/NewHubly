// Cabeceras de seguridad de Hubly (Constitución, Seguridad: «CSP con nonce y cabeceras estrictas»; issue #91, ADR 0015).
// Sin dependencias de Node ni de terceros: compatible con Cloudflare Workers (`workerd` / `vinext`) y Next.js.

export const TURNSTILE_ORIGIN = "https://challenges.cloudflare.com";
const PRODUCTION_CANONICAL_HOST = "hubly.mx";

export interface CspOptions {
  nonce: string;
  isDev: boolean;
}

export interface StaticSecurityHeadersOptions {
  isProduction: boolean;
  isHttps?: boolean;
  hostname?: string;
}

export function createNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

export function buildContentSecurityPolicy({ nonce, isDev }: CspOptions): string {
  const connectSources = ["'self'", TURNSTILE_ORIGIN, ...(isDev ? ["ws:", "wss:"] : [])];
  return [
    "default-src 'self'",
    // `'strict-dynamic'` permite los chunks y el script de Turnstile inyectados desde scripts con nonce;
    // `https://challenges.cloudflare.com` queda también como respaldo para navegadores CSP2 (docs/seguridad/borde-cloudflare.md §6.4).
    // `'unsafe-eval'` se permite únicamente en desarrollo local (HMR).
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' ${TURNSTILE_ORIGIN}${isDev ? " 'unsafe-eval'" : ""}`,
    // HeroUI / React Aria y los tokens semánticos aplican atributos style en tiempo de ejecución; no ejecutan código.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src ${connectSources.join(" ")}`,
    // Turnstile renderiza su desafío en un iframe servido desde challenges.cloudflare.com.
    `frame-src ${TURNSTILE_ORIGIN}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "manifest-src 'self'",
    "worker-src 'self' blob:",
    ...(isDev ? [] : ["upgrade-insecure-requests"]),
  ].join("; ");
}

function isLocalOrPreviewHost(hostname: string | undefined): boolean {
  if (!hostname) return false;
  const host = hostname.toLowerCase();
  return (
    host === "localhost"
    || host === "127.0.0.1"
    || host === "::1"
    || host.endsWith(".localhost")
    || host === "workers.dev"
    || host.endsWith(".workers.dev")
  );
}

/** Cabeceras fijas que acompañan a la CSP en todas las respuestas. */
export function staticSecurityHeaders(options: StaticSecurityHeadersOptions): Record<string, string> {
  const { isProduction, isHttps = true, hostname } = options;
  const headers: Record<string, string> = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
    "Cross-Origin-Opener-Policy": "same-origin",
  };

  // HSTS solo sobre HTTPS en producción y fuera de localhost/*.workers.dev (sin `preload`: decisión exclusiva del dueño).
  if (isProduction && isHttps && !isLocalOrPreviewHost(hostname)) {
    headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains";
  }

  // Anti-indexación en previews de producción sobre subdominios distintos del dominio canónico `hubly.mx` (borde-cloudflare.md §5.4).
  if (isProduction && hostname && hostname.toLowerCase() !== PRODUCTION_CANONICAL_HOST) {
    headers["X-Robots-Tag"] = "noindex, nofollow";
  }

  return headers;
}
