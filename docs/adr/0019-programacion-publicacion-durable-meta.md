# 0019. Programación y publicación durable con Cloudflare Workflows y Queues — conector Meta

Estado: Aceptado (por el dueño, 2026-12-08)
Fecha: 2026-12-08
Issue: #415
PRD: [docs/producto/PRD.md](../producto/PRD.md) (Módulo 3.2)
Riesgo: `riesgo:alto`
Enmienda: [0011](0011-marcas-piezas-y-calendario-editorial.md) (máquina de estados), [0017](0017-compositor-contenido-medios-r2-y-hub.md) (protección de medios) y [0018](0018-portal-aprobacion-cliente.md) (invalidez de aprobación al editar)

## Contexto

Estado real verificado en código (`origin/main` `5696caf`):

1. **El estado `programada` ya existe en esquema y protección de medios, pero sin flujo operativo.** `content_pieces.status` admite `'programada'` desde `0004_content_d1.sql:34` (`packages/db/src/schema-d1.ts:313`, `packages/domain/src/content.ts:59`). Los triggers de `0007_content_composer_media.sql:228-444`, `PROTECTED_MEDIA_PIECE_STATUSES` (`packages/domain/src/content.ts:63`) y la reubicación NV-1 (`packages/db/src/repositories/d1-core.ts:628,639`) ya protegen los medios de piezas en `programada`. Sin embargo, `ALLOWED_CONTENT_V1_TRANSITIONS` (`packages/domain/src/content.ts:65-75`) deja `programada: []` sin entradas ni salidas.
2. **Aún no existen bindings durables ni motor de ejecución diferida.** `apps/web/wrangler.jsonc` declara únicamente `DB`, `MEDIA_BUCKET`, `APPROVAL_LIMITER` y `ASSETS`; no declara `workflows` ni `queues`. Además, el Worker de `apps/web` corre sobre `vinext/server/fetch-handler` con un presupuesto estricto `< 3 MiB` gzip (hoy `~1030 KiB`).
3. **Aún no existe cifrado OAuth ni conector de redes sociales.** `packages/integrations/src/index.ts` hoy contiene solo `email`, `storage` y `turnstile`. No hay almacenamiento cifrado de credenciales de terceros ni verificación de webhooks entrantes.
4. **Frontera cerrada ya probada para ejecuciones sin sesión HTTP.** `PublicApprovalDb` (`packages/db/src/tenant-db.ts:82`) demostró cómo encapsular acceso sin sesión a D1 dentro de `@hubly/db` con `WeakMap` y `PRAGMA foreign_keys = ON` manteniendo intacta la regla `d1-client-cerrado` (`packages/config/dependency-cruiser.cjs:50`).
5. **Requisito crítico del negocio:** la promesa del Módulo 3.2 es *«sale sola y nunca se duplica»*. La API de publicación de Instagram (Meta Graph API) opera en **2 pasos asíncronos** (`POST /{ig-user-id}/media` crea un contenedor → sondeo de `status_code=FINISHED` → `POST /{ig-user-id}/media_publish`), con límites diarios (`content_publishing_limit`) y caducidad/revocación de tokens OAuth.

## Alternativas evaluadas

- **Opción elegida — Cloudflare Workflows (`WorkflowEntrypoint`) + Cloudflare Queues (con DLQ) + idempotencia atómica en D1 + Worker dedicado `apps/publisher` + cifrado AES-256-GCM vía Web Crypto:**
  - `step.sleepUntil(scheduledAt)` ejecuta la publicación en el segundo programado sin sondeo continuo ni lecturas desperdiciadas en D1.
  - `step.do` con reintentos durables y backoff maneja naturalmente el flujo de 2 pasos de Instagram (persistiendo `external_container_id` entre pasos para no recrear contenedores ante reintentos).
  - Separar el `WorkflowEntrypoint` y el consumidor de Queues en un Worker liviano (`apps/publisher`, compartiendo `DB` y `MEDIA_BUCKET` en la misma cuenta Cloudflare) mantiene el bundle SSR de `apps/web` en `~1 MiB` gzip y desacopla los despliegues web de instancias de Workflow en espera.
  - Web Crypto (`HKDF` + `AES-256-GCM`) añade `0` dependencias externas (`0 KiB` en bundle).
