# Runbook de aprovisionamiento y despliegue en Cloudflare (`hubly.mx`)

Guía operativa paso a paso para ejecutar la **Fase 6** (provisión de recursos Cloudflare, carga segura de secretos, publicación controlada `main → produccion`, migraciones D1 aprobadas, endurecimiento de borde, prueba de presupuesto CPU en Workers Free y plan de rollback de 7 días).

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

## 2. Configurar Turnstile, IDs no-secretos en `wrangler.jsonc` y secretos

### 2.1 Widgets de Cloudflare Turnstile (separados por entorno)

En **Cloudflare Dashboard → Turnstile → Add widget**:

1. **Widget de producción (`hubly-prod`):**
   - **Hostnames:** únicamente `hubly.mx` (sin `localhost`, sin `127.0.0.1`, sin `*.workers.dev`).
   - **Widget mode:** `Managed`.
   - Guarda la **Site Key** (pública) y la **Secret Key** (secreto para el paso 2.3).
2. **Widget de desarrollo/previews (`hubly-dev`):**
   - **Hostnames:** `localhost`, `127.0.0.1` y el hostname de preview `*.workers.dev` (nunca mezclar claves con producción).

### 2.2 Actualizar valores no-secretos en `apps/web/wrangler.jsonc` vía PR a `main`

En una rama nueva contra `main` (nunca push directo a `main`):

1. Sustituye el `database_id` placeholder `00000000-0000-0000-0000-000000000000` en la raíz (`hubly-dev`) y en `env.production` (`hubly-prod`) por los UUID reales del paso 1.1.
2. En `env.production.vars`, añade únicamente las variables públicas no secretas de Turnstile:
   ```jsonc
   "NEXT_PUBLIC_TURNSTILE_SITE_KEY": "<SITE_KEY_DE_PRODUCCION>",
   "TURNSTILE_ALLOWED_HOSTNAMES": "hubly.mx"
   ```
3. Verifica en local que `pnpm lint && pnpm typecheck && pnpm test` y `CLOUDFLARE_ENV=production pnpm --filter @hubly/web build:vinext` pasan en verde, abre el PR a `main` y fusiónalo cuando CI esté en verde.

### 2.3 Cargar secretos en Workers (sin tocar Git, chat ni logs)

> **Importante:** usa secretos **distintos** entre `hubly-web-prod` y `hubly-web` (dev/preview). `BETTER_AUTH_SECRET` exige al menos 32 caracteres de alta entropía.

**Producción (`hubly-web-prod`, `--env production`):**

```sh
# Genera un secreto criptográfico de 48 bytes (64 chars base64) y lo envía directo por stdin sin mostrarlo:
openssl rand -base64 48 | pnpm --filter @hubly/web exec wrangler secret put BETTER_AUTH_SECRET --env production --config wrangler.jsonc

# Clave de Resend verificada para el dominio hubly.mx (pegada de forma interactiva):
pnpm --filter @hubly/web exec wrangler secret put RESEND_API_KEY --env production --config wrangler.jsonc

# Clave secreta del widget Turnstile exclusivo de hubly.mx:
pnpm --filter @hubly/web exec wrangler secret put TURNSTILE_SECRET_KEY --env production --config wrangler.jsonc
```

**Desarrollo / Previews (`hubly-web`, entorno raíz):**

```sh
openssl rand -base64 48 | pnpm --filter @hubly/web exec wrangler secret put BETTER_AUTH_SECRET --config wrangler.jsonc
# Opcional si pruebas Turnstile en previews:
pnpm --filter @hubly/web exec wrangler secret put TURNSTILE_SECRET_KEY --config wrangler.jsonc
```

> **Nota sobre R2 y correo:**
> - En Workers, Hubly opera en modo **binding nativo** (`env.MEDIA_BUCKET`) para adjuntos, avatares y fondos; no hace falta configurar `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY`.
> - Para correo en Workers Free, verifica el dominio `hubly.mx` en Resend (registros SPF/DKIM/DMARC en Cloudflare DNS) para que `Hubly <no-responder@hubly.mx>` entregue correctamente.

---

## 3. Workers Builds, rama `produccion`, entorno GitHub y migraciones D1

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

### 3.3 Conectar Cloudflare Workers Builds

En **Cloudflare Dashboard → Workers & Pages**:

1. **Producción (`hubly-web-prod` → `https://hubly.mx`):**
   - Conecta el repositorio `jairbonillacan-cmd/NewHubly`.
   - **Production branch:** `produccion`.
   - **Root directory:** raíz del monorepo (`/`).
   - **Build command:** `pnpm install --frozen-lockfile && CLOUDFLARE_ENV=production pnpm --filter @hubly/web build:vinext`
   - **Deploy command:** `pnpm --filter @hubly/web exec wrangler deploy --env production --config wrangler.jsonc`
   - **Domains & Routes:** añade el dominio personalizado `hubly.mx` (y desactiva `*.workers.dev` en `hubly-web-prod`).
