# Entorno y base de datos local (100 % Cloudflare, sin Docker)

Desde el [ADR 0015](../adr/0015-arquitectura-cloudflare.md), Hubly corre localmente sobre **Miniflare / `workerd`** (Cloudflare D1 y R2 locales) **sin Docker ni Postgres**. Tanto el servidor de desarrollo como las pruebas de aislamiento usan las mismas migraciones SQL de [`packages/db/migrations/`](../../packages/db/migrations/) que corren en CI y en producción.

## Arranque rápido en local

```sh
pnpm install --frozen-lockfile
pnpm dev:seed   # migraciones locales + cuenta de prueba + pilotos activos en .dev.vars
pnpm dev        # http://127.0.0.1:3100
```

`pnpm dev:seed` ([`apps/web/scripts/dev-seed.ts`](../../apps/web/scripts/dev-seed.ts)) deja listo el entorno en un paso:

- Aplica las migraciones en la D1 **local** (el script solo usa `--local`; no tiene forma de tocar `hubly-dev` ni `hubly-prod`).
- Crea o reutiliza `piloto@hubly.test` con contraseña `hubly-local-1234`, correo ya confirmado, su espacio personal y una «Agencia de prueba» (ambos como `owner`). Repetirlo no duplica nada y restablece la contraseña.
- Añade esos UUID a `HUBLY_CONTENT_PILOT_WORKSPACE_IDS` y el de la agencia a `HUBLY_CHAT_PILOT_WORKSPACE_IDS` en `apps/web/.dev.vars`, sin borrar lo que ya tuviera; si falta `BETTER_AUTH_SECRET`, genera uno aleatorio solo local.

Otra cuenta: `pnpm dev:seed --email otra@hubly.test --password otra-clave-local`. Solo acepta correos `@hubly.test`. Si el servidor ya estaba corriendo, reinícialo: Wrangler lee `.dev.vars` solo al arrancar.

Los pasos manuales de abajo siguen sirviendo si prefieres registrarte desde `/registro`.

### 1. Variables locales (`.dev.vars`)

En desarrollo local, los fallbacks de `apps/web` permiten levantar la app sin secretos externos (`SITE_URL` cae a `http://127.0.0.1:3100`, `EmailPort` usa `InMemoryEmailAdapter` y Turnstile se degrada limpiamente cuando no hay `TURNSTILE_SECRET_KEY`).

Si necesitas probar integraciones locales (p. ej. Resend de prueba, Turnstile de pruebas o activar el piloto de chat), crea `apps/web/.dev.vars` (ignorado por Git):

```sh
# apps/web/.dev.vars (NUNCA versionar ni poner claves de producción)
BETTER_AUTH_SECRET="clave-solo-desarrollo-local-con-al-menos-32-caracteres"
# HUBLY_CHAT_PILOT_WORKSPACE_IDS="uuid-agencia-local-1"
# HUBLY_CONTENT_PILOT_WORKSPACE_IDS="uuid-espacio-local-1"
```

Si levantas el servidor en otro puerto (por ejemplo, en un worktree aparte), pon `SITE_URL` y `NEXT_PUBLIC_SITE_URL` con ese puerto: Better Auth solo confía en el origen de `SITE_URL` y rechaza el inicio de sesión desde otro.

### 2. Migraciones D1 locales y servidor de desarrollo (puerto `3100`)

```sh
# Aplicar migraciones SQL de packages/db/migrations en la base D1 local de Miniflare:
pnpm --filter @hubly/web exec wrangler d1 migrations apply DB --local --config wrangler.jsonc

# Levantar Hubly en http://127.0.0.1:3100 (Vite + vinext + Miniflare; nunca puerto 3000).
# El script fija `--host 127.0.0.1`: sin él, Vite escucha solo en `::1` y `127.0.0.1:3100` no responde.
pnpm dev
```

### 3. Cuenta local y pilotos

En local el correo va a `InMemoryEmailAdapter`, así que el enlace de confirmación no llega a ningún buzón. Para una cuenta sintética de desarrollo:

```sh
# 1) Regístrate en http://127.0.0.1:3100/registro con un correo de prueba (p. ej. algo@hubly.test).
# 2) Marca el correo como confirmado SOLO en la base local:
pnpm --filter @hubly/web exec wrangler d1 execute DB --local --config wrangler.jsonc \
  --command "UPDATE user SET email_verified = 1 WHERE email = 'algo@hubly.test'"
# 3) Entra una vez para que se cree tu espacio personal y consulta su id:
pnpm --filter @hubly/web exec wrangler d1 execute DB --local --config wrangler.jsonc \
  --command "SELECT w.id, w.kind, w.name FROM workspaces w JOIN workspace_members m ON m.workspace_id = w.id JOIN user u ON u.id = m.user_id WHERE u.email = 'algo@hubly.test'"
```

Pon ese id en `HUBLY_CONTENT_PILOT_WORKSPACE_IDS` (o `HUBLY_CHAT_PILOT_WORKSPACE_IDS` si es una agencia) y reinicia `pnpm dev`: Wrangler lee `.dev.vars` solo al arrancar.

Para inspeccionar o reiniciar la base local de Miniflare, borra el directorio temporal `apps/web/.wrangler/state` (ignorado por Git) y vuelve a aplicar `wrangler d1 migrations apply DB --local --config wrangler.jsonc`.

## Pruebas locales iguales a CI

Las pruebas de `@hubly/db` (aislamiento multi-tenant en `TenantDb`, roles, visibilidad, invitaciones y chat 2.0) corren contra **D1 real en Miniflare** mediante `@cloudflare/vitest-plugin`, sin contenedores ni servicios externos:

```sh
pnpm lint                                    # ESLint (--max-warnings 0) + fronteras (dependency-cruiser)
pnpm typecheck                               # TypeScript estricto en los 8 paquetes
pnpm test                                    # Todas las pruebas unitarias, integración D1 local y E2E
pnpm build                                   # Build dual Next.js
pnpm --filter @hubly/web build:vinext        # Build Worker Cloudflare (presupuesto < 3 MiB gzip)
```

## Seguridad

- El servidor local escucha en `127.0.0.1:3100` (nunca `3000` ni expuesto públicamente).
- El estado local en `.wrangler/state` es desechable y solo debe contener datos sintéticos.
- Nunca coloques secretos de producción (`hubly-prod`, `hubly-media-prod`, `RESEND_API_KEY` de prod o `BETTER_AUTH_SECRET` de prod) en `.dev.vars`, `.env*`, el chat ni los logs ([Constitución](../CONSTITUCION.md)).
- Para el aprovisionamiento y cutover en la cuenta real de Cloudflare, sigue [`docs/operacion/despliegue-cloudflare.md`](despliegue-cloudflare.md).
