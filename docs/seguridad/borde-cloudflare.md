# Endurecimiento de borde — Cloudflare (`hubly.mx`)

Guía operativa de seguridad de borde para la plataforma 100 % Cloudflare de Hubly bajo el dominio oficial `hubly.mx` ([ADR 0015](../adr/0015-arquitectura-cloudflare.md), [ADR 0013](../adr/0013-rama-produccion.md), [Constitución](../CONSTITUCION.md)).

> **Alcance:** esta guía describe la arquitectura de borde, el transporte SSL/TLS, las reglas WAF y Rate Limiting, Cloudflare Access para previews y la integración server-side de Cloudflare Turnstile. El aprovisionamiento y cutover sobre la cuenta real de producción los ejecuta exclusivamente el dueño del producto siguiendo el runbook de despliegue de Fase 6.

---

## 1. Alcance y modelo de planes (Zona Free vs. Workers Free / Paid)

En Cloudflare conviene distinguir dos suscripciones independientes para saber qué cuota controla cada capa:

| Capa / Suscripción | Plan base (`$0/mes`) | Ampliación recomendada (`Workers Paid $5/mes`) | Ampliación opcional de zona (`Zone Pro $20/mes`) |
|---|---|---|---|
| **Zona DNS / SSL / WAF (`hubly.mx`)** | **Cloudflare Free (`$0/mes`):** DDoS L3/L4/L7 automático, Universal SSL/TLS + HSTS, *Cloudflare Free Managed Ruleset* (payload hasta 1 MB), **5 Custom Rules** activas (sin regex `matches`), **1 Rate Limiting Rule** activa (por `IP`, ventana `10 s`, acción `Block`, duración `10 s`). | Sin cambio en la zona (sigue en `$0/mes`). | **Zone Pro (`$20/mes`):** *Cloudflare Managed Ruleset* completo + OWASP Core Ruleset, **20 Custom Rules**, **10 Rate Limiting Rules** con ventanas ≥ `1 min` y acción `Managed Challenge`, *Super Bot Fight Mode*. |
| **Workers / D1 / R2 / Email** | **Workers Free (`$0/mes`):** 100k req/día, D1 Time Travel **7 días**, R2 capa gratuita (10 GB), binding nativo `ratelimits` disponible (periodos `10 s` o `60 s` por clave local al PoP), correo vía `EMAIL_PROVIDER=resend` (Resend Free). | **Workers Paid (`$5/mes`):** 10M req/mes, **Cloudflare Email Sending** (3,000 correos/mes incluidos a cualquier destinatario con `EMAIL_PROVIDER=cloudflare`), D1 Time Travel **30 días**, presupuesto amplio para rate limiting granular en Worker (`ratelimits`) sobre `/api/chat/*` y `/api/auth/*`. | Independiente de Workers Paid. |
| **Zero Trust / Turnstile** | **Access Free:** hasta 50 usuarios para proteger previews de `main` y PRs. **Turnstile Free:** verificaciones ilimitadas (hasta 20 widgets). | Igual. | Igual. |

### Defensa en profundidad y recursos configurados (`apps/web/wrangler.jsonc`)

La defensa en profundidad de `hubly.mx` combina **cuatro capas**:
1. **Borde Cloudflare:** SSL/TLS Full (Strict), HSTS, WAF Managed + Custom Rules, Rate Limiting, Access en previews y Turnstile.
2. **Aplicación (`apps/web`):** verificación de sesión en servidor con Better Auth (`HttpOnly`), `isSameOriginRequest()` en `/api/chat`, `/api/chat/attachments`, `/api/media/brands` y `/api/aprobacion/*`, validación Zod en cada frontera, verificación server-side `/siteverify` de Turnstile (incluyendo `approval_decision`), firmas HMAC-SHA256 derivadas por HKDF para medios de aprobación y `observability.redact_query_string: true` para impedir que tokens o parámetros sensibles aparezcan en registros de invocación.
3. **Casos de uso (`@hubly/application`):** autorización explícita por rol y membresía en cada operación.
4. **Persistencia (`@hubly/db`):** frontera cerrada `TenantDb` (y `PublicApprovalDb` para tokens públicos hasheados) sobre D1 con `TenantContext` verificado, migraciones versionadas (`0001_initial_d1.sql` a `0009_client_approval.sql`), cuotas atómicas en D1 (`30 mensajes/min`, `60 reacciones/min`, `60 menciones/min`, enfriamiento de `3 s` en «escribiendo», tope de `50` enlaces de aprobación vivos) y objetos privados en R2 saneados binariamente sin dependencias externas.

