# 0018. Portal de aprobación del cliente sin cuenta

Estado: Aceptado (por el dueño, 2026-12-07)
Fecha: 2026-12-07
Issue: #390
PRD: [docs/producto/PRD.md](../producto/PRD.md) (Módulo 3.1)
Riesgo: `riesgo:alto`
Enmienda: [0011](0011-marcas-piezas-y-calendario-editorial.md) (máquina de estados) y [0017](0017-compositor-contenido-medios-r2-y-hub.md) (protección de medios)

## Contexto

Estado real verificado en código (`origin/main` `9b8ffe3`):

1. **El estado existe, el flujo no.** `content_pieces.status` admite `aprobacion_cliente` desde `0004_content_d1.sql:34`, pero `ALLOWED_CONTENT_V1_TRANSITIONS` (`packages/domain/src/content.ts:65`) no tiene ninguna transición de entrada ni de salida para ese estado. `0007` ya protege los medios de piezas en `aprobacion_cliente` (`PROTECTED_MEDIA_PIECE_STATUSES`, triggers `brand_media_asset_protected`).
2. **El historial no admite actores externos tal como está.** `content_piece_events` (`0004_content_d1.sql:46-56`) tiene `kind` con `CHECK (kind IN ('created', 'status', 'rescheduled', 'assigned'))` y `actor_id TEXT NOT NULL` **sin clave foránea** a `user`. Es inmutable por triggers (`trg_content_piece_events_no_update`/`_no_delete`). Ampliar el `CHECK` exige reconstruir la tabla en D1 de producción.
3. **`version` no sirve para atar una aprobación.** `version = version + 1` se aplica en toda mutación, también al reprogramar (`d1-content.ts:597`, `753`, `848`, `863`). Comparar «versión aprobada» contra «versión actual» rompería la aprobación al mover la fecha y no distinguiría editar el copy de reprogramar.
4. **Visibilidad por defecto.** Las piezas nacen `private` (`createContentPieceSchema`, `packages/contracts/src/content.ts:76`). En un espacio `personal` (un solo miembro `owner`) casi todas las piezas son privadas, así que la regla del PRD «una pieza `private` jamás entra en un enlace» dejaría sin portal al perfil «Tu marca», que el mismo PRD quiere cubrir.
5. **Patrón probado de token público.** Las invitaciones (`ADR 0007`, `0001_initial_d1.sql:81`, `apps/web/src/server/composition/invitations.ts:39`) usan 32 bytes CSPRNG, guardan solo SHA-256 hex (`CHECK length = 64`), viajan en el fragmento `/invitacion#<token>`, se limpian del historial con `replaceState` y la ruta responde con `Referrer-Policy: no-referrer` (`apps/web/src/middleware.ts:20`). La auditoría run-2 lo validó.
6. **Borde y abuso.** Turnstile tiene verificador server-side (`packages/integrations/src/turnstile.ts`). En Workers Free solo hay **1** regla WAF de Rate Limiting, ya dedicada a `/api/auth/*`, `/login`, `/registro` e `/invitacion` (`docs/seguridad/borde-cloudflare.md` §4.1). El binding de **Workers Rate Limiting** solo existe en Workers Paid (§4.2). Observability tiene `redact_query_string: true` (`apps/web/wrangler.jsonc:41`), pero no redacta la ruta.
7. **Middleware.** Las rutas fuera de `isWorkspacePath`/`isAuthPath`/`/invitacion` no verifican sesión ni escriben cookies (`middleware.ts:38`). Una ruta pública nueva hereda CSP con nonce y cabeceras estáticas, pero no `no-referrer`, `noindex` ni `no-store`.

## Alternativas evaluadas

