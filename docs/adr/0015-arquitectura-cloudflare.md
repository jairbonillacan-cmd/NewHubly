# 0015. Arquitectura 100 % Cloudflare: Workers, vinext, D1 con TenantDb, Better Auth, R2 y Turnstile

Estado: Aceptado
Fecha: 2026-12-05
Issue: #316
Reemplaza: [0004](0004-rls.md)

## Contexto

Hubly operaba inicialmente sobre Vercel + Supabase (Postgres con RLS, Supabase Auth y Supabase Storage), conforme al [ADR 0004](0004-rls.md). El dueño del producto aprobó migrar la plataforma completa a una arquitectura **100 % Cloudflare** bajo el dominio oficial **`hubly.mx`**, capaz de funcionar en **Workers Free (`$0/mes`)** y escalar a **Workers Paid (`$5/mes`)** sin reescribir código, junto con la enmienda constitucional correspondiente en [CONSTITUCION.md](../CONSTITUCION.md).

Un experimento aislado en Fase 0 sobre `main` comparó los adaptadores disponibles para Next.js 16 en Cloudflare Workers:

- **`vinext@1.4.7` + `wrangler@4.171.0` (elegido):** compatibilidad estática `100 %` (`20/20` en `vinext check`), compilación nativa en Windows (`~6 s`), bundle comprimido de `801.47 KiB` (`0.78 MiB`, 26,1 % del límite de `3 MiB` en Workers Free), `0` vulnerabilidades en `pnpm audit --audit-level moderate`, compatibilidad dual con `next build` y ejecución real en `workerd` con respuestas de `3–4 ms` en caliente.
- **`@opennextjs/cloudflare` (descartado):** falló en Windows (`EPERM: symlink` en `copyTracedFiles`) e introdujo una vulnerabilidad moderada (`terser`).
- **Paquetes `-rc` (`cf@1.0.0-rc.*`, `@cloudflare/vite-plugin@2.0.0-rc.*`, descartados):** violan la regla de versiones exactas estables (`/^\d+\.\d+\.\d+$/`) verificada por `packages/ui/src/tokens.test.ts`.

## Decisión

### 1. Runtime web y despliegue en Cloudflare Workers (`apps/web`)

- `apps/web` mantiene Next.js 16 (App Router) y React 19 y se compila para Cloudflare Workers con `vinext@1.4.7`, `vite@8.4.1`, `@vitejs/plugin-react@6.3.1`, `@vitejs/plugin-rsc@0.5.41`, `@vinext/cloudflare@1.5.0`, `react-server-dom-webpack@19.3.1`, `@cloudflare/vite-plugin@1.72.1` y `wrangler@4.171.0` usando `wrangler.jsonc` con `"compatibility_flags": ["nodejs_compat"]`.
- `packages/ui` mueve la reexportación de primitivas `@heroui/react` a `packages/ui/src/heroui-primitives.ts` con `"use client";` en línea 1 para compatibilidad RSC tanto en `vinext` como en `next build`.
- `pnpm-workspace.yaml` autoriza `workerd: true` en `allowBuilds` (manteniendo `esbuild: false`) y fija `fflate: ">=0.7.5"` en `overrides`.
- El desarrollo local corre en puerto `3100` sobre Miniflare sin Docker. En despliegue, `produccion` publica en `hubly.mx` y `main`/PRs despliegan como previews detrás de Cloudflare Access con recursos D1/R2 de desarrollo.

### 2. Base de datos Cloudflare D1 y frontera cerrada `TenantDb` (reemplaza ADR 0004)