- **Alternativa A (descartada) — Cron Trigger cada minuto escaneando D1:**
  - Latencia media de 30–60 s, consumo constante de lecturas D1 incluso sin entregas, alta complejidad de locks distribuidos en SQLite para evitar doble ejecución entre invocaciones solapadas y mal encaje con esperas largas de procesamiento de video en Instagram.
- **Alternativa B (descartada) — Programación nativa en Meta (`scheduled_publish_time`):**
  - No cubre Instagram Content Publishing API de forma uniforme, mueve el calendario fuera de Hubly (rompiendo cancelación/edición unificada y trazabilidad) y no escala al resto de redes futuras (LinkedIn, TikTok, X).
- **Alternativa C (descartada) — Agregadores SaaS de terceros (Ayrshare, Late, Buffer API):**
  - Costo variable por perfil conectado que erosiona el margen de agencias multi-marca, entrega tokens de clientes a un intermediario adicional y contradice `docs/CONSTITUCION.md` (Arquitectura #1/#2).

## Decisión

### 1. Máquina de estados (enmienda de [0011](0011-marcas-piezas-y-calendario-editorial.md), [0017](0017-compositor-contenido-medios-r2-y-hub.md) y [0018](0018-portal-aprobacion-cliente.md))

| Transición | Quién | Cómo |
|---|---|---|
| `aprobada → programada` | `owner`/`admin`/`editor` | Solo al crear un `publish_job` sobre una cuenta Meta activa ligada a la misma marca de la pieza (nunca a mano). |
| `programada → aprobada` | `owner`/`admin`/`editor` | Al cancelar la programación mientras el trabajo esté en `scheduled`. Si ya entró en `dispatching`/`publishing`, la cancelación devuelve `CONFLICT`. |
| `programada → publicada` | **Solo sistema (Workflow)** | Al confirmar `external_post_id` desde Meta; escribe `published_date`, `external_post_id`, `external_permalink` y evento `status` con `actor_id = 'sistema:publicacion:<jobId>'`. |
| `programada → aprobada` *(fallo definitivo)* | **Solo sistema (Workflow)** | Tras agotar reintentos o ante token revocado (`OAuthException 190`): conserva el trabajo en `failed` (visible en `/contenido` y `/hub`), devuelve la pieza a `aprobada` sin perder la aprobación del cliente y escribe `actor_id = 'sistema:publicacion_fallida:<jobId>'`. |
| `aprobada → publicada` | `owner`/`admin`/`editor` | Se conserva el marcado manual de Fase 2 para canales sin conector automático (blog, email, TikTok, etc.). |

- **Regla de elegibilidad y visibilidad:** en una agencia (`kind = 'agency'`) solo se pueden programar piezas `visibility = 'workspace'` ligadas a una marca `workspace` con cuenta conectada; en `personal`, el `owner` puede programar también sus piezas `private` sobre su cuenta conectada (coherente con ADR 0018 §3).
- **Contenido congelado en `programada`:** igual que `aprobacion_cliente` (`0009`), un trigger en `content_pieces` y `content_piece_media` bloquea cambios a `title`, `body`, `channel`, `brand_id`, `visibility` y alta/baja de medios mientras la pieza está en `programada`. Para editar, primero se cancela la programación (`programada → aprobada`), y si la pieza tenía aprobación del cliente, editar su contenido dispara el trigger vigente de `0009` (`aprobada → revision` con `sistema:aprobacion_invalidada`). **Nunca se publica algo distinto a lo aprobado.**

### 2. Fronteras por paquete y topología Cloudflare

- **`packages/domain`:**
  - Constantes Meta por canal: `META_IG_CAPTION_MAX = 2_200`, `META_IG_CAROUSEL_MIN = 2`, `META_IG_CAROUSEL_MAX = 10`, `META_FB_CAPTION_MAX = 63_206`, `PUBLISH_SCHEDULE_MIN_LEAD_MS = 60_000`, `PUBLISH_SCHEDULE_MAX_DAYS = 90`, `PUBLISH_MEDIA_INGEST_TTL_MS = 10 * 60 * 1000`.
  - Prefijos de actor: `SYSTEM_ACTOR_PUBLISH_PREFIX = 'sistema:publicacion:'` y `SYSTEM_ACTOR_PUBLISH_FAILED_PREFIX = 'sistema:publicacion_fallida:'`.
  - Reglas puras: `canManageSocialAccounts(role)` (`owner`/`admin`), `canSchedulePublish(role)` (`owner`/`admin`/`editor`), `validatePieceForMetaTarget(piece, media, provider)` (Instagram exige ≥ 1 medio compatible; Reels/video mp4; carrusel 2–10 medios; Facebook admite texto o medios) y transiciones de `PublishJobStatus`.
- **`packages/contracts` (Zod):** `schedulePublishSchema` (`pieceId`, `socialAccountId`, `scheduledAt` ISO UTC estricto, `timezone` IANA válida), `reschedulePublishSchema`, `cancelPublishSchema`, `retryPublishSchema`, `connectMetaCallbackSchema` y validación de encabezados/eventos de webhook Meta.
- **`packages/application`:**
  - Puertos `PublishingPort`, `SocialAccountRepository`, `PublishJobRepository`, `PublishWorkerRepository`.
  - Primitiva pura **`OAuthTokenCipher`** sobre Web Crypto (`HKDF-SHA256` + `AES-256-GCM`, sin dependencias Node/DOM): formato versionado `v1:<iv_b64url>:<ct_b64url>` con AAD `${workspaceId}:${accountId}:${provider}` para impedir trasplante de ciphertexts entre cuentas o workspaces.
  - Servicios `createSocialAccountService` (listar, conectar, desconectar, salud de conexión) y `createPublishingService` (programar, reprogramar, cancelar, reintentar, listar historial).
- **`packages/db`:** migración `0010_meta_publishing.sql`, esquema Drizzle, frontera cerrada **`PublishingWorkerDb`** (mismo patrón `WeakMap` + `PRAGMA foreign_keys = ON` que `PublicApprovalDb` en `tenant-db.ts`, acotada por `(workspaceId, jobId)` o `(provider, externalAccountId)` para Workflows y consumidores de Queues; **cero** excepciones nuevas a `d1-client-cerrado`) y repositorios D1.
- **`packages/integrations`:**
  - `MetaPublishingAdapter` (implementa `PublishingPort` sobre Graph API con versión fijada, flujo de 2 pasos para Instagram con sondeo acotado de estado de contenedor, manejo de `content_publishing_limit`, y clasificación determinista en `retryable_error` | `fatal_error` | `auth_error` para código `190`/subcódigos de revocación).
  - `verifyMetaWebhookSignature(rawBody: ArrayBuffer, signatureHeader: string | null, appSecret: string)` con `crypto.subtle.verify` en tiempo constante.
- **`apps/web` y `apps/publisher`:**
  - `apps/web` expone las rutas autenticadas OAuth (`/api/integraciones/meta/conectar`, `/api/integraciones/meta/callback`), la ruta efímera de ingesta de medios (`GET /api/publicacion/media/[jobId]/[assetId]`), el webhook (`GET`/`POST /api/webhooks/meta`) y las Server Actions en `/clientes`, `/contenido`, `/calendario` y `/hub`.
  - `apps/publisher` (Worker dedicado en el monorepo, `wrangler.jsonc` propio enlazado a los mismos `DB` y `MEDIA_BUCKET`, invocado desde `apps/web` mediante binding de Workflow/Queue) aloja `PublishPieceWorkflow` (`WorkflowEntrypoint`) y el consumidor de `META_WEBHOOKS_QUEUE` + `META_WEBHOOKS_DLQ`.

### 3. Modelo de datos D1 (`0010_meta_publishing.sql`)

1. **`social_accounts`**
   - `id TEXT PRIMARY KEY`, `workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE`, `brand_id TEXT NOT NULL`, `provider TEXT NOT NULL CHECK (provider IN ('meta_instagram', 'meta_facebook'))`, `external_account_id TEXT NOT NULL`, `external_page_id TEXT`, `display_name TEXT NOT NULL`, `username TEXT`, `scopes TEXT NOT NULL`, `encrypted_token TEXT NOT NULL CHECK (length(encrypted_token) >= 40)`, `token_key_version INTEGER NOT NULL DEFAULT 1`, `token_expires_at TEXT`, `status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'needs_reconnect', 'disconnected'))`, `last_error_code TEXT`, `connected_by TEXT NOT NULL`, `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL`.
   - `UNIQUE (workspace_id, id)`, `UNIQUE (workspace_id, provider, external_account_id)`, `FOREIGN KEY (workspace_id, brand_id) REFERENCES brands(workspace_id, id) ON UPDATE CASCADE ON DELETE CASCADE`.
   - Índice `(workspace_id, brand_id, status)`.
2. **`publish_jobs`**
   - `id TEXT PRIMARY KEY`, `workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE`, `piece_id TEXT NOT NULL`, `social_account_id TEXT NOT NULL`, `idempotency_key TEXT NOT NULL`, `workflow_instance_id TEXT`, `scheduled_at TEXT NOT NULL`, `timezone TEXT NOT NULL`, `status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'dispatching', 'publishing', 'published', 'failed', 'canceled'))`, `external_container_id TEXT`, `external_post_id TEXT`, `external_permalink TEXT`, `last_error_code TEXT`, `last_error_message TEXT CHECK (last_error_message IS NULL OR length(last_error_message) <= 500)`, `attempts_count INTEGER NOT NULL DEFAULT 0`, `created_by TEXT NOT NULL`, `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL`, `published_at TEXT`, `canceled_at TEXT`.
   - `UNIQUE (workspace_id, id)`, `UNIQUE (workspace_id, idempotency_key)`.
   - `CREATE UNIQUE INDEX publish_jobs_active_piece_idx ON publish_jobs (workspace_id, piece_id) WHERE status IN ('scheduled', 'dispatching', 'publishing')`: garantiza como máximo un trabajo activo por pieza.
   - Claves foráneas compuestas a `content_pieces(workspace_id, id)` y `social_accounts(workspace_id, id)`.
   - Triggers:
     - `BEFORE INSERT`: valida que la pieza esté en `aprobada`, comparta `brand_id` con `social_accounts`, que la cuenta esté `active` y que se cumpla la regla de visibilidad.
     - `BEFORE UPDATE`: prohíbe reabrir un trabajo `published` o `canceled`, prohíbe cambiar `idempotency_key`/`piece_id`/`workspace_id` y blinda `published` exigiendo `external_post_id IS NOT NULL`.
     - Congelación en `content_pieces` y `content_piece_media` cuando `status = 'programada'`.
3. **`publish_attempts`** (auditoría inmutable)
   - `id TEXT PRIMARY KEY`, `workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE`, `job_id TEXT NOT NULL`, `attempt_number INTEGER NOT NULL CHECK (attempt_number >= 1)`, `phase TEXT NOT NULL CHECK (phase IN ('container', 'poll', 'publish'))`, `outcome TEXT NOT NULL CHECK (outcome IN ('ok', 'retryable_error', 'fatal_error', 'auth_error'))`, `http_status INTEGER`, `provider_error_code TEXT`, `created_at TEXT NOT NULL`.
   - `FOREIGN KEY (workspace_id, job_id) REFERENCES publish_jobs(workspace_id, id) ON DELETE CASCADE`, índice `(workspace_id, job_id, attempt_number)`.
   - Triggers `BEFORE UPDATE` y `BEFORE DELETE` abortan (inmutable, permitiendo cascadas de borrado de workspace/pieza, igual que `0009`).
4. **`social_webhook_events`** (deduplicación de webhooks)
   - `id TEXT PRIMARY KEY`, `provider TEXT NOT NULL CHECK (provider IN ('meta'))`, `delivery_hash TEXT NOT NULL UNIQUE CHECK (length(delivery_hash) = 64)`, `received_at TEXT NOT NULL`, `processed_at TEXT`.
5. **Idempotencia end-to-end (Workflow + D1 `db.batch()`):**
   - Al programar: `db.batch()` inserta `publish_jobs` (`status = 'scheduled'`, `idempotency_key = sha256(workspaceId:pieceId:version:scheduledAt:nonce)`), pasa la pieza a `programada` e inserta evento `status`. Después crea la instancia del Workflow con `id = job.id` (idempotente en Workflows).
   - Al despertar (`step.sleepUntil(scheduledAt)`):
     1. Paso `claim`: CAS atómico `UPDATE publish_jobs SET status = 'dispatching' WHERE id = ? AND workspace_id = ? AND status = 'scheduled'`. Si `changes === 0` (cancelado, ya en curso o ya publicado), el Workflow termina en no-op.
     2. Paso `create_container` (solo Instagram): si `external_container_id` ya existe en D1, lo reutiliza sin llamar a `POST /media` otra vez; si no, crea el contenedor usando URLs efímeras firmadas de ingesta y guarda `external_container_id` en D1 antes de avanzar.
     3. Paso `poll_container` (solo Instagram, acotado con `step.sleep` exponencial): espera `status_code = FINISHED` o falla en `ERROR`/`EXPIRED`.
     4. Paso `publish`: comprueba en D1 que `external_post_id IS NULL` y `status IN ('dispatching', 'publishing')`; publica en Meta y guarda atómicamente en `db.batch()` el `external_post_id`, `external_permalink`, `publish_jobs.status = 'published'`, `content_pieces.status = 'publicada'`, `published_date` y el evento `status` (`sistema:publicacion:<jobId>`). Si la red falla después de que Meta aceptó la publicación, el paso consulta el estado del contenedor (`published`) o el post reciente con referencia antes de reintentar, evitando duplicados.

### 4. Seguridad, permisos, medios y portabilidad

- **Cifrado en reposo de tokens OAuth:** secreto `META_OAUTH_ENCRYPTION_KEY` (mín. 32 bytes vía `wrangler secret put`) con clave secundaria opcional `META_OAUTH_ENCRYPTION_KEY_PREVIOUS` para rotación sin corte. Se deriva una clave AES-256-GCM por `workspaceId` vía HKDF (`info = "hubly-oauth-token-v1"`) con IV aleatorio de 96 bits y AAD ligado a `(workspaceId, accountId, provider)`.
- **Flujo OAuth Meta:** `state` CSPRNG de 32 bytes guardado solo como SHA-256 en cookie `HttpOnly; Secure; SameSite=Lax` (TTL 10 min) ligado al `(userId, workspaceId, brandId)` autenticado. Solo `owner`/`admin` pueden conectar o desconectar cuentas. Intercambio a token de larga duración (`~60 días` / token de página permanente) exclusivamente en servidor.
- **Ingesta segura de medios privados R2:** Meta requiere una URL HTTPS descargable por sus servidores al ingerir imágenes/videos. `MEDIA_BUCKET` sigue siendo 100 % privado: `GET /api/publicacion/media/{jobId}/{assetId}?exp=…&sig=…` valida firma HMAC-SHA256 derivada por HKDF (`info = "hubly-meta-media-ingest-v1"`), TTL `10 min`, verifica en `PublishingWorkerDb` que el `jobId` esté en `dispatching`/`publishing` y que el `assetId` pertenezca a la pieza de ese trabajo, y transmite vía `StoragePort.getStream` con `Cache-Control: private, no-store`, `X-Robots-Tag: noindex, nofollow` y `X-Content-Type-Options: nosniff`.
- **Webhooks Meta:** `GET /api/webhooks/meta` valida `hub.verify_token` en tiempo constante. `POST /api/webhooks/meta` verifica `X-Hub-Signature-256` sobre el cuerpo binario crudo con `META_APP_SECRET` antes de parsear JSON, inserta `delivery_hash` para deduplicar y encola en `META_WEBHOOKS_QUEUE` respondiendo `200` en `< 5 s`.
- **Cero fugas estáticas:** ampliar `SERVER_ACTION_TOKEN_LEAK_RE` en `packages/config/boundaries-report.mjs:197` con `encrypted_token` y `encryptedToken`. Todos los logs usan `logSafeError` (`{ name, code }`), jamás tokens, cabeceras `Authorization` ni payloads OAuth.
- **Matriz de permisos:**

| Acción | `owner` / `admin` | `editor` | `viewer` |
|---|---|---|---|
| Conectar / desconectar cuenta Meta a una marca | Sí | No | No |
| Programar, reprogramar, cancelar y reintentar pieza `aprobada` | Sí | Sí | No |
| Ver estado programado/publicado y enlace externo | Sí | Sí | Sí |
| Editar copy/medios de pieza `programada` | No (cancelar primero) | No | No |

- **Portabilidad:** `/api/contenido` (JSON/MD) añade `published_at`, red destino (`meta_instagram`/`meta_facebook`), `external_post_id` y `external_permalink`. Jamás exporta `encrypted_token`, secretos ni payloads crudos de webhook.
- **Prerrequisitos operativos y puertas:**
  - **Workers Paid (`$5/mes`)** activo (habilita Cloudflare Workflows y Cloudflare Queues).
  - **Migración `0010_meta_publishing.sql`** con aprobación humana en el entorno `production` (`d1-produccion.yml`, [ADR 0013](0013-rama-produccion.md)).
  - **Meta App Review** aprobada para `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`, `instagram_basic` e `instagram_content_publish`, y secretos provisionados con `wrangler secret put` (`META_APP_ID`, `META_APP_SECRET`, `META_WEBHOOK_VERIFY_TOKEN`, `META_OAUTH_ENCRYPTION_KEY`).

## Verificación («Corrections as Code»)

- **Pruebas reales en D1 local (`@cloudflare/vitest-plugin`):**
  - Aislamiento multi-tenant y de marca: una cuenta Meta de marca A o workspace A jamás puede programar una pieza de marca B o workspace B.
  - Idempotencia ante ejecución duplicada: dos ejecuciones simultáneas de `claim` / `publish` sobre el mismo `jobId` o `idempotency_key` producen exactamente 1 llamada al adaptador, 1 registro `published` y 1 evento `sistema:publicacion:<jobId>`.
  - Congelación en `programada` y ruptura de aprobación intacta al cancelar y editar (`0009`).
  - Inmutabilidad de `publish_attempts` y rechazo de reabrir trabajos `published`/`canceled`.
  - RBAC: `editor` puede programar/cancelar pero recibe `FORBIDDEN` al conectar/desconectar cuentas; `viewer` solo lee.
- **Seguridad y criptografía:**
  - `OAuthTokenCipher`: ronda cifrar/descifrar, fallo al alterar IV/tag/ciphertext, fallo al intentar descifrar con otro `workspaceId`/`accountId` (AAD) y soporte de rotación de clave.
  - `verifyMetaWebhookSignature`: positivo con firma válida y negativo con firma alterada, prefijo inválido o cuerpo modificado.
  - Regla estática en `boundaries-report.mjs` bloqueando `encrypted_token`/`encryptedToken` en Server Actions y rutas públicas.
  - URL efímera `/api/publicacion/media/...`: rechaza firma inválida, caducada o trabajo que ya salió de `dispatching`/`publishing`.
- **Cierre real de Fase 3 ([docs/PLAN.md](../PLAN.md)):** publicar un post real en una cuenta de prueba de Meta (Instagram profesional + Página de Facebook) y forzar un reintento del paso de publicación confirmando que no se duplica en Meta.
- **Presupuesto y UI:** `pnpm --filter @hubly/web build:vinext` bajo `< 3 MiB` gzip y capturas claro/oscuro en `1440 px` y `390 px` (WCAG 2.2 AA).

## Plan de entregas

División en PRs coherentes contra `main` (guía ≤ ~600–800 líneas de código de producción por PR sin contar tests ni SQL):

1. **PR 1 (este PR, `riesgo:alto` solo docs):** Issue #415 + ADR 0019 en `Estado: Aceptado (por el dueño, 2026-12-08)` + actualización de índice y PRD. *Puerta: aprobación explícita del dueño antes de empezar PR 2.*
2. **PR 2 (`riesgo:alto`):** dominio (`@hubly/domain`), contratos Zod (`@hubly/contracts`), `OAuthTokenCipher` (Web Crypto) y pruebas puras/criptográficas.
3. **PR 3 (`riesgo:alto`):** migración `0010_meta_publishing.sql`, esquema Drizzle, frontera cerrada `PublishingWorkerDb`, repositorios D1 y pruebas reales en D1 local (aislamiento, idempotencia, congelación, RBAC).
4. **PR 4 (`riesgo:alto`):** `MetaPublishingAdapter` + verificador HMAC de webhooks en `@hubly/integrations`, rutas OAuth/webhook/media-ingest en `apps/web` y Worker durable `apps/publisher` (Workflows + Queues + DLQ) con pruebas end-to-end de reintento sin duplicación.
5. **PR 5 (`riesgo:normal` / UI + `riesgo:alto` composición):** UI en `/clientes` (conectar/reconectar cuentas Meta), `/contenido` y `/calendario` (programar, reprogramar, cancelar, ver enlace publicado), salud de conexión en `/hub` y prueba real en cuenta de prueba Meta.

## Consecuencias y trade-offs

- **Qué mejora:** cierra el ciclo completo de Fase 3 (`idea → borrador → revisión → aprobación del cliente → programada → publicada`) con trazabilidad auditable e idempotencia durable sin duplicaciones, sobre un puerto extensible (`PublishingPort`) listo para futuros conectores.
- **Costos y límites aceptados:**
  - Exige **Workers Paid (`$5/mes`)** y un segundo Worker en la cuenta (`apps/publisher`), lo que añade un paso de despliegue en CI para Workflows/Queues.
  - Exige aprobar **Meta App Review** antes de habilitar conexiones a usuarios externos (en desarrollo funciona con cuentas de prueba del equipo de la app Meta).
  - La ingesta de medios en Instagram depende de que Meta descargue el archivo dentro de la ventana firmada de `10 min`; si un video grande supera reintentos de procesamiento, el trabajo pasa a `failed` con mensaje accionable para reintentar.
- **Fuera de alcance explícito en v1:** publicación en TikTok, LinkedIn, X o YouTube (llegarán como adaptadores nuevos sobre `PublishingPort`), respuestas a comentarios/DMs (bandeja social), pauta pagada (`/anuncios`) e ingesta periódica de métricas (`/reportes`, Fase 4).