Aislamiento estricto de recursos por entorno en `apps/web/wrangler.jsonc`:

| Recurso | Desarrollo / Previews (`main` y PRs) | Producción (`env.production` → `hubly.mx`) |
|---|---|---|
| **Worker** | `hubly-web` | `hubly-web-prod` |
| **Base de datos D1 (`binding: DB`)** | `hubly-dev` | `hubly-prod` |
| **Migraciones D1 (`packages/db/migrations`)** | `0001` a `0009` | `0001` a `0009` (con aprobación humana en `d1-produccion.yml`) |
| **Bucket R2 privado (`binding: MEDIA_BUCKET`)** | `hubly-media-dev` | `hubly-media-prod` |
| **Rate Limiting (`binding: APPROVAL_LIMITER`)** | `namespace_id: "1004"`, `30 req / 60 s` | `namespace_id: "1004"`, `30 req / 60 s` |
| **Observabilidad** | `enabled: true`, `redact_query_string: true`, `logs.enabled: true`, `traces.enabled: true` | `enabled: true`, `redact_query_string: true`, `logs.enabled: true`, `traces.enabled: true` |

---

## 2. SSL/TLS y transporte seguro en `hubly.mx`

Configurar en **Cloudflare Dashboard → `hubly.mx` → SSL/TLS**:

| Ajuste | Valor obligatorio | Motivo operativo |
|---|---|---|
| **Encryption mode** | **Full (Strict)** | Impide tráfico en claro o certificados sin validar entre borde y origen. Jamás usar *Flexible* ni *Off*. |
| **Always Use HTTPS** | **On** | Redirige automáticamente toda petición `http://hubly.mx/*` a `https://hubly.mx/*` (`301`). |
| **Automatic HTTPS Rewrites** | **On** | Evita contenido mixto accidental en recursos estáticos o enlaces externos compatibles. |
| **Minimum TLS Version** | **TLS 1.2** | Deshabilita TLS 1.0 y TLS 1.1 obsoletos. |
| **TLS 1.3** | **On** | Cifrado moderno y menor latencia de handshake. |
| **0-RTT Connection Resumption** | **Off** | Evita ataques de repetición (*replay*) sobre peticiones `POST` de autenticación (`/api/auth/*`) y mutaciones de chat (`/api/chat/*`). |
| **Opportunistic Encryption** | **Off** | Innecesario con HTTPS estricto obligatorio. |
| **DNSSEC** | **On** (en **DNS → Settings**) | Protege la resolución DNS de `hubly.mx` y los registros SPF/DKIM/DMARC frente a envenenamiento. |

### HSTS (despliegue progresivo seguro)

En **SSL/TLS → Edge Certificates → HTTP Strict Transport Security (HSTS)**:

1. **Primeras 72 horas tras el cutover (ventana de verificación):**
   - `Enable HSTS`: **On**
   - `Max Age Header`: **1 day (`86400`)**
   - `Apply HSTS policy to subdomains (includeSubDomains)`: **Off** (hasta confirmar que todos los subdominios activos, incluido `www.hubly.mx` y cualquier preview en subdominio propio, responden por HTTPS válido)
   - `Preload`: **Off**
   - `No-Sniff Header`: **On** (`X-Content-Type-Options: nosniff`)
2. **Estado endurecido permanente (al cerrar la ventana de rollback de 7 días):**
   - `Max Age Header`: **12 months (`31536000`)**
   - `includeSubDomains`: **On**
   - `No-Sniff Header`: **On**
   - `Preload`: **On** *(solo cuando el dueño confirme que `hubly.mx` y todos sus subdominios servirán exclusivamente HTTPS de manera indefinida)*.

### Redirección canónica de `www.hubly.mx`

En **Rules → Redirect Rules**, crear una regla estática para unificar el origen y evitar cookies `HttpOnly` divididas entre `www` y el dominio raíz:

- **Expresión:** `(http.host eq "www.hubly.mx")`
- **Tipo:** *Dynamic* → `concat("https://hubly.mx", http.request.uri.path)` con **Preserve query string: On** y código **`301`**.

---

## 3. WAF: Managed Rules (Free) + Custom Rules

Configurar en **Cloudflare Dashboard → `hubly.mx` → Security → Security rules** (WAF).

### 3.1 Managed Rules (Cloudflare Free)

