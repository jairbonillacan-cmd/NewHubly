# PRD oficial de Hubly (NewHubly)

Estado: Vivo (fuente de verdad funcional)
Última verificación contra código: 2026-12-08 (`main` con ADR 0017 Módulos 2.1–2.4 y ADR 0018 Módulo 3.1; producción `e884cc6` en `hubly.mx`)
Documentos rectores: [Constitución](../CONSTITUCION.md) · [Visión y voz](vision.md) · [Inventario de necesidades](inventario.md) · [Plan técnico](../PLAN.md) · [ADRs](../adr/README.md) · [Despliegue Cloudflare](../operacion/despliegue-cloudflare.md)

> **Regla de gobernanza:** este PRD define **qué** construimos, **para quién** y **cuándo está hecho**. Nunca sustituye a la [Constitución](../CONSTITUCION.md) ni a un ADR. Cualquier entrega que toque arquitectura, tablas/migraciones D1, permisos/`TenantDb`, tokens o rutas públicas, almacenamiento R2, colas/workflows, pagos, webhooks o integraciones externas exige **Issue + ADR aprobado antes del PR de implementación** (`riesgo:alto`, [ADR 0016](../adr/0016-reglas-agiles-corrections-as-code.md)).

---

## 1. Resumen ejecutivo y posicionamiento

**Hubly es un espacio de trabajo para marketing.** Reúne ideas, pendientes, piezas de contenido, marcas y colaboración del equipo alrededor de una sola pregunta en cada pantalla: **«¿qué sigue y quién lo tiene?»** ([Constitución](../CONSTITUCION.md)).

### Dos perfiles, un solo producto

Alineado a [docs/producto/vision.md](vision.md):

- **Tu marca:** personas, creadores y negocios que operan su propio marketing (a menudo sin equipo). Entran a `/hub`, capturan ideas y pendientes, organizan sus piezas y solo activan herramientas extra cuando las necesitan.
- **Tu agencia:** agencias y equipos que llevan varias marcas, clientes y colaboradores. Crean espacios `agency` con roles (`owner`, `admin`, `editor`, `viewer`), separan borradores privados de trabajo compartido, revisan en equipo y entregan a clientes por enlace sin cuenta.

**Principios irrenunciables del producto:**

