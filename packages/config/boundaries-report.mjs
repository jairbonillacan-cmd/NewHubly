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

// Regla 1 (#69, ADR 0016): Rutas retiradas que nunca deben reintroducirse (Corrections as Code).
// Las rutas nuevas ya no exigen editar una lista blanca manual: basta con estar referenciadas en apps/web/src.
export const RETIRED_APP_ROUTES = new Set(["/auth/callback", "/auth/confirm", "/hoy"]);

// Regla 3 (#69, ADR 0016): Prefijo seguro para preferencias visuales en localStorage/sessionStorage y claves retiradas.
// Cualquier clave sensible (token/session/auth/jwt/secret/password/cookie/etc.) o sin prefijo seguro se rechaza.
export const SAFE_BROWSER_PREFERENCE_KEY_RE = /^hubly[-_][a-z0-9_-]{1,48}$/;
export const RETIRED_BROWSER_STORAGE_KEYS = new Set(["hubly-espacio"]);

// Regla 4 (#69, ADR 0016): Dominios oficiales de contacto de Hubly y placeholders neutros permitidos en UI.
export const ALLOWED_UI_EMAIL_DOMAINS = new Set([
  "hubly.mx",
  "send.hubly.mx", // Subdominio de envío verificado en Resend (remitente transaccional, Fase 6).
  "hubly.es",
  "agencia.es",
  "example.com",
  "example.org",
  "ejemplo.com",
  // TLD reservado `.test` (RFC 2606): nunca enrutable, así que jamás es un cliente real. Solo cuentas sintéticas de
  // `pnpm dev:seed` (apps/web/scripts/dev-seed.ts), que además rechaza cualquier otro dominio.
  "hubly.test",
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

/**
 * Quita los segmentos dinámicos finales (`/[id]`, `/[...all]`) de una ruta. Sin regex: CodeQL marcó dos versiones
 * con retroceso exponencial (#406), así que se recorre por segmentos en tiempo lineal.
 */
export function stripTrailingDynamicSegments(route) {
  const segments = route.split("/");
  while (segments.length > 1) {
    const last = segments[segments.length - 1] ?? "";
    const inner = last.slice(1, -1);
    const isDynamic = last.length > 2 && last.startsWith("[") && last.endsWith("]") && !inner.includes("[") && !inner.includes("]");
    if (!isDynamic) break;
    segments.pop();
  }
  return segments.join("/");
}

// Regla 1 (#69, ADR 0016): Sin rutas huérfanas ni rutas retiradas en apps/web/src/app.
export function findOrphanRouteViolations(routeFiles, appSourceFiles = [], options = {}) {
  const retiredRoutes = options.retiredRoutes ?? RETIRED_APP_ROUTES;
  const routes = normalizeItems(routeFiles, options);
  const sources = normalizeItems(appSourceFiles, options);
  const violations = [];

  for (const { rel } of routes) {
    const route = routePathFromAppFile(rel);
    if (retiredRoutes.has(route)) {
      violations.push(
        `${rel}: la ruta "${route}" fue retirada y está prohibido reintroducirla (ADR 0015, ADR 0016).`,
      );
    }
    if (route !== "/") {
      const referencePath = stripTrailingDynamicSegments(route);
      let isReferenced = false;
      if (referencePath.length > 0) {
        const escaped = referencePath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const refRe = new RegExp(`["'\`][^"'\`]*${escaped}(?:["'\`/?#]|$)`);
        isReferenced = sources.some((src) => src.rel !== rel && refRe.test(src.content));
      }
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

// Regla 3 (#69, ADR 0016): Nada de sesión ni tokens en el navegador ni exposición de tokens desde Server Actions.
const SENSITIVE_STORAGE_KEY_RE =
  /(token|session|auth|jwt|secret|credential|password|passwd|cookie|csrf|oauth|api[-_]?key|supabase|access_token|refresh_token)/i;
const SERVER_ACTION_TOKEN_LEAK_RE =
  /\b(access_token|refresh_token|provider_token|provider_refresh_token|token_hash|tokenHash|client_secret)\b/;
const PUBLIC_APPROVAL_ROUTE_PATH_RE = /^apps\/web\/src\/app\/(?:\(aprobacion\)|api\/aprobacion)\//;
const STORAGE_CALL_RE = /\b(?:localStorage|sessionStorage|storage)\s*\??\.\s*(?:getItem|setItem|removeItem)\s*\(\s*([^,)\s]+)/g;
const STORAGE_BRACKET_RE = /\b(?:localStorage|sessionStorage)\s*\[\s*([^\]]+)\s*\]/g;
const STORAGE_PROP_RE = /\b(?:localStorage|sessionStorage)\s*\.\s*(?!getItem\b|setItem\b|removeItem\b|clear\b|key\b|length\b)([a-zA-Z_$][\w$]*)/g;

export function findBrowserStorageAndTokenViolations(files, options = {}) {
  const safeKeyRe = options.safeKeyPattern ?? SAFE_BROWSER_PREFERENCE_KEY_RE;
  const retiredKeys = options.retiredKeys ?? RETIRED_BROWSER_STORAGE_KEYS;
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
      const isStaticString = Boolean(literalMatch) || localConsts.has(rawKey);
      const resolvedKey = literalMatch ? literalMatch[1] : localConsts.get(rawKey) ?? rawKey;
      if (!isStaticString || SENSITIVE_STORAGE_KEY_RE.test(resolvedKey) || retiredKeys.has(resolvedKey) || !safeKeyRe.test(resolvedKey)) {
        violations.push(
          `${rel}: clave "${resolvedKey}" no permitida en localStorage/sessionStorage; prohibido guardar sesión/tokens o claves sin prefijo seguro hubly-*/hubly_* (#69, ADR 0016)`,
        );
      }
    }

    if (/^["']use server["']\s*;?/.test(stripped.trimStart())) {
      const leakMatch = SERVER_ACTION_TOKEN_LEAK_RE.exec(stripped);
      if (leakMatch) {
        violations.push(`${rel}: Server Action ("use server") no puede exponer ni manipular el campo de token "${leakMatch[1]}" hacia el cliente (#69)`);
      }
    }
    if (PUBLIC_APPROVAL_ROUTE_PATH_RE.test(rel)) {
      const leakMatch = SERVER_ACTION_TOKEN_LEAK_RE.exec(stripped);
      if (leakMatch) {
        violations.push(`${rel}: la ruta pública de aprobación no puede exponer ni manipular el campo de token "${leakMatch[1]}" (ADR 0018 §4)`);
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
  const allowedDomains = options.allowedEmailDomains ?? ALLOWED_UI_EMAIL_DOMAINS;
  const violations = [];

  for (const { rel, content } of normalizeItems(files, options)) {
    if (!isProductionCodePath(rel)) continue;
    const stripped = stripComments(content);

    const uuidMatch = UUID_LITERAL_RE.exec(stripped);
    if (uuidMatch) {
      violations.push(`${rel}: UUID literal "${uuidMatch[0]}" prohibido en código de producción (#69)`);
    }

    for (const email of extractEmailsFromLiteral(stripped)) {
      const domain = email.slice(email.indexOf("@") + 1).toLowerCase();
      if (!allowedDomains.has(domain)) {
        violations.push(`${rel}: correo electrónico literal "${email}" prohibido en código de producción (#69)`);
      }
    }

    if (TENANT_BRANCH_RE.test(stripped)) {
      violations.push(`${rel}: condicional por identificador o nombre de cliente/agencia fijo prohibido en código de producción (#69)`);
    }
  }
  return violations;
}

// Regla 6 (ADR 0016, «cero secretos en logs»): el código que corre en el Worker no registra errores completos.
// Un error de D1, Better Auth o un adaptador puede arrastrar correos, tokens o SQL en `message`/`stack`/`cause`;
// se registra solo `{ name, code }` (patrón de `api/chat/route.ts`). Detectado en `invitations.ts` (auditoría NV-12).
const CONSOLE_CALL_RE = /\bconsole\s*\.\s*(?:error|warn|log|info|debug)\s*\(/g;
const RAW_ERROR_ARG_RE = /^(?:err|error|e|ex|exception|cause|failure|reason)(?:\s*\.\s*(?:message|stack|cause))?$/;
const isRuntimeSourcePath = (rel) => /^(?:apps|packages)\/[^/]+\/src\//.test(rel);

/** Argumentos de nivel superior de una llamada que empieza en `openIndex` (el paréntesis de apertura). */
function topLevelCallArgs(text, openIndex) {
  const args = [];
  let depth = 0;
  let quote = null;
  let start = openIndex + 1;
  for (let i = openIndex; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") {
      depth--;
      if (depth === 0) {
        args.push(text.slice(start, i).trim());
        return args;
      }
    } else if (ch === "," && depth === 1) {
      args.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  return args;
}

export function findRawErrorLogViolations(files, options = {}) {
  const violations = [];
  for (const { rel, content } of normalizeItems(files, options)) {
    if (!isProductionCodePath(rel) || !isRuntimeSourcePath(rel)) continue;
    // Como `stripComments`, pero conservando los saltos de línea para reportar la línea real.
    const stripped = content
      .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, " "))
      .replace(/^[ \t]*\/\/.*$/gm, "");
    for (const match of stripped.matchAll(CONSOLE_CALL_RE)) {
      const openIndex = (match.index ?? 0) + match[0].length - 1;
      const raw = topLevelCallArgs(stripped, openIndex).find((arg) => RAW_ERROR_ARG_RE.test(arg));
      if (raw) {
        const line = stripped.slice(0, openIndex).split("\n").length;
        violations.push(`${rel}:${line}: no registres el error completo («${raw}»); registra solo { name, code } (ADR 0016, cero secretos en logs)`);
      }
    }
  }
  return violations;
}

// Regla 7 (ADR 0018, revisión de #400): sin `OR REPLACE` / `REPLACE INTO` en SQL de producción ni migraciones. D1 corre con
// `recursive_triggers` apagado, así que el borrado implícito de REPLACE no dispara los triggers de inmutabilidad
// (`*_no_delete`) y permite sobrescribir historial. Usa `INSERT ... ON CONFLICT DO UPDATE` explícito o falla.
const SQL_REPLACE_RE =
  /\b(?:(?:INSERT|UPDATE)\s+OR\s+REPLACE|REPLACE\s+INTO(?=\s+[`"\[]?[a-z_][a-z0-9_]*[`"\]]?(?:\s*\.\s*[`"\[]?[a-z_][a-z0-9_]*[`"\]]?)?\s*(?:\(|VALUES\b|SELECT\b|DEFAULT\s+VALUES\b)))/gi;
const SQL_MIGRATION_PATH_RE = /^packages\/db\/migrations\/[^/]+\.sql$/i;

function stripJsCommentsPreservingLines(source) {
  let out = "";
  let quote = null;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    const next = source[i + 1];
    if (quote) {
      out += ch;
      if (ch === "\\" && i + 1 < source.length) {
        out += next;
        i++;
      } else if (ch === quote || (ch === "\n" && quote !== "`")) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      out += "  ";
      while (i < source.length && source[i] !== "\n") {
        out += " ";
        i++;
      }
      if (i < source.length) out += "\n";
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      out += "  ";
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) {
        out += source[i] === "\n" ? "\n" : " ";
        i++;
      }
      if (i + 1 < source.length) {
        out += "  ";
        i++;
      }
      continue;
    }
    out += ch;
  }
  return out;
}

function stripSqlCommentsPreservingLines(source) {
  let out = "";
  let quote = null;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    const next = source[i + 1];
    if (quote) {
      out += ch;
      if (ch === quote) {
        if (next === quote) {
          out += next;
          i++;
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === "-" && next === "-") {
      i += 2;
      out += "  ";
      while (i < source.length && source[i] !== "\n") {
        out += " ";
        i++;
      }
      if (i < source.length) out += "\n";
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      out += "  ";
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) {
        out += source[i] === "\n" ? "\n" : " ";
        i++;
      }
      if (i + 1 < source.length) {
        out += "  ";
        i++;
      }
      continue;
    }
    out += ch;
  }
  return out;
}

export function findSqlReplaceViolations(files, options = {}) {
  const violations = [];
  for (const { rel, content } of normalizeItems(files, options)) {
    const isMigration = SQL_MIGRATION_PATH_RE.test(rel);
    if (!isMigration && (!isProductionCodePath(rel) || !isRuntimeSourcePath(rel))) continue;
    const stripped = isMigration ? stripSqlCommentsPreservingLines(content) : stripJsCommentsPreservingLines(content);
    for (const match of stripped.matchAll(SQL_REPLACE_RE)) {
      const before = stripped.slice(0, match.index ?? 0);
      const line = before.split("\n").length;
      violations.push(`${rel}:${line}: «${match[0]}» prohibido: salta los triggers de inmutabilidad de D1 (ADR 0018)`);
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

// Regla 8 (ADR 0018 §4): aislamiento de sesión en el portal público de aprobación (`/aprobar` y `/api/aprobacion/*`).
// Estos archivos no pueden importar `server/composition/auth`, `server/composition/better-auth`, el barril
// `server/composition` (que reexporta `auth`), `better-auth` ni `cookies` de `next/headers`.
const PUBLIC_APPROVAL_ISOLATED_PATH_RE =
  /^apps\/web\/src\/(?:app\/(?:\(aprobacion\)|api\/aprobacion)\/|server\/composition\/approval-public\.ts$)/;
const FORBIDDEN_PUBLIC_APPROVAL_AUTH_IMPORT_RE =
  /(?:from\s+|import\s*\(\s*|require\s*\(\s*)["']((?:\.\.?\/)+server\/composition(?:\/(?:index|auth|better-auth))?(?:\.[jt]sx?)?|\.?\/(?:auth|better-auth|index)(?:\.[jt]sx?)?|better-auth(?:\/[^"']*)?)["']/g;
const NEXT_HEADERS_COOKIES_IMPORT_RE =
  /import\s+(?:\*\s+as\s+[A-Za-z_$][\w$]*|\{[^}]*\bcookies\b[^}]*\})\s+from\s+["']next\/headers["']|(?:import|require)\s*\(\s*["']next\/headers["']\s*\)/g;
const DIRECT_COOKIES_CALL_RE = /\bcookies\s*\(/g;

export function findPublicApprovalSessionIsolationViolations(files, options = {}) {
  const violations = [];
  for (const { rel, content } of normalizeItems(files, options)) {
    if (!isProductionCodePath(rel) || !PUBLIC_APPROVAL_ISOLATED_PATH_RE.test(rel)) continue;
    const stripped = stripJsCommentsPreservingLines(content);

    for (const match of stripped.matchAll(FORBIDDEN_PUBLIC_APPROVAL_AUTH_IMPORT_RE)) {
      const line = stripped.slice(0, match.index ?? 0).split("\n").length;
      violations.push(
        `${rel}:${line}: la superficie pública de aprobación no puede importar "${match[1]}" (ADR 0018 §4, sin sesión)`,
      );
    }
    for (const match of stripped.matchAll(NEXT_HEADERS_COOKIES_IMPORT_RE)) {
      const line = stripped.slice(0, match.index ?? 0).split("\n").length;
      violations.push(
        `${rel}:${line}: la superficie pública de aprobación no puede importar cookies de "next/headers" (ADR 0018 §4, sin sesión)`,
      );
    }
    for (const match of stripped.matchAll(DIRECT_COOKIES_CALL_RE)) {
      const line = stripped.slice(0, match.index ?? 0).split("\n").length;
      violations.push(
        `${rel}:${line}: la superficie pública de aprobación no puede invocar cookies() (ADR 0018 §4, sin sesión)`,
      );
    }
  }
  return violations;
}

// Regla 9 (Constitución, sistema de diseño): cada token `(--x)` o `var(--x)` usado en código debe estar definido en algún
// CSS del repo (o fijado con `setProperty`). Un token inexistente pinta transparente sin error: pasó con
// `--status-info-*` en la insignia «Activo» del PR 5b de ADR 0018.
const CSS_CUSTOM_PROPERTY_DECL_RE = /(--[\w-]+)\s*:/g;
const SET_PROPERTY_DECL_RE = /setProperty\(\s*["'](--[\w-]+)["']/g;
const CSS_TOKEN_USE_RE = /(?:-\(|var\()(--[\w-]+)/g;

export function findUndefinedCssTokenViolations(codeFiles, cssFiles, options = {}) {
  const defined = new Set();
  for (const { content } of normalizeItems(cssFiles, options)) {
    for (const match of content.matchAll(CSS_CUSTOM_PROPERTY_DECL_RE)) defined.add(match[1]);
  }
  const code = normalizeItems(codeFiles, options);
  for (const { content } of code) {
    for (const match of content.matchAll(SET_PROPERTY_DECL_RE)) defined.add(match[1]);
  }
  const violations = [];
  for (const { rel, content } of code) {
    if (!isProductionCodePath(rel)) continue;
    for (const match of content.matchAll(CSS_TOKEN_USE_RE)) {
      if (defined.has(match[1])) continue;
      const line = content.slice(0, match.index ?? 0).split("\n").length;
      violations.push(`${rel}:${line}: el token ${match[1]} no está definido en ningún CSS (sistema de diseño, tokens semánticos)`);
    }
  }
  return violations;
}
