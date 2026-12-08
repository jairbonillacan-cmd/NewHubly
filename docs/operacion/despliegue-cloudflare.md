# Runbook de aprovisionamiento y despliegue en Cloudflare (`hubly.mx`)

Guía operativa paso a paso para ejecutar la **Fase 6** (provisión de recursos Cloudflare, creación de Workers y carga segura de secretos, publicación controlada `main → produccion`, migraciones D1 aprobadas, endurecimiento de borde, prueba de presupuesto CPU en Workers Free y plan de rollback de 7 días).

> **Gobernanza ([Constitución](../CONSTITUCION.md), [ADR 0013](../adr/0013-rama-produccion.md), [ADR 0015](../adr/0015-arquitectura-cloudflare.md)):** todos los comandos remotos sobre la cuenta real de Cloudflare y la publicación en `produccion` los ejecuta exclusivamente el dueño del producto. Ningún secreto entra en el repositorio, el chat ni los logs.

---

## 0. Prerrequisitos locales

```sh
git fetch origin --prune && git pull origin main
pnpm install --frozen-lockfile
pnpm --filter @hubly/web exec wrangler login
pnpm --filter @hubly/web exec wrangler whoami
```

Verifica que `wrangler whoami` muestra la cuenta de Cloudflare propietaria de la zona `hubly.mx` y anota tu **Account ID** (se usará en el entorno `production` de GitHub Actions, nunca en el repo).

---

## 1. Crear recursos D1, R2 y regla Lifecycle de 24 h

### 1.1 Bases de datos Cloudflare D1

Crea las dos bases aisladas (`hubly-dev` para previews/`main` y `hubly-prod` para `hubly.mx`). Para menor latencia en México/América se recomienda `--location wnam` (o `enam`):

```sh
pnpm --filter @hubly/web exec wrangler d1 create hubly-dev --location wnam
pnpm --filter @hubly/web exec wrangler d1 create hubly-prod --location wnam
```

Anota los dos UUID (`database_id`) que imprime Wrangler (no son secretos; identifican cada base). Puedes consultarlos después con:

```sh
pnpm --filter @hubly/web exec wrangler d1 list
```

### 1.2 Buckets Cloudflare R2 privados

```sh
pnpm --filter @hubly/web exec wrangler r2 bucket create hubly-media-dev
pnpm --filter @hubly/web exec wrangler r2 bucket create hubly-media-prod
```

Confirma en el panel de Cloudflare que **Public Development URL** y **Custom Domains** están **desactivados** en ambos buckets (todos los archivos privados se sirven exclusivamente por rutas autenticadas del Worker tras verificar sesión y membresía).

### 1.3 Regla *Object Lifecycle* de 24 h sobre `quarantine/`

El código coloca adjuntos pendientes de commit en `quarantine/{workspaceId}/{conversationId}/{attachmentId}` ([ADR 0015](../adr/0015-arquitectura-cloudflare.md)). Crea la regla de expiración automática de 1 día (24 h) en ambos buckets:

```sh
pnpm --filter @hubly/web exec wrangler r2 bucket lifecycle add hubly-media-dev quarantine-24h quarantine/ --expire-days 1
pnpm --filter @hubly/web exec wrangler r2 bucket lifecycle add hubly-media-prod quarantine-24h quarantine/ --expire-days 1
```

Verifica que quedó activa en ambos:

```sh
pnpm --filter @hubly/web exec wrangler r2 bucket lifecycle list hubly-media-dev
pnpm --filter @hubly/web exec wrangler r2 bucket lifecycle list hubly-media-prod
```

---

## 2. Configurar Turnstile y valores no-secretos en `wrangler.jsonc`

### 2.1 Widgets de Cloudflare Turnstile (separados por entorno, sin comodines)

En **Cloudflare Dashboard → Turnstile → Add widget**:

