# Plan de Auditoría de Seguridad — Arquitectura Cloudflare (pre-clientes de pago)

Fecha de preparación: diciembre de 2026.
Alcance: plataforma 100 % Cloudflare según [ADR 0015](../adr/0015-arquitectura-cloudflare.md) (`Cloudflare Workers` + `vinext` + `D1` + `TenantDb` + `Better Auth` + `R2` + `Turnstile` + `WAF`).

> **Propósito:** sustituir las suposiciones de Supabase/Postgres/Vercel de [auditoria-run-2.md](./auditoria-run-2.md) por una corrida focalizada y verificable sobre el stack Cloudflare real, antes de incorporar clientes de pago en `https://hubly.mx`.

## 1. Conciliación de las 12 pistas de `auditoria-run-2.md`

| # | Pista original (`run-2`) | Estado en arquitectura Cloudflare | Evidencia / acción pendiente |
|---|---|---|---|
| NV-1 | Miembro solo-agencia pierde privados al ser removido | **Cerrada en D1** | `D1WorkspaceRepository.removeMember` (`packages/db/src/repositories/d1-core.ts`) crea espacio personal y reubica notas/pendientes privados en un solo `binding.batch()` atómico. |
| NV-2 | Propiedad del correo en invitaciones depende de `enable_confirmations` en panel de Supabase | **Cerrada por diseño** | Better Auth fija `requireEmailVerification: true` en código (`apps/web/src/server/composition/better-auth.ts`) y `acceptInvitation` exige `u.email_verified = 1` en SQL. |
| NV-3 | Workflow de migraciones a producción aceptaba `main` | **Cerrada en código; verificar entorno en Fase 6** | `.github/workflows/d1-produccion.yml` exige `refs/heads/produccion`, `sha_simulado` de 40 hex y revisores en el entorno `production`. Falta crear la rama `produccion` y su protección al ejecutar Fase 6. |
| NV-4 | Políticas de avatares por carpeta en Supabase Storage | **Cerrada por diseño** | Bucket R2 privado sin listado público; el servidor opera únicamente la clave determinista `userAvatarKey(userId)` vía `/api/media/avatars/[userId]`. |
| NV-5 | Reservas abandonadas acumulan huérfanos en `quarantine/` | **Mitigación operativa en Fase 6** | Configurar regla Object Lifecycle de 24 h sobre el prefijo `quarantine/` en `hubly-media-dev` y `hubly-media-prod` (`wrangler r2 bucket lifecycle add`) y verificar borrado automático. |
| NV-6 | Reinvitar un correo con invitación `admin` vencida bloquea al `admin` por índice único | **Abierta en D1 (baja severidad, fail-closed)** | `packages/db/src/repositories/d1-core.ts` (`createInvitationWithTokenHash`) restringe el `UPDATE` previo de vencidas a `role IN ('editor', 'viewer')` frente al índice único `workspace_invitations_active_email_idx` (`packages/db/migrations/0001_initial_d1.sql`). Sin escalada de privilegio; evaluar remediación menor en un PR futuro. |
| NV-7 | `note.content` sin tope y dashboard/export sin paginación | **Remediada en PR #343** | Límite `MAX_NOTE_CONTENT_LENGTH = 50_000`, paginación con `LIMIT`/`OFFSET` en notas/dashboard/export y `ExportLimitExceededError`. Evaluar `CHECK(length(content) <= 50000)` en una migración D1 posterior (`riesgo:alto`). |
| NV-8 | Fan-out de correo GoTrue pre-auth sin tope y alcanzable por anon key | **Mitigada por diseño + WAF Fase 6** | Desaparece el endpoint público de GoTrue; `/api/auth/[...all]` restringe `POST` directos a `sign-out` y `update-user`, y los flujos pre-auth pasan por Server Actions con Cloudflare Turnstile fail-closed. Completar con reglas Rate Limiting en [borde-cloudflare.md](./borde-cloudflare.md). |
| NV-9 | Piloto del chat solo en capa app (exposición PostgREST) | **Cerrada por diseño** | No existe PostgREST ni clave pública de BD; el cliente D1 está confinado al Worker (`d1-client-cerrado`) y toda entrada pasa por `isChatEnabled()`. |
| NV-10 | `.claude/` fuera de `.gitignore` | **Cerrada en repo; confirmar Push Protection** | `.claude/` ya está en `.gitignore`. Confirmar GitHub Push Protection y Secret Scanning activos en la configuración del repositorio. |
| NV-11 | `?error=` sin `Object.hasOwn` en `/login` | **Cerrada** | `LoginScreen.tsx` valida `Object.hasOwn(LINK_ERRORS, code)`. |
| NV-12 | Interpolación de `workspaceId` sin validar en errores/logs | **Remediada en PR #343** | Mensajes fijos sin `workspaceId` interpolado en `UnauthorizedWorkspaceError` y `apps/web/src/server/composition/index.ts`; saneamiento de caracteres de control/CRLF. |

