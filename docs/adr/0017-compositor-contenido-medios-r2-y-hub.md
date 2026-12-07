# 0017. Compositor `/contenido`, biblioteca de medios privada en R2 por marca e integración con `/hub`

Estado: Aceptado
Fecha: 2026-12-07
Issue: #379
PRD: [docs/producto/PRD.md](../producto/PRD.md) (Módulos 2.1, 2.2 y 2.3)
Riesgo: `riesgo:alto`
Enmienda: [0011](0011-marcas-piezas-y-calendario-editorial.md)

## Contexto

Estado real verificado en código (`origin/main` `8df8669`, producción `19cbb4d` en `hubly.mx`):

1. **Persistencia D1 y `TenantDb` ([ADR 0015](0015-arquitectura-cloudflare.md)):** `packages/db/src/schema-d1.ts` define `23` tablas gobernadas por las migraciones `0001`–`0006`. El cliente D1 crudo vive confinado dentro de `packages/db` (`d1-client-cerrado`) y todas las operaciones multi-tenant pasan por `TenantDb` + `binding.batch()`.
2. **Piezas editoriales actuales ([ADR 0011](0011-marcas-piezas-y-calendario-editorial.md), `0004_content_d1.sql`, `0005_content_coherence.sql`):** `content_pieces` almacena `title` (`1..280`), `brief` (`<= 10 000`), `campaign`, `channel`, `planned_date`, `planned_time`, `assignee_id`, `status` (v1: `idea ↔ borrador → revision → aprobada → publicada`), `published_date`, `visibility` y `archived_at`, junto a `content_piece_events` inmutable. Sin embargo:
   - No existe columna dedicada para el **copy principal (`body`)** ni control de **concurrencia optimista (`version`)** que impida sobreescrituras silenciosas cuando dos miembros editan la misma pieza.
   - No existen **comentarios internos** por pieza ni **biblioteca de medios reutilizable por marca** vinculable a múltiples piezas sin duplicar bytes en R2.
   - La ruta [`apps/web/src/app/(workspace)/contenido/page.tsx`](../../apps/web/src/app/(workspace)/contenido/page.tsx) sigue mostrando `Proximamente` incluso en espacios con `HUBLY_CONTENT_PILOT_WORKSPACE_IDS` activo.