- Verificar que **Cloudflare Free Managed Ruleset** está **activo** (habilitado por defecto en zona Free). Protege contra CVE críticos de alto impacto (incluyendo vulnerabilidades RCE en frameworks web modernos con inspección de carga útil de hasta 1 MB en zona Free).
- **Nota sobre Bot Fight Mode (Free):** en el plan Free, *Bot Fight Mode* es un interruptor global que **no puede omitirse** mediante reglas `Skip` de WAF. Mantenerlo **desactivado por defecto** si se integran webhooks de terceros (Meta/Stripe en Fases 3–6) o pruebas automatizadas; en su lugar, apoyarse en **Turnstile + Custom Rules + Rate Limiting**. Solo activarlo si se observa tráfico automatizado persistente y tras confirmar que no rompe clientes legítimos.

### 3.2 Custom Rules (cuota Free: 5 reglas activas; sin regex `matches`)

Todas las expresiones siguientes usan exclusivamente operadores y funciones verificadas para el plan **Cloudflare Free** (`eq`, `ne`, `in`, `contains`, `starts_with`, `ends_with`, `lower`, `any`, `not`). Se asignan **4 de las 5 reglas disponibles**, reservando el **slot 5** para mitigación rápida ante incidentes.

> **Nota técnica:** no usar `cf.threat_score` en reglas nuevas (campo heredado obsoleto fijado a `0`). Tampoco usar el operador `matches` (regex requiere zona Business o Enterprise).

#### Regla CR-1 — Bloqueo de rutas sensibles inexistentes y escáneres (`Block`)

Bloquea sondas automatizadas hacia tecnologías, archivos ocultos y paneles que no existen en Hubly antes de invocar el Worker:

- **Nombre:** `hubly-cr1-bloquear-rutas-inexistentes`
- **Acción:** `Block`
- **Expresión:**
  ```text
  (http.host eq "hubly.mx") and (
    lower(http.request.uri.path) contains "/.env" or
    lower(http.request.uri.path) contains "/.git" or
    lower(http.request.uri.path) contains "/.svn" or
    lower(http.request.uri.path) contains "/.htaccess" or
    lower(http.request.uri.path) contains "/.ds_store" or
    starts_with(lower(http.request.uri.path), "/wp-") or
    starts_with(lower(http.request.uri.path), "/wordpress") or
    lower(http.request.uri.path) in {
      "/xmlrpc.php" "/phpmyadmin" "/pma" "/adminer" "/cgi-bin"
      "/config.php" "/backup.sql" "/dump.sql" "/server-status"
      "/actuator" "/debug" "/graphql"
    } or
    ends_with(lower(http.request.uri.path), ".php") or
    ends_with(lower(http.request.uri.path), ".asp") or
    ends_with(lower(http.request.uri.path), ".aspx") or
    ends_with(lower(http.request.uri.path), ".jsp") or
    ends_with(lower(http.request.uri.path), ".sql") or
    ends_with(lower(http.request.uri.path), ".bak")
  )
  ```
- **Nota sobre rutas retiradas (`/auth/callback`, `/auth/confirm`):** tras 7 días desde el cutover (una vez caducados los enlaces heredados de Supabase Auth), pueden añadirse a la lista `in { ... }` de CR-1 si se observa ruido sostenido sobre ellas.

#### Regla CR-2 — Métodos HTTP prohibidos y clientes anómalos en auth y chat (`Block`)

`/api/chat/attachments` acepta `GET`, `POST`, `PUT` y `HEAD` (el método `PUT` se usa para la subida autenticada *same-origin* a cuarentena `quarantine/{workspaceId}/{conversationId}/{attachmentId}` en modo binding puro R2 `env.MEDIA_BUCKET`). El resto de superficies (`/api/auth/*`, `/api/chat` sin `/attachments`, `/login`, `/registro` e `/invitacion`) solo aceptan `GET`, `POST` y `HEAD`. Se bloquean verbos no usados (`DELETE`, `PATCH`, `TRACE`, `TRACK`, y `PUT` fuera de `/api/chat/attachments`) así como mutaciones `POST`/`PUT` sin cabecera `User-Agent` o sobre `HTTP/1.0`:

- **Nombre:** `hubly-cr2-metodos-y-clientes-anomalos`
- **Acción:** `Block`
- **Expresión:**
  ```text
  (http.host eq "hubly.mx") and (
    (
      starts_with(http.request.uri.path, "/api/chat/attachments") and (
        not (http.request.method in {"GET" "POST" "PUT" "HEAD"}) or
        (http.request.method in {"POST" "PUT"} and (http.user_agent eq "" or http.request.version eq "HTTP/1.0"))
      )
    ) or (
      (
        starts_with(http.request.uri.path, "/api/auth") or
        (starts_with(http.request.uri.path, "/api/chat") and not starts_with(http.request.uri.path, "/api/chat/attachments")) or
        http.request.uri.path in {"/login" "/registro" "/invitacion"}
      ) and (
        not (http.request.method in {"GET" "POST" "HEAD"}) or
        (http.request.method eq "POST" and (http.user_agent eq "" or http.request.version eq "HTTP/1.0"))
      )
    )
  )
  ```