- **Opción elegida — Enlace con token hasheado en el fragmento, tablas propias de enlaces y decisiones, y evento `status` con actor `cliente:<decisionId>`:** reutiliza el patrón de invitaciones ya auditado, deja `content_piece_events` intacto (sin reconstruir tablas en producción) y añade `0` dependencias (`crypto.subtle`, `0 KiB` en el Worker).
- **Alternativa A (descartada) — Cuentas de invitado para el cliente (Better Auth):** el PRD la excluye como no-objetivo. Además mete a terceros en `user`/`workspace_members`, contaminando la matriz de 4 roles y el cupo de miembros, y añade un paso de registro que rompe el «aprobar en 30 s desde el teléfono».
- **Alternativa B (descartada) — Token en la ruta o la query (`/aprobar/<token>`, `?t=`):** la ruta queda en los registros de Workers (solo la query se redacta), en el historial del navegador y en `Referer`. El fragmento nunca sale del navegador.
- **Alternativa C (descartada) — Ampliar el `CHECK` de `content_piece_events.kind`:** SQLite no altera un `CHECK` sin reconstruir la tabla. Implica copiar datos con triggers de inmutabilidad y claves foráneas compuestas activos en la D1 de producción. Una tabla nueva más un prefijo de actor resuelve lo mismo sin tocar datos existentes.
- **Alternativa D (descartada) — Enlace firmado sin estado (JWT/HMAC sin tabla):** no se puede revocar antes de caducar ni auditar quién emitió qué. Además el PRD exige revocación inmediata.

## Decisión

### 1. Máquina de estados (enmienda de [0011](0011-marcas-piezas-y-calendario-editorial.md))

| Transición | Quién | Cómo |
|---|---|---|
| `revision → aprobacion_cliente` | `owner`/`admin` | Solo al crear un enlace (nunca a mano). Exige la regla de preparación de `0017` (copy o al menos un medio). |
| `aprobacion_cliente → aprobada` | Cliente externo | Solo con una decisión válida desde el portal. |
| `aprobacion_cliente → borrador` | Cliente externo | «Pedir cambios», con comentario obligatorio. |
| `aprobacion_cliente → revision` | `owner`/`admin` | Retirar la pieza o revocar el enlace. |
| `revision → aprobada` | `owner`/`admin`/`editor` | Se conserva la aprobación interna de Fase 2 (no todas las marcas tienen cliente externo). |

- `ALLOWED_CONTENT_V1_TRANSITIONS` (transiciones del equipo) añade solo `aprobacion_cliente → revision`. Las salidas a `aprobada`/`borrador` viven en una función aparte, `canClientDecide(status)`, que el servicio del equipo nunca usa: **el equipo no puede fingir la aprobación del cliente**. La salida `aprobacion_cliente → revision` entra en la tabla en el PR 4, en el mismo cambio que la exigencia de `owner`/`admin` en el servicio. Si entrara antes, un `editor` podría retirar piezas, porque hoy el servicio solo comprueba `canWriteContentPiece`.
- Mientras una pieza está en `aprobacion_cliente`, su contenido queda congelado (ver §3, trigger `piece_awaiting_client_decision`): el cliente siempre decide sobre exactamente lo que se le envió.

### 2. Fronteras por paquete

- **`packages/domain`:** constantes `APPROVAL_TOKEN_BYTES = 32`, `APPROVAL_LINK_TTL_DEFAULT_DAYS = 7`, `APPROVAL_LINK_TTL_MAX_DAYS = 14`, `APPROVAL_LINK_MAX_PIECES = 20`, `APPROVAL_LINKS_LIVE_MAX_PER_WORKSPACE = 50`, `APPROVAL_REVIEWER_NAME_MAX = 80`, `APPROVAL_COMMENT_MAX = 2000`, `APPROVAL_MEDIA_URL_TTL_MS = 15 min`. Reglas puras: `canIssueApprovalLink(role)` (`owner`/`admin`), `isPieceEligibleForApproval(piece, { workspaceKind, issuerId })`, `canClientDecide(status)`, `approvalActorId(decisionId)` → `cliente:<uuid>`, `isClientActor(actorId)` y `isApprovalLinkLive(link, now)`.
- **`packages/contracts` (Zod):** `createApprovalLinkSchema` (`pieceIds` únicos 1..20, `ttlDays` 1..14, `label` ≤ 80 opcional), `revokeApprovalLinkSchema`, `withdrawFromApprovalSchema`, `publicApprovalViewSchema` (`token` base64url de 43 caracteres exactos) y `publicApprovalDecisionSchema` (`token`, `pieceId`, `decision: 'aprobada' | 'cambios'`, `reviewerName` 1..80 sin controles, `comment` 1..2000 obligatorio si `cambios`, `turnstileToken`).
- **`packages/application`:** puertos `ApprovalLinkRepository` (equipo, recibe `TenantDb`) y `ApprovalPublicRepository` (público, se resuelve por hash). Servicios `createApprovalLinkService` (emitir, listar, revocar, retirar) y `createPublicApprovalService` (ver, decidir). El token en claro se genera aquí con `crypto.getRandomValues` y **solo** sale en la respuesta de `issue` (una vez). El repositorio solo recibe el hash.
- **`packages/db`:** migración `0009_client_approval.sql`, esquema Drizzle y repositorios. `ApprovalPublicRepository` resuelve primero `workspace_id` y `link_id` por `token_hash`, y **todas** las sentencias siguientes filtran por ese par. El cliente D1 crudo sigue confinado (`d1-client-cerrado` sin excepciones nuevas).
- **`apps/web`:** página pública `/aprobar` (fuera de `(workspace)`), endpoints `POST /api/aprobacion/ver`, `POST /api/aprobacion/decision` y `GET /api/aprobacion/media/[linkId]/[assetId]`, y acciones del equipo en `/contenido`.
- **`packages/ui`:** componentes del portal (lista de piezas con vista por canal, decisión, estados vacío, caducado y decidido) y diálogo «Enviar a aprobación» con el enlace mostrado una sola vez.