2. **Previews (`hubly-web` → `main` y PRs):**
   - Configura despliegues de preview desde ramas no productivas usando el entorno raíz (`hubly-dev` y `hubly-media-dev`):
     - **Build command:** `pnpm install --frozen-lockfile && pnpm --filter @hubly/web build:vinext`
     - **Non-production deploy command:** `pnpm --filter @hubly/web exec wrangler versions upload --config wrangler.jsonc`
   - Define `SITE_URL` / `NEXT_PUBLIC_SITE_URL` de preview apuntando al hostname de preview (nunca `https://hubly.mx`).
   - En **Settings → Domains & Routes → Preview URLs**, activa **Enable Cloudflare Access** con política reutilizable (`Allow` solo al correo del dueño), según la [sección 5 de `borde-cloudflare.md`](../seguridad/borde-cloudflare.md#5-cloudflare-access-para-previews-main-y-prs).

### 3.4 Primer despliegue y migraciones D1 en producción

1. Abre y fusiona (con **Merge commit**) el PR `main → produccion`. Cloudflare Workers Builds compilará y publicará `hubly-web-prod` en `https://hubly.mx`.
2. Aplica las migraciones en **`hubly-dev`** (si aún está vacía para previews):
   ```sh
   pnpm --filter @hubly/web exec wrangler d1 migrations list DB --remote --config wrangler.jsonc
   pnpm --filter @hubly/web exec wrangler d1 migrations apply DB --remote --config wrangler.jsonc
   ```
3. Para **`hubly-prod`**, usa **exclusivamente** el workflow [`.github/workflows/d1-produccion.yml`](../../.github/workflows/d1-produccion.yml):
   - **Paso A (simulación):** en GitHub Actions → *Migraciones de D1 en producción* → *Run workflow* sobre rama **`produccion`**, con `aplicar = false`. Aprueba el entorno `production` y revisa que lista las 3 migraciones (`0001_initial_d1.sql`, `0002_chat_d1.sql`, `0003_user_avatar_updated_at.sql`) y copia el **SHA completo (40 hex)** impreso (`SHA verificado: ...`).
   - **Paso B (aplicación):** lanza de nuevo el workflow sobre **`produccion`** con `aplicar = true` y `sha_simulado = <SHA de 40 hex>`. Aprueba el entorno `production` y confirma que el job termina verificando `No migrations to apply!`.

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
| 1. Registro con contraseña (`/registro` + Turnstile + correo verificación) | Llega correo de `no-responder@hubly.mx`, verifica cuenta, aterriza en `/hub?bienvenida=1` | Tiempo de CPU del hashing de contraseña (scrypt) sin error `1102`. Confirmar `redact_query_string: true` en logs de `/api/auth/verify-email`. |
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

## 6. Plan de rollback (ventana de 7 días) y baja de Vercel/Supabase

### 6.1 Rollback inmediato durante los primeros 7 días

- **Rollback de código en Cloudflare (segundos):** en **Workers & Pages → `hubly-web-prod` → Deployments**, usar *Rollback* hacia la versión anterior estable (o revertir el PR en `produccion`).
- **Rollback de datos D1:** **D1 Time Travel** permite restaurar `hubly-prod` a cualquier minuto de los últimos 7 días (30 en Paid):
  ```sh
  pnpm --filter @hubly/web exec wrangler d1 time-travel info hubly-prod
  # Solo en emergencia y tras confirmar bookmark:
  # pnpm --filter @hubly/web exec wrangler d1 time-travel restore hubly-prod --bookmark=<BOOKMARK>
  ```
- **Rollback de emergencia completo a infraestructura previa (solo mientras Vercel/Supabase sigan vivos en la ventana de 7 días):** mantener sin borrar los proyectos de Vercel y Supabase durante 7 días tras el cutover (con tráfico ya migrado a `hubly.mx`), de modo que cualquier bloqueo inesperado pueda evaluarse sin pérdida de histórico previo.

### 6.2 Cierre de ventana (día 7+) y baja definitiva de Vercel y Supabase

Una vez cumplidos 7 días estables en `https://hubly.mx` sin errores `1102`, sin incidentes de correo ni incidencias en *Security Events*:

1. **Respaldar y exportar** cualquier dato histórico relevante de Supabase si existía y verificar la exportación.
2. **Revocar secretos y webhooks heredados** en GitHub (`PRODUCTION_MIGRATION_DATABASE_URL`, variables antiguas de Supabase/Vercel) y desinstalar la GitHub App / integración de Vercel del repositorio `NewHubly`.
3. **Dar de baja** el proyecto en Vercel y pausar/eliminar el proyecto en Supabase (conservando constancia de cancelación de cobros).
4. **Endurecer HSTS permanente** en Cloudflare (`Max Age = 31536000` / 12 meses, `includeSubDomains = On`; `Preload = On` solo si confirmas HTTPS permanente en todos los subdominios).
5. **Añadir rutas retiradas** (`/auth/callback`, `/auth/confirm`) a la regla WAF `CR-1` si aparece ruido automatizado sobre ellas.