#### Regla CR-3 — Bloqueo de mutaciones cross-origin en `/api/auth/*`, `/api/chat/*` y `/api/aprobacion/*` (`Block`)

Replica en el borde la defensa `isSameOriginRequest()` (`apps/web/src/server/composition/http.ts`) para frenar intentos CSRF y envíos automatizados sin origen legítimo antes de consumir invocaciones del Worker o lecturas D1, cubriendo tanto `POST` en `/api/auth/*`, `/api/chat/*` y `/api/aprobacion/*` como `PUT` en `/api/chat/attachments`:

- **Nombre:** `hubly-cr3-mismo-origen-mutaciones`
- **Acción:** `Block`
- **Expresión:**
  ```text
  (http.host eq "hubly.mx") and (
    (
      (http.request.method eq "POST") and (
        starts_with(http.request.uri.path, "/api/chat") or
        starts_with(http.request.uri.path, "/api/auth") or
        starts_with(http.request.uri.path, "/api/aprobacion")
      )
    ) or (
      (http.request.method eq "PUT") and
      starts_with(http.request.uri.path, "/api/chat/attachments")
    )
  ) and
  not any(http.request.headers["origin"][*] eq "https://hubly.mx")
  ```
- **Nota operativa:** los flujos actuales de Better Auth en Hubly (correo/contraseña, enlace mágico, cierre de sesión, restablecimiento) y las llamadas `fetch` (`POST` y `PUT`) hacia `/api/chat` y `/api/chat/attachments` se ejecutan siempre desde `https://hubly.mx`. Si en una fase futura se habilita un proveedor OAuth que realice `POST` cross-origin (`response_mode=form_post`) hacia `/api/auth/callback/*`, deberá excluirse esa ruta exacta antes de activarlo.

#### Regla CR-4 — Desafío gestionado a tráfico automatizado sobre superficies de acceso (`Managed Challenge`)

Aplica *Managed Challenge* únicamente a peticiones sospechosas sobre `/api/auth/*`, `/login`, `/registro` e `/invitacion` (herramientas CLI/scrapers o `POST` sin señal `Sec-Fetch-Site: same-origin` de navegador moderno), sin añadir fricción a usuarios reales que ya completan el widget Turnstile en esos formularios:

- **Nombre:** `hubly-cr4-desafio-automatizacion-auth`
- **Acción:** `Managed Challenge`
- **Expresión:**
  ```text
  (http.host eq "hubly.mx") and (
    starts_with(http.request.uri.path, "/api/auth") or
    http.request.uri.path in {"/login" "/registro" "/invitacion"}
  ) and (
    (http.request.method eq "POST" and not any(http.request.headers["sec-fetch-site"][*] eq "same-origin")) or
    lower(http.user_agent) contains "curl/" or
    lower(http.user_agent) contains "python-requests" or
    lower(http.user_agent) contains "go-http-client" or
    lower(http.user_agent) contains "wget/" or
    lower(http.user_agent) contains "scrapy"
  )
  ```
- **Validación post-despliegue:** revisar *Security Events* durante los primeros 7 días para confirmar ausencia de falsos positivos en navegadores móviles (iOS/Android) y escritorio.

#### Regla CR-5 — Reserva de emergencia (sin ocupar inicialmente)

Mantener el quinto slot libre para bloqueos tácticos inmediatos (IP, ASN o ruta específica) durante una incidencia activa sin tener que editar ni borrar CR-1..CR-4.

---

## 4. Rate Limiting Rules (Cloudflare Free y ampliación en Paid)

### 4.1 Plan Cloudflare Free (`$0/mes`) — 1 regla WAF en borde (cuota 1/1)

En la zona Free, Cloudflare concede **exactamente 1 Rate Limiting Rule** con parámetros fijos: característica **`IP`**, periodo **`10 segundos`**, acción **`Block`** y duración **`10 segundos`**.

Esa única regla se dedica íntegramente a las mutaciones pre-autenticación y públicas (`/api/auth/*`, `/api/aprobacion/*`, `/login`, `/registro`, `/invitacion`), cerrando fuerza bruta, *credential stuffing*, abuso sobre enlaces de aprobación ([ADR 0018](../adr/0018-portal-aprobacion-cliente.md)) y el riesgo de fan-out de correos transaccionales:

- **Ruta en Dashboard:** **Security → Security rules → Create rule → Rate limiting rules**
- **Nombre:** `hubly-rl1-auth-y-formularios`
- **Expresión (`When incoming requests match`):**
  ```text
  (http.host eq "hubly.mx") and
  (http.request.method eq "POST") and
  (
    starts_with(http.request.uri.path, "/api/auth") or
    starts_with(http.request.uri.path, "/api/aprobacion") or
    http.request.uri.path in {"/login" "/registro" "/invitacion"}
  )
  ```
- **Característica (`With the same characteristics`):** `IP` *(fijo en Free)*
- **Umbral (`When rate exceeds`):** **`10` peticiones** por **`10 seconds`**
- **Acción (`Then take action`):** **`Block`**
- **Duración (`For duration`):** **`10 seconds`**

> **Por qué filtrar `http.request.method eq "POST"` y usar `10 req / 10 s`:**
> - Excluye las lecturas legítimas `GET /api/auth/get-session` y cargas de página `GET /login`, `/registro`, `/invitacion`.
> - Tolera pequeñas agencias trabajando detrás de la misma IP NAT corporativa, a la vez que corta ráfagas de fuerza bruta y abuso de envío de enlaces mágicos/registro. Si en *Security Events* no aparecen colisiones NAT, puede endurecerse a `5 req / 10 s`.

### 4.2 Ampliación recomendada en Workers Paid (`$5/mes`) para `/api/chat/*` y correo

En Hubly, `/api/chat/*` ya cuenta con **cuotas atómicas en D1** dentro de `TenantDb` ([ADR 0012](../adr/0012-chat-agencia-2.md) y [ADR 0015](../adr/0015-arquitectura-cloudflare.md)): `30 mensajes/min`, `60 reacciones/min`, `60 menciones leídas/min`, enfriamiento de `3 s` en «escribiendo» y máximo `5 adjuntos/mensaje`.

Al pasar a **Workers Paid (`$5/mes`)** —sin necesidad de pagar Zone Pro (`$20/mes`)— se recomienda añadir la capa de **Workers Rate Limiting API** (binding `ratelimits` en `apps/web/wrangler.jsonc`) para proteger tanto `/api/chat/*` (antes de abrir consultas D1) como el presupuesto mensual de **3,000 correos/mes** de Cloudflare Email Sending:

```jsonc
// Ejemplo de ampliación en apps/web/wrangler.jsonc (Paid $5/mes)
{
  "ratelimits": [
    {
      // Sondeo de chat (GET /api/chat?op=sync|history|directory): 2 s/poll ≈ 30 req/min por pestaña
      "name": "CHAT_READ_LIMITER",
      "namespace_id": "1001",
      "simple": { "limit": 90, "period": 60 }
    },
    {
      // Escrituras y reservas/subidas de adjuntos (POST /api/chat y POST/PUT /api/chat/attachments)
      "name": "CHAT_WRITE_LIMITER",
      "namespace_id": "1002",
      "simple": { "limit": 45, "period": 60 }
    },
    {
      // Envío de correos pre-auth (verificación, magic link, reset) por IP y por hash de correo
      "name": "AUTH_EMAIL_LIMITER",
      "namespace_id": "1003",
      "simple": { "limit": 5, "period": 60 }
    },
    {
      // Ya declarado en apps/web/wrangler.jsonc (ADR 0018 §4): protege POST /api/aprobacion/ver y /decision
      "name": "APPROVAL_LIMITER",
      "namespace_id": "1004",
      "simple": { "limit": 30, "period": 60 }
    }
  ]
}
```

- **Claves recomendadas en servidor:**
  - `CHAT_READ_LIMITER`: `chat:r:${userId}` (permite hasta 3 pestañas activas por persona; responde `429` antes de consultar D1).
  - `CHAT_WRITE_LIMITER`: `chat:w:${userId}:${workspaceId}` (complementa las cuotas atómicas de D1 y frena ráfagas de `reserve`/`PUT`/`commit` en `/api/chat/attachments`).
  - `AUTH_EMAIL_LIMITER`: doble comprobación sobre `ip:${cfConnectingIp}` y `mail:${sha256(emailLower)}` (protege reputación de `hubly.mx` y cuota de correo).
  - `APPROVAL_LIMITER` *(ya en código y `wrangler.jsonc`)*: doble comprobación sobre `ip:${cfConnectingIp}` y `link:${linkId}` antes de firmar medios o escribir decisiones en D1, con fallo cerrado (`503`) en producción si falta el binding.