- La persistencia principal pasa a **Cloudflare D1 (SQLite)** con Drizzle ORM (`drizzle-orm/sqlite-core`), `PRAGMA foreign_keys = ON`, migraciones SQL versionadas en `packages/db/migrations/` (20 tablas: 4 Better Auth, 7 Core y 9 Chat) e índices compuestos que comienzan por `workspace_id`.
- Como SQLite/D1 no provee RLS nativo por sesión, el mecanismo de aislamiento de Postgres + RLS ([ADR 0004](0004-rls.md)) se reemplaza por la **frontera cerrada `TenantDb`** en `packages/db`:
  - El cliente D1 crudo (`packages/db/src/d1-client.ts`) **jamás se exporta fuera de `packages/db`** (ni siquiera por `internal.ts`). `dependency-cruiser` prohíbe importarlo incluso desde repositorios; solo `tenant-db.ts` y pruebas de `packages/db` acceden a él.
  - Todo repositorio opera exclusivamente a través de `TenantDb`, que exige un `TenantContext` verificado (`userId`, `workspaceId`, `role`) derivado únicamente de la sesión de Better Auth y la membresía actual en D1, nunca de cabeceras ni parámetros del cliente.
  - Todas las invariantes de los [ADR 0003](0003-multi-tenancy.md), [0007](0007-roles-invitaciones-y-visibilidad-agencia.md), [0010](0010-chat-interno-de-agencia.md) y [0012](0012-chat-agencia-2.md) (protección del último `owner`, prohibición de auto-escalado, límite de agencias e invitaciones, reubicación de elementos privados al salir, desvinculación de pendientes al privatizar notas, clave canónica en directos, cuotas, idempotencia y exportación exclusiva del `owner`) se aplican en código + `db.batch()` atómico dentro de `TenantDb`.
  - El aislamiento multi-tenant, de visibilidad y de roles se demuestra con pruebas reales contra **D1 local** mediante `@cloudflare/vitest-plugin@1.10.3`.

### 3. Autenticación (`Better Auth`) y correo (`EmailPort`)

- La autenticación migra de Supabase Auth a **Better Auth** (versión semver exacta) sobre Drizzle + D1 expuesta en `/api/auth/[...all]` con cookies `HttpOnly`, retirando `/auth/callback` y `/auth/confirm`.
- Se conserva el flujo `registro → /hub?bienvenida=1`, la validación de sesión exclusivamente en servidor (se prohíbe importar `better-auth` en archivos `"use client"`) y la persistencia de `display_name` y `user_presence` en D1.
- Como Cloudflare Email Sending (`env.EMAIL.send()`) exige Workers Paid, se define `EmailPort` en `packages/application` y tres adaptadores en `packages/integrations`: `ResendEmailAdapter` (activo en Workers Free sobre `hubly.mx`), `CloudflareEmailAdapter` (listo para activarse con `EMAIL_PROVIDER=cloudflare` al pasar a Paid) e `InMemoryEmailAdapter` para CI y pruebas.

### 4. Almacenamiento privado (`StoragePort` + R2)

- Los fondos propios, avatares y adjuntos del chat migran a **Cloudflare R2** (`env.MEDIA_BUCKET`) detrás de `StoragePort` (`packages/application`) y `R2StorageAdapter` (`packages/integrations`, con binding nativo y firma S3/HMAC temporal).
- La cuarentena de adjuntos usa el prefijo raíz `quarantine/{workspaceId}/{conversationId}/{attachmentId}` para que una sola *Object Lifecycle Rule* de 24 horas en R2 limpie archivos huérfanos automáticamente.
- El saneado binario sin dependencias (ADR 0008 y 0012) se conserva íntegro y los objetos privados se sirven únicamente tras verificar sesión y membresía, con `X-Content-Type-Options: nosniff` y `Cache-Control: private`.

### 5. Borde, fronteras y CI

- **Fronteras (`packages/config`):** `packages/integrations` solo depende de `application`, `domain` y `contracts`, y únicamente `apps/web/src/server/composition` puede importarlo; se permiten módulos virtuales `cloudflare:*` fuera de `packages/domain`; se excluyen `dist`, `.wrangler`, `.vinext` y `.cloudflare`.
- **Protección de borde:** Cloudflare Turnstile con verificación en servidor (`/siteverify`, degradación limpia en local/tests) en `/login`, `/registro` e invitaciones, complementado con WAF y Rate Limiting en `hubly.mx`.
- **CI y producción:** `.github/workflows/ci.yml` ejecuta las pruebas de aislamiento contra D1 local sin Docker manteniendo todas las puertas obligatorias, y `.github/workflows/d1-produccion.yml` aplica migraciones en producción solo sobre `produccion` tras simulación, validación de SHA y aprobación humana en el entorno `production`.

## Consecuencias

- Se consolida toda la infraestructura bajo Cloudflare con costo `$0/mes` en Free y transición a Paid mediante configuración, eliminando Vercel, Supabase, `postgres` y Docker en CI/desarrollo.
- La defensa en profundidad pasa a dos capas auditables en TypeScript y SQL: autorización en casos de uso (`@hubly/application`) y frontera cerrada `TenantDb` (`@hubly/db`), respaldadas por pruebas contra D1 local y reglas estáticas en `dependency-cruiser`.
- La migración se ejecuta de forma incremental en 11 PRs ordenados (Fases 1 a 5), seguidos por un cutover controlado exclusivamente por el dueño del producto (Fase 6).