### 3. Modelo de datos D1 (`0009_client_approval.sql`)

1. **`approval_links`**
   - `id TEXT PRIMARY KEY`, `workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE`, `brand_id TEXT` (todas las piezas del enlace comparten marca; `NULL` solo si ninguna tiene marca), `token_hash TEXT NOT NULL UNIQUE CHECK (length(token_hash) = 64 AND token_hash NOT GLOB '*[^0-9a-f]*')`, `label TEXT CHECK (label IS NULL OR length(label) <= 80)`, `created_by TEXT NOT NULL`, `created_at TEXT NOT NULL`, `expires_at TEXT NOT NULL`, `revoked_at TEXT`, `revoked_by TEXT`, `UNIQUE (workspace_id, id)`.
   - `CHECK (expires_at > created_at AND julianday(expires_at) - julianday(created_at) <= 14.0001)` (tope duro también en SQL, como `0006` con invitaciones).
   - `FOREIGN KEY (workspace_id, brand_id) REFERENCES brands(workspace_id, id) ON UPDATE CASCADE ON DELETE SET NULL`.
   - Índice `(workspace_id, revoked_at, expires_at)`.
   - Triggers: `token_hash`, `workspace_id`, `created_by`, `created_at` y `expires_at` inmutables (`approval_link_immutable`). `revoked_at` solo pasa de `NULL` a un valor, nunca al revés. `BEFORE INSERT` rechaza si el espacio ya tiene `50` enlaces vivos.
2. **`approval_link_pieces`**
   - `workspace_id TEXT NOT NULL`, `link_id TEXT NOT NULL`, `piece_id TEXT NOT NULL`, `state TEXT NOT NULL DEFAULT 'pendiente' CHECK (state IN ('pendiente', 'aprobada', 'cambios', 'retirada'))`, `decided_at TEXT`, `PRIMARY KEY (workspace_id, link_id, piece_id)`.
   - Claves foráneas compuestas a `approval_links(workspace_id, id)` y `content_pieces(workspace_id, id)` con `ON UPDATE CASCADE ON DELETE CASCADE`.
   - `CREATE UNIQUE INDEX ... ON approval_link_pieces (workspace_id, piece_id) WHERE state = 'pendiente'`: una pieza está como mucho en un enlace pendiente.
   - `BEFORE INSERT` (`approval_piece_not_eligible`): la pieza existe en el mismo `workspace_id`, no está archivada, está en `revision`, comparte `brand_id` con el enlace (`IS`), tiene contenido (copy no vacío o un medio) y cumple la regla de visibilidad: `p.visibility = 'workspace'`, **o** el espacio es `kind = 'personal'` y `p.created_by = link.created_by`. En una agencia una pieza `private` nunca entra, ni la del propio emisor. Máximo `20` filas por enlace.
   - `BEFORE UPDATE`: solo `state` y `decided_at` son mutables, y solo desde `pendiente`.