Otras recomendaciones de endurecimiento de `run-2` §4 ya resueltas en el árbol actual:
- `isSameOriginRequest` y `isJsonContentType` centralizados en `apps/web/src/server/composition/http.ts`.
- `escapeLikePattern` aplicado a búsquedas de notas en `packages/db/src/repositories/d1-core.ts`.
- `signOutAction` limpia la cookie `hubly_ws` en un bloque `finally` (`apps/web/src/actions/auth.ts`).
- `normalizeDisplayName` elimina caracteres de control y bidi (`apps/web/src/server/composition/email-link.ts`).
- CSP con nonce por petición y cabeceras globales endurecidas implementadas en PR #344 (`apps/web/src/security-headers.ts`).

## 2. Matriz de cobertura para la auditoría Cloudflare (`run-3`)

La corrida deberá auditar las 6 superficies reales del nuevo stack antes de aceptar clientes de pago:

### 2.1 D1, `TenantDb` y atomicidad en `binding.batch()`
- Confirmar que la regla `d1-client-cerrado` (`packages/config/dependency-cruiser.cjs`) impide importar el cliente D1 fuera de `packages/db/src/tenant-db.ts` y pruebas.
- Revisar todas las mutaciones en `packages/db/src/repositories/d1-core.ts` y el repositorio D1 de chat (`packages/db/src/repositories/d1-chat`, comandos y adjuntos) buscando ventanas TOCTOU si un rol cambia o un miembro es removido en paralelo.
- Verificar aislamiento estricto de `visibility = 'private'` frente a miembros del mismo workspace en notas, pendientes, vinculación `todo.noteId`, exportación y búsqueda `LIKE`.
- Validar cuotas del chat (`chat_quotas`), idempotencia por `retry_key` y que NV-6 quede documentada o resuelta antes de abrir invitaciones a múltiples administradores.

### 2.2 Better Auth sobre D1 y frontera `/api/auth/[...all]`
- Comprobar el comportamiento en `workerd` real (donde `process.env.NODE_ENV` puede quedar indefinido en runtime si no se inyecta): cookies `HttpOnly`, `Secure` y `SameSite`, secretos vía `cfEnv` (`mergeRuntimeEnv`) y fail-closed si falta `BETTER_AUTH_SECRET`, `SITE_URL` o `TURNSTILE_SECRET_KEY`.
- Auditar `apps/web/src/app/api/auth/[...all]/route.ts`: lista blanca de `POST` directos (`sign-out`, `update-user`), normalización de rutas (sin bypass por `%2f`, `//`, `..`, mayúsculas) y bloqueo de open redirects en `finalizeEmailLinkResponse`.
- Verificar que todos los flujos pre-auth (registro, inicio con contraseña, magic link, reenvío de verificación) validen Cloudflare Turnstile en servidor con `cf-connecting-ip`, acción esperada y `TURNSTILE_ALLOWED_HOSTNAMES` (rechazando `*.workers.dev`).