- **Nota de precisión:** el binding `ratelimits` de Workers es aproximado por PoP (periodos estrictos de `10` o `60` segundos); la verdad estricta por agencia/persona sigue siendo la cuota atómica en D1.
- **Si en el futuro se contrata Zone Pro (`$20/mes`):** además de los bindings anteriores, pueden añadirse WAF Rate Limiting Rules dedicadas en borde previo al Worker:
  - `POST`/`PUT /api/chat*`: `40 req / 1 min` por IP → `Managed Challenge`.
  - `GET /api/chat*`: `120 req / 1 min` por IP → `Managed Challenge`.
  - Cambiar `hubly-rl1-auth-y-formularios` a ventana de `1 min` con acción `Managed Challenge` o `Block` según telemetría.

---

## 5. Cloudflare Access para Previews (`main` y PRs)

Conforme a la [Constitución](../CONSTITUCION.md), el [ADR 0013](../adr/0013-rama-produccion.md) y el [ADR 0015](../adr/0015-arquitectura-cloudflare.md):
- Las URLs de Preview de Cloudflare Workers son **públicas por defecto** hasta que se protegen explícitamente.
- Toda preview de `main` o de un PR sobre el Worker `hubly-web` debe cumplir **dos garantías simultáneas**:
  1. **Aislamiento de datos:** sus bindings apuntan **únicamente** a `hubly-dev` (D1) y `hubly-media-dev` (R2), nunca a `hubly-prod`, `hubly-media-prod` ni secretos de `hubly-web-prod`.
  2. **Aislamiento de red:** accesible solo tras autenticación en **Cloudflare Access** (Zero Trust Free, hasta 50 usuarios gratis).

### Configuración paso a paso

1. **Habilitar Preview URLs con Access en el Worker `hubly-web`:**
   - Ir a **Workers & Pages → `hubly-web` → Settings → Domains & Routes**.
   - Activar **Preview URLs** (`"preview_urls": true` en la configuración de preview).
   - En la fila de **Preview URLs**, pulsar **Enable Cloudflare Access**. Cloudflare crea y enlaza la política reutilizable compartida **`Cloudflare Workers Preview URLs`**.
2. **Personalizar la política reutilizable (evitar políticas inline heredadas):**
   - Abrir **Zero Trust → Access → Policies** y editar la política reutilizable asociada a previews (o adjuntar una política reutilizable `Hubly Previews — Equipo`):
     - **Action:** `Allow`
     - **Include → Emails:** dirección de correo del dueño del producto (y colaboradores expresamente autorizados).
     - **Authentication:** *One-time PIN* (no requiere IdP externo; opcionalmente GitHub OAuth).
     - **Session duration:** `24 hours`.
   - Confirmar que la política es **reutilizable** (`reusable: true`), nunca una política heredada embebida en la aplicación.
3. **Acceso no interactivo para pruebas automatizadas (si se requiere):**
   - Crear un **Service Token** en **Zero Trust → Access → Service Auth → Service Tokens** (`CF-Access-Client-Id` y `CF-Access-Client-Secret`).
   - Adjuntar una política con acción **`Service Auth`** (una política `Allow` **no** autoriza Service Tokens).
   - Enviar ambas cabeceras únicamente hacia el hostname de preview autorizado, nunca guardarlas en el repositorio y nunca sustituirlas por un Cloudflare API Token.
4. **Anti-indexación:**
   - Cloudflare inyecta automáticamente `X-Robots-Tag: noindex` en `*.workers.dev`. Si se añade un subdominio propio para previews (p. ej. `*.preview.hubly.mx`), devolver explícitamente `X-Robots-Tag: noindex, nofollow` desde el Worker cuando el host no sea `hubly.mx`.

---

## 6. Cloudflare Turnstile en `hubly.mx`

Turnstile protege las superficies públicas de acceso, creación de cuenta e invitación (`/login`, `/registro`, `/invitacion`) contra bots y abuso automatizado ([ADR 0015](../adr/0015-arquitectura-cloudflare.md)).

### 6.1 Arquitectura implementada en Hubly