3. **`approval_decisions`** (historial inmutable del cliente)
   - `id TEXT PRIMARY KEY`, `workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE`, `link_id TEXT NOT NULL`, `piece_id TEXT NOT NULL`, `decision TEXT NOT NULL CHECK (decision IN ('aprobada', 'cambios'))`, `reviewer_name TEXT NOT NULL CHECK (length(trim(...)) BETWEEN 1 AND 80)`, `comment TEXT CHECK (comment IS NULL OR length(comment) <= 2000)`, `created_at TEXT NOT NULL`, `CHECK (decision = 'aprobada' OR length(trim(comment)) >= 1)`.
   - Claves foráneas compuestas a enlace y pieza con `ON DELETE CASCADE` (el historial acompaña a la pieza, igual que `content_piece_events`). Índice `(workspace_id, piece_id, created_at)`.
   - `BEFORE UPDATE` y `BEFORE DELETE` abortan (`approval_decisions_immutable`), permitiendo solo las cascadas, con el mismo criterio que `trg_content_piece_events_no_update`.
4. **Triggers sobre `content_pieces` y `content_piece_media`**
   - `piece_awaiting_client_decision`: `BEFORE UPDATE OF title, body, channel, brand_id, visibility ON content_pieces WHEN OLD.status = 'aprobacion_cliente' AND NEW.status = 'aprobacion_cliente'` aborta si cambia cualquiera de esas columnas. `BEFORE INSERT ON content_piece_media` aborta si la pieza está en `aprobacion_cliente` (la baja ya la bloquea `0017`). La fecha y el responsable sí pueden cambiar.
   - **Ruptura de aprobación:** `AFTER UPDATE OF title, body, channel, brand_id ON content_pieces WHEN OLD.status = 'aprobada' AND NEW.status = 'aprobada'`, con algún valor distinto y el **último** evento `kind = 'status'` con `to_value = 'aprobada'` hecho por un actor `cliente:%`. En ese caso pasa la pieza a `revision` (`version + 1`) e inserta un evento `status` con `actor_id = 'sistema:aprobacion_invalidada'`. Lo mismo en `AFTER INSERT` y `AFTER DELETE ON content_piece_media`. Así **nunca** queda como aprobado algo distinto de lo que vio el cliente, sea cual sea el camino de escritura. La aprobación interna (actor miembro) no se ve afectada, y reprogramar no rompe nada.
   - `AFTER UPDATE OF status ON content_pieces WHEN OLD.status = 'aprobacion_cliente' AND NEW.status = 'revision'`: marca `retirada` la fila `pendiente` de esa pieza.
5. **Batches atómicos (`binding.batch()`, sin TOCTOU)**
   - **Emitir:** insertar `approval_links` condicionado a rol vivo `owner`/`admin` en `workspace_members` → insertar `approval_link_pieces` (los triggers validan cada pieza) → `UPDATE content_pieces SET status = 'aprobacion_cliente', version = version + 1 WHERE status = 'revision' AND EXISTS (fila pendiente)` → evento `status` por pieza con `actor_id` del emisor. Si una pieza no es elegible, el trigger aborta y no se crea nada.
   - **Decidir (cliente), orden fijado tras la revisión de #400:**
     1. `INSERT approval_decisions`. El trigger exige una fila `pendiente` y el enlace vivo, medido con el reloj de la base (`julianday('now')`) y no con una fecha que envíe quien escribe.
     2. `UPDATE approval_link_pieces SET state = ?, decided_at = ? WHERE ... AND state = 'pendiente'`. Solo se permite si ya existe esa decisión con el mismo resultado.
     3. El trigger `trg_approval_link_pieces_apply_decision` pasa la pieza a `aprobada` o `borrador` (`published_date = NULL`, `version + 1`) y escribe el evento `status` con `actor_id = 'cliente:<decisionId>'`.

     Invariante: una pieza en `aprobacion_cliente` siempre tiene exactamente una fila pendiente. `retirada` solo se escribe después de que la pieza vuelva a `revision`. Por eso ningún `UPDATE` directo del equipo puede sacarla hacia `aprobada` o `borrador`. Un doble envío o una carrera con la revocación aborta el batch completo y nunca se duplica.
   - **Revocar:** `UPDATE approval_links SET revoked_at, revoked_by` → piezas `pendiente` del enlace a `revision` con evento (el trigger del punto 4 las marca `retirada`).
6. **NV-1 (`removeMember`) sin cambios:** en una agencia ninguna pieza `private` puede estar en un enlace, así que la reubicación de `0017` no toca estas tablas. Los enlaces emitidos por un miembro que sale siguen siendo de la agencia (`created_by` es histórico, sin clave foránea, como `actor_id`).

