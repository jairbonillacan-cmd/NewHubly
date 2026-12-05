# Base de datos local igual a la de CI

Las pruebas de `packages/db` (RLS, repositorios) y las e2e de `apps/web` necesitan el mismo Postgres que levanta CI. Con Docker instalado, basta un comando:

```sh
pnpm db:local up      # levanta el contenedor, aplica el arranque y todas las migraciones
pnpm db:local down    # lo elimina
pnpm db:local reset   # down + up: base limpia
pnpm db:local plan    # muestra la imagen, el SQL de arranque y las migraciones sin ejecutar nada
```

Después, corre las pruebas con la misma URL que CI:

```sh
# bash
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres pnpm test
# PowerShell
$env:DATABASE_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres"; pnpm test
```

## Cómo se mantiene igual a CI

- `packages/config/db-local.mjs` no copia SQL. Lee de [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml) la imagen del servicio `postgres` y los pasos `Bootstrap…`, y los ejecuta en el mismo orden. Luego aplica `supabase/migrations/*.sql` por orden de nombre.
- Si alguien cambia el workflow y el script deja de encontrar esos bloques, falla `packages/config/db-local.test.mjs`.

## Seguridad

- El puerto se publica solo en `127.0.0.1`. La contraseña `postgres` es la de CI, no un secreto, y no debe quedar abierta a la red local.
- Es una base desechable con datos dummy. Nunca la apuntes a producción ni le cargues datos reales de clientes (Constitución).
- No reemplaza a `supabase start`. Aquí no corren Auth, Storage API ni PostgREST, igual que en CI. Para validar flujos que los necesitan, como las pistas de #275 y #307, usa `supabase start`.