- **Verificador server-side:** `TurnstileVerifier` en `packages/integrations/src/turnstile.ts` (compatible con `workerd` y Node.js sin dependencias externas, secreto en campo privado `#secretKey` con redacción `[REDACTED]`, `redirect: "manual"`, `cache: "no-store"` y `AbortSignal.timeout(10_000)`).
- **Composición y política por entorno:** `verifyTurnstileForAction` y `resolveTurnstileSiteKey` en `apps/web/src/server/composition/turnstile.ts`, leyendo `TURNSTILE_SECRET_KEY`, `TURNSTILE_ALLOWED_HOSTNAMES` y `NEXT_PUBLIC_TURNSTILE_SITE_KEY` desde `resolveRuntimeEnv()` (`cfEnv` + `process.env`).
- **Widget cliente:** `TurnstileWidget` (`apps/web/src/components/auth/TurnstileWidget.tsx`) valida `siteKey` en el cliente, carga una única vez `https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit` (retirando el `<script data-hubly-turnstile="true">` fallido si ocurre un error de carga para permitir reintento en navegación SPA), renderiza el desafío de forma explícita y lo reinicia (`window.turnstile.reset`) tras cada intento fallido o de un solo uso. Cuando no hay `siteKey` válido configurado en local o pruebas, retorna `null` sin alterar la interfaz.
- **Lista blanca estricta en `POST /api/auth/[...all]`:** `apps/web/src/app/api/auth/[...all]/route.ts` aplica una lista blanca estricta (normalizando mayúsculas, barras repetidas y barras finales, y rechazando `%`, `..` o controles) que autoriza en `POST` **únicamente** rutas post-autenticación que exigen sesión existente (`/api/auth/sign-out` y `/api/auth/update-user`). Cualquier otra ruta `POST` —incluidos todos los endpoints pre-auth (`/api/auth/sign-in/*`, `/api/auth/sign-up/*`, `/api/auth/send-verification-email`, `/api/auth/forget-password`, `/api/auth/request-password-reset`, etc.)— responde inmediatamente **`403`** con `Cache-Control: private, no-store` y `X-Content-Type-Options: nosniff` **sin invocar a Better Auth**, garantizando que ningún cliente pueda sortear Turnstile llamando directamente a `/api/auth/*` y que todo flujo pre-autenticación pase por las Server Actions verificadas. Las rutas `GET` legítimas (`/api/auth/verify-email`, `/api/auth/magic-link/verify`, `/api/auth/get-session`, `/api/auth/ok`) permanecen operativas.
- **Acciones protegidas y mapeo de `action`:**

| Superficie | Acción de servidor (`apps/web/src/actions`) | Valor `action` exigido en `/siteverify` |
|---|---|---|
| `/login` (contraseña) | `signInWithPasswordAction` | `login` |
| `/login` (enlace mágico) | `signInWithMagicLinkAction` | `login` |
| `/registro` | `signUpWithPasswordAction` | `signup` |
| `/invitacion` | `acceptWorkspaceInvitationAction` | `invitation` |
| `/aprobar` (decisión del cliente) | `POST /api/aprobacion/decision` | `approval_decision` |

### 6.2 Configuración de widgets y secretos

- **Modo:** `managed` (Cloudflare decide automáticamente entre verificación silenciosa e interactiva).
- **Separación estricta de widgets:**
  - **Producción (`hubly-prod` → `hubly-web-prod`):** dominios permitidos **exclusivamente** `hubly.mx` (sin `localhost`, sin `127.0.0.1`, sin `workers.dev` ni `*.workers.dev`). Variables obligatorias:
    - Secreto (`wrangler secret put`): `TURNSTILE_SECRET_KEY`
    - Variables no secretas (`vars`): `NEXT_PUBLIC_TURNSTILE_SITE_KEY` y `TURNSTILE_ALLOWED_HOSTNAMES=hubly.mx`
  - **Desarrollo / Preview (`hubly-dev` → `hubly-web`):** `localhost`, `127.0.0.1` y el subdominio de preview correspondiente (o degradación local sin `TURNSTILE_SECRET_KEY` en `NODE_ENV=development`/`test`).
- Si temporalmente se compartiera un widget con `localhost` o un preview `*.workers.dev`, el backend de producción **nunca** debe incluir `localhost`, `127.0.0.1`, `workers.dev` ni `*.workers.dev` en `TURNSTILE_ALLOWED_HOSTNAMES` (`TurnstileVerifier` los rechaza explícitamente cuando `allowLocalHostnames: false`, el valor por defecto y obligatorio en producción).

### 6.3 Verificación obligatoria en servidor (`/siteverify`)

El navegador jamás valida Turnstile por sí solo: el flujo es siempre **navegador → servidor de Hubly (`apps/web`) → `https://challenges.cloudflare.com/turnstile/v0/siteverify`**.

Reglas aplicadas por `TurnstileVerifier` y `verifyTurnstileForAction`:
1. **Validación previa:** el token (`turnstileToken`, enviado como campo `response` a `/siteverify`) debe ser cadena no vacía de máximo `2048` caracteres sin espacios ni caracteres de control.
2. **Petición a Siteverify:** `POST` con `Content-Type: application/x-www-form-urlencoded`, `redirect: "manual"` (rechaza `3xx` y `opaqueredirect` cancelando el cuerpo), `cache: "no-store"` y `AbortSignal.timeout(10_000)`, enviando:
   - `secret`: `TURNSTILE_SECRET_KEY` (secreto de Worker, jamás expuesto al cliente ni en `Object.keys`/`JSON.stringify`/logs)
   - `response`: token emitido por el widget
   - `remoteip`: cabecera `CF-Connecting-IP` (solo si pasa validación estricta de IPv4/IPv6 sin caracteres de control)
