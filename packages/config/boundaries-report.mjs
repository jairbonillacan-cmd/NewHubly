// Evalúa el resultado JSON de dependency-cruiser y las reglas de fronteras e higiene de CI (ADR 0002, ADR 0006, Issue #69).
import { readFileSync, readdirSync } from "node:fs";
import { relative, resolve } from "node:path";

export function evaluateCruise(result, expectedRoots) {
  const problems = [];
  const modules = result?.modules ?? [];
  const violations = result?.summary?.violations ?? [];

  for (const v of violations) {
    if (v.rule?.severity === "error") problems.push(`${v.rule.name}: ${v.from} → ${v.to}`);
  }
  if (modules.length === 0) problems.push("dependency-cruiser no analizó ningún módulo");
  for (const root of expectedRoots) {
    if (!modules.some((m) => m.source.startsWith(`${root}/`))) problems.push(`sin módulos analizados en ${root}`);
  }
  return problems;
}

const HEROUI_PRO_RE = /@heroui(-|\/)pro\b/;
const HEROUI_CSS_IMPORT_RE = /@import\s+(?:url\()?["']@heroui(\/styles)?/;
const HEROUI_CODE_IMPORT_RE = /(from\s+["']@heroui(\/.*)?["']|import\s+["']@heroui(\/.*)?["'])/;
const HEROUI_PRO_CODE_IMPORT_RE = /(from\s+["']@heroui(-|\/)pro(\/.*)?["']|import\s+["']@heroui(-|\/)pro(\/.*)?["'])/;

// Regla 1 (#69): Registro explícito y documentado de rutas vigentes en apps/web/src/app.
export const KNOWN_APP_ROUTES = new Map([
  ["/", "Página principal pública (landing)"],
  ["/chat", "Chat interno de agencias habilitadas"],
  ["/chat/sin-leer", "Chat abierto en la vista «Sin leer» (#212)"],
  ["/hub", "Hub: el centro del espacio de trabajo (antes /hoy)"],
  ["/calendario", "Herramienta Calendario del carril (#212)"],
  ["/contenido", "Herramienta Contenido del carril (#212)"],
  ["/clientes", "Herramienta Clientes del carril (#212)"],
  ["/anuncios", "Herramienta Anuncios del carril (#212)"],
  ["/reportes", "Herramienta Reportes del carril (#212)"],
  ["/login", "Inicio de sesión y enlace mágico"],
  ["/registro", "Creación de cuenta (#212)"],
  ["/invitacion", "Aceptación de invitación a agencia por fragmento URL"],
  ["/privacidad", "Política de privacidad pública"],
  ["/terminos", "Términos del servicio públicos"],
  ["/precios", "Planes y precios públicos (precio en «Próximamente»)"],
  ["/api/chat", "API privada de chat de agencia"],
  ["/api/chat/attachments", "Subida y firma privada de adjuntos del chat de agencia"],
  ["/api/auth/[...all]", "Endpoint servidor de Better Auth con cookies HttpOnly (ADR 0015)"],
  ["/auth/callback", "Callback de intercambio de código de autenticación (legacy hasta migración Better Auth)"],
  ["/auth/confirm", "Enlaces de los correos de Auth (legacy hasta migración Better Auth)"],
]);

// Regla 3 (#69): Lista blanca explícita de claves de preferencias de interfaz en localStorage/sessionStorage.
export const ALLOWED_BROWSER_STORAGE_KEYS = new Set(["hubly-theme", "hubly-accent", "hubly-accent-color", "hubly-estilo", "hubly-hud", "hubly-fondo-movimiento", "hubly-widgets", "hubly_tz_refresh_attempted", "hubly-carril", "hubly-lienzo"]);

// Regla 4 (#69): Placeholders neutros y correos oficiales de contacto de Hubly permitidos en interfaz y enlaces mailto:.
export const ALLOWED_UI_PLACEHOLDER_EMAILS = new Set([
  "equipo@agencia.es",
  "privacidad@hubly.mx",
  "legal@hubly.mx",
  "soporte@hubly.mx",
  "hola@hubly.mx",
  "no-responder@hubly.mx",
  "privacidad@hubly.es",
  "legal@hubly.es",
  "soporte@hubly.es",
  "hola@hubly.es",
]);

const IGNORED_DIRS = new Set(["node_modules", ".next", ".turbo", ".git", "dist", ".wrangler", ".vinext", ".cloudflare"]);

export function listProjectFiles(dir, filter = {}) {
  const entries = readdirSync(dir, { withFileTypes: true });
  return entries.flatMap((entry) => {
    if (IGNORED_DIRS.has(entry.name)) return [];
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) return listProjectFiles(full, filter);
    const nameMatch = filter.names ? filter.names.includes(entry.name) : false;
    const extMatch = filter.extensions ? filter.extensions.some((ext) => entry.name.endsWith(ext)) : false;
    return nameMatch || extMatch ? [full] : [];
  });
}

function normalizeItems(files, options = {}) {
  const repoRoot = options.repoRoot ?? process.cwd();
  const readFile = options.readFile ?? ((f) => readFileSync(f, "utf8"));
  return files.map((item) => {
    const filePath = typeof item === "string" ? item : item.path;
    const rel = (repoRoot ? relative(repoRoot, filePath) : filePath).replaceAll("\\", "/");
    const content = typeof item === "string" ? readFile(filePath) : item.content;
    return { rel, content };
  });
}

export function isProductionCodePath(rel) {
  if (rel.startsWith("packages/config/") || rel.endsWith(".d.ts") || rel.endsWith(".sql")) return false;
  if (/(^|\/)(tests|__tests__|drizzle|migrations)\//.test(rel)) return false;
  return !/\.(test|spec|stories)\.[cm]?[jt]sx?$/.test(rel);
}

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

export function findHeroUiManifestViolations(files, options = {}) {
  const violations = [];
  for (const { rel, content } of normalizeItems(files, options)) {
    if (HEROUI_PRO_RE.test(content)) {
      violations.push(`${rel}: mención prohibida de HeroUI Pro en manifiesto (Constitución #4, ADR 0006)`);
    }
  }
  return violations;
}

export function findHeroUiCssViolations(files, options = {}) {
  const violations = [];
  for (const { rel, content } of normalizeItems(files, options)) {
    if (HEROUI_PRO_RE.test(content)) {
      violations.push(`${rel}: importación prohibida de HeroUI Pro en CSS (Constitución #4, ADR 0006)`);
    }
    if (!rel.startsWith("packages/ui/") && HEROUI_CSS_IMPORT_RE.test(content)) {
      violations.push(`${rel}: @import de @heroui/styles solo está permitido dentro de packages/ui (ADR 0006)`);
    }
  }
  return violations;
}

export function findHeroUiCodeViolations(files, options = {}) {
  const violations = [];
  for (const { rel, content } of normalizeItems(files, options)) {
    if (rel.startsWith("packages/config/")) continue;
    if (HEROUI_PRO_CODE_IMPORT_RE.test(content)) {
      violations.push(`${rel}: importación prohibida de HeroUI Pro (Constitución #4, ADR 0006)`);
    }
    if (!rel.startsWith("packages/ui/") && HEROUI_CODE_IMPORT_RE.test(content)) {
      violations.push(`${rel}: @heroui/* solo puede importarse dentro de packages/ui (ADR 0006)`);
    }
  }
  return violations;
}

export function routePathFromAppFile(relPath) {
  const normalized = relPath.replaceAll("\\", "/").replace(/^.*?apps\/web\/src\/app\/?/, "");
  const withoutLeaf = normalized.replace(/(?:^|\/)(page\.tsx|route\.ts)$/, "");
  const segments = withoutLeaf
    .split("/")
    .filter((seg) => seg.length > 0 && !(seg.startsWith("(") && seg.endsWith(")")));
  return segments.length === 0 ? "/" : `/${segments.join("/")}`;
}

// Regla 1 (#69): Sin rutas huérfanas en apps/web/src/app.
export function findOrphanRouteViolations(routeFiles, appSourceFiles = [], options = {}) {
  const knownRoutes = options.knownRoutes ?? KNOWN_APP_ROUTES;
  const routes = normalizeItems(routeFiles, options);
  const sources = normalizeItems(appSourceFiles, options);
  const violations = [];

  for (const { rel } of routes) {
    const route = routePathFromAppFile(rel);
    if (!knownRoutes.has(route)) {
      violations.push(
        `${rel}: la ruta "${route}" no está registrada en KNOWN_APP_ROUTES (#69). Al retirar una pantalla se debe borrar su ruta y añadir redirección permanente en next.config.ts.`,
      );
    }
    if (route !== "/") {
      const referencePath = route.replace(/\/\[\.\.\.[^\]]+\]$/, "");
      const escaped = referencePath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const refRe = new RegExp(`["'\`][^"'\`]*${escaped}(?:["'\`/?#]|$)`);
      const isReferenced = sources.some((src) => src.rel !== rel && refRe.test(src.content));
      if (!isReferenced) {
        violations.push(
          `${rel}: la ruta "${route}" es huérfana (sin enlaces ni referencias en apps/web/src). Enlázala o elimínala con redirección permanente en next.config.ts (#69).`,
        );
      }
    }
  }
  return violations;
}

// Regla 2 (#69, ADR 0015): La base de datos, integraciones y clientes de autenticación solo se tocan en el servidor.
const FORBIDDEN_CLIENT_DB_IMPORT_RE =
  /(?:from\s+["']|import\s*\(\s*["']|require\s*\(\s*["'])(@hubly\/db(?:\/[^"']*)?|@hubly\/integrations(?:\/[^"']*)?|better-auth(?:\/[^"']*)?|@supabase\/supabase-js(?:\/[^"']*)?|@supabase\/ssr(?:\/[^"']*)?|drizzle-orm(?:\/[^"']*)?|postgres(?:\/[^"']*)?)["']/g;

export function findClientDatabaseViolations(files, options = {}) {
  const violations = [];
  for (const { rel, content } of normalizeItems(files, options)) {
    if (!isProductionCodePath(rel)) continue;
    const stripped = stripComments(content).trimStart();
    if (!/^["']use client["']\s*;?/.test(stripped)) continue;
    for (const match of stripped.matchAll(FORBIDDEN_CLIENT_DB_IMPORT_RE)) {
      violations.push(`${rel}: archivo con "use client" no puede importar "${match[1]}"; la base de datos y sesión solo se tocan en el servidor (#69)`);
    }
  }
  return violations;
}

// Regla 3 (#69): Nada de sesión ni tokens en el navegador ni exposición de tokens desde Server Actions.
const SENSITIVE_STORAGE_KEY_RE = /(token|session|auth|jwt|secret|credential|supabase|access_token|refresh_token)/i;
const SERVER_ACTION_TOKEN_LEAK_RE = /\b(access_token|refresh_token|provider_token|provider_refresh_token|token_hash|client_secret)\b/;
const STORAGE_CALL_RE = /\b(?:localStorage|sessionStorage|storage)\s*\??\.\s*(?:getItem|setItem|removeItem)\s*\(\s*([^,)\s]+)/g;
const STORAGE_BRACKET_RE = /\b(?:localStorage|sessionStorage)\s*\[\s*([^\]]+)\s*\]/g;
const STORAGE_PROP_RE = /\b(?:localStorage|sessionStorage)\s*\.\s*(?!getItem\b|setItem\b|removeItem\b|clear\b|key\b|length\b)([a-zA-Z_$][\w$]*)/g;

export function findBrowserStorageAndTokenViolations(files, options = {}) {
  const allowedKeys = options.allowedKeys ?? ALLOWED_BROWSER_STORAGE_KEYS;
  const violations = [];

  for (const { rel, content } of normalizeItems(files, options)) {
    if (!isProductionCodePath(rel)) continue;
    const stripped = stripComments(content);
    const localConsts = new Map();
    for (const m of stripped.matchAll(/\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*["']([^"']+)["']/g)) {
      localConsts.set(m[1], m[2]);
    }

    const rawArgs = [
      ...[...stripped.matchAll(STORAGE_CALL_RE)].map((m) => m[1]),
      ...[...stripped.matchAll(STORAGE_BRACKET_RE)].map((m) => m[1]?.trim()),
      ...[...stripped.matchAll(STORAGE_PROP_RE)].map((m) => `"${m[1]}"`),
    ];

    for (const rawKey of rawArgs) {
      if (!rawKey) continue;
      const literalMatch = /^["'`]([^"'`]+)["'`]$/.exec(rawKey);
      const resolvedKey = literalMatch ? literalMatch[1] : localConsts.get(rawKey) ?? rawKey;
      if (SENSITIVE_STORAGE_KEY_RE.test(resolvedKey) || !allowedKeys.has(resolvedKey)) {
        violations.push(
          `${rel}: clave "${resolvedKey}" no permitida en localStorage/sessionStorage; prohibido guardar sesión/tokens en el navegador y solo se admiten preferencias en ALLOWED_BROWSER_STORAGE_KEYS (#69)`,
        );
      }
    }

    if (/^["']use server["']\s*;?/.test(stripped.trimStart())) {
      const leakMatch = SERVER_ACTION_TOKEN_LEAK_RE.exec(stripped);
      if (leakMatch) {
        violations.push(`${rel}: Server Action ("use server") no puede exponer ni manipular el campo de token "${leakMatch[1]}" hacia el cliente (#69)`);
      }
    }
  }
  return violations;
}

// Regla 4 (#69): Nada fijo de un cliente en código de producción (UUIDs, correos o condicionales por cliente/agencia).
const UUID_LITERAL_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/i;
const TENANT_BRANCH_RE =
  /\b(?:workspaceId|workspace_id|tenantId|tenant_id|clientId|client_id|agencyId|agency_id|workspaceName|agencyName|clientName)\s*(?:===|!==|==|!=)\s*["'`][^"'`]+["'`]|["'`][^"'`]+["'`]\s*(?:===|!==|==|!=)\s*\b(?:workspaceId|workspace_id|tenantId|tenant_id|clientId|client_id|agencyId|agency_id|workspaceName|agencyName|clientName)\b/;

const isAsciiLetter = (code) => (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
const isAsciiDigit = (code) => code >= 48 && code <= 57;
const isWordChar = (code) => isAsciiLetter(code) || isAsciiDigit(code) || code === 95;
const isEmailLocalChar = (code) =>
  isAsciiLetter(code) || isAsciiDigit(code) || code === 46 || code === 95 || code === 37 || code === 43 || code === 45;
const isEmailDomainChar = (code) => isAsciiLetter(code) || isAsciiDigit(code) || code === 46 || code === 45;

function extractQuotedStrings(source) {
  const literals = [];
  let i = 0;
  while (i < source.length) {
    const quote = source[i];
    if (quote !== '"' && quote !== "'" && quote !== "`") {
      i += 1;
      continue;
    }
    const start = i + 1;
    i += 1;
    let closed = false;
    while (i < source.length) {
      const ch = source[i];
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === quote) {
        literals.push(source.slice(start, i));
        i += 1;
        closed = true;
        break;
      }
      if (ch === "\n" && quote !== "`") break;
      i += 1;
    }
    if (!closed) i = start;
  }
  return literals;
}

function extractEmailsFromLiteral(text) {
  const emails = [];
  let minStart = 0;
  let searchFrom = 0;
  while (searchFrom < text.length) {
    const at = text.indexOf("@", searchFrom);
    if (at === -1) break;
    let left = at;
    while (left > minStart && isEmailLocalChar(text.charCodeAt(left - 1))) left -= 1;
    if (left === at) {
      searchFrom = at + 1;
      continue;
    }
    let right = at + 1;
    while (right < text.length && isEmailDomainChar(text.charCodeAt(right))) right += 1;
    const domain = text.slice(at + 1, right);
    let matchedEnd = -1;
    for (let dot = domain.lastIndexOf("."); dot >= 1; dot = domain.lastIndexOf(".", dot - 1)) {
      let tldEnd = dot + 1;
      while (tldEnd < domain.length && isAsciiLetter(domain.charCodeAt(tldEnd))) tldEnd += 1;
      if (tldEnd - (dot + 1) < 2) continue;
      const absEnd = at + 1 + tldEnd;
      if (absEnd === text.length || !isWordChar(text.charCodeAt(absEnd))) {
        matchedEnd = absEnd;
        break;
      }
    }
    if (matchedEnd !== -1) {
      emails.push(text.slice(left, matchedEnd));
      minStart = matchedEnd;
      searchFrom = matchedEnd;
    } else {
      searchFrom = at + 1;
    }
  }
  return emails;
}

export function findHardcodedTenantViolations(files, options = {}) {
  const allowedPlaceholders = options.allowedPlaceholderEmails ?? ALLOWED_UI_PLACEHOLDER_EMAILS;
  const violations = [];

  for (const { rel, content } of normalizeItems(files, options)) {
    if (!isProductionCodePath(rel)) continue;
    const stripped = stripComments(content);

    const uuidMatch = UUID_LITERAL_RE.exec(stripped);
    if (uuidMatch) {
      violations.push(`${rel}: UUID literal "${uuidMatch[0]}" prohibido en código de producción (#69)`);
    }

    for (const literal of extractQuotedStrings(stripped)) {
      for (const email of extractEmailsFromLiteral(literal)) {
        if (!allowedPlaceholders.has(email)) {
          violations.push(`${rel}: correo electrónico literal "${email}" prohibido en código de producción (#69)`);
        }
      }
    }

    if (TENANT_BRANCH_RE.test(stripped)) {
      violations.push(`${rel}: condicional por identificador o nombre de cliente/agencia fijo prohibido en código de producción (#69)`);
    }
  }
  return violations;
}

// Regla 5 (#69): Sin HTML sin sanitizar (dangerouslySetInnerHTML o asignación a innerHTML/outerHTML).
const JUSTIFIED_DANGER_COMMENT_RE = /hubly-allow-dangerously-set-inner-html:\s*\S+/;

export function findUnsanitizedHtmlViolations(files, options = {}) {
  const violations = [];
  for (const { rel, content } of normalizeItems(files, options)) {
    if (!isProductionCodePath(rel)) continue;
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] ?? "";
      const prevLine = i > 0 ? (lines[i - 1] ?? "") : "";
      if (/\bdangerouslySetInnerHTML\b/.test(line)) {
        const justified = JUSTIFIED_DANGER_COMMENT_RE.test(line) || JUSTIFIED_DANGER_COMMENT_RE.test(prevLine);
        if (!justified) {
          violations.push(`${rel}:${i + 1}: uso prohibido de dangerouslySetInnerHTML sin comentario de excepción justificado (#69)`);
        }
      }
      if (/\.\s*(?:innerHTML|outerHTML)\s*=/.test(line)) {
        violations.push(`${rel}:${i + 1}: asignación directa a innerHTML/outerHTML prohibida (#69)`);
      }
    }
  }
  return violations;
}
