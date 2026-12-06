# Activación del piloto de chat (Cloudflare Workers + D1 + R2)

Guía operativa para activar, verificar y desactivar el piloto del chat interno de agencia ([ADR 0010](../adr/0010-chat-interno-de-agencia.md), [ADR 0012](../adr/0012-chat-agencia-2.md), [ADR 0015](../adr/0015-arquitectura-cloudflare.md)) sobre `hubly.mx`.

## Antes de abrir acceso

1. Validar Equipo y Chat con dos cuentas sintéticas en una agencia de prueba contra D1 local (`pnpm test`), comprobando aislamiento multi-tenant, visibilidad de notas/pendientes privados, bloqueo de escritura para `viewer` y exportación exclusiva del `owner`.
2. Confirmar que todos los PRs que toquen auth, `TenantDb`/permisos, migraciones o CI cuenten con CI en verde, revisión independiente en clon limpio y APROBADO del revisor de Claude lanzado por el dueño ([AGENTS.md](../../AGENTS.md)).
3. Confirmar que los prerrequisitos de producción en Cloudflare y GitHub están listos según [`despliegue-cloudflare.md`](despliegue-cloudflare.md):
   - Rama `produccion` protegida y entorno GitHub `production` con revisor obligatorio y despliegues limitados exclusivamente a `produccion`.
   - Secretos `CLOUDFLARE_API_TOKEN` (D1 Edit) y `CLOUDFLARE_ACCOUNT_ID` cargados en el entorno `production` de GitHub.
   - Bucket R2 `hubly-media-prod` creado con la regla *Object Lifecycle* de 24 h sobre el prefijo `quarantine/` y sin acceso público directo.

## Aplicación y verificación

1. Comprobar que `HUBLY_CHAT_PILOT_WORKSPACE_IDS` está **vacía** en el Worker de producción `hubly-web-prod` (`env.production`). Publicar con un PR `main → produccion` (merge commit, [ADR 0013](../adr/0013-rama-produccion.md)). El chat queda desplegado pero cerrado para todas las agencias.
2. Lanzar el workflow **Migraciones de D1 en producción** ([`.github/workflows/d1-produccion.yml`](../../.github/workflows/d1-produccion.yml)) sobre `produccion` con `aplicar = false`. Tras aprobar el entorno `production`, revisar que las migraciones de chat (`0002_chat_d1.sql` y `0003_user_avatar_updated_at.sql`) aparecen como pendientes (o ya aplicadas) y anotar el SHA completo de 40 caracteres.
3. Si hay migraciones pendientes, repetir el workflow sobre el mismo SHA con `aplicar = true` y `sha_simulado = <SHA de 40 hex>`, aprobar y confirmar que Wrangler reporta `No migrations to apply!`.
4. Habilitar el piloto **solo para una agencia de prueba inicial** añadiendo su UUID en la variable de entorno de servidor `HUBLY_CHAT_PILOT_WORKSPACE_IDS` del Worker `hubly-web-prod` (lista separada por comas en Cloudflare Dashboard → Workers & Pages → `hubly-web-prod` → Settings → Variables and Secrets, o mediante nueva publicación controlada).
5. Verificar en `https://hubly.mx` desde laptop y teléfono con dos sesiones sintéticas de esa agencia:
   - Nombres, avatares privados desde `/api/media/avatars/[userId]` y estado de presencia.
   - Envío en canal y directo, respuestas en línea, hilos, reacciones, menciones, indicador «escribiendo» (≤ 3 s) y estado de lectura sincronizado (objetivo de entrega < 5 s con pestaña visible).
   - Adjuntos privados de imagen y PDF vía `/api/chat/attachments` (cuarentena `quarantine/` → saneado binario → commit en R2 `hubly-media-prod`) sin error `1102` en CPU.
   - Bloqueo de escritura para `viewer` y exportación exclusiva del `owner` (canales + directos propios, nunca directos ajenos).
6. Registrar el resultado de la prueba en el issue de seguimiento (#153) usando únicamente métricas agregadas (tiempos y códigos HTTP), nunca texto de mensajes ni identificadores reales de cuentas.

## Desactivación inmediata

Vaciar `HUBLY_CHAT_PILOT_WORKSPACE_IDS` (o retirar el UUID de la agencia afectada) en `hubly-web-prod` y aplicar el cambio. Las rutas `/chat`, `/api/chat`, `/api/chat/attachments` y los accesos de navegación cierran de inmediato (fail-closed) conservando el historial intacto en D1 (`hubly-prod`) y R2 (`hubly-media-prod`). Antes de reactivar, repetir las pruebas de acceso y aislamiento en la agencia de prueba.