3. **Integración con `/hub`:** `todos` soporta `note_id`, pero aún no puede vincularse opcionalmente a una marca (`brand_id`) ni a una pieza (`piece_id`), y `/hub` solo muestra el chip semanal de conteo en `HoyPanel` sin responder «qué piezas vencen hoy o están esperando revisión» ([Constitución #1](../CONSTITUCION.md)).
4. **Almacenamiento R2 y saneado binario existente:** `StoragePort` (`packages/application/src/storage.ts`) ya opera sobre `env.MEDIA_BUCKET` con prefijo único `quarantine/` bajo una sola *Object Lifecycle Rule* de 24 h ([ADR 0015](0015-arquitectura-cloudflare.md)). `apps/web/src/server/composition/wallpaper-image.ts` y `chat-attachments.ts` implementan validación por firma binaria y limpieza de metadatos EXIF/XMP/IPTC/comentarios (JPEG, PNG, WebP y GIF) **sin dependencias externas**, manteniendo el Worker `vinext` en `~968 KiB` gzip (`< 3 MiB`).

## Alternativas evaluadas

- **Opción elegida — Extensión aditiva en D1 (`0007`), tabla reutilizable de medios en R2 por marca + saneado binario puro y triggers SQLite en `todos`:**
  - Añade `body` y `version` a `content_pieces`, crea 4 tablas nuevas (`content_piece_comments`, `brand_media_assets`, `brand_media_reservations`, `content_piece_media`), agrega `brand_id`/`piece_id` opcionales a `todos` con triggers de coherencia y reutiliza `StoragePort` + `quarantine/{workspaceId}/media/{assetId}` → `media/{workspaceId}/{assetId}` con saneado binario sin dependencias (`0 KiB` de paquetes nuevos en el Worker).
  - Cumple aislamiento multi-tenant por `workspace_id`, atomicidad en `binding.batch()`, cero duplicación de bytes al reutilizar medios entre piezas y presupuesto `< 3 MiB` gzip.
- **Alternativa A (descartada) — Adjuntos 1:1 por pieza o reutilización de `chat_attachments`:**
  - Duplicaría los mismos bytes en R2 cuando una foto o video de marca se usa en varias piezas, mezclaría el piloto de `/chat` (exclusivo de `agency`) con `/contenido` (`personal` + `agency`) e impediría ofrecer una biblioteca filtrable por marca y estado de uso (`PRD.md` §2.2).
- **Alternativa B (descartada) — Bucket R2 público / CDN sin auth o transcodificación con `sharp`/FFmpeg en Workers:**
  - Un bucket público contradice la Constitución («Archivos privados en R2 servidos tras verificación de sesión y membresía»). `sharp`/FFmpeg nativo o WASM no es viable en el presupuesto `< 3 MiB` gzip ni en el tiempo de CPU de Cloudflare Workers.
- **Alternativa C (descartada) — Recrear la tabla `todos` en SQLite para añadir `FOREIGN KEY` compuestas vía `ALTER TABLE`:**
  - SQLite/D1 no admite añadir claves foráneas compuestas con `ALTER TABLE ADD COLUMN`. Recrear `todos` en producción exigiría copiar todos los datos y recrear triggers/índices con riesgo operativo innecesario frente a columnas `TEXT NULL` + índices compuestos + triggers `BEFORE INSERT/UPDATE` y `AFTER UPDATE/DELETE` (mismo patrón ya probado en `0005_content_coherence.sql` y `0006_invitation_integrity.sql`).

## Decisión

### 1. Fronteras y responsabilidades por paquete (`apps → application → domain`)

- **`packages/domain` (puro):**
  - Límites de copy por canal (`CONTENT_CHANNEL_COPY_LIMITS`: `x: 280`, `instagram: 2200`, `tiktok: 2200`, `linkedin: 3000`, `youtube: 5000`, `otro: 10000`, `blog: 50000`, `email: 50000`, `facebook: 63206`; máximo absoluto `CONTENT_BODY_MAX = 65000`).
  - Regla de preparación (*readiness*): `canTransitionPieceWithContent(from, to, { body, mediaCount })` exige `body.trim().length > 0 || mediaCount > 0` para pasar a `aprobada` o `publicada` (rechazando piezas vacías con error explícito).
  - Constantes y reglas de dominio para comentarios (`CONTENT_COMMENT_MAX = 4000`, `canDeleteContentComment`), biblioteca de medios (`BRAND_MEDIA_MIME_TYPES`, `BRAND_MEDIA_IMAGE_MAX_BYTES = 10 MiB`, `BRAND_MEDIA_VIDEO_MAX_BYTES = 25 MiB`, `BRAND_MEDIA_WORKSPACE_MAX_BYTES = 250 MiB`, `BRAND_MEDIA_WORKSPACE_MAX_COUNT = 500`, `MAX_MEDIA_PER_PIECE = 10`, `PROTECTED_MEDIA_PIECE_STATUSES = ['aprobacion_cliente', 'programada']`, `canDeleteBrandMediaAsset`, `canLinkMediaToPiece`) y vínculos `todos` ↔ marca/pieza (`canLinkTodoToBrand`, `canLinkTodoToPiece`).
  - Entidades extendidas: `ContentPiece` añade `body: string` y `version: number`; nuevas interfaces `ContentPieceComment`, `BrandMediaAsset`, `ContentPieceMediaLink`, `HubContentSummary`; `Todo` añade `brandId: string | null` y `pieceId: string | null`.
- **`packages/contracts` (Zod):**
  - Amplía `createContentPieceSchema` (`body` opcional default `""`), `updateContentPieceSchema` (`body` opcional + `expectedVersion` entero positivo opcional para concurrencia optimista) y esquemas de `todos` (`brandId`, `pieceId`).
  - Añade esquemas para comentarios (`createContentCommentSchema`, `deleteContentCommentSchema`), biblioteca de medios (`reserveBrandMediaSchema`, `commitBrandMediaSchema`, `updateBrandMediaSchema`, `attachPieceMediaSchema`, `detachPieceMediaSchema`, `brandMediaFilterSchema`) y validación de etiquetas (`<= 8` etiquetas, `1..32` caracteres c/u).
- **`packages/application` (puertos y casos de uso):**
  - Claves canónicas R2 en `storage.ts`: `brandMediaQuarantineKey(workspaceId, assetId)` → `quarantine/{workspaceId}/media/{assetId}` y `brandMediaFinalKey(workspaceId, assetId)` → `media/{workspaceId}/{assetId}`.
  - Extiende `ContentRepository` (soporte `body`/`expectedVersion`, comentarios, vínculos `content_piece_media`, consulta acotada `listHubPieces(workspaceId, todayDate, includeReview)`).
  - Define puerto `BrandMediaRepository` y servicio `createBrandMediaService` (reserva con cuota, confirmación, listado filtrable por marca/uso/archivo, actualización de etiquetas/marca/visibilidad, enlace/desenlace a piezas y borrado/archivado seguro).
  - Amplía `TodoService`/`TodoRepository` para aceptar y validar `brandId` y `pieceId` respetando visibilidad y pertenencia al espacio.
  - Amplía `formatContentMarkdown` y la exportación JSON/MD de `/api/contenido` y `/hub` con `body`, metadatos de medios vinculados, comentarios visibles y referencias `brandId`/`pieceId` de pendientes.
- **`packages/db` (`TenantDb`, Drizzle y migración `0007_content_composer_media.sql`):**
  - Todo acceso SQL permanece confinado a `TenantDb` (`d1-client-cerrado`) con guardas SQL vivas (sin TOCTOU) y operaciones compuestas atómicas en `binding.batch()`.
- **`packages/ui` y `apps/web`:**
  - Endpoints privados `/api/media/brands` (`GET` lista/metadatos, `POST` `reserve`/`commit`, `PUT` subida same-origin a cuarentena en modo binding puro) y `/api/media/brands/[assetId]` (`GET` binario autenticado con cabeceras estrictas, `DELETE` purga segura en R2 + D1).
  - Saneador binario reutilizable (`apps/web/src/server/composition/brand-media-sanitizer.ts`): reutiliza `sanitizeWallpaperImage` (JPEG/PNG/WebP) y `stripGif`, y añade verificación binaria estricta de cabecera ISO BMFF `ftyp` + marcas permitidas (`isom`, `iso2`, `mp41`, `mp42`, `avc1`, `M4V `) para `video/mp4` rechazando archivos corruptos o MIME falsificados.
  - Pantalla `/contenido` real bajo `HUBLY_CONTENT_PILOT_WORKSPACE_IDS` (con `Proximamente` fuera del piloto) y bloque compacto «Piezas para hoy y en revisión» + vínculos opcionales en `/hub` (`0` consultas D1 cuando el piloto está desactivado).

### 2. Modelo de datos D1 (`0007_content_composer_media.sql`)

1. **`content_pieces` (aditivo, compatible hacia atrás):**
   - `body TEXT NOT NULL DEFAULT '' CHECK (length(body) <= 65000)`
   - `version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)`
   - Cada edición de campos mutables incrementa `version = version + 1` atómicamente. Cuando `expectedVersion` llega en `updatePiece`, el `UPDATE ... WHERE version = ?` garantiza `409 Conflict` ante edición concurrente.
   - Al intentar privatizar una pieza (`workspace → private`) que tiene comentarios activos (`deleted_at IS NULL`) de otros autores, un trigger `BEFORE UPDATE` aborta con `piece_has_shared_comments`.
2. **`content_piece_comments`:**
   - Columnas: `id TEXT PRIMARY KEY`, `workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE`, `piece_id TEXT NOT NULL`, `author_id TEXT NOT NULL`, `body TEXT NOT NULL CHECK (length(trim(body, ...)) BETWEEN 1 AND 4000)`, `created_at TEXT NOT NULL`, `deleted_at TEXT`.
   - Clave foránea compuesta `FOREIGN KEY (workspace_id, piece_id) REFERENCES content_pieces(workspace_id, id) ON UPDATE CASCADE ON DELETE CASCADE`.
   - Índice: `(workspace_id, piece_id, created_at)`.
   - Trigger `BEFORE INSERT`: en piezas `private`, solo `piece.created_by` puede comentar; impide mutar `author_id` o `workspace_id`.
3. **`brand_media_assets`:**
   - Columnas: `id TEXT PRIMARY KEY`, `workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE`, `brand_id TEXT`, `created_by TEXT NOT NULL`, `visibility TEXT NOT NULL DEFAULT 'workspace' CHECK (visibility IN ('private', 'workspace'))`, `object_path TEXT NOT NULL UNIQUE CHECK (object_path = 'media/' || workspace_id || '/' || id)`, `file_name TEXT NOT NULL CHECK (length(trim(file_name, ...)) BETWEEN 1 AND 120)`, `mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'image/gif', 'video/mp4'))`, `byte_size INTEGER NOT NULL CHECK (byte_size >= 1 AND byte_size <= 26214400)`, `width INTEGER CHECK (width IS NULL OR width > 0)`, `height INTEGER CHECK (height IS NULL OR height > 0)`, `tags_json TEXT NOT NULL DEFAULT '[]'`, `archived_at TEXT`, `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL`, `UNIQUE (workspace_id, id)`.
   - Clave foránea compuesta opcional: `FOREIGN KEY (workspace_id, brand_id) REFERENCES brands(workspace_id, id) ON UPDATE CASCADE`.
   - Índices: `(workspace_id, brand_id, archived_at)`, `(workspace_id, visibility, archived_at)`, `(workspace_id, created_by)`.
   - Triggers:
     - Coherencia marca–activo: activo `workspace` solo acepta marca `workspace` o `NULL`; al borrar o privatizar una marca (`workspace → private`), los activos incompatibles quedan con `brand_id = NULL` sin perder el archivo.
     - Inmutabilidad de `created_by`.
     - Protección de borrado: bloquea `DELETE` si el activo está vinculado a una pieza en `aprobacion_cliente` o `programada` (`brand_media_asset_protected`).
4. **`brand_media_reservations` (subida en 2 fases + cuota):**
   - Columnas: `id TEXT PRIMARY KEY`, `workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE`, `brand_id TEXT`, `author_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE`, `visibility TEXT NOT NULL DEFAULT 'workspace' CHECK (visibility IN ('private', 'workspace'))`, `file_name TEXT NOT NULL`, `mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'image/gif', 'video/mp4'))`, `byte_size INTEGER NOT NULL CHECK (byte_size >= 1 AND byte_size <= 26214400)`, `quarantine_path TEXT NOT NULL UNIQUE CHECK (quarantine_path = 'quarantine/' || workspace_id || '/media/' || id)`, `final_path TEXT NOT NULL UNIQUE CHECK (final_path = 'media/' || workspace_id || '/' || id)`, `expires_at TEXT NOT NULL`, `created_at TEXT NOT NULL`.
   - Índice: `(workspace_id, expires_at)` y `(workspace_id, author_id, expires_at)`.
   - Al reservar en `binding.batch()`: purga reservas vencidas del espacio e inserta condicionalmente solo si `sum(byte_size activos + reservas vivas) + byte_size <= 262144000` (`250 MiB`) y `count(activos + reservas vivas) < 500`.
5. **`content_piece_media` (vínculo N:M sin duplicar bytes):**
   - Columnas: `workspace_id TEXT NOT NULL`, `piece_id TEXT NOT NULL`, `asset_id TEXT NOT NULL`, `position INTEGER NOT NULL DEFAULT 0 CHECK (position >= 0)`, `created_at TEXT NOT NULL`, `PRIMARY KEY (workspace_id, piece_id, asset_id)`.
   - Claves foráneas compuestas: `(workspace_id, piece_id) → content_pieces(workspace_id, id) ON DELETE CASCADE` y `(workspace_id, asset_id) → brand_media_assets(workspace_id, id) ON DELETE CASCADE`.
   - Índice: `(workspace_id, asset_id)` (para saber en `O(log n)` si un activo está en uso y en qué piezas).
   - Triggers:
     - `BEFORE INSERT`: una pieza `workspace` solo puede vincular activos `workspace`; una pieza `private` acepta activos `workspace` o `private` del mismo autor; rechaza si la pieza ya tiene `10` medios vinculados.
     - `AFTER UPDATE OF visibility ON brand_media_assets`: si un activo pasa a `private`, se eliminan sus filas en `content_piece_media` ligadas a piezas `workspace` o privadas de otros autores.
     - `AFTER UPDATE OF visibility ON content_pieces`: si una pieza pasa a `workspace`, se desvinculan los activos `private` que tuviera adjuntos.
6. **`todos` (vínculo opcional con marca o pieza):**
   - `ALTER TABLE todos ADD COLUMN brand_id TEXT;`
   - `ALTER TABLE todos ADD COLUMN piece_id TEXT;`
   - Índices: `todos_workspace_brand_idx (workspace_id, brand_id)` y `todos_workspace_piece_idx (workspace_id, piece_id)`.
   - Triggers:
     - `BEFORE INSERT` y `BEFORE UPDATE OF workspace_id, brand_id, piece_id, visibility, created_by`: validan existencia dentro del mismo `workspace_id`, coherencia `workspace` vs. `private` (misma regla que `note_id` y `#228`) y rechazo de marca archivada en nuevos vínculos.
     - `BEFORE DELETE` / `AFTER UPDATE OF visibility` en `brands` y `content_pieces`: preservan el historial de `todos` poniendo `brand_id = NULL` o `piece_id = NULL` al borrar o privatizar el destino.

### 3. Seguridad, roles y portabilidad

| Acción | `owner` / `admin` | `editor` | `viewer` |
|---|---|---|---|
| Leer piezas/medios/comentarios `workspace` (+ propios `private`) | Sí | Sí | Sí (`workspace`) |
| Editar copy (`body`), estado y adjuntar/desvincular medios | Sí | Sí | No (`403`) |
| Comentar en piezas visibles | Sí | Sí | No (`403`) |
| Eliminar comentario ajeno (`workspace`) | Sí | Solo propios | No |
| Subir medios a marca/espacio | Sí | Sí | No (`403`) |
| Eliminar medio no protegido (`brand_media_assets` + R2) | Sí (cualquier `workspace` / propios `private`) | Solo propios no usados en `publicada`/`aprobacion_cliente`/`programada` | No |
| Exportar `/api/contenido` (JSON/MD/ICS) y `/hub` (JSON/MD) | Sí (solo elementos visibles para el actor) | Sí | Sí (`workspace`) |

- **Cabeceras de seguridad:** todos los endpoints `/api/media/brands*` devuelven `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`; la descarga binaria añade `Content-Disposition` seguro (`buildSafeContentDisposition`) y `Content-Security-Policy: sandbox`.
- **Anti-oráculo:** cualquier acceso fuera del piloto, sin membresía o a recursos `private` ajenos devuelve `404` uniforme.
- **Portabilidad:** `/api/contenido` exporta `body`, metadatos de medios vinculados (sin rutas internas R2 ni tokens) y comentarios visibles; la exportación de `/hub` incluye `brandId`/`pieceId` sin exponer nombres de recursos inaccesibles.
- **Puerta de producción:** la migración `0007_content_composer_media.sql` requiere aprobación humana en el entorno `production` de GitHub Actions (`d1-produccion.yml`, [ADR 0013](0013-rama-produccion.md)).

## Verificación («Corrections as Code»)

- **Pruebas reales en D1 local (`@cloudflare/vitest-plugin`):**
  - Aislamiento cross-tenant en `content_piece_comments`, `brand_media_assets`, `brand_media_reservations`, `content_piece_media` y `todos(brand_id, piece_id)`.
  - Matriz completa de 4 roles (`owner`, `admin`, `editor`, `viewer`) en edición de copy, comentarios, subida/borrado de medios y vínculos.
  - Concurrencia optimista: dos lecturas con `version = 1` → la primera actualiza a `version = 2` y la segunda falla con conflicto (`409`).
  - Bloqueo de `aprobada`/`publicada` sin copy ni medios; éxito en cuanto se añade copy o un medio.
  - Triggers de visibilidad y privatización: `workspace` piece/todo/media jamás apunta a recurso `private`; privatizar marca/pieza/activo desvincula incompatibles atómicamente; privatizar pieza con comentarios ajenos se rechaza.
  - Cuotas en `db.batch()`: reserva y confirmación contabilizan exactamente bytes y cantidad; rechazan al superar `250 MiB` o `500` activos; borrado bloqueado si el activo está en una pieza `aprobacion_cliente` o `programada`.
- **Pruebas de saneado y API HTTP:**
  - Limpieza binaria EXIF real en JPEG/PNG/WebP/GIF, aceptación de MP4 válido y rechazo de MIME falsificado o truncado.
  - Respuestas `401`/`403`/`404` ante sesión caducada, usuario ajeno o piloto desactivado; verificación de `Cache-Control`, `X-Content-Type-Options`, `Content-Disposition` y `Content-Security-Policy: sandbox`.
- **Calidad estática y bundle:** `pnpm lint` (`eslint . --max-warnings 0 && pnpm boundaries`), `pnpm typecheck`, `pnpm test`, `pnpm build` y `pnpm --filter @hubly/web build:vinext < 3 MiB` gzip.
- **Evidencia visual real:** recorrido en navegador (`1440 px` y `390 px`, temas claro y oscuro) creando pieza en `/contenido`, subiendo medio, escribiendo copy, comentando, pasando `idea → borrador → revision → aprobada`, verificándola en `/calendario` y `/hub`, vinculando un pendiente y exportando.

## Plan de entregas

División en 5 PRs coherentes contra `main` (`<= ~600–800` líneas de código de producción por PR sin contar tests ni SQL):

1. **PR 1 (`riesgo:alto` · docs, este PR):** Issue `#379` + ADR 0017 + actualización de índice ADR y `PRD.md`.
2. **PR 2 (`riesgo:normal`):** Dominio puro (`@hubly/domain`), contratos Zod (`@hubly/contracts`) y puertos/casos de uso/exportadores (`@hubly/application`) con pruebas unitarias.
3. **PR 3 (`riesgo:alto`):** Migración SQL `0007_content_composer_media.sql`, esquema Drizzle, repositorios D1 en `TenantDb` y pruebas reales en D1 local.
4. **PR 4 (`riesgo:alto`):** Saneador binario + endpoints privados R2 (`/api/media/brands*`), Server Actions de `/contenido` y `/hub`, y actualización de exportación `/api/contenido` y `/hub`.
5. **PR 5 (`riesgo:normal`):** UI completa de `/contenido`, biblioteca de medios y bloque/vínculos en `/hub` (`@hubly/ui` + `apps/web`), verificación en navegador y bundle `vinext`.

## Consecuencias y trade-offs

- **Beneficios permanentes:** `/contenido` deja de ser placeholder y cierra el ciclo editorial completo de Fase 2 (`idea → borrador → revisión → aprobada → publicada`) con activos reutilizables privados en R2 y visibilidad directa en `/hub`, sin añadir dependencias de producción ni romper el presupuesto de Workers.
- **Costos y límites aceptados:**
  - En modo binding puro de R2 (`env.MEDIA_BUCKET`, sin credenciales S3 prefirmadas), la subida same-origin atraviesa el Worker con tope `<= 25 MiB` por video MP4 (`<= 10 MiB` imágenes); al activar credenciales S3 de R2 en producción, `StoragePort.createPresignedUploadUrl` sube directo a R2 sin pasar bytes por el Worker.
  - Los videos MP4 se validan por firma de contenedor (`ftyp`) y tamaño sin recodificación ni generación de miniaturas en servidor (el navegador renderiza vista previa con `<video preload="metadata">`). Si en Fase 4/5 hiciera falta transcodificación o streaming adaptativo, se evaluará Cloudflare Stream en un ADR independiente.
  - Las menciones en comentarios de pieza se almacenan y muestran dentro del hilo de la pieza sin motor de notificaciones push externas todavía (notificaciones por correo/recetas quedan para Fase 5).
- **Fuera de alcance explícito:** edición colaborativa CRDT en tiempo real, editor visual de imágenes/video en navegador, generación con IA (Fase 4), portal público de aprobación del cliente ([ADR 0018](../producto/PRD.md)) y publicación automática en Meta ([ADR 0019](../producto/PRD.md)).