### 4. Superficie pública y seguridad

- **Enlace:** `https://hubly.mx/aprobar#<token>` (32 bytes, base64url). La página lee el fragmento, lo borra con `history.replaceState(null, "", "/aprobar")` y lo envía **en el cuerpo** de `POST /api/aprobacion/ver`. El token no aparece nunca en rutas, queries, registros ni `Referer`. Se muestra al emisor una sola vez (botón «Copiar enlace»). El correo vía `EmailPort` queda fuera de v1.
- **Respuestas uniformes:** token inexistente, caducado o revocado → `404` con la misma pantalla («Este enlace ya no está disponible. Pide uno nuevo a tu equipo»). Esto evita un oráculo que distinga los tres casos.
- **Datos mínimos expuestos:** nombre del espacio (la agencia que el cliente conoce), nombre y color de la marca, y por pieza: `title`, `channel`, `planned_date`/`planned_time` (tentativas), `body`, medios vinculados y su estado de decisión. **Nunca** se exponen `brief`, comentarios internos, campaña, responsables, correos, IDs de miembros, otras piezas de la marca ni rutas R2.
- **Medios:** cada respuesta de `ver` incluye URLs `GET /api/aprobacion/media/{linkId}/{assetId}?exp=…&sig=…`, firmadas con HMAC-SHA256 sobre `linkId:assetId:exp`. La clave se deriva por HKDF de `BETTER_AUTH_SECRET` con `info = "hubly-approval-media-v1"` (separación de claves sin secreto nuevo que aprovisionar). Caducan a los 15 min y la `query` ya se redacta en Observability. En cada `GET` se verifica la firma con `crypto.subtle.verify` y además, en D1, que el enlace siga vivo y que el activo esté vinculado a una pieza de ese enlace. Se sirve con `StoragePort.getStream` y `Range`/`206` (`0017`), `Content-Security-Policy: sandbox`, `Cross-Origin-Resource-Policy: same-origin` y `X-Content-Type-Options: nosniff`.
- **Cabeceras** en `/aprobar` y `/api/aprobacion/*` (en `withSecurityHeaders`): `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex, nofollow`, `Cache-Control: private, no-store`. Ninguna respuesta emite `Set-Cookie`.
- **Sin sesión:** estos archivos no importan `server/composition/auth` ni leen `cookies()`. Una sesión interna abierta en el mismo navegador no da más datos ni permisos.
- **Abuso:** `POST /api/aprobacion/decision` exige Turnstile (`verifyTurnstileForAction`, mismas reglas de host que `/login`). Ambos `POST` pasan por el binding `APPROVAL_LIMITER` de Workers Rate Limiting (`ip:<cf-connecting-ip>` y `link:<linkId>` una vez resuelto), antes de cualquier escritura D1. La regla WAF Free existente amplía su expresión con `starts_with(http.request.uri.path, "/api/aprobacion")`. CSRF: `isSameOriginRequest` y `isJsonContentType` en ambos `POST`.
- **Matriz de permisos del equipo**

| Acción | `owner` / `admin` | `editor` | `viewer` |
|---|---|---|---|
| Emitir enlace (piezas en `revision`) | Sí | No | No |
| Revocar enlace / retirar pieza | Sí | No | No |
| Ver enlaces, estados y decisiones | Sí | Sí | Sí (solo lectura) |
| Editar contenido de pieza en `aprobacion_cliente` | No (congelado: retirar primero) | No | No |

En `personal` el único miembro es `owner` y aplica la fila de `owner`/`admin`.

- **Portabilidad:** `/api/contenido` (JSON/MD) añade por pieza el historial de decisiones (fecha, `reviewer_name`, decisión, comentario) y por enlace sus metadatos (`created_at`, `expires_at`, `revoked_at`, emisor, piezas). Jamás incluye `token_hash` ni URLs firmadas. La regla `SERVER_ACTION_TOKEN_LEAK_RE` (`boundaries-report.mjs:181`) ya bloquea `token_hash` en Server Actions y se extiende a `app/api/aprobacion/**`.
- **Puertas:** migración `0009` con aprobación humana en el entorno `production` (`d1-produccion.yml`, [ADR 0013](0013-rama-produccion.md)). **Prerrequisito operativo:** Workers Paid activo (binding `ratelimits`), la misma puerta que el Módulo 2.5.

