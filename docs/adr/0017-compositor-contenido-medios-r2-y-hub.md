# 0017. Compositor `/contenido`, biblioteca de medios privada en R2 por marca e integración con `/hub`

Estado: Aceptado
Fecha: 2026-12-07
Issue: #379
PRD: [docs/producto/PRD.md](../producto/PRD.md) (Módulos 2.1, 2.2 y 2.3)
Riesgo: `riesgo:alto`
Enmienda: [0011](0011-marcas-piezas-y-calendario-editorial.md)

## Contexto

Estado real verificado en código (`origin/main` `8df8669`, producción `19cbb4d` en `hubly.mx`):

1. **Persistencia D1 y `TenantDb` ([ADR 0015](0015-arquitectura-cloudflare.md)):** `packages/db/src/schema-d1.ts` define `23` tablas gobernadas por las migraciones `0001`–`0006`. El cliente D1 crudo vive confinado dentro de `packages/db` (`d1-client-cerrado`) y las operaciones multi-tenant pasan por `TenantDb` + `binding.batch()`. Además, `D1WorkspaceRepository.removeMember` (`packages/db/src/repositories/d1-core.ts:572-668`) ejecuta en un único `binding.batch()` la reubicación NV-1 de elementos `private` del miembro saliente hacia su espacio personal sin destruir borradores privados ni violar claves foráneas.
2. **Piezas editoriales actuales ([ADR 0011](0011-marcas-piezas-y-calendario-editorial.md), `0004_content_d1.sql`, `0005_content_coherence.sql`):** `content_pieces` almacena `title` (`1..280`), `brief` (`<= 10 000`), `campaign`, `channel`, `planned_date`, `planned_time`, `assignee_id`, `status` (v1: `idea ↔ borrador → revision → aprobada → publicada`), `published_date`, `visibility` y `archived_at`, junto a `content_piece_events` inmutable. Sin embargo:
   - No existe columna dedicada para el **copy principal (`body`)** ni control de **concurrencia optimista (`version`)** que impida sobreescrituras silenciosas cuando dos miembros editan la misma pieza.
   - No existen **comentarios internos** por pieza ni **biblioteca de medios reutilizable por marca** vinculable a múltiples piezas sin duplicar bytes en R2.
   - La ruta [`apps/web/src/app/(workspace)/contenido/page.tsx`](../../apps/web/src/app/(workspace)/contenido/page.tsx) muestra `Proximamente` incluso en espacios con `HUBLY_CONTENT_PILOT_WORKSPACE_IDS` activo.
