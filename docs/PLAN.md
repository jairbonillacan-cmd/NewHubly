# Plan de construcción

> **Fuente funcional viva:** el estado verificado del producto, los requisitos por módulo y la matriz PRD ↔ ADR viven en [docs/producto/PRD.md](producto/PRD.md). El estado operativo del despliegue en `hubly.mx` vive en [docs/operacion/despliegue-cloudflare.md](operacion/despliegue-cloudflare.md).

## Stack

| Capa | Elección |
|---|---|
| Monorepo | pnpm + Turborepo, TypeScript estricto |
| Web | Next.js 16 (App Router) sobre Cloudflare Workers (`vinext`), React 19, dominio `hubly.mx` |
| Datos | Cloudflare D1 (SQLite), Drizzle ORM, frontera cerrada `TenantDb` y migraciones SQL revisadas ([ADR 0015](adr/0015-arquitectura-cloudflare.md)) |
| Auth, archivos, correo, tiempo real | Better Auth sobre D1 (cookies `HttpOnly`), Cloudflare R2 (buckets privados y `quarantine/`), `EmailPort` (Resend en Free → CF Email Sending en Paid), sondeo autenticado |
| Flujos durables | Cloudflare Workflows y Queues detrás de un puerto propio (Fase 3) |
| Publicación | Adaptadores propios por red; primero Meta |
| Pagos | Stripe |
| IA | Puerto `ai` detrás de Cloudflare AI Gateway; primer proveedor a definir en Fase 4 |
| UI | Tokens propios, Tailwind 4, HeroUI v3 OSS, React Aria, Storybook |
| Pruebas | Vitest, `@cloudflare/vitest-plugin` contra D1 local, Playwright, axe, regresión visual |
| Observabilidad | Cloudflare Observability, Sentry, OpenTelemetry |
| Borde y seguridad en CI | Cloudflare DNS/SSL Full Strict, WAF, Rate Limiting, Turnstile, Access en previews; CodeQL, gitleaks, Dependabot, `pnpm audit` |

## Estructura

```
apps/web                 Rutas y composición sobre Cloudflare Workers (vinext), sin lógica de negocio
packages/domain          Entidades, máquinas de estado, reglas (puro)
packages/application     Casos de uso y puertos (`EmailPort`, `StoragePort`, repositorios)
packages/db              Esquema Drizzle D1, migraciones SQL, frontera cerrada `TenantDb`, repositorios
packages/integrations    Adaptadores: correo (Resend/Cloudflare), R2, Meta, Stripe, IA
packages/ui              Tokens y componentes
packages/contracts       Esquemas Zod compartidos
packages/config          TS, ESLint y reglas de fronteras
docs/adr, docs/producto, docs/diseno, docs/seguridad
```

`eslint-plugin-boundaries` y `dependency-cruiser` hacen fallar el CI si se viola la dirección de dependencias.

## Fases

Al cerrar cada fase, Atlas publica un resumen y el equipo espera la aceptación del dueño del producto.

| Fase | Estado | Entrega | Se cierra cuando |
|---|---|---|---|
| **0. Fundación** | Cerrada | Monorepo, CI, fronteras, seguridad en CI, ADRs | Un PR que viola una frontera o incluye un secreto falso falla el CI; la aplicación despliega |
| **1A. Notas y pendientes** | Cerrada en producción | Login, espacio de trabajo con `TenantDb` en D1, notas y pendientes, tokens básicos, despliegue | El dueño los usa de verdad en teléfono y laptop, y otra cuenta no puede ver sus datos en pruebas contra D1 local |
| **1B. Lenguaje y acceso** | Cerrada en producción | Dirección visual, componentes, Storybook, agencias, roles, invitaciones, migración 100 % Cloudflare ([ADR 0015](adr/0015-arquitectura-cloudflare.md)) | Una agencia no ve datos de otra en pruebas contra D1 local; el dueño aprueba la dirección visual |
| **2. Núcleo de contenido** | **Implementado en `main`** *(pilotos listos para graduar)* | Marcas, piezas y sus estados, calendario, compositor `/contenido`, biblioteca de medios R2, integración con Hoy y onboarding 60 s | Una pieza va de idea a aprobada internamente, con historial y medios; pilotos graduados con `HUBLY_*_ROLLOUT=general` tras activar Workers Paid |
| **3. Cliente y publicación** | **En curso** *(3.1 en `main`, 3.2 pendiente)* | Portal de aprobación sin cuenta (`/aprobar`, ADR 0018 listo en `main`), programación durable (Workflows + Queues) y adaptador Meta (ADR 0019) | Un post de prueba se publica en una cuenta de prueba y resiste un reintento sin duplicarse |
| **4. Resultados e IA** | Pendiente | Métricas reales (`/reportes`), IA para textos (AI Gateway con cuotas), salud de cuentas | Los reportes usan solo datos reales; la IA tiene límite por agencia |
| **5. Operación** | Pendiente | Notificaciones/recetas, búsqueda global, evolución de chat a DO + WebSockets, evaluación de módulos aplazados | Cada módulo tiene un usuario y una decisión claros, o no entra |
| **6. Lanzamiento** | Pendiente | Stripe y `/precios`, documentación legal, auditoría de seguridad y carga, observabilidad | Auditoría sin hallazgos altos abiertos y restauración de backup probada |