> **Importante sobre hostnames en Turnstile y en Hubly:** Cloudflare Turnstile **no admite comodines (`*`)** en la lista de hostnames, y el verificador server-side de Hubly (`TurnstileVerifier`) rechaza explícitamente `localhost`, `127.0.0.1`, `workers.dev` y `*.workers.dev` cuando el Worker corre en modo producción/preview (`NODE_ENV !== "development"`). Por eso, para probar `/login`, `/registro` o `/invitacion` en previews, asigna un subdominio concreto propio (p. ej. `preview.hubly.mx`, protegido detrás de Cloudflare Access).

1. **Widget de producción (`hubly-prod`):**
   - **Hostnames:** únicamente `hubly.mx` (sin `localhost`, sin `127.0.0.1`, sin `workers.dev`).
   - **Widget mode:** `Managed`.
   - Guarda la **Site Key** (pública) y la **Secret Key** (se cargará en el Worker `hubly-web-prod` en el paso 3.4).
2. **Widget de previews (`hubly-preview`):**
   - **Hostnames:** un hostname concreto sin comodines, p. ej. `preview.hubly.mx` (nunca `*.workers.dev` ni mezclado con las claves de producción).
   - **Widget mode:** `Managed`.
   - Guarda la **Site Key** y la **Secret Key** (ambas obligatorias en el Worker `hubly-web` si vas a probar flujos de acceso/invitación en preview, ya que `verifyTurnstileForAction` falla cerrado sin ellas). En desarrollo local (`pnpm dev` con `NODE_ENV=development`), Turnstile se degrada limpiamente sin necesidad de claves.

### 2.2 Actualizar valores no-secretos en `apps/web/wrangler.jsonc` vía PR a `main`

En una rama nueva contra `main` (nunca push directo a `main`):

1. Sustituye el `database_id` placeholder `00000000-0000-0000-0000-000000000000` en la raíz (`hubly-dev`) y en `env.production` (`hubly-prod`) por los UUID reales del paso 1.1.
2. En `env.production.vars`, añade las variables públicas no secretas de Turnstile para producción:
   ```jsonc
   "NEXT_PUBLIC_TURNSTILE_SITE_KEY": "<SITE_KEY_DE_PRODUCCION>",
   "TURNSTILE_ALLOWED_HOSTNAMES": "hubly.mx"
   ```
3. Para el entorno de **previews** (`hubly-web`), configura `SITE_URL=https://preview.hubly.mx`, `NEXT_PUBLIC_SITE_URL=https://preview.hubly.mx`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY=<SITE_KEY_DE_PREVIEW>` y `TURNSTILE_ALLOWED_HOSTNAMES=preview.hubly.mx` directamente en las **Variables del Worker `hubly-web` en Cloudflare** (así el entorno raíz local en `wrangler.jsonc` mantiene los fallbacks locales `http://127.0.0.1:3100` e `InMemoryEmailAdapter` sin romper `pnpm dev`).
4. Verifica en local que `pnpm lint && pnpm typecheck && pnpm test` y `CLOUDFLARE_ENV=production pnpm --filter @hubly/web build:vinext` pasan en verde, abre el PR a `main` y fusiónalo cuando CI esté en verde.

---

## 3. Rama `produccion`, Workers Builds, carga de secretos y migraciones D1

### 3.1 Crear y proteger la rama `produccion` en GitHub ([ADR 0013](../adr/0013-rama-produccion.md))

1. En GitHub, crea la rama `produccion` desde `main` (o desde un commit base limpio antes del primer PR de promoción).
2. Crea un **Repository Ruleset** sobre `produccion`:
   - Requerir Pull Request antes de fusionar (sin push directo).
   - Bloquear *force-push* y borrado.
   - Checks obligatorios en verde: `install`, `lint`, `typecheck`, `test`, `build`, `boundaries`, `audit`, `secrets` y `analyze`.
   - **No** exigir «Require branches to be up to date» ni aprobación de terceros (las publicaciones `main → produccion` salen de la cuenta del dueño y se fusionan con **merge commit**, sin *squash* ni *rebase*).

### 3.2 Configurar el entorno `production` en GitHub Actions

En **GitHub → Settings → Environments → `production`**:

1. **Required reviewers:** añade a `jairbonillacan-cmd` (obligatorio; el workflow [`.github/workflows/d1-produccion.yml`](../../.github/workflows/d1-produccion.yml) falla si falta).
2. **Deployment branches and tags:** selecciona **Selected branches and tags** y añade **únicamente** `produccion` (retira `main` si estaba configurada).
3. **Secrets del entorno `production`:**
   - `CLOUDFLARE_ACCOUNT_ID`: Account ID de tu cuenta de Cloudflare.
   - `CLOUDFLARE_API_TOKEN`: API Token personalizado en Cloudflare con permiso mínimo **`Account → D1 → Edit`** acotado únicamente a tu cuenta (no uses un Global API Key).

### 3.3 Conectar Cloudflare Workers Builds y crear ambos Workers

> **Orden obligatorio:** `wrangler secret put` opera sobre un Worker ya existente (sube el secreto y crea una nueva versión). Por eso primero se conectan y despliegan los Workers `hubly-web-prod` y `hubly-web` (o se añaden los secretos iniciales en el panel de **Workers Builds → Variables and Secrets** antes del primer build) y enseguida se cargan/rotan los secretos por CLI.

En **Cloudflare Dashboard → Workers & Pages**:

1. **Producción (`hubly-web-prod` → `https://hubly.mx`):**
   - Conecta el repositorio `jairbonillacan-cmd/NewHubly`.
   - **Production branch:** `produccion`.
   - **Root directory:** raíz del monorepo (`/`).
   - **Build command:** `pnpm install --frozen-lockfile && CLOUDFLARE_ENV=production pnpm --filter @hubly/web build:vinext`
   - **Deploy command:** `CLOUDFLARE_ENV=production pnpm --filter @hubly/web exec wrangler deploy` (sin `--config`: Wrangler usa el config generado por el build, `.wrangler/deploy/config.json` → `dist/server/wrangler.json`; `--config wrangler.jsonc` lo saltaría y subiría el Worker sin compilar)
   - **Domains & Routes:** añade el dominio personalizado `hubly.mx` (y desactiva `*.workers.dev` en `hubly-web-prod`).