3. **Fail-closed en producción:** en cualquier entorno distinto de `development` y `test` (incluido `workerd`, donde `NODE_ENV` es `undefined`), la ausencia de `TURNSTILE_SECRET_KEY`, un `TURNSTILE_ALLOWED_HOSTNAMES` vacío o con hosts locales/preview (`localhost`, `127.0.0.0/8`, `::1`, `workers.dev`, `*.workers.dev`), un error de red, un timeout, una redirección, un HTTP distinto de `200` o un JSON inválido rechazan la operación antes de tocar credenciales, enviar correos o canjear invitaciones.
4. **Triple comprobación de la respuesta JSON:**
   - `result.success === true`
   - **Hostname allowlist estricto:** `allowedHostnames.has(result.hostname.toLowerCase())`
   - **Acción esperada (`action`):** `result.action === expectedAction` (`login`, `signup`, `invitation` o `approval_decision`), impidiendo reutilizar un token emitido en `/login` para `/registro`, `/invitacion` o `/aprobar`.
5. **Un solo uso y reinicio del widget:** cada token de Turnstile se canjea una única vez (caduca a los 300 s). Cuando la pantalla permanece montada tras un intento fallido o al mostrar «Revisa tu correo» con opción de reenvío, `TurnstileWidget` invoca `window.turnstile.reset(widgetId)` y limpia el token antes de permitir un nuevo envío.

### 6.4 Compatibilidad con CSP estricta con nonce

Para que una CSP estricta ([Constitución](../CONSTITUCION.md)) permita cargar y renderizar el widget sin debilitar `script-src`:

- `script-src`: autorizar `https://challenges.cloudflare.com` (junto con el nonce por petición)
- `frame-src`: autorizar `https://challenges.cloudflare.com`
- `connect-src`: incluir `https://challenges.cloudflare.com` si el flujo cliente lo requiere

---

## 7. Matriz de verificación del borde

Ejecutar tras aplicar las reglas en `hubly.mx` (registrando solo estados HTTP y eventos resumidos, sin tokens ni datos de cuentas):

| Comprobación | Comando / Acción | Resultado esperado |
|---|---|---|
| **Redirección HTTPS + canónica** | `curl -sI http://www.hubly.mx/` | `301` → `https://hubly.mx/` |
| **TLS 1.2+ y HSTS** | `curl -sI https://hubly.mx/` | `strict-transport-security` presente; fallo de handshake al forzar `--tls-max 1.1` |
| **CR-1 (rutas inexistentes)** | `curl -sI https://hubly.mx/.env` y `https://hubly.mx/wp-login.php` | `403 Forbidden` emitido por Cloudflare WAF |
| **CR-2 (método prohibido)** | `curl -sI -X DELETE https://hubly.mx/api/chat` y `-X PUT https://hubly.mx/api/chat` | `403 Forbidden` en borde (mientras `PUT https://hubly.mx/api/chat/attachments` con sesión y `Origin: https://hubly.mx` sí pasa al Worker) |
| **CR-3 (POST/PUT cross-origin)** | `curl -sI -X POST -H "Origin: https://evil.example" https://hubly.mx/api/chat` y `curl -sI -X PUT -H "Origin: https://evil.example" https://hubly.mx/api/chat/attachments` | `403 Forbidden` en borde (ver evento en *Security Events*) |
| **RL-1 (Rate Limiting Free)** | Enviar >10 `POST` en 10 s a `https://hubly.mx/login` desde IP de prueba | `429 Too Many Requests` / `403` durante 10 s y registro en *Security Events* |
| **Cloudflare Access (Previews)** | `curl -sI https://<preview-url>/` sin cookie ni Service Token | Redirección `302` hacia `*.cloudflareaccess.com` (nunca HTML de Hubly) |
| **Turnstile (replay, hostname y action)** | Enviar formulario válido y reenviar inmediatamente el mismo token (o usarlo en otra acción) | Primer envío aceptado; segundo rechazado antes de tocar D1/correo (`timeout-or-duplicate` / `action-mismatch`) |
| **Observabilidad redactada** | Confirmar en logs del Worker tras `GET /api/auth/verify-email?token=...` | Query string redactado (`observability.redact_query_string: true`), sin tokens en logs |