## Fase 0: cerrada y migrada a Cloudflare

El arranque inicial (monorepo, fronteras, tokens semánticos y pruebas negativas en CI) quedó registrado en el corte histórico de [docs/ESTADO.md](ESTADO.md) (Issue #19). Posteriormente, la plataforma migró de forma completa a Cloudflare Workers + D1 + R2 en `hubly.mx` ([ADR 0015](adr/0015-arquitectura-cloudflare.md)) y adoptó las reglas ágiles «Corrections as Code» ([ADR 0016](adr/0016-reglas-agiles-corrections-as-code.md)). Los chequeos de CI son obligatorios en `main` y los despliegues a producción pasan por `main → produccion` ([ADR 0013](adr/0013-rama-produccion.md)).


## Fase 1A: Notas y pendientes

Se usa con datos reales, así que sigue todas las reglas de seguridad. Estas tablas son parte permanente del producto, no un prototipo.

- **Notas:** título, texto con formato simple, fijar, archivar y buscar. Autoguardado sin perder cambios.
- **Pendientes:** título, detalle, fecha, prioridad, hecho o no hecho. Vistas Hoy, Próximos, Sin fecha y Hechos. Captura rápida con una sola línea.
- **Relación:** crear un pendiente desde una nota, con el vínculo conservado.
- **Privacidad:** cada elemento es privado por defecto. Compartir con la agencia llega en 1B, con los roles.
- **Datos:** exportar todo a JSON y Markdown desde el primer día.
- **Uso diario:** diseño móvil completo y atajos de teclado. Sin modo sin conexión en esta entrega.
- **Después:** en la Fase 2 un pendiente podrá ligarse a una marca o pieza.
- **Comprobación:** crear una nota y un pendiente en el teléfono, verlos en la laptop, exportarlos y confirmar que una segunda cuenta no puede acceder.

La cuenta de Cloudflare y el dominio `hubly.mx` los administra el dueño del producto. Los secretos van en Cloudflare Workers y GitHub Actions. Las migraciones de D1 en producción pasan por el entorno `production` de GitHub Actions (`d1-produccion.yml`) y requieren aprobación humana.

## Fase 1B: dirección visual

Lienzo presenta dos o tres direcciones como páginas reales. El dueño del producto elige una. Se adopta HeroUI v3 OSS (`@heroui/react` y `@heroui/styles` sobre React Aria y Tailwind 4, [ADR 0006](adr/0006-componentes-heroui-v3-oss.md)) para los componentes base de `packages/ui`, con recreación propia sobre React Aria de los componentes ausentes en la versión gratuita y prohibición de HeroUI Pro.

## Fase 2 y Fase 3 en curso: núcleo de contenido y portal de aprobación

Marcas (`/clientes`), piezas y calendario editorial (`/calendario`, `/api/contenido`), compositor `/contenido`, biblioteca de medios privada R2, integración en `/hub` y onboarding de 60 s (`0004`–`0008`, [ADR 0011](adr/0011-marcas-piezas-y-calendario-editorial.md), [ADR 0017](adr/0017-compositor-contenido-medios-r2-y-hub.md)) ya están implementados y el mecanismo de graduación general (`HUBLY_CONTENT_ROLLOUT=general` / `HUBLY_CHAT_ROLLOUT=general`) espera únicamente la activación de Workers Paid y la promoción del dueño. Además, el **Módulo 3.1 (Portal de aprobación del cliente sin cuenta)** quedó implementado en `main` bajo [ADR 0018](adr/0018-portal-aprobacion-cliente.md) (`0009_client_approval.sql`, `/aprobar`, `/api/aprobacion/*`, `/contenido` y `/hub`). El siguiente paso de Fase 3 es **ADR 0019** (programación y publicación durable con Meta). El detalle funcional y las puertas de graduación viven en [docs/producto/PRD.md](producto/PRD.md).

## Piloto de chat de agencia

Canales, directos de dos personas, respuestas en línea, hilos, reacciones, menciones con avisos en la app, indicador de «escribiendo», avatares entre compañeros, adjuntos privados saneados e indicadores de lectura dentro de una agencia, según los [ADR 0010](adr/0010-chat-interno-de-agencia.md) y [ADR 0012](adr/0012-chat-agencia-2.md). Se habilita por agencia con `HUBLY_CHAT_PILOT_WORKSPACE_IDS`. Con la conversación abierta y visible el sondeo baja a dos segundos (tres segundos en el resto de casos). Solo el `owner` de la agencia puede exportar desde los ajustes de equipo (canales completos y directos donde participa, nunca directos ajenos). Se cierra cuando en una agencia de prueba se verifican en dos sesiones (laptop y teléfono) nombres, avatares y presencia, respuestas, hilos, reacciones, menciones, adjuntos de imagen y PDF, indicador de «escribiendo» en tres segundos o menos, bloqueo de escritura para `viewer`, exportación exclusiva del `owner` y aislamiento total frente a otra agencia en pruebas contra D1 local. Búsqueda en el chat, llamadas y notificaciones externas quedan para después del piloto.