2. **Previews (`hubly-web` → `main` y PRs):**
   - Conecta el entorno raíz (`hubly-dev` y `hubly-media-dev`):
     - **Build command:** `pnpm install --frozen-lockfile && pnpm --filter @hubly/web build:vinext`
     - **Non-production deploy command:** `pnpm --filter @hubly/web exec wrangler versions upload` (sin `--config`, por el mismo motivo)
   - Añade el subdominio de preview sin comodín (p. ej. `preview.hubly.mx`) y define sus variables no-secretas (`SITE_URL=https://preview.hubly.mx`, `NEXT_PUBLIC_SITE_URL=https://preview.hubly.mx`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY=<SITE_KEY_PREVIEW>`, `TURNSTILE_ALLOWED_HOSTNAMES=preview.hubly.mx`).
   - Cada PR queda en su URL de versión `<id>-hubly-web.jairbonillacan.workers.dev` (`preview_urls: true` en `wrangler.jsonc`); `main` queda en `preview.hubly.mx`. La app de Access `hubly-preview` (política `solo-dueno`) cubre `preview.hubly.mx`, `hubly-web.jairbonillacan.workers.dev` y `*-hubly-web.jairbonillacan.workers.dev`. Turnstile no admite `workers.dev`: en las URLs de versión se puede revisar la interfaz, pero el login falla cerrado (diseño intencional).
   - En **Settings → Domains & Routes → Preview URLs** (y en `preview.hubly.mx`), activa **Cloudflare Access** con política reutilizable (`Allow` solo al correo del dueño), según la [sección 5 de `borde-cloudflare.md`](../seguridad/borde-cloudflare.md#5-cloudflare-access-para-previews-main-y-prs).

### 3.4 Primer despliegue y carga de secretos (sin tocar Git, chat ni logs)

1. Abre y fusiona (con **Merge commit**) el primer PR `main → produccion` para que Cloudflare Workers Builds cree y despliegue `hubly-web-prod` (y un push/PR a `main` cree `hubly-web`).
2. Con ambos Workers ya creados, carga secretos **distintos** para cada entorno (`BETTER_AUTH_SECRET` exige ≥ 32 caracteres de alta entropía):

**Producción (`hubly-web-prod`, `--env production`):**

```sh
# Genera un secreto criptográfico de 48 bytes (64 chars base64) y lo envía directo por stdin sin mostrarlo:
openssl rand -base64 48 | pnpm --filter @hubly/web exec wrangler secret put BETTER_AUTH_SECRET --env production --config wrangler.jsonc

# Clave de Resend verificada para el dominio hubly.mx (pegada de forma interactiva):
pnpm --filter @hubly/web exec wrangler secret put RESEND_API_KEY --env production --config wrangler.jsonc

# Clave secreta del widget Turnstile exclusivo de hubly.mx:
pnpm --filter @hubly/web exec wrangler secret put TURNSTILE_SECRET_KEY --env production --config wrangler.jsonc
```

**Previews (`hubly-web`, entorno raíz):**

```sh
openssl rand -base64 48 | pnpm --filter @hubly/web exec wrangler secret put BETTER_AUTH_SECRET --config wrangler.jsonc

# Obligatorio en previews si se prueban /login, /registro o /invitacion (fail-closed en Workers):
pnpm --filter @hubly/web exec wrangler secret put TURNSTILE_SECRET_KEY --config wrangler.jsonc
```

> **Nota sobre R2 y correo:**
> - En Workers, Hubly opera en modo **binding nativo** (`env.MEDIA_BUCKET`) para adjuntos, avatares y fondos; no hace falta configurar `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY`.
> - **Remitente:** Hubly envía desde `Hubly <no-responder@send.hubly.mx>`. El dominio verificado en Resend es el subdominio `send.hubly.mx` (DKIM/SPF ya publicados en Cloudflare DNS); así la reputación de envío queda aislada del dominio principal. No cambies `EMAIL_FROM` a `@hubly.mx` sin antes verificar ese dominio en Resend: Resend rechazaría todos los envíos.

### 3.5 Migraciones D1 en dev y producción

1. Aplica las migraciones en **`hubly-dev`** (previews):
   ```sh
   pnpm --filter @hubly/web exec wrangler d1 migrations list DB --remote --config wrangler.jsonc
   pnpm --filter @hubly/web exec wrangler d1 migrations apply DB --remote --config wrangler.jsonc
   ```
2. **Antes** de migrar **`hubly-prod`**, registra el *bookmark* limpio previo a la migración (útil para Time Travel si hubiera que revertir):
   ```sh
   pnpm --filter @hubly/web exec wrangler d1 time-travel info hubly-prod
   ```
3. Ejecuta las migraciones de **`hubly-prod`** **exclusivamente** mediante [`.github/workflows/d1-produccion.yml`](../../.github/workflows/d1-produccion.yml):
   - **Paso A (simulación):** en GitHub Actions → *Migraciones de D1 en producción* → *Run workflow* sobre rama **`produccion`**, con `aplicar = false`. Aprueba el entorno `production`, revisa las 3 migraciones (`0001_initial_d1.sql`, `0002_chat_d1.sql`, `0003_user_avatar_updated_at.sql`) y copia el **SHA completo (40 hex)** impreso (`SHA verificado: ...`).
   - **Paso B (aplicación):** lanza de nuevo el workflow sobre **`produccion`** con `aplicar = true` y `sha_simulado = <SHA de 40 hex>`. Aprueba el entorno `production` y confirma que Wrangler termina verificando `No migrations to apply!`.

---

## 4. Endurecimiento de borde en `hubly.mx`

Aplica las reglas exactas documentadas en [`docs/seguridad/borde-cloudflare.md`](../seguridad/borde-cloudflare.md):

- [ ] **SSL/TLS:** Encryption mode = `Full (Strict)`, Always Use HTTPS = `On`, Automatic HTTPS Rewrites = `On`, Min TLS = `1.2`, TLS 1.3 = `On`, 0-RTT = `Off`, DNSSEC = `On`.
- [ ] **HSTS inicial (72 h):** `Enable = On`, `Max Age = 86400` (1 día), `includeSubDomains = Off`, `Preload = Off`, `No-Sniff = On`.
- [ ] **Redirección canónica:** `www.hubly.mx` → `301` → `https://hubly.mx` preservando path y query string.
- [ ] **WAF Managed Rules:** Cloudflare Free Managed Ruleset activo; Bot Fight Mode desactivado por defecto.
- [ ] **WAF Custom Rules:** `CR-1` (`hubly-cr1-bloquear-rutas-inexistentes`), `CR-2` (`hubly-cr2-metodos-y-clientes-anomalos`), `CR-3` (`hubly-cr3-mismo-origen-mutaciones`), `CR-4` (`hubly-cr4-desafio-automatizacion-auth`); dejar `CR-5` libre como reserva.
- [ ] **Rate Limiting (Free 1/1):** `RL-1` (`hubly-rl1-auth-y-formularios`, `POST` a `/api/auth*`, `/login`, `/registro`, `/invitacion`, `10 req / 10 s` por IP → `Block 10 s`).
- [ ] Ejecutar la **matriz de verificación del borde** ([sección 7 de `borde-cloudflare.md`](../seguridad/borde-cloudflare.md#7-matriz-de-verificación-del-borde)).

---

## 5. Prueba E2E real y medición de CPU en Workers Free (10 ms vs. Paid `$5/mes`)

Workers Free impone un tope de **10 ms de tiempo de CPU por petición** (si se excede, Cloudflare devuelve **`Error 1102 — Worker exceeded resource limits`**). Antes de invitar usuarios reales, ejecuta esta batería en `https://hubly.mx` con cuentas de prueba sintéticas y revisa **Workers & Pages → `hubly-web-prod` → Observability (Logs/Traces)**:

| Flujo crítico a probar en `https://hubly.mx` | Qué validar | Qué observar en CPU / logs |
|---|---|---|
| 1. Registro con contraseña (`/registro` + Turnstile + correo verificación) | Llega correo de `no-responder@send.hubly.mx`, verifica cuenta, aterriza en `/hub?bienvenida=1` | Tiempo de CPU del hashing de contraseña (scrypt) sin error `1102`. Confirmar `redact_query_string: true` en logs de `/api/auth/verify-email`. |
| 2. Inicio de sesión con contraseña (`/login`) y con enlace mágico | Sesión `HttpOnly` activa, recarga conserva sesión, cierre limpia cookie | Sin error `1102` al verificar hash de contraseña; sin errores 5xx. |
| 3. Notas, pendientes y exportación JSON/Markdown | Crear, editar, fijar, archivar, exportar y comprobar en móvil + laptop | Latencia D1 normal; segunda cuenta sintética no ve nada de la primera. |
| 4. Subida y saneado de imagen **~5 MB** (fondo «Tu imagen» y/o adjunto de chat) | Sube JPEG/PNG real de ~4.5–5 MB, pasa saneado binario y se renderiza desde `/api/media/wallpaper` o `/api/chat/attachments` | Verificar explícitamente si el parseo/saneado binario de ~5 MB excede **10 ms CPU** (`Error 1102`). |
| 5. Invitación a agencia y roles | Crear agencia, invitar segunda cuenta sintética, aceptar por `/invitacion`, verificar `viewer` bloqueado en escritura | `Referrer-Policy: no-referrer` en `/invitacion` y separación de ítems privados. |

### Criterio para subir a **Workers Paid (`$5/mes`)**

Activa **Workers Paid (`$5/mes`)** de inmediato si ocurre **cualquiera** de estas condiciones:
1. Aparece **un solo `Error 1102`** o picos de CPU cercanos a `8–10 ms` durante registro/login con contraseña o subida/saneado de imágenes de ~5 MB.
2. Quieres activar **Cloudflare Email Sending** (3,000 correos/mes incluidos → basta cambiar `"EMAIL_PROVIDER": "cloudflare"` y añadir el binding `send_email` `EMAIL` en `wrangler.jsonc`, retirando Resend).
3. Necesitas **D1 Time Travel de 30 días** (Free ofrece 7 días) o añadir el binding nativo **`ratelimits`** para `/api/chat/*` y correos pre-auth ([sección 4.2 de `borde-cloudflare.md`](../seguridad/borde-cloudflare.md#42-ampliación-recomendada-en-workers-paid-5mes-para-apichat-y-correo)).

---

## 5.1 Registro de ejecución del cutover (2026-12-06)

Estado real tras la primera ejecución de este runbook. Solo identificadores no secretos.

**Recursos**

| Recurso | Valor |
|---|---|
| D1 | `hubly-dev` `98b2bc32-2dcd-42c2-83ed-37956f8ea316` · `hubly-prod` `00412c93-b808-40df-9415-493c0b7b4f4d` (0001–0004 aplicadas en ambas) |
| Bookmark de `hubly-prod` previo a migrar | `00000001-00000000-00005139-390348fed2c7ecf387b4a3ae8b52ffef` (Time Travel) |
| R2 | `hubly-media-dev` y `hubly-media-prod`: `r2.dev` desactivado y regla `quarantine-24h` (`quarantine/`, 1 día) |
| Turnstile | widgets `hubly-prod` (`hubly.mx`) y `hubly-preview` (`preview.hubly.mx`), modo `managed` |
| Access | app `hubly-preview` (política `solo-dueno`) sobre `preview.hubly.mx`, `hubly-web.jairbonillacan.workers.dev` y `*-hubly-web.jairbonillacan.workers.dev` |
| GitHub | rama `produccion` con ruleset `produccion-protegida`; entorno `production` solo para `produccion`, con `CLOUDFLARE_ACCOUNT_ID` y `CLOUDFLARE_API_TOKEN` (token limitado a D1 Write) |

**Despliegue**

- **Promoción:** PR #357 (`main → produccion`, merge commit). Migraciones con `d1-produccion.yml`: primero la simulación y después la aplicación con el SHA `4e3b225…`.
- **Primer despliegue manual** (Workers Builds todavía no conectado): desde el commit de `produccion`, con `CLOUDFLARE_ENV=production pnpm --filter @hubly/web build:vinext` y luego `CLOUDFLARE_ENV=production pnpm --filter @hubly/web exec wrangler deploy --secrets-file <json temporal 600>` (la variable debe ir en **ambas** invocaciones; sin ella el deploy usaría la raíz `hubly-web`/`hubly-dev`), que sube `BETTER_AUTH_SECRET`, `RESEND_API_KEY` y `TURNSTILE_SECRET_KEY` junto con el código. El dominio `hubly.mx` lo crea `routes` en `wrangler.jsonc`.
- **Preview:** `env -u CLOUDFLARE_ENV pnpm --filter @hubly/web build:vinext` y luego `env -u CLOUDFLARE_ENV pnpm --filter @hubly/web exec wrangler deploy --secrets-file … --var SITE_URL:https://preview.hubly.mx --var NEXT_PUBLIC_SITE_URL:https://preview.hubly.mx --var NEXT_PUBLIC_TURNSTILE_SITE_KEY:<site key preview> --var TURNSTILE_ALLOWED_HOSTNAMES:preview.hubly.mx`.

**Borde (sección 4)**

- **Aplicado:** SSL Full (Strict), HTTPS siempre, TLS ≥ 1.2, TLS 1.3 activado, 0-RTT desactivado, HSTS 1 día con nosniff, CR-1 a CR-4, RL-1 y redirección 301 de `www` (registro `AAAA 100::` proxied).
- **DNSSEC:** activo en la zona. Como el dominio está en Cloudflare Registrar, Cloudflare publica el DS automáticamente.
- **Matriz verificada:** `www`/`http` → 301; TLS 1.1 rechazado; `.env` y `wp-login.php` → 403; `DELETE`/`PUT /api/chat` → 403; `POST`/`PUT` con `Origin` ajeno → 403; `curl` a `/login` → desafío; 12 `POST /login` → 429 desde la petición 11.

**Prueba E2E en `https://hubly.mx`** (cuenta sintética; CPU tomada de `wrangler tail`)

| Flujo | Resultado | CPU |
|---|---|---|
| Registro con contraseña + Turnstile | OK, llega el correo «Confirma tu correo» desde `no-responder@send.hubly.mx` (Resend: `delivered`) | `POST /registro` 188 ms |
| Verificación de correo | 302 a `/hub?bienvenida=1` | 44 ms |
| Login con contraseña + Turnstile (sesión limpia) | OK, entra a `/hub` | `POST /login` 79–111 ms |
| Fondo «Tu imagen», PNG de 4,69 MiB con metadato `tEXt` (GPS) | OK; se sirve `private, no-store` y sin el `tEXt` (4 916 781 → 4 916 728 bytes, sin recomprimir) | `POST /hub` hasta ~80 ms |
| SSR de `/` | 200 | hasta 362 ms (arranque en frío) |

- **Resumen:** 267 de 267 invocaciones con `outcome: ok` y ningún `1102`. CPU: p50 = 18 ms, p90 = 125 ms, máx. = 362 ms; 164 de 256 peticiones superan 10 ms.
- **Conclusión:** Free hoy absorbe estas ráfagas, pero se cumple el criterio 1 de la sección 5 (CPU muy por encima de 8–10 ms). Activar **Workers Paid ($5/mes)** antes de invitar usuarios reales. Requiere al dueño, porque la API no permite contratar planes con cargo.

## 6. Plan de rollback (ventana de 7 días) y baja de Vercel/Supabase

### 6.1 Rollback inmediato durante los primeros 7 días

- **Rollback de código en Cloudflare (segundos):** en **Workers & Pages → `hubly-web-prod` → Deployments**, usar *Rollback* hacia la versión anterior estable (o revertir el PR en `produccion`).
- **Rollback de datos D1 (Time Travel):** **nunca** ejecutes `time-travel info` sin `--timestamp` después de un incidente para restaurar ese valor (devolvería el estado ya dañado actual). Obtén el *bookmark* de un instante **anterior al incidente** (con `--timestamp` en RFC3339 UTC) o usa el *bookmark* anotado antes de migrar en el paso 3.5:
  ```sh
  # 1. Consultar el bookmark de un instante ANTERIOR al incidente (o usar el guardado en el paso 3.5):
  pnpm --filter @hubly/web exec wrangler d1 time-travel info hubly-prod --timestamp="2026-12-06T12:00:00Z"

  # 2. Solo en emergencia y tras verificar el bookmark previo al incidente:
  # pnpm --filter @hubly/web exec wrangler d1 time-travel restore hubly-prod --bookmark=<BOOKMARK_PREVIO>
  # (Alternativamente: --timestamp="2026-12-06T12:00:00Z")
  ```
- **Rollback de emergencia completo a infraestructura previa (solo mientras Vercel/Supabase sigan vivos en la ventana de 7 días):** mantener sin borrar los proyectos de Vercel y Supabase durante 7 días tras el cutover (con tráfico ya migrado a `hubly.mx`), de modo que cualquier bloqueo inesperado pueda evaluarse sin pérdida de histórico previo.

### 6.2 Cierre de ventana (día 7+) y baja definitiva de Vercel y Supabase

Una vez cumplidos 7 días estables en `https://hubly.mx` sin errores `1102`, sin incidentes de correo ni incidencias en *Security Events*:

1. **Respaldar y exportar** cualquier dato histórico relevante de Supabase si existía y verificar la exportación.
2. **Revocar secretos y webhooks heredados** en GitHub (`PRODUCTION_MIGRATION_DATABASE_URL`, variables antiguas de Supabase/Vercel) y desinstalar la GitHub App / integración de Vercel del repositorio `NewHubly`.
3. **Dar de baja** el proyecto en Vercel y pausar/eliminar el proyecto en Supabase (conservando constancia de cancelación de cobros).
4. **Endurecer HSTS permanente** en Cloudflare (`Max Age = 31536000` / 12 meses, `includeSubDomains = On`; `Preload = On` solo si confirmas HTTPS permanente en todos los subdominios) y activar `HUBLY_HSTS_HARDENED=true` en `env.production.vars` cuando corresponda.
5. **Añadir rutas retiradas** (`/auth/callback`, `/auth/confirm`) a la regla WAF `CR-1` si aparece ruido automatizado sobre ellas.

## 7. Graduación de pilotos a disponibilidad general (PRD Módulo 2.5)

Abre `/calendario`, `/clientes` y `/contenido` a todos los espacios, y `/chat` a todas las agencias, **sin desplegar código**. Es solo un cambio de variables en `hubly-web-prod`. La lógica vive en `apps/web/src/server/composition/pilot.ts`.

| Variable | Valor que abre | Cualquier otro valor, vacío o ausente |
|---|---|---|
| `HUBLY_CONTENT_ROLLOUT` | `general` (exacto, sin distinguir mayúsculas) | Se usa la lista `HUBLY_CONTENT_PILOT_WORKSPACE_IDS` (falla cerrado si está vacía) |
| `HUBLY_CHAT_ROLLOUT` | `general` | Se usa la lista `HUBLY_CHAT_PILOT_WORKSPACE_IDS`. El chat **nunca** se abre en espacios `personal` |

Abrir un módulo no cambia permisos. Roles, visibilidad `private`/`workspace` y `TenantDb` siguen decidiendo qué ve cada persona. Valores como `true`, `1` o `*` **no** abren nada (lo cubren las pruebas).

### 7.1 Puertas previas (todas obligatorias, PRD §2.5)

1. **Workers Paid (`$5/mes`)** activo en la cuenta (§5, criterio 1).
2. **Contenido:** ≥ 1 semana de uso real del dueño en producción sin `5xx` ni incidencias P0/P1 en `/calendario`, `/clientes`, `/contenido`, `/api/contenido` y `/api/media/brands*` (Workers → `hubly-web-prod` → Observability, filtrando `status >= 500`).
3. **Chat:** prueba real en dos sesiones (laptop y teléfono, ≥ 2 miembros) según [piloto-chat.md](piloto-chat.md), y lecturas D1 sostenibles con el sondeo de `2–3 s` (D1 → `hubly-prod` → Metrics).
4. CI completo en verde en el commit desplegado de `produccion`.

### 7.2 Activar

1. **Workers & Pages → `hubly-web-prod` → Settings → Variables and Secrets → Add** (tipo *Text*, no *Secret*): `HUBLY_CONTENT_ROLLOUT = general`. *Deploy*. Así se crea una versión nueva con el mismo código.
2. Comprobar con una cuenta sintética **fuera** de la lista: `/calendario` carga, crea una pieza y la exporta. Con otra cuenta sintética, comprobar que no ve la pieza del primer espacio.
3. Vigilar `5xx` y CPU durante 24 h antes de repetir con `HUBLY_CHAT_ROLLOUT = general`.
4. Anotar fecha y versión del Worker en §5.1 o en un registro nuevo, y actualizar el estado del PRD (§2) a «Disponible en producción».

> **Variables del panel y `wrangler deploy`:** `apps/web/wrangler.jsonc` define `keep_vars: true` en el nivel raíz (en Wrangler `keep_vars` solo aplica en la raíz y se ignora si va dentro de `env.production`). Así, `wrangler deploy` conserva las variables de texto puestas en el panel (`HUBLY_*_ROLLOUT` y las listas `HUBLY_*_PILOT_WORKSPACE_IDS`). Las de `env.production.vars` siguen aplicándose en cada despliegue. Los UUID de espacios no se escriben en el repo, porque es público. Hay una contrapartida: quitar una variable de `wrangler.jsonc` ya no la borra en producción; eso se hace en el panel.

### 7.3 Revertir (segundos)

Borrar la variable o cambiarla a cualquier otro valor, y pulsar *Deploy*. Los espacios de la lista de piloto siguen funcionando, y el resto vuelve a «Próximamente» (contenido) o sin chat. Los datos en D1 y R2 quedan intactos, igual que al vaciar la lista ([piloto-chat.md](piloto-chat.md)).