3. **Integración con `/hub`:** `todos` soporta `note_id` (`FOREIGN KEY (workspace_id, note_id) REFERENCES notes(workspace_id, id) ON UPDATE CASCADE` en `0001_initial_d1.sql:126`), pero aún no puede vincularse opcionalmente a una marca (`brand_id`) ni a una pieza (`piece_id`), y `/hub` solo muestra el chip semanal de conteo en `HoyPanel` sin responder «qué piezas vencen hoy o están esperando revisión» ([Constitución #1](../CONSTITUCION.md)).
4. **Almacenamiento R2, memoria Workers y saneado binario existente:** `StoragePort` (`packages/application/src/storage.ts`) y `R2StorageAdapter` (`packages/integrations/src/storage/r2-adapter.ts`) operan hoy únicamente con `Uint8Array` completos en memoria sobre `env.MEDIA_BUCKET` con prefijo único `quarantine/` bajo una sola *Object Lifecycle Rule* de 24 h ([ADR 0015](0015-arquitectura-cloudflare.md)). `apps/web/src/server/composition/wallpaper-image.ts` y `chat-attachments.ts` validan firmas binarias y limpian EXIF/XMP/IPTC/comentarios en JPEG, PNG, WebP y GIF (donde `stripGif` aún es privada y debe extraerse/exportarse) **sin dependencias externas**, manteniendo el Worker `vinext` en `~968 KiB` gzip (`< 3 MiB`). Para servir video MP4 sin rebasar los `128 MiB` de RAM de Workers ni romper `<video>` en Safari/iOS (`390 px`), `StoragePort` necesita lectura en flujo (*streaming*) con soporte HTTP `Range` (`206 Partial Content`).

## Alternativas evaluadas

- **Opción elegida — Extensión aditiva en D1 (`0007`), biblioteca reutilizable en R2 con streaming/`Range`, saneado binario puro y reubicación NV-1 coherente:**
  - Añade `body` y `version` a `content_pieces`, crea 4 tablas nuevas (`content_piece_comments`, `brand_media_assets`, `brand_media_reservations`, `content_piece_media`), agrega `brand_id`/`piece_id` opcionales a `todos` con triggers SQLite independientes por columna, amplía `StoragePort` con `getStream(key, range?)` (`R2Bucket.get(key, { range })`) para servir medios en flujo con `206 Partial Content`, y reutiliza `quarantine/{workspaceId}/media/{assetId}` → `media/{originWorkspaceId}/{assetId}` sin dependencias nuevas (`0 KiB` de paquetes nuevos en el Worker).
  - Mantiene intacta la reubicación NV-1 de `removeMember` (sin interbloqueos FK, sin miembros inexpulsables ni cuota secuestrada en la agencia), evita OOM en Workers (`128 MiB`) y elimina duplicación de bytes al reutilizar medios entre piezas.
- **Alternativa A (descartada) — Adjuntos 1:1 por pieza o reutilización de `chat_attachments`:**
  - Duplicaría bytes en R2 al reutilizar un activo en varias piezas, mezclaría el piloto de `/chat` (solo `agency`) con `/contenido` (`personal` + `agency`) e impediría filtrar la biblioteca por marca y estado de uso (`PRD.md` §2.2).
- **Alternativa B (descartada) — Bucket R2 público / CDN sin auth o transcodificación con `sharp`/FFmpeg en Workers:**
  - Un bucket público viola la Constitución («Archivos privados en R2 servidos tras verificación de sesión y membresía»). `sharp`/FFmpeg nativo o WASM rompe el presupuesto `< 3 MiB` gzip y el tiempo de CPU de Workers.
- **Alternativa C (descartada) — Cargar videos MP4 completos en `Uint8Array` sin `Range` o recrear la tabla `todos` en SQLite:**
  - Cargar `Uint8Array` completos de `15–25 MiB` en `GET` duplica buffers (`30–50 MiB` por solicitud), provocando OOM en Workers (`128 MiB`) bajo cargas concurrentes de `<video preload="metadata">` y fallando en Safari/iOS al faltar `206 Partial Content`. Por otro lado, recrear `todos` en producción para añadir `FOREIGN KEY` compuestas vía `ALTER TABLE` introduce riesgo innecesario frente a columnas `TEXT NULL` + índices + triggers probados en `0005`/`0006`.

## Decisión

### 1. Fronteras y responsabilidades por paquete (`apps → application → domain`)

- **`packages/domain` (puro):**
  - Límites orientativos de copy por canal (`CONTENT_CHANNEL_COPY_LIMITS`: `x: 280`, `instagram: 2200`, `tiktok: 2200`, `linkedin: 3000`, `youtube: 5000`, `otro: 10000`, `blog: 50000`, `email: 50000`, `facebook: 63206`): funcionan como **contador y advertencia en vivo en el compositor** (nunca bloquean guardar al cambiar de canal, p. ej. Blog → X, para evitar pérdida de texto), mientras el tope duro absoluto en dominio, Zod y SQL es `CONTENT_BODY_MAX = 65000`.
  - Regla de preparación (*readiness*): `canTransitionPieceWithContent(from, to, { body, mediaCount })` exige `body.trim().length > 0 || mediaCount > 0` para pasar a `aprobada` o `publicada` (y prohíbe vaciar `body` o retirar el último medio en piezas `workspace` en `aprobada`/`publicada`, preservando compatibilidad con piezas heredadas pre-`0007` al editar otros metadatos).
  - Constantes y reglas de dominio para comentarios (`CONTENT_COMMENT_MAX = 4000`, `canDeleteContentComment`), medios (`BRAND_MEDIA_MIME_TYPES`, `BRAND_MEDIA_IMAGE_MAX_BYTES = 10 MiB`, `BRAND_MEDIA_VIDEO_MAX_BYTES = 15 MiB`, `BRAND_MEDIA_WORKSPACE_MAX_BYTES = 250 MiB`, `BRAND_MEDIA_WORKSPACE_MAX_COUNT = 500`, `BRAND_MEDIA_RESERVATION_TTL_MS = 15 min`, `MAX_MEDIA_PER_PIECE = 10`, `PROTECTED_MEDIA_PIECE_STATUSES = ['aprobacion_cliente', 'programada']`, `canDeleteBrandMediaAsset`, `canLinkMediaToPiece`) y vínculos `todos` ↔ marca/pieza (`canLinkTodoToBrand`, `canLinkTodoToPiece`).
  - Entidades extendidas: `ContentPiece` añade `body: string` y `version: number`; nuevas interfaces `ContentPieceComment`, `BrandMediaAsset`, `ContentPieceMediaLink`, `HubContentSummary`; `Todo` añade `brandId: string | null` y `pieceId: string | null`.
- **`packages/contracts` (Zod):**
  - Amplía `createContentPieceSchema` (`body` opcional default `""`), `updateContentPieceSchema` (`body` opcional + `expectedVersion` entero positivo opcional) y esquemas de `todos` (`brandId`, `pieceId` independientes y opcionales; pueden coexistir o usarse por separado).
  - Añade esquemas para comentarios (`createContentCommentSchema`, `deleteContentCommentSchema`), medios (`reserveBrandMediaSchema`, `commitBrandMediaSchema`, `updateBrandMediaSchema`, `attachPieceMediaSchema`, `detachPieceMediaSchema`, `brandMediaFilterSchema`) y etiquetas (`<= 8` etiquetas únicas, `1..32` caracteres c/u).
- **`packages/application` (puertos y casos de uso):**
  - Claves canónicas R2 en `storage.ts`: `brandMediaQuarantineKey(workspaceId, assetId)` → `quarantine/{workspaceId}/media/{assetId}` y `brandMediaFinalKey(workspaceId, assetId)` → `media/{workspaceId}/{assetId}`.
  - Amplía `StoragePort` con `getStream(key: string, range?: { offset: number; length?: number }): Promise<StorageObjectStream | null>` (implementado en `R2StorageAdapter` vía `bucket.get(key, { range })` y en `InMemoryStorageAdapter` vía `ReadableStream` con rebanado de rango), preservando compatibilidad total con `get`/`put` existentes.
  - Extiende `ContentRepository` (`body`/`expectedVersion`, comentarios, vínculos `content_piece_media`, consulta acotada `listHubPieces(workspaceId, todayDate, includeReview)`).
  - Define puerto `BrandMediaRepository` y servicio `createBrandMediaService` (reserva, confirmación atómica, listado filtrable por marca/uso/archivo, edición de metadatos/visibilidad, enlace/desenlace a piezas y borrado seguro).
  - Amplía `TodoService`/`TodoRepository` para aceptar y validar `brandId` y `pieceId` **únicamente cuando `contentPilotEnabled` está activo para el espacio** (rechazando con `VALIDATION`/`NOT_FOUND` uniforme si el piloto está desactivado, sin oráculo).
  - Amplía `formatContentMarkdown` y las exportaciones JSON/MD de `/api/contenido` y `/hub` con `body`, metadatos de medios vinculados (sin rutas R2), comentarios visibles y referencias `brandId`/`pieceId`.
- **`packages/db` (`TenantDb`, Drizzle y migración `0007_content_composer_media.sql`):**
  - Todo acceso SQL permanece confinado a `TenantDb` (`d1-client-cerrado`) con guardas SQL vivas (sin TOCTOU) y operaciones compuestas atómicas en `binding.batch()`.
- **`packages/ui` y `apps/web`:**
  - Endpoints privados `/api/media/brands` (`GET` lista/metadatos, `POST` `reserve`/`commit`, `PUT` subida same-origin a cuarentena en modo binding puro) y `/api/media/brands/[assetId]` (`GET` binario en streaming con soporte `Range`/`206 Partial Content`, `DELETE` purga D1→R2).
  - Módulo compartido de saneado binario sin dependencias (`apps/web/src/server/composition/brand-media-sanitizer.ts`): reutiliza `sanitizeWallpaperImage` (JPEG/PNG/WebP), extrae/exporta `stripGif` desde el saneador de chat para reutilizarlo sin duplicar código, y añade validación estructural completa de contenedores ISO BMFF para `video/mp4` (recorriendo todos los boxes raíz con soporte `size = 1` de 64 bits y `size = 0` hasta EOF, exigiendo primer box `ftyp` con marca permitida `isom`/`iso2`/`mp41`/`mp42`/`avc1`/`M4V `, presencia de `moov` y `mdat`, y suma exacta igual a `bytes.length` para rechazar archivos truncados o con basura al final).
  - Pantalla `/contenido` real bajo `HUBLY_CONTENT_PILOT_WORKSPACE_IDS` (`Proximamente` fuera del piloto) y bloque compacto «Piezas para hoy y en revisión» + vínculos opcionales en `/hub` (`0` consultas D1 fuera del piloto).

### 2. Modelo de datos D1 (`0007_content_composer_media.sql`) y reubicación NV-1

1. **`content_pieces` (aditivo, compatible hacia atrás):**
   - `body TEXT NOT NULL DEFAULT '' CHECK (length(body) <= 65000)`
   - `version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)`
   - Toda mutación incrementa `version = version + 1` atómicamente. Cuando `updatePiece` recibe `expectedVersion`, ejecuta un único `UPDATE ... WHERE version = ? RETURNING ...` **sin reintento silencioso**; tras el fallo de actualización, si el actor conserva permiso de escritura y la pieza viva tiene `livePiece.version !== expectedVersion` (verificado antes de otras ramas y distinto de marca/responsable inválido o `NOT_FOUND`), lanza `ContentRequestError('CONFLICT')` (`409 Conflict`), nunca `null`/`404`.
   - **Guarda SQL viva de preparación (*readiness*) y compatibilidad heredada:** en `transitionPieceStatus` (hacia `aprobada` o `publicada`), el `UPDATE` exige en SQL `(length(trim(body, ' ' || char(9) || char(10) || char(13))) > 0 OR EXISTS (SELECT 1 FROM content_piece_media m WHERE m.workspace_id = content_pieces.workspace_id AND m.piece_id = content_pieces.id))`. Asimismo, un trigger `BEFORE UPDATE OF body ON content_pieces` (disparado **solo cuando `NEW.body IS NOT OLD.body`** para no bloquear ediciones de metadatos en piezas heredadas pre-`0007` creadas en `/calendario` con `body = ''`) impide dejar `body` vacío en piezas en `aprobada`/`publicada` si no tienen al menos un medio vinculado.
   - **Privatización (`workspace → private`):** trigger `BEFORE UPDATE OF visibility` aborta con `piece_has_shared_comments` si existen comentarios activos (`deleted_at IS NULL`) de otro autor (`author_id <> NEW.created_by`). Un trigger `AFTER UPDATE OF visibility` purga los comentarios ya borrados (`deleted_at IS NOT NULL`) de otros autores, desvincula `todos` incompatibles y desvincula activos `private` incompatibles si pasa a `workspace`.
2. **`content_piece_comments`:**
   - Columnas: `id TEXT PRIMARY KEY`, `workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE`, `piece_id TEXT NOT NULL`, `author_id TEXT NOT NULL`, `body TEXT`, `created_at TEXT NOT NULL`, `deleted_at TEXT`.
   - Restricción alineada con `chat_messages` (`0002_chat_d1.sql:49`): `CHECK ((deleted_at IS NULL AND body IS NOT NULL AND length(body) <= 4000 AND length(trim(body, ' ' || char(9) || char(10) || char(13))) BETWEEN 1 AND 4000) OR (deleted_at IS NOT NULL AND body IS NULL))` (al borrar lógicamente, `body` se limpia a `NULL` para no retener texto ajeno).
   - Menciones en v1: se escriben y muestran como texto plano `@nombre` dentro de `body` (sin tabla de menciones ni notificaciones externas hasta Fase 5).
   - Clave foránea compuesta: `FOREIGN KEY (workspace_id, piece_id) REFERENCES content_pieces(workspace_id, id) ON UPDATE CASCADE ON DELETE CASCADE`.
   - Índice: `(workspace_id, piece_id, created_at)`.
   - Triggers:
     - `BEFORE INSERT`: en piezas `private`, solo `piece.created_by` puede insertar comentarios.
     - `BEFORE UPDATE`: prohíbe mutar `id`, `piece_id`, `author_id`, `created_at`, editar `body` de un comentario ya borrado o cambiar `workspace_id`, **permitiendo únicamente** el `ON UPDATE CASCADE` de `workspace_id` en piezas `private` (idéntico a `trg_content_piece_events_no_update` en `0004_content_d1.sql:125-141`).
3. **`brand_media_assets`:**
   - Columnas: `id TEXT PRIMARY KEY`, `workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE`, `brand_id TEXT`, `created_by TEXT NOT NULL`, `visibility TEXT NOT NULL DEFAULT 'workspace' CHECK (visibility IN ('private', 'workspace'))`, `object_path TEXT NOT NULL UNIQUE CHECK (object_path GLOB 'media/*' AND length(object_path) <= 128)`, `file_name TEXT NOT NULL CHECK (length(file_name) <= 120 AND length(trim(file_name, ' ' || char(9) || char(10) || char(13))) BETWEEN 1 AND 120)`, `mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'image/gif', 'video/mp4'))`, `byte_size INTEGER NOT NULL CHECK ((mime_type = 'video/mp4' AND byte_size BETWEEN 1 AND 15728640) OR (mime_type <> 'video/mp4' AND byte_size BETWEEN 1 AND 10485760))`, `width INTEGER CHECK (width IS NULL OR width > 0)`, `height INTEGER CHECK (height IS NULL OR height > 0)`, `tags_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tags_json) AND json_type(tags_json) = 'array' AND json_array_length(tags_json) <= 8)`, `archived_at TEXT`, `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL`, `UNIQUE (workspace_id, id)`.
   - `object_path` se asigna una sola vez al crear (`media/{originWorkspaceId}/{id}`) y es inmutable vía trigger `BEFORE UPDATE` (`brand_media_object_path_immutable`), permitiendo reubicación NV-1 de activos `private` sin copiar bytes en R2 ni romper ningún `CHECK`.
   - Clave foránea compuesta **con `ON UPDATE CASCADE`**: `FOREIGN KEY (workspace_id, brand_id) REFERENCES brands(workspace_id, id) ON UPDATE CASCADE` — así mover una marca `private` en `removeMember` propaga atómicamente `workspace_id` a sus activos `private` vinculados sin interbloqueo FK (los activos `private` ligados a marcas `workspace` se desvinculan primero en el paso previo del batch).
   - Índices: `(workspace_id, brand_id, archived_at)`, `(workspace_id, visibility, archived_at)`, `(workspace_id, created_by)`.
   - Triggers:
     - **Coherencia `#228` completa (`BEFORE INSERT` y `BEFORE UPDATE OF workspace_id, brand_id, visibility, created_by`):** cuando `NEW.brand_id IS NOT NULL`, exige que `brands` exista en `NEW.workspace_id` y cumpla `(b.visibility = 'workspace' OR (NEW.visibility = 'private' AND b.created_by = NEW.created_by))`. Además rechaza asignar marcas archivadas (`b.archived_at IS NOT NULL`) en `INSERT` o cuando `NEW.brand_id IS NOT OLD.brand_id` (conservando vínculos previos si la marca se archiva después o durante la cascada NV-1 de `workspace_id`).
     - Al borrar o privatizar una marca (`workspace → private`), los activos incompatibles pasan a `brand_id = NULL` sin perder el archivo.
     - **Inmutabilidad:** `BEFORE UPDATE` impide mutar `created_by` y `object_path`.
     - **Protección sin oráculo cross-user ni bypass (`aprobacion_cliente`/`programada`/`publicada`):**
       - **Regla fundamental anti-oráculo:** sobre un activo `workspace`, la protección **aplica exclusivamente a piezas `workspace` (`p.visibility = 'workspace'`)**; una pieza `private` (propia o ajena) jamás puede bloquear que el `owner`/`admin` borre o privatice un activo `workspace` ni filtrar su existencia o estado. Sobre un activo `private`, la protección aplica únicamente a las piezas `private` del mismo autor.
       - `BEFORE UPDATE OF visibility` (cuando `OLD.visibility = 'workspace' AND NEW.visibility = 'private'`):
         1. Aborta con `brand_media_asset_protected` si el activo está vinculado a cualquier pieza **`workspace`** en `('aprobacion_cliente', 'programada', 'publicada')`, o a una pieza **`workspace`** en `'aprobada'` cuyo `trim(body) = ''` y este activo sea su único medio.
         2. Para cualquier pieza `private` de otro autor que usara este activo y fuera a quedarse en `('aprobada', 'publicada', 'aprobacion_cliente', 'programada')` con `trim(body) = ''` y sin otros medios, la degrada atómicamente a `status = 'borrador', published_date = NULL` (registrando evento `'status'` en `content_piece_events`) y elimina su vínculo en `content_piece_media` antes de completar la privatización.
       - `BEFORE DELETE`: cuando el espacio sigue existiendo (`EXISTS (SELECT 1 FROM workspaces w WHERE w.id = OLD.workspace_id)`, permitiendo la cascada limpia de `DELETE FROM workspaces`):
         1. Aborta con `brand_media_asset_protected` si el activo está vinculado a una pieza `workspace` (o propia si el activo es `private`) en `('aprobacion_cliente', 'programada')`, o a una pieza `workspace` en `('aprobada', 'publicada')` cuyo `trim(body) = ''` y este activo sea su único medio (en `editor`, el repositorio/servicio bloquea además borrar activos ligados a cualquier pieza `workspace` en `'publicada'`).
         2. Si el activo `workspace` estaba ligado a piezas `private` (de cualquier autor) que quedarían sin contenido válido al borrarse el activo, las degrada atómicamente a `status = 'borrador', published_date = NULL` (con evento `'status'`) y limpia sus filas de `content_piece_media` antes de ejecutar la cascada `ON DELETE CASCADE`, igual que `0004_content_d1.sql:60-76` y `d1-core.ts:199,224`.
     - Los activos archivados (`archived_at IS NOT NULL`) **siguen computando dentro de la cuota del espacio** hasta su borrado definitivo (impidiendo evadir la cuota archivando y restaurando).
4. **`brand_media_reservations` (subida en 2 fases + cuota atómica en `reserve` y `commit`):**
   - Columnas: `id TEXT PRIMARY KEY`, `workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE`, `brand_id TEXT`, `author_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE`, `visibility TEXT NOT NULL DEFAULT 'workspace' CHECK (visibility IN ('private', 'workspace'))`, `file_name TEXT NOT NULL CHECK (length(file_name) <= 120 AND length(trim(file_name, ' ' || char(9) || char(10) || char(13))) BETWEEN 1 AND 120)`, `mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'image/gif', 'video/mp4'))`, `byte_size INTEGER NOT NULL CHECK ((mime_type = 'video/mp4' AND byte_size BETWEEN 1 AND 15728640) OR (mime_type <> 'video/mp4' AND byte_size BETWEEN 1 AND 10485760))`, `quarantine_path TEXT NOT NULL UNIQUE CHECK (quarantine_path = 'quarantine/' || workspace_id || '/media/' || id)`, `final_path TEXT NOT NULL UNIQUE CHECK (final_path = 'media/' || workspace_id || '/' || id)`, `expires_at TEXT NOT NULL`, `created_at TEXT NOT NULL`.
   - TTL de reserva: `BRAND_MEDIA_RESERVATION_TTL_MS = 15 * 60 * 1000` (`15` minutos, igual que `chat_attachment_reservations`).
   - Índices: `(workspace_id, expires_at)` y `(workspace_id, author_id, expires_at)`.
   - **`reserve` en `binding.batch()`:** purga reservas vencidas del espacio e inserta condicionalmente verificando rol de escritura vivo (`workspace_members.role IN ('owner', 'admin', 'editor')`), `brand_id` válido/visible/no archivado, `SUM(activos) + SUM(reservas vivas) + byte_size <= 262144000` (`250 MiB`) y `COUNT(activos) + COUNT(reservas vivas) < 500`.
   - **`commit` en `binding.batch()` (sin TOCTOU):** elimina la reserva solo si el autor mantiene **rol de escritura vivo** en `workspace_members`, la reserva sigue viva (`expires_at > now`) y coincide con `(id, workspace_id, author_id, mime_type)` y `sanitized_byte_size <= reservation.byte_size`, re-valida existencia/visibilidad/no-archivado de `brand_id` y la cuota total real (`SUM(activos) + SUM(otras reservas vivas) + sanitized_byte_size <= 250 MiB` y `COUNT(activos) + COUNT(otras reservas vivas) < 500`), e inserta en `brand_media_assets` únicamente cuando `changes() > 0` en el mismo batch.
5. **`content_piece_media` (vínculo N:M sin duplicar bytes):**
   - Columnas: `workspace_id TEXT NOT NULL`, `piece_id TEXT NOT NULL`, `asset_id TEXT NOT NULL`, `position INTEGER NOT NULL DEFAULT 0 CHECK (position >= 0)`, `created_at TEXT NOT NULL`, `PRIMARY KEY (workspace_id, piece_id, asset_id)`.
   - Claves foráneas compuestas: `(workspace_id, piece_id) → content_pieces(workspace_id, id) ON DELETE CASCADE` y `(workspace_id, asset_id) → brand_media_assets(workspace_id, id) ON DELETE CASCADE`.
   - Índice: `(workspace_id, asset_id)`.
   - Triggers:
     - `BEFORE INSERT`: rechaza activos archivados (`a.archived_at IS NOT NULL`), exige coherencia `#228` (`a.visibility = 'workspace' OR (p.visibility = 'private' AND a.created_by = p.created_by)`), y limita a `10` medios por pieza.
     - `BEFORE UPDATE`: prohíbe mutar `workspace_id`, `piece_id` o `asset_id` (solo `position` es mutable).
     - `BEFORE DELETE`: cuando el workspace y la pieza siguen existiendo (`EXISTS (SELECT 1 FROM workspaces ...)` y `EXISTS (SELECT 1 FROM content_pieces ...)`), aborta con `brand_media_asset_protected` si la pieza está en `('aprobacion_cliente', 'programada')` o si al quitar este vínculo una pieza en `('aprobada', 'publicada')` quedaría sin `body` ni otros medios (al degradar primero a `borrador` en privatización/borrado de activo `workspace` o en `removeMember`, la eliminación queda autorizada limpiamente).
     - `AFTER UPDATE OF visibility` en `brand_media_assets` (tras pasar `BEFORE UPDATE`) y en `content_pieces`: desvincula únicamente filas incompatibles permitidas.
6. **`todos` (vínculo opcional con marca y/o pieza):**
   - `ALTER TABLE todos ADD COLUMN brand_id TEXT;`
   - `ALTER TABLE todos ADD COLUMN piece_id TEXT;`
   - Pueden coexistir independientemente (`brand_id` solo, `piece_id` solo o ambos).
   - Índices: `todos_workspace_brand_idx (workspace_id, brand_id)` y `todos_workspace_piece_idx (workspace_id, piece_id)`.
   - Triggers **independientes por columna**:
     - `brand_id`: en `BEFORE INSERT` y `BEFORE UPDATE OF workspace_id, brand_id, visibility, created_by` (cuando `NEW.brand_id IS NOT NULL`), exige que exista en `brands` del mismo `workspace_id`, cumpla visibilidad `(b.visibility = 'workspace' OR (NEW.visibility = 'private' AND b.created_by = NEW.created_by))`, y en `INSERT` o cuando `NEW.brand_id IS NOT OLD.brand_id` exige `b.archived_at IS NULL`.
     - `piece_id`: en `BEFORE INSERT` y `BEFORE UPDATE OF workspace_id, piece_id, visibility, created_by` (cuando `NEW.piece_id IS NOT NULL`), exige que exista en `content_pieces` del mismo `workspace_id`, cumpla visibilidad `(p.visibility = 'workspace' OR (NEW.visibility = 'private' AND p.created_by = NEW.created_by))`, y en `INSERT` o cuando `NEW.piece_id IS NOT OLD.piece_id` exige `p.archived_at IS NULL`.
     - En `brands` y `content_pieces`: `BEFORE DELETE` y `AFTER UPDATE OF visibility` (`workspace → private`) conservan intacto el historial de `todos` poniendo `brand_id = NULL` o `piece_id = NULL` en los pendientes afectados.
7. **Reubicación NV-1 obligatoria en `D1WorkspaceRepository.removeMember` (`packages/db/src/repositories/d1-core.ts`):**
   - `hasPrivateSubquery` añade `EXISTS (SELECT 1 FROM brand_media_assets WHERE workspace_id = ? AND created_by = ? AND visibility = 'private')`.
   - En el mismo `binding.batch()`, **rama con `user` existente** (`${hasPersonalSubquery}`):
     1. Purga `brand_media_reservations` del miembro saliente en la agencia (libera cuota retenida).
     2. Degrada a `status = 'borrador', published_date = NULL` (registrando evento `'status'` en `content_piece_events`) las piezas `private` salientes vinculadas a medios que estén en `('aprobada', 'publicada', 'aprobacion_cliente', 'programada')` y cuyo `trim(body) = ''` (o en `aprobacion_cliente`/`programada`) para evitar que `BEFORE DELETE ON content_piece_media` haga inexpulsable al miembro.
     3. Elimina filas de `content_piece_media` que toquen piezas `private` salientes o activos `private` salientes (evita choque de FKs dobles y nunca transfiere medios `workspace` de la agencia).
     4. Limpia `brand_id = NULL` en activos `private` salientes ligados a marcas `workspace` de la agencia (conservando los ligados a marcas `private` salientes para que cascaden junto con `brands`).
     5. Limpia independientemente `note_id`, `brand_id` y `piece_id` en `todos` `private` salientes cuyos destinos NO sean `private` del mismo autor saliente.
     6. **Orden estricto de `UPDATE workspace_id`:** **`brands`** (cascada `brand_media_assets` y `content_pieces` ligados a marcas privadas) → **`brand_media_assets`** (activos privados sin marca) → **`content_pieces`** (piezas privadas sin marca; cascada `content_piece_events` y `content_piece_comments`) → **`notes`** (cascada `todos` ligados a notas privadas, encontrando `brands` y `content_pieces` ya en el espacio personal) → **`todos`** (pendientes privados sin nota). Así la agencia recupera el `100 %` de la cuota de los activos `private` del ex-miembro sin pérdida de borradores privados ni interbloqueos FK.
   - **Rama defensiva cuando `user` ya no existe (`NOT EXISTS (SELECT 1 FROM user WHERE id = ?)`):** omite la limpieza manual de `content_piece_media` y borra en orden **`todos` → `notes` → `content_pieces`** (su `ON DELETE CASCADE` limpia `content_piece_media` ya sin piezas vivas) → **`brand_media_assets` → `brands`**.

### 3. Seguridad, roles, orden D1→R2 y portabilidad

| Acción | `owner` / `admin` | `editor` | `viewer` (incluye miembro degradado) |
|---|---|---|---|
| Leer piezas/medios/comentarios `workspace` y sus propios `private` previos (`d1-content.ts:330`) | Sí | Sí | Sí (`workspace` y sus propios `private` previos) |
| Editar copy (`body`), estado y adjuntar/desvincular medios | Sí | Sí | No (`403`) |
| Comentar en piezas visibles | Sí | Sí | No (`403`) |
| Eliminar comentario (`deleted_at` + `body = NULL`) | Cualquiera `workspace` / propios `private` | Solo propios | Solo propios en sus piezas `private` previas (`403` en `workspace`) |
| Subir medios a marca/espacio | Sí | Sí | No (`403`) |
| Editar metadatos de medio (`tags`, `brand_id`, `archived_at`) | Cualquiera `workspace` / propios `private` | Cualquiera `workspace` / propios `private` | No (`403`) |
| Cambiar `visibility` de un medio | Solo autor (bloqueado si protegido en pieza `workspace`) | Solo autor (bloqueado si protegido en pieza `workspace`) | No (`403`) |
| Eliminar medio (`brand_media_assets` + R2) | Cualquiera `workspace` / propios `private` no protegidos (sin dejar vacía una pieza `workspace` `aprobada`/`publicada`) | Solo propios no usados en piezas `workspace` `publicada`/`aprobacion_cliente`/`programada` ni como único contenido de `aprobada` | Solo sus propios `private` previos no protegidos (`403` en `workspace`, permite liberar cuota propia) |
| Vincular `todos` a marca/pieza (solo con piloto activo) | Sí (respetando visibilidad) | Sí (respetando visibilidad) | Solo en sus `todos` `private` sobre recursos `workspace` o `private` propios |
| Exportar `/api/contenido` (JSON/MD/ICS) y `/hub` (JSON/MD) | Sí (solo visibles para el actor) | Sí | Sí (`workspace` y sus propios `private` previos) |

- **Protección CSRF y validación HTTP en `/api/media/brands*`:**
  - `POST`, `PUT` y `DELETE` exigen `isSameOriginRequest(request)` (`403` si falla); `POST` exige además `isJsonContentType(request)` (`415` si falla).
  - `GET /api/media/brands/[assetId]?workspaceId=...` exige `workspaceId` UUID explícito, sesión verificada, membresía y piloto activo, verifica la firma binaria real leyendo los primeros bytes de cabecera (`0..15`, incluso en solicitudes `Range` con desplazamiento `> 0`) antes de responder y soporta `Range: bytes=start-end` (`206 Partial Content` + `Accept-Ranges: bytes` + `Content-Range`, o `416 Range Not Satisfiable`).
  - Cabeceras obligatorias: `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`; descarga binaria añade `Content-Disposition` seguro (`buildSafeContentDisposition`) y `Content-Security-Policy: sandbox`.
- **Orden seguro en `DELETE /api/media/brands/[assetId]` (D1 primero, R2 después):** se ejecuta primero `DELETE FROM brand_media_assets WHERE ... RETURNING object_path` en D1 (validando rol, autoría y trigger `brand_media_asset_protected` atómicamente). Solo si D1 confirma el borrado, se elimina `object_path` en R2; si D1 aborta por una vinculación concurrente a una pieza protegida, el binario en R2 jamás se destruye. Si `storage.delete` en R2 falla de forma transitoria tras el commit de D1, el error se registra saneado sin romper la respuesta (queda a lo sumo un objeto huérfano inalcanzable en R2, nunca una referencia rota en D1).
- **Anti-oráculo:** cualquier acceso fuera del piloto, sin membresía o a recursos `private` ajenos devuelve `404` uniforme.
- **Portabilidad:** `/api/contenido` exporta `body`, metadatos de medios vinculados (sin rutas internas R2) y comentarios visibles (`deleted_at IS NULL`); `/hub` exporta `brandId`/`pieceId` en los `todos` vinculados sin exponer nombres de marcas/piezas inaccesibles.
- **Puerta de producción:** la migración `0007_content_composer_media.sql` requiere aprobación humana en el entorno `production` de GitHub Actions (`d1-produccion.yml`, [ADR 0013](0013-rama-produccion.md)).

## Verificación («Corrections as Code»)

- **Pruebas reales en D1 local (`@cloudflare/vitest-plugin`):**
  - Aislamiento cross-tenant en `content_piece_comments`, `brand_media_assets`, `brand_media_reservations`, `content_piece_media` y `todos(brand_id, piece_id)`.
  - Matriz completa de 4 roles (`owner`, `admin`, `editor`, `viewer`, incluyendo `viewer` degradado que conserva lectura/exportación/borrado de sus `private` previos pero recibe `403` en escritura/subida y en `workspace`).
  - **Reubicación NV-1 (`removeMember`):**
    1. Miembro con marca `private` + activo de medio `private` ligado a esa marca `private` + pieza `private` en `aprobada` con `body = ''` y 1 medio + comentarios propios + `todo` `private` ligado simultáneamente a `note_id` `private` y `brand_id`/`piece_id` `private` (y otro `todo` ligado a marca `workspace`) sale/es removido sin error FK ni bloqueo; la agencia recupera `100 %` de su cuota y ningún recurso `workspace` se fuga.
    2. Rama defensiva sin fila `user` (`NOT EXISTS (SELECT 1 FROM user ...)`) completa limpia sin error de trigger ni FK.
  - **Cascada `DELETE FROM workspaces`:** eliminar un espacio que contiene activos vinculados a piezas en `aprobacion_cliente`/`programada` completa sin abortar por `brand_media_asset_protected`.
  - **Anti-oráculo y anti-bypass de protección:**
    - Un `editor` (o `viewer` degradado) que vincula un activo `workspace` a una pieza `private` en `aprobada`/`publicada` con `body = ''` **no** puede bloquear al `owner` al borrar ni privatizar ese activo `workspace` (la pieza privada se degrada a `borrador` y se desvincula sin revelar nada al `owner`).
    - Intento de privatizar, desvincular o borrar un activo ligado a una pieza `workspace` en `aprobacion_cliente`/`programada` (o último medio de una pieza `workspace` `aprobada`/`publicada` con `body = ''`) falla en SQL y servicio; intento de vaciar `body` a vacío en pieza `aprobada`/`publicada` sin medios falla, mientras editar otros metadatos en piezas heredadas pre-`0007` con `body = ''` sigue funcionando.
  - **Concurrencia optimista y cuotas:** `updatePiece` con `expectedVersion` obsoleto devuelve `CONFLICT` (`409`), nunca `null`; `reserve` y `commit` en `db.batch()` revalidan rol vivo, TTL (`15 min`), `250 MiB` y `500` activos (incluyendo activos archivados) y rechazan marcas archivadas; `todos` con `brandId`/`pieceId` se rechazan cuando el piloto está desactivado.
- **Pruebas de saneado binario y API HTTP:**
  - Limpieza binaria EXIF real en JPEG/PNG/WebP/GIF; validación ISO BMFF completa en MP4 (aceptando MP4 válido y rechazando truncado, sin `moov`/`mdat` o con MIME falsificado).
  - Respuestas `401`/`403`/`404`/`409`/`415`/`416`/`206` en `/api/media/brands*`, CSRF `isSameOriginRequest`, streaming `Range: bytes=0-1023` (y `Range` con `offset > 0` verificando cabecera `0..15`), cabeceras estrictas y orden D1→R2 en `DELETE`.
- **Calidad estática y bundle:** `pnpm lint` (`eslint . --max-warnings 0 && pnpm boundaries`), `pnpm typecheck`, `pnpm test`, `pnpm build` y `pnpm --filter @hubly/web build:vinext < 3 MiB` gzip.
- **Evidencia visual real:** recorrido en navegador (`1440 px` y `390 px`, temas claro y oscuro) creando pieza en `/contenido`, subiendo medio, escribiendo copy, comentando, pasando `idea → borrador → revision → aprobada`, verificándola en `/calendario` y `/hub`, vinculando un pendiente y exportando.

## Plan de entregas

División en 5 PRs coherentes contra `main` (`<= ~600–800` líneas de código de producción por PR sin contar tests ni SQL):

1. **PR 1 (`riesgo:alto` · docs, este PR):** Issue `#379` + ADR 0017 + actualización de índice ADR y `PRD.md`.
2. **PR 2 (`riesgo:normal`):** Dominio puro (`@hubly/domain`), contratos Zod (`@hubly/contracts`), extensión `StoragePort.getStream` (`@hubly/application` + `@hubly/integrations`) y casos de uso/exportadores con pruebas unitarias.
3. **PR 3 (`riesgo:alto`):** Migración SQL `0007_content_composer_media.sql`, esquema Drizzle, repositorios D1 en `TenantDb` (incluyendo NV-1 en `D1WorkspaceRepository.removeMember`) y pruebas reales contra D1 local.
4. **PR 4 (`riesgo:alto`):** Saneador binario compartido (`stripGif` exportada + validador ISO BMFF MP4) + endpoints privados R2 con `Range`/`206` (`/api/media/brands*`), Server Actions de `/contenido` y `/hub`, y actualización de exportación `/api/contenido` y `/hub`.
5. **PR 5 (`riesgo:normal`):** UI completa de `/contenido`, biblioteca de medios y bloque/vínculos en `/hub` (`@hubly/ui` + `apps/web`), verificación en navegador (`1440 px` y `390 px`, claro/oscuro) y bundle `vinext < 3 MiB` gzip.

## Consecuencias y trade-offs

- **Beneficios permanentes:** `/contenido` deja de ser placeholder y cierra el ciclo editorial de Fase 2 (`idea → borrador → revisión → aprobada → publicada`) con activos reutilizables privados en R2, reproducción por streaming `Range`/`206` segura en memoria Workers y visibilidad directa en `/hub`, con `0` dependencias nuevas de producción.
- **Costos y límites aceptados:**
  - **Metadatos en `video/mp4`:** las imágenes (JPEG, PNG, WebP, GIF) se sanean en binario retirando EXIF/GPS/XMP/IPTC/comentarios. En `video/mp4`, para no reescribir tablas de desplazamientos (`stco`/`co64`) ni meter FFmpeg en Workers, se valida la estructura ISO BMFF (`ftyp` + `moov` + `mdat` + longitud exacta) **sin eliminar átomos `udta`/`meta` internos**; la UI informa honestamente este límite al subir video y se fija tope de `15 MiB` por video en v1.
  - **Subida en modo binding puro vs. prefirmada:** en modo binding puro (`env.MEDIA_BUCKET`, sin credenciales S3), la subida `PUT` same-origin atraviesa el Worker con tope `<= 15 MiB` (MP4) / `<= 10 MiB` (imagen); al configurar credenciales S3 de R2 en producción, `StoragePort.createPresignedUploadUrl` sube directo a R2.
  - **Reubicación NV-1 de activos `private`:** al mover un activo `private` al espacio personal del miembro saliente, su `object_path` conserva el prefijo original `media/{originWorkspaceId}/{id}` (inmutable, único y autorizado únicamente por `workspace_id` en D1 vía `TenantDb`) para evitar copias de R2 dentro de una transacción D1; si el espacio se elimina más tarde, `DELETE` limpia el objeto R2 normalmente.
  - **Fallo transitorio en R2 tras `DELETE` D1:** priorizar `D1 → R2` impide destruir binarios de filas vivas ante carreras concurrentes, asumiendo el costo acotado de posibles objetos huérfanos inalcanzables en R2 si falla la llamada de red de purga.
  - **Menciones en comentarios:** se guardan como texto plano en `body` sin motor de avisos externos (Fase 5).
- **Fuera de alcance explícito:** edición colaborativa CRDT en tiempo real, transcodificación/recodificación de video (Cloudflare Stream en ADR futuro si hace falta), editor visual en navegador, generación con IA (Fase 4), portal público de aprobación del cliente ([ADR 0018](../producto/PRD.md)) y publicación automática en Meta ([ADR 0019](../producto/PRD.md)).