## Verificación («Corrections as Code»)

- **Pruebas reales en D1 local:**
  - Solo se guarda el hash: el token en claro no aparece en ninguna fila ni respuesta. `token_hash` mal formado se rechaza por `CHECK`.
  - Caducidad > 14 días rechazada en SQL. Enlace caducado o revocado → `ver` y `decidir` devuelven el mismo resultado vacío.
  - Aislamiento: un token del espacio A o de la marca A nunca lee piezas de B. Mezclar marcas en un enlace aborta.
  - Elegibilidad: pieza `private` en agencia (incluida la del emisor) aborta; pieza `private` del `owner` en `personal` se acepta; pieza archivada, fuera de `revision` o sin contenido aborta; más de 20 piezas o 51 enlaces vivos aborta.
  - Una pieza solo en un enlace pendiente (índice parcial).
  - Contenido congelado en `aprobacion_cliente` (título, copy, canal, marca, visibilidad y alta de medio abortan; fecha y responsable sí cambian).
  - Ruptura: editar copy, título, canal, marca o medios de una pieza aprobada por el cliente la devuelve a `revision` con evento `sistema:aprobacion_invalidada`. Editar una aprobada internamente o reprogramar no la rompe.
  - Decisión idempotente: dos envíos simultáneos o decidir tras revocar → una sola decisión y un solo evento.
  - `approval_decisions` inmutable salvo cascada. Borrar el espacio completo limpia todo sin abortar.
  - Roles: `editor`/`viewer` no emiten ni revocan. El equipo no puede pasar una pieza de `aprobacion_cliente` a `aprobada`.
- **Contratos y reglas estáticas:** esquemas Zod con casos límite (token de 42/44 caracteres, nombre con caracteres de control, `cambios` sin comentario). Regla nueva en `boundaries-report.mjs`: los archivos de `app/(aprobacion)/**` y `app/api/aprobacion/**` no pueden importar `server/composition/auth` ni `next/headers` `cookies`. Prueba de `security-headers` para las cabeceras de §4.
- **Evidencia observable:** smoke HTTP de `ver`, `decision` y `media` (sin `Set-Cookie`, cabeceras exactas, `404` uniforme, `206` con `Range`, firma alterada → `403`, firma caducada → `403`). `build:vinext < 3 MiB` gzip. Recorrido real en `390 px` y `1440 px`, claro y oscuro: el equipo envía 2 piezas; el cliente, sin sesión, aprueba una y pide cambios en otra; el equipo ve ambas en `/hub` y `/contenido`, edita la aprobada y comprueba que vuelve a `revision`.

## Plan de entregas