### 2.3 Almacenamiento privado en R2 y saneamiento binario
- Confirmar que tanto `hubly-media-dev` como `hubly-media-prod` permanecen 100 % privados (sin dominio público R2 ni `r2.dev`).
- Verificar la regla de ciclo de vida de 24 h sobre `quarantine/` en ambos buckets y confirmar borrado efectivo tras 24 h con un objeto de prueba.
- Auditar `apps/web/src/server/composition/chat-attachments.ts`, `wallpaper-image.ts`, `profile.ts` y el adaptador de almacenamiento (`packages/integrations/src/storage`):
  - verificación por firmas mágicas reales (no solo `Content-Type` declarado),
  - bloqueo de PDF con contenido activo (`/JavaScript`, `/JS`, `/OpenAction`, `/AA`, `/Launch`, `/ObjStm`),
  - servicio exclusivo same-origin autenticado con `X-Content-Type-Options: nosniff` y `Content-Disposition` seguro,
  - redacción de credenciales S3 en errores de firma SigV4.

### 2.4 Cabeceras de seguridad, CSP y borde de Cloudflare
- Inspeccionar respuestas reales en `https://hubly.mx` y en el entorno preview (`preview.hubly.mx`):
  - `Content-Security-Policy` con `nonce-...` único por petición, sin `unsafe-eval`, compatible con `vinext` RSC y widget de Turnstile (`https://challenges.cloudflare.com`),
  - cero errores CSP en consola durante login, registro, hub, chat, subida de avatar/fondo y adjuntos,
  - `Strict-Transport-Security` inicial (`max-age=86400`) y plan para activar `HUBLY_HSTS_HARDENED=true` (`max-age=31536000; includeSubDomains`) tras confirmar todos los subdominios HTTPS,
  - `X-Robots-Tag: noindex, nofollow` y protección Cloudflare Access en previews,
  - WAF Managed Rules, Rate Limiting Rules y SSL Full (Strict) conforme a [borde-cloudflare.md](./borde-cloudflare.md).

### 2.5 Límites de runtime en Workers y resiliencia anti-DoS
- Perfilar tiempo de CPU real en `https://hubly.mx` (Workers Logs / Traces) en los dos caminos más costosos:
  1. Registro e inicio de sesión con contraseña (`scrypt` de Better Auth).
  2. Subida y saneamiento de imagen cercana al tope (~5 MB).
- Si alguno se aproxima al límite de 10 ms de CPU del plan Workers Free o dispara `Error 1102`, activar **Workers Paid ($5/mes)** antes de abrir el producto a usuarios externos.
- Confirmar que `observability.redact_query_string: true` oculta tokens de verificación en trazas y logs de Workers.

### 2.6 Cadena de suministro, CI/CD y gobierno de producción
- Confirmar branch protection en `main` y `produccion`, entorno `production` limitado únicamente a `produccion` con aprobador humano obligatorio y GitHub Push Protection activo.
- Confirmar que la política de scripts de compilación en `pnpm-workspace.yaml` está acotada al mínimo indispensable y que las acciones de `.github/workflows/*.yml` permanecen fijadas por SHA de 40 caracteres.
- Verificar el retiro de Vercel y Supabase tras completar la ventana de rollback de 7 días para eliminar superficie de credenciales o webhooks heredados.

## 3. Protocolo de ejecución y criterios de salida

1. **Cuándo ejecutar:** inmediatamente después de completar el cutover a `https://hubly.mx` (Fase 6) y **antes** de incorporar el primer cliente de pago.
2. **Entorno de pruebas:** pruebas destructivas o de carga únicamente contra `hubly-dev` / `preview.hubly.mx` con cuentas dummy; en `https://hubly.mx` únicamente verificación de cabeceras, smoke autenticado propio, trazas de CPU y comprobaciones de solo lectura.
3. **Criterios de salida para clientes de pago:**
   - 0 hallazgos `Crítico` o `Alto` abiertos.
   - Regla de ciclo de vida 24 h en `quarantine/` comprobada en `hubly-media-prod`.
   - CPU de auth con contraseña y subida de adjuntos/imágenes validada sin `Error 1102` (en Free o ya promovido a Workers Paid).
   - Cabeceras CSP + HSTS + WAF + Access en previews verificadas sobre respuestas reales.
   - Todo ajuste que toque auth, D1/migraciones, R2, tokens, CI o dependencias (`riesgo:alto`) revisado y aprobado por un revisor de Claude lanzado por el dueño.
