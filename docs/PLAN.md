# Plan de construcción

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

| Fase | Entrega | Se cierra cuando |
|---|---|---|
| **0. Fundación** | Monorepo, CI, fronteras, seguridad en CI, ADRs | Un PR que viola una frontera o incluye un secreto falso falla el CI; una página vacía despliega |
| **1A. Notas y pendientes** | Login, espacio de trabajo con `TenantDb` en D1, notas y pendientes, tokens básicos, despliegue | El dueño los usa de verdad en teléfono y laptop, y otra cuenta no puede ver sus datos en pruebas contra D1 local |
| **1B. Lenguaje y acceso** | Dirección visual, componentes, Storybook, agencias, roles, invitaciones | Una agencia no ve datos de otra en pruebas contra D1 local; el dueño aprueba la dirección visual |
| **2. Núcleo de contenido** | Marcas, piezas y sus estados, calendario, compositor, medios, Hoy | Una pieza va de idea a aprobada internamente, con historial |
| **3. Cliente y publicación** | Portal de aprobación, programación durable, adaptador Meta | Un post de prueba se publica en una cuenta de prueba y resiste un reintento sin duplicarse |
| **4. Resultados e IA** | Métricas reales, reportes, IA para textos, salud de cuentas | Los reportes usan solo datos reales; la IA tiene límite por agencia |
| **5. Operación** | Tareas, notificaciones, búsqueda, módulos aplazados según prioridad | Cada módulo tiene un usuario y una decisión claros, o no entra |
| **6. Lanzamiento** | Stripe, documentación legal, auditoría de seguridad y carga, observabilidad | Auditoría sin hallazgos altos abiertos y restauración de backup probada |

## Fase 0: mantenerla mínima

Incluye solo lo que Notas y pendientes requiere. Los ADR iniciales son monorepo, fronteras, multi-tenancy y RLS (más ADR 0005 de excepción de modelo).
Estado actual documentado en [docs/ESTADO.md](ESTADO.md) y en el Issue #19: monorepo, tokens semánticos (#5), contrato UX 1A y pruebas negativas CI (#6) completados; pendiente despliegue en Vercel para cierre formal de fase.

Cuando exista el CI, Atlas pide al dueño del producto que marque sus chequeos como obligatorios en `main`; los agentes no tienen permisos de administración.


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

## Piloto de chat de agencia

Canales, directos de dos personas, respuestas en línea, hilos, reacciones, menciones con avisos en la app, indicador de «escribiendo», avatares entre compañeros, adjuntos privados saneados e indicadores de lectura dentro de una agencia, según los [ADR 0010](adr/0010-chat-interno-de-agencia.md) y [ADR 0012](adr/0012-chat-agencia-2.md). Se habilita por agencia con `HUBLY_CHAT_PILOT_WORKSPACE_IDS`. Con la conversación abierta y visible el sondeo baja a dos segundos (tres segundos en el resto de casos). Solo el `owner` de la agencia puede exportar desde los ajustes de equipo (canales completos y directos donde participa, nunca directos ajenos). Se cierra cuando en una agencia de prueba se verifican en dos sesiones (laptop y teléfono) nombres, avatares y presencia, respuestas, hilos, reacciones, menciones, adjuntos de imagen y PDF, indicador de «escribiendo» en tres segundos o menos, bloqueo de escritura para `viewer`, exportación exclusiva del `owner` y aislamiento total frente a otra agencia en pruebas contra D1 local. Búsqueda en el chat, llamadas y notificaciones externas quedan para después del piloto.