1. **PR 1 (docs, este PR):** ADR 0018, índice de ADRs y PRD.
2. **PR 2 (`riesgo:normal`):** dominio (constantes, transiciones, `canClientDecide`, actores), contratos Zod y pruebas puras.
3. **PR 3 (`riesgo:alto`), en dos partes:**
   - **3a:** migración `0009_client_approval.sql`, esquema Drizzle y pruebas D1 de cada invariante SQL.
   - **3b:** repositorios de equipo y público, con sus pruebas D1.

   La migración corrige dos puntos de §3:
   - `approval_links.brand_id` no usa `ON DELETE SET NULL`. En una clave compuesta también pondría `workspace_id` a NULL y el borrado abortaría. Lo sustituye un trigger `BEFORE DELETE ON brands`.
   - En una agencia, una pieza con historial de aprobación no se puede privatizar (`piece_has_client_approval_history`). Si su autor saliera (NV-1), el `ON UPDATE CASCADE` rompería la clave hacia el enlace.

   Además, la base hace cumplir la máquina de estados (`client_approval_requires_link`, `client_decision_required`): sin decisión del cliente, ningún camino de escritura saca una pieza de `aprobacion_cliente` hacia `aprobada` o `borrador`.

   **«Aprobada por el cliente» es la columna `content_pieces.client_approved`, no el historial.** Solo la base la enciende, en `aprobacion_cliente → aprobada` tras la decisión del cliente. La apaga en cuanto cambia lo que vio el cliente (título, copy, canal, marca o medios, incluido su orden) o cuando la pieza sale de `aprobada` hacia algo distinto de `publicada`. El historial de eventos solo se muestra y nunca decide nada. La UI, la exportación y el `/hub` leen la columna, e `isClientActor` solo etiqueta eventos.

   Tras seis revisiones independientes de #400 se añadieron estas defensas:
   - **Fechas y revocación estrictas en SQL:** los `CHECK` de fechas ISO 8601 usan `IS` (en SQLite `NULL = x` pasa un `CHECK`), `julianday(...) IS NOT NULL` y cronología de `revoked_at >= created_at` con validación de `owner`/`admin` vivo para `revoked_by`.
   - **Procedencia de los actores y estado `client_approved`:** un evento `cliente:<id>` solo refleja una decisión real aplicada, uno `sistema:aprobacion_invalidada` exige pieza en `revision` tras aprobación real del cliente sin superar su conteo ni contradecir el último evento `status`, y `client_approved` no se puede encender ni apagar a mano sobre `aprobada`.
   - **Medios y marcas:** reordenar medios rompe la aprobación; `approval_links.brand_id` no se puede desvincular con piezas pendientes ni mezclar marcas en el mismo enlace; las piezas heredadas pre-0009 en `aprobacion_cliente` no pueden pasar a `aprobada`/`borrador` sin decisión real.
   - **Sin `OR REPLACE` / `REPLACE INTO`:** bloqueado en las tablas nuevas, en `content_pieces` (`INSERT OR REPLACE` y `UPDATE OR REPLACE ... SET id`), en `content_piece_events` y en todo el código de producción y migraciones mediante la regla 7 de `boundaries-report.mjs`.
   - **Compatibilidad con `D1ContentRepository`:** la ruptura conserva `updated_at` cuando el `UPDATE` ya lo fijó (preservando eventos `status`/`assigned`) y `updatePiece` relee la fila tras `AFTER UPDATE` dentro del mismo batch.
4. **PR 4 (`riesgo:alto`):** servicios, endpoints públicos, acciones del equipo, cabeceras en el middleware, Turnstile, `APPROVAL_LIMITER`, medios firmados, regla de fronteras y exportación.
5. **PR 5 (`riesgo:normal`):** UI del equipo («Enviar a aprobación», estado y revocación en `/contenido`, aviso de cambios pedidos en `/hub`) y página pública `/aprobar` móvil primero, con evidencia visual.

## Consecuencias y trade-offs

- **Gana:** el salto `revision → aprobacion_cliente → aprobada | borrador` deja rastro auditable de quién aprobó qué y cuándo. El cliente decide sobre contenido congelado, y una edición posterior rompe la aprobación desde SQL, no solo desde la UI. Sin dependencias nuevas.
- **Costos aceptados:**
  - **Nombre declarado, no identidad verificada:** cualquiera con el enlace puede decidir con el nombre que escriba. Es el mismo modelo de «quien tiene el enlace» que el PRD pide. La firma electrónica es un no-objetivo. La UI lo dice («Tu nombre quedará registrado con tu decisión»).
  - **Actor con prefijo en `content_piece_events`:** `actor_id` deja de ser siempre un ID de usuario. Los lectores del historial (`describirEvento`, exportación) deben tratar `cliente:` y `sistema:` explícitamente. Se cubre con pruebas y con el helper `isClientActor`.
  - **Enlace vencido no devuelve las piezas solas:** quedan en `aprobacion_cliente` (con medios protegidos) hasta que el equipo las retire o reenvíe. `/hub` lo marca como «Aprobación vencida». Una limpieza automática con Cron Trigger se evalúa si genera fricción real.
  - **Dependencia de Workers Paid:** sin el binding de Rate Limiting, el portal no se activa en producción.
  - **Excepción `personal`:** permite enviar piezas `private` del propio `owner` solo en espacios de un miembro, donde no hay nadie de quien ocultarlas. Si un espacio `personal` pudiera convertirse en `agency` en el futuro, ese cambio deberá revocar los enlaces vivos.
- **Fuera de alcance:** cuentas de cliente, dominio propio o *white-label*, firma electrónica, aprobaciones multietapa, envío por correo (v1.1 sobre `EmailPort`), comentarios del cliente por línea y publicación automática ([ADR 0019](../producto/PRD.md)).