1. **La complejidad sigue a la necesidad:** nadie elige un «tipo de cuenta» irreversible al registrarse; quien lleva una marca no ve roles, clientes ni permisos hasta que abre o se une a una agencia.
2. **La pieza es la columna vertebral:** ciclo auditable `idea → borrador → revisión interna → aprobación del cliente → programada → publicada → medida`.
3. **Nada se simula:** si una capacidad no funciona de verdad con datos reales, aparece claramente como «Próximamente» o no aparece. Sin modo demo con datos falsos ni métricas inventadas.
4. **Código propio, referencias UX/UI y portabilidad real:** código y marca propios sobre `@hubly/ui` (pudiendo basarse en referencias de UX/UI autorizadas por el dueño, [Constitución #4](../CONSTITUCION.md)) y exportación real (JSON, Markdown e ICS según módulo) para que los datos pertenezcan siempre al cliente.

### Estrategia de empaquetado y `/precios`

- **Estado vigente:** `/precios` permanece en **«Próximamente»** (sin importes ni cobros) hasta cerrar la **Fase 3** (portal de aprobación del cliente + publicación durable en Meta). Antes de cobrar, se actualizarán las etiquetas desfasadas de `/precios` para reflejar lo que ya existe hoy en producción.
- **Estructura objetivo (a formalizar en ADR de Stripe en Fase 6):** un solo producto con 2 carriles de uso en 3 niveles (sin importes cerrados todavía):
  - **Personal (Tu marca):** 1 espacio personal, 1 marca, cuota base de almacenamiento R2 e IA.
  - **Equipo:** 1 agencia con límites por asientos, marcas activas, medios R2 e IA.
  - **Agencia:** múltiples marcas/clientes, portales de aprobación sin cuenta, publicación programada y reportes mensuales.

---

## 2. Mapa de estado real del producto (fuente de verdad)

Verificado contra `apps/web/src/app/`, `packages/db/src/schema-d1.ts` (`30` tablas, migraciones `0001`–`0009`), `packages/domain/` y `packages/application/`.

| Capacidad / Ruta | Estado real | Qué existe hoy en código y producción (`hubly.mx`) | Bandera / ADR |
|---|---|---|---|
| Infraestructura Cloudflare (`hubly.mx`) | `Disponible en producción` | Workers (`vinext`, `~960 KiB` gzip < `3 MiB`), D1 `hubly-prod` (`23` tablas, `0001`–`0006`), R2 `hubly-media-prod`, Resend, Turnstile, WAF y Rate Limiting. Pendiente operativo: subir a **Workers Paid (`$5/mes`)** antes de usuarios externos (CPU p90 = `125 ms`, máx. `362 ms`) y conectar **Workers Builds**. | [ADR 0015](../adr/0015-arquitectura-cloudflare.md), [despliegue](../operacion/despliegue-cloudflare.md) |
| Web pública y legal (`/`, `/precios`, `/privacidad`, `/terminos`) | `Disponible en producción` | Landing completa con bloque «Lo que viene», páginas legales y `/precios` sin montos («Próximamente») con capacidades de Equipo marcadas como disponibles. | [vision.md](vision.md) |
| Auth, sesión y perfil (`/login`, `/registro`, `/invitacion`, `/api/auth/[...all]`, `/api/media/avatars/[userId]`) | `Disponible en producción` | Better Auth sobre D1 con cookies `HttpOnly`, enlace mágico + correo/contraseña, Turnstile en servidor, `display_name`, presencia (`online`/`away`/`dnd`) y avatar privado en R2 con limpieza binaria. | [ADR 0015](../adr/0015-arquitectura-cloudflare.md), [ADR 0008](../adr/0008-fondo-propio-storage-privado.md) |
| Hub — Hoy, notas y apariencia (`/hub`, `/api/media/wallpaper`) | `Disponible en producción` | Pendientes (Hoy, Próximos, Sin fecha, Hechos, vencidos arriba, captura rápida en una línea, vínculo a nota), notas con concurrencia optimista (`version`), privacidad `private`/`workspace`, paleta `Ctrl+K`, 21 fondos + fondo propio en R2, tema claro/oscuro y exportación JSON/MD. | [ADR 0003](../adr/0003-multi-tenancy.md), [ADR 0008](../adr/0008-fondo-propio-storage-privado.md), [ADR 0014](../adr/0014-ilustraciones-de-fondo-generadas-con-ia.md) |
| Hub como tablero y Notas dentro del Hub (`/hub`, `/hub/notas`) | `Implementado en main (pendiente publicación)` | `/hub` es un tablero: saludo, resumen del día accionable (para hoy, vencidos, piezas de la semana y notas), pendientes con piezas y respuestas de clientes, y tarjetas de notas recientes, avance de la semana y enfoque. Las notas son una vista propia dentro del Hub (`/hub/notas`) con lista buscable (sin acentos ni mayúsculas), fijadas, archivadas aparte y editor con autoguardado; en el teléfono el editor usa su selector. El modo enfoque deja solo los pendientes y el lienzo libre sigue igual. | Sin bandera · PR «feat(hub): tablero del Hub y Notas como vista dentro del Hub» |
| Bienvenida inicial y Onboarding 60 s (`/hub?bienvenida=1`) | `Implementado en main (pendiente publicación)` | Onboarding accionable de hasta 3 pasos (`Tu marca` vs. `Tu agencia` → primera marca → primera pieza o pendiente real en D1) más variante corta para personas invitadas (`/hub?bienvenida=invitacion`), descartable en cualquier momento y persistido de forma monotónica en `user_preferences.onboarding_completed_at` (`0008`). | Módulo 2.4 · Issue #387 |
| Agencias, roles e invitaciones | `Disponible en producción` | Espacios `personal` y `agency` (máx. `10` agencias por `owner`), 4 roles (`owner`/`admin`/`editor`/`viewer`), protección del último `owner`, invitaciones con token hasheado (cupo `20`, TTL ≤ `7` días reforzado en SQL `0006`). | [ADR 0007](../adr/0007-roles-invitaciones-y-visibilidad-agencia.md), [ADR 0015](../adr/0015-arquitectura-cloudflare.md) |
| Calendario editorial (`/calendario`, `/api/contenido`) | `En piloto (flag de workspace)` | Vistas mes/semana/lista, creación/edición de piezas, filtros, historial inmutable (`content_piece_events`), reprogramación DnD/teclado con deshacer, 6 estados activos (`idea`, `borrador`, `revision`, `aprobacion_cliente`, `aprobada`, `publicada`; el esquema ya reserva `programada` y `medida`), triggers de coherencia (`0005`) y exportación JSON/MD/ICS. | `HUBLY_CONTENT_PILOT_WORKSPACE_IDS` · [ADR 0011](../adr/0011-marcas-piezas-y-calendario-editorial.md) |
| Marcas y clientes (`/clientes`) | `En piloto (flag de workspace)` | CRUD de marcas por espacio (`name`, `color`, `visibility`, `archived_at`), conteo de piezas por marca y protección en D1 contra asignar piezas nuevas a marcas archivadas (`0005`). | `HUBLY_CONTENT_PILOT_WORKSPACE_IDS` · [ADR 0011](../adr/0011-marcas-piezas-y-calendario-editorial.md) |
| Chat interno de agencia (`/chat`, `/chat/sin-leer`, `/api/chat`, `/api/chat/attachments`) | `En piloto (flag de workspace)` | Solo espacios `agency`: canales, directos, hilos, respuestas, reacciones, menciones, «escribiendo», cuotas, adjuntos privados R2 en cuarentena con limpieza EXIF y exportación exclusiva del `owner`. Sondeo autenticado (`2–3 s`). | `HUBLY_CHAT_PILOT_WORKSPACE_IDS` · [ADR 0010](../adr/0010-chat-interno-de-agencia.md), [ADR 0012](../adr/0012-chat-agencia-2.md) |
| Compositor de contenido, medios R2 e integración `/hub` (`/contenido`, `/api/media/brands`, `/hub`) | `En piloto en main (pendiente publicación)` | Compositor `/contenido` (`body`, concurrencia optimista `version`/409, comentarios internos, readiness de aprobación), biblioteca privada de medios por marca sobre R2 con reserva/cuarentena/saneado binario y streaming `Range`/`206`, bloque «Piezas para hoy y en revisión» y pendientes vinculados a marca/pieza en `/hub` (`0007`, 27 tablas). | `HUBLY_CONTENT_PILOT_WORKSPACE_IDS` · [ADR 0017](../adr/0017-compositor-contenido-medios-r2-y-hub.md) (Issue #379) |
| Reportes con datos reales (`/reportes`) | `Próximamente (placeholder en UI)` | Ruta `/reportes` muestra «Próximamente». Sin ingesta de métricas ni vistas construidas. | Fase 4 (ADR pendiente) |
| Anuncios (`/anuncios`) | `Próximamente (placeholder en UI)` *(aplazado Fase 5+)* | Ruta `/anuncios` muestra «Próximamente». Aplazado hasta consolidar publicación orgánica y reportes reales. | Fase 5+ (ADR pendiente) |
| Portal de aprobación del cliente sin cuenta (`/aprobar`, `/api/aprobacion/*`, `/contenido`, `/hub`) | `En piloto en main (pendiente publicación)` | Enlaces por marca con token solo en el fragmento y guardado como hash (`0009`), caducidad 1–14 días y revocación; portal público móvil primero para aprobar o pedir cambios sin cuenta (medios firmados, rate limit); en `/contenido`, «Enviar a aprobación», estado de cada enlace, respuestas del cliente, revocar y retirar; en `/hub`, aviso «Respuestas de clientes» con cambios pedidos y enlaces vencidos. | `HUBLY_CONTENT_PILOT_WORKSPACE_IDS` · [ADR 0018](../adr/0018-portal-aprobacion-cliente.md) (Issue #390, PR #400–#409) |
| Programación y publicación durable (Meta) | `No iniciado / Descartado` *(No iniciado — Fase 3)* | El valor de estado `programada` ya existe en D1, pero no hay conectores OAuth, Workflows ni Queues. | Pendiente **ADR 0019** |
| IA para textos, salud de cuentas, Stripe | `No iniciado / Descartado` *(No iniciado — Fases 4–6)* | Sin código; reservados para Fases 4–6 tras cerrar el núcleo de contenido y publicación. | ADRs pendientes |
| Social Link Page (`/@usuario`, issues `#262`/`#263`) | `No iniciado / Descartado` *(Congelado fuera de Fases 2–3)* | Propuesto en nov 2026 sobre Postgres/RLS (con número «ADR 0015» hoy ocupado por Cloudflare). Fuera del ciclo central de la pieza; solo se reevalúa tras Fase 3 con ADR nuevo sobre D1/`TenantDb`/R2. | Congelado |
| Modo demo sin auth, puntos/logros, IA fija, widgets decorativos, publicar a mano como único camino | `No iniciado / Descartado` *(Descartado)* | Descartados de forma permanente por [Constitución](../CONSTITUCION.md) e [inventario.md](inventario.md). | Permanente |

---

## 3. Módulos y requisitos funcionales por fase

### Convención de roles (`WorkspaceRole`)

- **`personal`:** el único miembro tiene rol `owner`; todo lo que crea es privado a su espacio (sin selector de equipo ni permisos visibles).
- **`agency`:** 4 roles (`owner`, `admin`, `editor`, `viewer`). Regla de visibilidad heredada de [ADR 0007](../adr/0007-roles-invitaciones-y-visibilidad-agencia.md) y [ADR 0011](../adr/0011-marcas-piezas-y-calendario-editorial.md): los elementos `private` solo los lee y edita su autor (nunca pueden asignarse a otra persona ni vincularse a una pieza `workspace`).

---

### Bloque inmediato — Consolidación de Fase 2

Secuencia de entrega recomendada: **2.1 `/contenido` + 2.2 Biblioteca de medios R2** → **2.3 Integración en `/hub`** → **2.4 Onboarding 60 s** → **2.5 Graduación de pilotos a GA**.

#### Módulo 2.1 — `/contenido`: compositor y editor completo de piezas

- **Problema que resuelve:** hoy `/calendario` permite programar y mover piezas con título y `brief` corto, pero el equipo sigue redactando el copy final, revisando variaciones por red y comentando ajustes en documentos o chats externos. `/contenido` concentra la producción real de cada pieza para responder «en qué estado va, qué le falta y quién la tiene».
- **Quién puede hacer qué:**
  - `owner` / `admin`: ver piezas `workspace` y sus propias `private`; crear, editar, mover de estado según máquina permitida, comentar, asignar responsable, archivar y eliminar piezas `workspace` (y sus `private`).
  - `editor`: ver piezas `workspace` y sus propias `private`; crear, editar, mover de estado y comentar en piezas `workspace` (y sus `private`); eliminar solo sus propias piezas.
  - `viewer`: solo lectura de piezas `workspace` y sus comentarios; no edita, no cambia estado ni comenta.
  - `personal` vs. `agency`: en `personal` se ocultan los controles de visibilidad, asignación a terceros y comentarios de revisión interna; el editor ofrece el mismo espacio limpio de redacción y previsualización por canal.
- **Flujo principal y casos borde:**
  - Lista/tablero filtrable por marca, estado, canal, campaña y responsable + vista de detalle/compositor de pieza con: título, copy principal por canal (con contador de caracteres real según canal elegido), notas internas/brief, checklist mínimo de producción, adjuntos de la biblioteca de la marca (Módulo 2.2), comentarios internos con menciones a miembros del espacio e historial auditable de transiciones (`content_piece_events`).
  - *Casos borde:* concurrencia optimista (`version` en `content_pieces` para no pisar copy editado por dos personas); intento de publicar o aprobar pieza sin copy ni medio (bloqueo con mensaje claro); marca archivada (permite editar piezas existentes pero impide mover a otra marca archivada); privatizar pieza (desvincula responsable ajeno y rechaza si tiene comentarios/flujos compartidos activos).
- **Criterios de aceptación verificables:**
  - Pruebas D1 locales (`@cloudflare/vitest-plugin`): aislamiento cross-tenant en piezas, comentarios y versiones; validación de permisos para los 4 roles; rechazo por conflicto de versión (`409`); registro atómico en `content_piece_events` vía `db.batch()`.
  - Contratos Zod en `@hubly/contracts` para límites de copy/campos y transiciones válidas en `@hubly/domain`.
  - Smoke UI en `1440 px` y `390 px` (claro y oscuro): crear pieza desde `/contenido`, redactar copy, adjuntar medio, pasar `idea → borrador → revision → aprobada` y verla reflejada en `/calendario`.
- **Exportación y privacidad:**
  - La exportación existente de `/api/contenido` (JSON y Markdown) incluye el copy completo, metadatos de medios y comentarios visibles para el actor; nunca expone elementos `private` ajenos ni enlaces firmados caducables como única copia. Cabeceras `Cache-Control: private, no-store` y `X-Content-Type-Options: nosniff`.
- **No-objetivos explícitos (v1):**
  - Edición colaborativa simultánea en tiempo real tipo CRDT, editor de imagen/video dentro del navegador, generación automática con IA (Fase 4) y publicación directa en redes (Fase 3).

#### Módulo 2.2 — Biblioteca de medios privada en R2 por marca

- **Problema que resuelve:** las agencias y dueños de marca reparten fotos, diseños y videos aprobados entre carpetas de Drive, correos y WhatsApp, perdiendo la relación entre el archivo y la marca o pieza donde se usa.
- **Quién puede hacer qué:**
  - `owner` / `admin`: subir, etiquetar, vincular/desvincular a piezas y archivar/eliminar activos de cualquier marca `workspace` (y de sus marcas `private`).
  - `editor`: subir, etiquetar y vincular activos a piezas en marcas `workspace` (y sus `private`); eliminar solo activos propios no referenciados por piezas publicadas.
  - `viewer`: solo visualización y descarga autenticada de activos en marcas `workspace`.
  - `personal` vs. `agency`: en `personal` la biblioteca agrupa los medios del espacio (y de su marca si creó una) sin selector de cliente.
- **Flujo principal y casos borde:**
  - Subida autenticada en 2 fases con reserva en D1 y prefijo `quarantine/{workspaceId}/media/{assetId}` en R2 (reutilizando la *Object Lifecycle Rule* de 24 h de [ADR 0015](../adr/0015-arquitectura-cloudflare.md)), validación binaria de tipo MIME (`image/jpeg`, `image/png`, `image/webp`, `image/gif`, `video/mp4` con tope estricto de tamaño y cuota por espacio), limpieza de metadatos EXIF en imágenes y promoción atómica en D1.
  - Reutilización de un mismo activo en varias piezas sin duplicar bytes en R2; vista filtrada por marca y por estado (en uso / sin usar).
  - *Casos borde:* archivo corrupto o MIME falsificado (rechazo antes de promover); cuota de espacio excedida (error `413`/cuota clara); intento de borrar activo vinculado a una pieza en `aprobacion_cliente` o `programada` (bloqueo explícito o archivado lógico); carga interrumpida (limpieza automática en `quarantine/`).
- **Criterios de aceptación verificables:**
  - Pruebas D1 locales + `InMemoryStorageAdapter`: aislamiento total por `workspace_id` y marca; imposibilidad de servir `/api/media/...` a usuarios fuera del espacio o con sesión caducada (`401`/`403`/`404`); limpieza EXIF comprobada en binario; conteo exacto de cuota en `db.batch()`; rechazo al exceder límite.
  - Verificación de cabeceras HTTP (`Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, `Content-Disposition` seguro).
- **Exportación y privacidad:**
  - Buckets R2 estrictamente privados; descarga autenticada por sesión/membresía y manifiesto de medios incluido en la exportación JSON/MD del espacio (con opción de descarga del archivo original mientras siga en el espacio).
- **No-objetivos explícitos (v1):**
  - Transcodificación pesada de video en Workers, carpetas anidadas arbitrarias (basta marca + etiquetas), CDN público sin autenticación e integraciones con Drive/Dropbox/Figma.

#### Módulo 2.3 — Integración de piezas y marcas con `/hub` (Hoy)

- **Problema que resuelve:** hoy `/hub` muestra pendientes y notas, pero no responde «qué piezas vencen hoy o están esperando mi revisión». Si el equipo tiene que visitar 3 pantallas para saber qué sigue, se rompe el principio n.º 1 de la Constitución.
- **Quién puede hacer qué:**
  - Cada miembro (`owner`, `admin`, `editor`, `viewer`) ve en `/hub` únicamente las piezas que ya tiene permiso de leer: piezas asignadas a sí mismo con fecha vencida o de hoy, y en agencias (para `owner`/`admin`/`editor`) piezas en `revision` sin resolver. `viewer` ve resumen de lectura sin acciones de escritura.
  - En `personal`, el bloque de piezas solo aparece si el espacio tiene al menos una pieza activa o tras crear la primera (la complejidad sigue a la necesidad).
- **Flujo principal y casos borde:**
  - Bloque compacto «Piezas para hoy y pendientes de revisión» en `/hub` con acceso directo a abrir la pieza en `/contenido` o `/calendario`.
  - Vínculo opcional de un pendiente (`todos`) a una marca (`brand_id`) o pieza (`piece_id`) para ligar tareas operativas al calendario (como anticipa [PLAN.md](../PLAN.md)).
  - *Casos borde:* pendiente `workspace` no puede apuntar a marca/pieza `private` (misma invariante de visibilidad que `ADR 0011` + `0005`); borrar o archivar una pieza no borra el historial de pendientes completados (`ON DELETE SET NULL` o desvinculación auditada); espacio con piloto desactivado no renderiza bloques vacíos ni consultas innecesarias.
- **Criterios de aceptación verificables:**
  - Pruebas D1 locales: `todos` ligados a `brand_id`/`piece_id` respetan aislamiento de tenant y regla `workspace` vs. `private`; consulta de `/hub` nunca filtra piezas privadas ajenas ni piezas de otro espacio.
  - Comprobación de rendimiento: la carga inicial de `/hub` no dispara consultas N+1 y mantiene CPU bajo presupuesto.
- **Exportación y privacidad:**
  - La exportación JSON/MD de `/hub` incluye las referencias `brandId`/`pieceId` de los pendientes vinculados sin filtrar nombres de marcas inaccesibles.
- **No-objetivos explícitos (v1):**
  - Gráficas decorativas de productividad, resumen de métricas de redes (Fase 4) o paneles arrastrables complejos nuevos.

#### Módulo 2.4 — Onboarding de 60 segundos en `/hub?bienvenida=1`

- **Problema que resuelve:** el modal actual (`BienvenidaDialog`) solo lista 3 atajos para un espacio personal. Quien llega a organizar su marca o su agencia entra a un espacio vacío sin una primera acción concreta ni camino obvio para crear su primera marca o pieza.
- **Quién puede hacer qué:**
  - Aplica al usuario recién confirmado (`owner` de su espacio inicial) en su primer acceso a `/hub?bienvenida=1`, y a invitados que aceptan una invitación de agencia (variante corta de bienvenida contextual sin ofrecer crear otra agencia).
- **Flujo principal y casos borde:**
  - Flujo corto de máximo 3 pasos descartable en cualquier momento (≤ 60 s):
    1. **Contexto rápido (sin bloquear cuenta):** «¿Empiezas con tu marca o con una agencia?» (`Tu marca` sigue en su espacio actual; `Tu agencia` crea su primer espacio `agency` con nombre en el mismo flujo).
    2. **Primera marca o primer objetivo:** crear la primera marca (nombre + color) o saltar directo a `/hub`.
    3. **Primera acción real:** crear una primera pieza en borrador/idea o un pendiente de hoy (datos reales guardados en D1, nunca datos demo precargados).
  - *Casos borde:* recargar `/hub?bienvenida=1` no repite el flujo si ya se completó o descartó (persistido en `user_preferences`, no solo limpiando la URL); usuario que llega por `/invitacion` aterriza directo en la agencia con saludo breve y sus permisos reales (`editor`/`viewer`), sin mostrar el flujo de creación de agencia; cierre con teclado (`Esc`) y diseño usable en `390 px`.
- **Criterios de aceptación verificables:**
  - Pruebas de aplicación y D1: completar el paso «Tu agencia» respeta `MAX_AGENCIES_PER_OWNER` y crea membresía `owner` atómica; el estado de onboarding completado persiste por usuario y no reabre al recargar.
  - Smoke en `1440 px` y `390 px` (claro/oscuro) verificando flujo completo de registro → `/hub?bienvenida=1` → primera marca/pieza en ≤ 60 s.
- **Exportación y privacidad:**
  - Solo se guardan datos que el usuario escribió explícitamente; nada de registros ficticios ni correos precargados.
- **No-objetivos explícitos (v1):**
  - Tours paso a paso con *tooltips* intrusivos por toda la app, encuestas largas de marketing o plantillas demo con texto falso.

#### Módulo 2.5 — Graduación de pilotos a disponibilidad general (`/calendario`, `/clientes`, `/chat`)

- **Problema que resuelve:** `/calendario`, `/clientes` y `/chat` ya están desplegados en `hubly.mx`, pero ocultos detrás de allowlists (`HUBLY_CONTENT_PILOT_WORKSPACE_IDS` y `HUBLY_CHAT_PILOT_WORKSPACE_IDS`). Se necesitan puertas objetivas para abrirlos sin degradar estabilidad ni presupuesto.
- **Quién puede hacer qué:**
  - **`/calendario` y `/clientes` en GA:** disponibles para espacios `personal` (simplificado a «Tus marcas» sin ruido de equipo) y `agency` (con los 4 roles y visibilidad `private`/`workspace`).
  - **`/chat` en GA:** disponible **únicamente en espacios `agency`** (en `personal` permanece oculto porque no tiene sentido chatear con uno mismo). `viewer` solo lee; solo `owner` exporta.
- **Puertas obligatorias antes de retirar las flags:**
  1. **Infraestructura:** plan **Cloudflare Workers Paid (`$5/mes`)** activo en `hubly-web-prod` (el corte p90 = `125 ms`, máx. `362 ms` ya superó el techo de CPU de Workers Free).
  2. **Estabilidad de `/calendario` y `/clientes`:** ≥ 1 semana de uso real en producción con el espacio piloto del dueño sin errores `5xx` ni incidencias P0/P1, e integración básica visible desde `/hub` (Módulo 2.3).
  3. **Estabilidad de `/chat`:** verificación real en dos sesiones (laptop y teléfono, ≥ 2 miembros de una agencia) cubriendo hilos, reacciones, menciones, adjuntos R2, bloqueo de `viewer`, exportación del `owner` y consumo sostenible de lecturas D1 bajo sondeo de `2–3 s`.
- **Criterios de aceptación verificables:**
  - Telemetría de Cloudflare Workers sin errores `5xx` atribuibles a los módulos durante la ventana piloto; suite completa CI en verde (`pnpm lint`, `pnpm typecheck`, pruebas D1 locales y `build:vinext < 3 MiB`).
  - Cambio de configuración documentado en [despliegue-cloudflare.md](../operacion/despliegue-cloudflare.md) con rollback inmediato reactivando la variable de entorno si apareciera regresión.
- **Exportación y privacidad:**
  - Sin cambios regresivos: `/api/contenido` exporta JSON/MD/ICS por espacio y rol; `/chat` mantiene exportación exclusiva del `owner` excluyendo directos ajenos.
- **No-objetivos explícitos (v1):**
  - Abrir `/chat` en espacios personales o reescribir el transporte a WebSockets antes de graduar el piloto (la migración a Durable Objects + WebSockets queda para Fase 5).

---

### Fase 3 — Diferenciador de agencias (Cliente y publicación)

#### Módulo 3.1 — Portal de aprobación del cliente sin cuenta

- **Problema que resuelve:** las agencias pierden horas persiguiendo aprobaciones por WhatsApp, PDFs y correos sin rastro auditable de qué versión aprobó el cliente ni cuándo. El portal cierra el salto `revision → aprobacion_cliente → aprobada` (o vuelta a `borrador` con cambios pedidos).
- **Quién puede hacer qué:**
  - `owner` / `admin` (y `editor` si el ADR lo habilita para piezas de su marca; por defecto emitir/revocar enlaces corresponde a `owner`/`admin` y enviar a revisión a `owner`/`admin`/`editor`): generar enlace de aprobación para una o varias piezas de una misma marca (`workspace` únicamente), definir caducidad y revocar en cualquier momento.
  - `viewer`: ve el estado de aprobación y el historial, sin generar ni revocar enlaces.
  - **Cliente externo (sin cuenta):** accede solo mediante enlace con token válido, ve únicamente las piezas compartidas de ese lote/marca (copy, medios saneados y fecha tentativa), y puede **Aprobar** o **Pedir cambios** (con comentario obligatorio + nombre visible del revisor).
  - `personal` vs. `agency`: disponible principalmente para `agency`, aunque un usuario `personal` puede generar un enlace puntual si necesita visto bueno de un socio/colaborador sobre una pieza.
- **Flujo principal y casos borde:**
  - El servidor genera un token criptográfico aleatorio, guarda únicamente su **hash** en D1 (`approval_links` / `approval_link_pieces`) con `expires_at` (p. ej. 7 o 14 días, configurable con tope máximo) y `revoked_at`. El token en claro se muestra una sola vez al crearlo (o se envía por `EmailPort`).
  - Cada acción del cliente (`aprobada` o `cambios_solicitados` → vuelve a `borrador`) se registra de forma atómica en `db.batch()` dentro de `content_piece_events` con marca de tiempo, snapshot de versión de la pieza y comentario.
  - *Casos borde:* **si el equipo edita copy o medios después de aprobar**, la aprobación previa se invalida automáticamente (o regresa a `borrador`/`revision`) para que nunca se publique algo distinto a lo aprobado; enlace caducado o revocado devuelve pantalla limpia sin filtrar datos del workspace; pieza `private` jamás puede incluirse en un enlace; protección contra fuerza bruta y spam con Rate Limiting + Turnstile en acciones públicas; medios mostrados en el portal servidos solo para piezas vigentes del token, nunca exponiendo rutas internas de R2.
- **Criterios de aceptación verificables:**
  - Pruebas D1 locales (`riesgo:alto`, **ADR 0018**): token almacenado solo como hash; enlace revocado/caducado rechazado; un token de marca A jamás lee piezas de marca B ni del espacio B; editar una pieza ya aprobada invalida o registra ruptura de aprobación; imposibilidad de incluir piezas `private`.
  - Smoke HTTP: respuesta pública sin cookies de sesión internas, cabeceras estrictas (`X-Robots-Tag: noindex`, `Referrer-Policy: no-referrer`, `Cache-Control: private, no-store`), flujo móvil `390 px` para un cliente real.
- **Exportación y privacidad:**
  - El historial de decisiones del cliente (fecha, nombre declarado, decisión y comentario) se incluye en la exportación JSON/MD de contenido del espacio; jamás se exportan hashes de tokens.
- **No-objetivos explícitos (v1):**
  - Cuentas de cliente con login completo, portales *white-label* con dominio propio, firmas electrónicas legales o aprobaciones multi-etapa con reglas condicionales complejas.

#### Módulo 3.2 — Programación y publicación durable (Cloudflare Workflows + Queues, primero Meta)

- **Problema que resuelve:** aprobar una pieza y luego copiar/pegar a mano en cada red rompe la trazabilidad y genera errores de horario o publicaciones duplicadas. Hubly programa y publica de verdad (`aprobada → programada → publicada`) con garantía de **idempotencia** («sale sola y nunca se duplica»).
- **Quién puede hacer qué:**
  - `owner` / `admin`: conectar y desconectar cuentas sociales (OAuth Meta: páginas de Facebook y cuentas profesionales de Instagram ligadas a una marca), gestionar salud de conexión y cancelar/reprogramar cualquier publicación.
  - `editor`: programar y reprogramar piezas `aprobada` sobre cuentas ya conectadas a la marca; ver estado de publicación y reintentar fallos transitorios.
  - `viewer`: solo lectura de estado programado/publicado y enlace a la publicación real.
  - `personal` vs. `agency`: mismo flujo; en `personal` conecta la cuenta de su propia marca sin pantalla de múltiples clientes.
- **Flujo principal y casos borde:**
  - Al programar una pieza `aprobada` con cuenta conectada, fecha/hora y zona horaria, se crea un trabajo durable en **Cloudflare Workflows + Queues** detrás de un puerto propio en `@hubly/application` (`PublishingPort`), con clave de idempotencia única por intento/pieza en D1.
  - Tokens OAuth almacenados cifrados en reposo (KMS/clave de servidor en Workers, nunca en claro en D1 ni en navegador); verificación de firma HMAC en webhooks de Meta; al publicarse se guarda `external_post_id`, `published_at` y evento inmutable en `content_piece_events`.
  - *Casos borde:* reintento de cola o timeout de Meta tras crear el post (la clave de idempotencia impide publicar dos veces); token OAuth revocado o caducado (marca la cuenta como «requiere reconexión», pausa sin borrar la pieza y muestra aviso accionable en `/hub`); edición de pieza ya `programada` (obliga a cancelar programación o volver a aprobación antes de salir); rechazo de formato/peso por API de Meta (validado antes de programar con reglas de dominio por red).
- **Criterios de aceptación verificables:**
  - Pruebas D1 locales + adaptador de prueba (`riesgo:alto`, **ADR 0019**): idempotencia demostrada ante ejecución duplicada del worker/cola; aislamiento de cuentas OAuth por `workspace_id` y marca; cifrado en reposo y ausencia total de tokens en respuestas HTTP/logs; verificación positiva y negativa de firma de webhook.
  - Prueba real de cierre de Fase 3 ([PLAN.md](../PLAN.md)): publicar un post real en una cuenta de prueba de Meta y confirmar que un reintento forzado no duplica la publicación.
- **Exportación y privacidad:**
  - La exportación incluye `published_at`, red destino y URL/ID externo publicado; jamás exporta tokens OAuth ni secretos de webhook.
- **No-objetivos explícitos (v1):**
  - Publicación en TikTok, LinkedIn, X o YouTube en la primera entrega (llegan como adaptadores adicionales sobre el mismo puerto tras estabilizar Meta), respuesta a comentarios/DMs de redes sociales (bandeja social) y pauta pagada (`/anuncios`).

---

### Fases 4 a 6 — Horizonte futuro (alto nivel, sin sobreespecificar)

Cada bloque requiere su propio ADR antes de iniciar implementación:

- **Fase 4 — Resultados e IA:**
  - **Reportes con datos reales (`/reportes`):** ingesta periódica de métricas reales desde las cuentas conectadas (iniciando por Meta), transición de piezas a estado `medida` y vista mensual por marca lista para exportar (PDF/JSON/MD) o compartir. Cero datos estimados ni simulados.
  - **IA para textos detrás de Cloudflare AI Gateway:** apoyo de redacción en `/contenido` usando el contexto de voz y audiencia de la marca, detrás de un puerto `AiPort` en `@hubly/application`, con cuotas estrictas por espacio y registro de consumo. Sin respuestas fijas ni promesas exageradas.
  - **Salud de cuentas en `/hub`:** indicadores objetivos derivados de hechos reales (piezas atrasadas, aprobaciones vencidas, tokens OAuth por caducar o publicaciones fallidas), explicando siempre «qué marca está en riesgo y por qué».
- **Fase 5 — Operación y escala:**
  - **Notificaciones accionables y recetas fijas:** avisos in-app y por `EmailPort` con interruptores de una sola acción (p. ej. «avisar al responsable cuando el cliente pida cambios»), evitando constructores complejos de flujos ([inventario.md](inventario.md)).
  - **Búsqueda global unificada:** ampliar `Ctrl+K` sobre notas, pendientes, marcas, piezas y medios respetando visibilidad y `TenantDb`.
  - **Evolución de `/chat` a Durable Objects + WebSockets:** reemplazar el sondeo autenticado de `2–3 s` cuando el tráfico de agencias lo justifique, manteniendo el mismo contrato de dominio y permisos.
  - **Evaluación de módulos aplazados:** `/anuncios` y `#262` (`/@usuario`) solo entran si en esta etapa demuestran un usuario claro y aprueban su ADR sobre Cloudflare D1/`TenantDb`/R2.
- **Fase 6 — Lanzamiento comercial:**
  - **Stripe y `/precios`:** suscripciones (`Personal`, `Equipo`, `Agencia`), webhooks firmados de Stripe, aplicación de límites por plan en `@hubly/application` y transición sin pérdida de datos al cambiar de plan.
  - **Endurecimiento final:** términos/privacidad actualizados, auditoría de seguridad y carga, observabilidad completa (Cloudflare Observability + Sentry/OTel) y simulacro probado de restauración de backup de D1 y R2.

---

## 4. Requisitos no funcionales del producto

| Dimensión | Requisito obligatorio y criterio medible |
|---|---|
| **Presupuesto y runtime Cloudflare** | `pnpm --filter @hubly/web build:vinext` bajo **`< 3 MiB` gzip** (referencia actual: `~960 KiB`). Transición a **Workers Paid (`$5/mes`)** obligatoria antes de graduar pilotos a usuarios externos (CPU p90 actual = `125 ms`, máx. `362 ms`, [despliegue-cloudflare.md](../operacion/despliegue-cloudflare.md)). |
| **Aislamiento multi-tenant** | Toda tabla de negocio exige `workspace_id`, pasa por la frontera cerrada `TenantDb` (`d1-client-cerrado` en `dependency-cruiser`), usa `db.batch()` para invariantes compuestas y se demuestra con pruebas reales en **D1 local** (`@cloudflare/vitest-plugin`) cubriendo aislamiento cross-tenant, visibilidad `private`/`workspace` y los 4 roles ([ADR 0015](../adr/0015-arquitectura-cloudflare.md)). |
| **Fronteras y calidad estática** | `pnpm boundaries`, `eslint . --max-warnings 0`, `pnpm typecheck`, `pnpm build` y versiones semver exactas en dependencias sensibles de producción ([ADR 0016](../adr/0016-reglas-agiles-corrections-as-code.md)). |
| **Accesibilidad y diseño** | **WCAG 2.2 AA** (contraste de texto y controles, navegación completa por teclado, foco visible, zonas táctiles ≥ `44 px`), temas **claro y oscuro**, verificación en **`1440 px` y `390 px`**, tokens semánticos exclusivos en `@hubly/ui`, HeroUI v3 OSS + React Aria, **prohibición absoluta de HeroUI Pro** y adherencia a [movimiento.md](../diseno/movimiento.md). |
| **Seguridad y privacidad** | Validación Zod en toda frontera; Better Auth `HttpOnly` solo en servidor; CSP con nonce y cabeceras estrictas; saneado binario EXIF en archivos subidos a R2; tokens públicos hasheados y con caducidad; tokens OAuth cifrados; webhooks con firma verificada; `gitleaks`, `CodeQL` y `pnpm audit --audit-level moderate` en CI; migraciones de `produccion` con aprobación humana ([ADR 0013](../adr/0013-rama-produccion.md)). |
| **Portabilidad de datos** | Todo módulo central (notas, pendientes, marcas, piezas/calendario, medios, chat del `owner` y reportes) permite exportar los datos del cliente en formatos abiertos (JSON, Markdown y/o ICS) respetando permisos y privacidad. |

---

## 5. Matriz PRD ↔ ADR (puerta obligatoria hacia ingeniería)

### Regla de entrada a código

1. **PRD ≠ ADR.** El PRD describe el problema, las reglas de negocio y los criterios de aceptación; **no autoriza por sí solo cambios de esquema ni arquitectura**.
2. Toda entrega del PRD que introduzca o modifique **arquitectura, tablas/migraciones D1, permisos/`TenantDb`, tokens o enlaces públicos, almacenamiento R2, colas/workflows, pagos, webhooks, CI o dependencias nuevas de producción** se clasifica como **`riesgo:alto`** y requiere **Issue + ADR aprobado** (con el estándar de [docs/adr/README.md](../adr/README.md)) **antes** de abrir el PR de implementación ([ADR 0016](../adr/0016-reglas-agiles-corrections-as-code.md)).
3. Mejoras de UI, copy, refactorizaciones acotadas o ajustes fuera de esas superficies pueden ir como **`riesgo:normal`** enlazando el módulo correspondiente de este PRD.

### Trazabilidad de módulos y ADRs

| Módulo del PRD | Fase | Estado | ADR(s) vigente(s) | ADR pendiente antes de programar | Riesgo de implementación |
|---|---|---|---|---|---|
| Plataforma Cloudflare, D1/`TenantDb`, Better Auth, R2, Turnstile | 0–1B | Producción | [0001](../adr/0001-monorepo.md), [0002](../adr/0002-fronteras.md), [0003](../adr/0003-multi-tenancy.md), [0013](../adr/0013-rama-produccion.md), [0015](../adr/0015-arquitectura-cloudflare.md), [0016](../adr/0016-reglas-agiles-corrections-as-code.md) | Ninguno (operativo: pasar a Workers Paid) | `riesgo:alto` |
| UI base, tokens, fondos propios e ilustraciones | 1A–1B | Producción | [0006](../adr/0006-componentes-heroui-v3-oss.md), [0008](../adr/0008-fondo-propio-storage-privado.md), [0014](../adr/0014-ilustraciones-de-fondo-generadas-con-ia.md) | Ninguno | `riesgo:normal` |
| Agencias, roles, invitaciones y visibilidad | 1B | Producción | [0007](../adr/0007-roles-invitaciones-y-visibilidad-agencia.md), [0015](../adr/0015-arquitectura-cloudflare.md) | Ninguno | `riesgo:alto` |
| Chat interno de agencia (`/chat`) | 1B/2 | Piloto | [0010](../adr/0010-chat-interno-de-agencia.md), [0012](../adr/0012-chat-agencia-2.md), [0015](../adr/0015-arquitectura-cloudflare.md) | Fase 5: ADR para Durable Objects + WebSockets | `riesgo:alto` |
| Calendario editorial y marcas (`/calendario`, `/clientes`) | 2 | Piloto | [0011](../adr/0011-marcas-piezas-y-calendario-editorial.md), [0015](../adr/0015-arquitectura-cloudflare.md) | Ninguno para piloto actual | `riesgo:alto` (DB) / `normal` (UI) |
| **2.1 `/contenido` y 2.2 Biblioteca de medios R2 por marca** | **2** | **Implementado en `main` (piloto)** | [0011](../adr/0011-marcas-piezas-y-calendario-editorial.md), [0015](../adr/0015-arquitectura-cloudflare.md), [0017](../adr/0017-compositor-contenido-medios-r2-y-hub.md) | Ninguno (Issue #379 completado en `main`, migración `0007`) | **`riesgo:alto`** |
| **2.3 Integración en `/hub` (`todos` ↔ marca/pieza)** | **2** | **Implementado en `main` (piloto)** | [0011](../adr/0011-marcas-piezas-y-calendario-editorial.md), [0017](../adr/0017-compositor-contenido-medios-r2-y-hub.md) | Ninguno (cubierto en ADR 0017; Issue #379). Sin N+1 en `/hub` blindado por prueba (#394) | `riesgo:alto` (migración `todos`) / `normal` (UI) |
| **2.4 Onboarding 60 s (`/hub?bienvenida=1`)** | **2** | **Implementado en `main`** | [0007](../adr/0007-roles-invitaciones-y-visibilidad-agencia.md), [0015](../adr/0015-arquitectura-cloudflare.md) | Ninguno (Issue #387, migración `0008_user_onboarding.sql`) | `riesgo:alto` (migración `user_preferences`) |
| **2.5 Graduación de pilotos a GA** | **2** | **Siguiente** *(mecanismo listo en `main`, #393: `HUBLY_*_ROLLOUT=general`, reversible sin desplegar; [runbook §7](../operacion/despliegue-cloudflare.md#7-graduación-de-pilotos-a-disponibilidad-general-prd-módulo-25))* | [0011](../adr/0011-marcas-piezas-y-calendario-editorial.md), [0012](../adr/0012-chat-agencia-2.md), [0015](../adr/0015-arquitectura-cloudflare.md) | No requiere ADR (puerta operativa Workers Paid + validación) | `riesgo:normal` |
| **3.1 Portal de aprobación del cliente sin cuenta** | **3** | **Implementado en `main` (piloto)** | [0011](../adr/0011-marcas-piezas-y-calendario-editorial.md), [0015](../adr/0015-arquitectura-cloudflare.md), [0017](../adr/0017-compositor-contenido-medios-r2-y-hub.md) | Ninguno ([ADR 0018](../adr/0018-portal-aprobacion-cliente.md) y [ADR 0020](../adr/0020-envio-correo-aprobacion-cliente.md) completados: migración `0009`, repositorios, servicios/API, `/aprobar`, UI del equipo, aviso en `/hub` y envío opcional por correo; Issues #390 y #416) | **`riesgo:alto`** |
| **3.2 Programación y publicación durable (Meta)** | **3** | **ADR aceptado** *(listo para implementación en fases)* | [0011](../adr/0011-marcas-piezas-y-calendario-editorial.md), [0015](../adr/0015-arquitectura-cloudflare.md) | **[ADR 0019](../adr/0019-programacion-publicacion-durable-meta.md) (`Aceptado`, Issue #415)** | **`riesgo:alto`** |
| Reportes reales (`/reportes`), IA (AI Gateway) y salud de cuentas | 4 | Futuro | [0015](../adr/0015-arquitectura-cloudflare.md) | ADR 0021+ (métricas e ingesta) y ADR de `AiPort` + cuotas | `riesgo:alto` |
| Notificaciones/recetas, búsqueda global y Chat DO+WS | 5 | Futuro | [0012](../adr/0012-chat-agencia-2.md), [0015](../adr/0015-arquitectura-cloudflare.md) | ADR por frente al iniciar Fase 5 | `riesgo:alto` |
| Stripe, planes y límites en `/precios` | 6 | Futuro | [0015](../adr/0015-arquitectura-cloudflare.md) | ADR de facturación, webhooks Stripe y cuotas | `riesgo:alto` |
| `/anuncios` y `#262` (`/@usuario`) | 5+ / Congelado | Aplazado | — | ADR propio sobre D1/`TenantDb`/R2 solo si se aprueba reactivarlos | `riesgo:alto` |

### Próximos ADRs priorizados

1. **ADR 0017 — Compositor `/contenido`, comentarios de pieza, vínculo en `/hub` y biblioteca de medios privada en R2 por marca (`riesgo:alto`, [aprobado](../adr/0017-compositor-contenido-medios-r2-y-hub.md), Issue #379):** define tablas D1 (`brand_media_assets`, `brand_media_reservations`, `content_piece_media`, `content_piece_comments`, `body`/`version` en `content_pieces` y `brand_id`/`piece_id` en `todos`), streaming/`Range` en `StoragePort`, reubicación NV-1, cuotas por espacio, cuarentena `quarantine/` en R2, reglas `TenantDb`/`db.batch()` y pruebas D1.
2. **ADR 0018 — Portal de aprobación del cliente sin cuenta (`riesgo:alto`, [aceptado](../adr/0018-portal-aprobacion-cliente.md), Issue #390):** define tablas de enlaces y decisiones con token hasheado, caducidad/revocación, invalidez automática ante edición posterior, servicio aislado de lectura pública sin exponer datos del workspace, Turnstile/Rate Limiting y cabeceras estrictas.
3. **ADR 0019 — Programación y publicación durable con Cloudflare Workflows y Queues — conector Meta (`riesgo:alto`, [aceptado](../adr/0019-programacion-publicacion-durable-meta.md), Issue #415):** define `PublishingPort`, `OAuthTokenCipher` (AES-256-GCM vía Web Crypto), frontera cerrada `PublishingWorkerDb`, migración `0010_meta_publishing.sql` con clave de idempotencia única, Worker durable `apps/publisher` (Workflows + Queues + DLQ), URL efímera firmada para ingesta de medios R2, verificación HMAC de webhooks y cierre real con cuenta de prueba Meta.
