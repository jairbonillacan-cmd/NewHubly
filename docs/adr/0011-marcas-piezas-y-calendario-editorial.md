# 0011. Marcas, piezas y calendario editorial

Estado: Aceptado (actualizado a Cloudflare D1 conforme al [ADR 0015](0015-arquitectura-cloudflare.md))
Fecha: 2026-11-06 (revisión Cloudflare: 2026-12-06)
Issue: #189, #190, #228

## Contexto

La [Constitución](../CONSTITUCION.md) establece que cada pantalla responde «¿qué sigue y quién lo tiene?», que la pieza es la columna vertebral del producto (`idea → borrador → revisión interna → aprobación del cliente → programada → publicada → medida`) con cada transición auditada, y que los datos son siempre exportables por el cliente.

### Estado actual

1. **Espacios y aislamiento ([ADR 0003](0003-multi-tenancy.md), [ADR 0015](0015-arquitectura-cloudflare.md)):** `workspaces` modela espacios personales (`kind = 'personal'`) y agencias (`kind = 'agency'`) sobre Cloudflare D1 (SQLite), con acceso confinado a `TenantDb` (`d1-client-cerrado`) y mutaciones atómicas en `binding.batch()`.
2. **Roles y visibilidad ([ADR 0007](0007-roles-invitaciones-y-visibilidad-agencia.md)):** cuatro roles (`owner`, `admin`, `editor`, `viewer`) y visibilidad por elemento (`private` o `workspace`).
3. **Piloto por espacio ([ADR 0010](0010-chat-interno-de-agencia.md)):** activación controlada desde el servidor mediante lista blanca de UUIDs en variables de entorno (`HUBLY_CONTENT_PILOT_WORKSPACE_IDS`), fallando cerrado si está vacía.
4. **Incompatibilidad resuelta (sección 6 de [visión de producto](../producto/vision.md)):** crear un espacio separado por marca fragmentaría el calendario semanal de una agencia y duplicaría miembros e invitaciones. Por ello, **la marca vive dentro del espacio (`workspace_id`) como entidad ligera**, sirviendo por igual a «Tu marca» (una sola marca en espacio personal) y a «Tu agencia» (varias marcas con un calendario común filtrable).

## Decisión

### 1. Alcance funcional y activación del piloto

- Es un **calendario de contenido y campañas**: muestra piezas editoriales, no reuniones.
- Funciona **solo dentro de Hubly**: no sincroniza con Google Calendar, no publica todavía en redes y no ofrece suscripción pública externa.
- Exporta en **JSON**, **Markdown** e **.ics** descargable (`/api/contenido`) y amplía «Descargar mis datos» del espacio.
- Se activa en piloto por espacio (personal o agencia) con `HUBLY_CONTENT_PILOT_WORKSPACE_IDS`.

### 2. Modelo de datos en Cloudflare D1 (`packages/db`)

Las tres tablas se gobiernan por migraciones SQL de D1 y se acceden exclusivamente a través de `TenantDb`:

1. **`brands`:**
   - Columnas: `id TEXT PRIMARY KEY`, `workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE`, `created_by TEXT NOT NULL`, `visibility TEXT NOT NULL DEFAULT 'workspace' CHECK (visibility IN ('private', 'workspace'))`, `name TEXT NOT NULL` (1..120 caracteres tras `trim`), `color TEXT NOT NULL DEFAULT 'azul' CHECK (color IN ('azul', 'arena', 'verde', 'lila'))` (claves semánticas de `tokens.css`, nunca hexadecimales), `archived_at TEXT`, `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL`, `UNIQUE (workspace_id, id)`.
   - Gestión: `owner` y `admin` en agencia; `owner` en espacio personal.
2. **`content_pieces`:**
   - Contenido: `brand_id TEXT NULL` (nullable para que la pieza sobreviva al borrado o privatización de una marca, conforme a #228), `title TEXT NOT NULL` (1..280), `brief TEXT NOT NULL DEFAULT ''` (<= 10 000), `campaign TEXT NOT NULL DEFAULT ''` (<= 120).
   - Canal: `channel TEXT NOT NULL DEFAULT 'instagram' CHECK (channel IN ('instagram', 'facebook', 'tiktok', 'linkedin', 'x', 'youtube', 'blog', 'email', 'otro'))`.
   - Agenda: `planned_date TEXT NOT NULL` (`YYYY-MM-DD`), `planned_time TEXT NULL` (`HH:MM`), `assignee_id TEXT NULL`.
   - Ciclo de vida v1: `idea ↔ borrador → revision → aprobada → publicada` (reservando `aprobacion_cliente`, `programada` y `medida` para Fases 3 y 4).
   - Visibilidad por defecto: `visibility TEXT NOT NULL DEFAULT 'private'` (conforme al [ADR 0007](0007-roles-invitaciones-y-visibilidad-agencia.md); compartir una pieza con toda la agencia exige acción explícita `visibility = 'workspace'`).
   - **Invariantes de visibilidad (#228):**
     - Una pieza con `visibility = 'workspace'` solo puede vincularse a una marca con `visibility = 'workspace'` (o quedar sin marca `brand_id = NULL`).
     - Al privatizar una marca (`workspace → private`), se desvinculan atómicamente (`brand_id = NULL`) todas las piezas `workspace` y las piezas privadas de otros autores en el mismo `binding.batch()`.
3. **`content_piece_events`:**
   - Historial inmutable (`created`, `status`, `rescheduled`, `assigned`) escrito atómicamente por el repositorio D1 dentro del mismo `binding.batch()` de cada mutación, con `actor_id` del `TenantScope` verificado.

### 3. Plan de entregas por partes

1. **PR A (este paso):** ADR 0011 actualizado a Cloudflare, dominio puro (`@hubly/domain`), contratos Zod (`@hubly/contracts`) y casos de uso + exportadores Markdown/ICS (`@hubly/application`).
2. **PR B:** Componentes visuales del calendario editorial (`CalendarioMes`, `CalendarioSemana`, `CalendarioLista`, `PiezaChip`) en `@hubly/ui` con pruebas y Storybook.
3. **PR C (`riesgo:alto`):** Migración D1 (`0004_content_d1.sql`), esquema Drizzle, `D1ContentRepository` sobre `TenantDb` y pruebas reales de aislamiento/invariantes en D1 local.
4. **PR D:** Composición web, Server Actions, `/api/contenido` (`.json`, `.md`, `.ics`) y pantallas `/calendario`, `/contenido` y `/clientes` integradas con Hoy.

## Consecuencias

- Un mismo modelo atiende a «Tu marca» y «Tu agencia» sin romper las fronteras (`apps → application → domain`) ni el aislamiento multi-tenant en D1.
- La máquina de estados v1, la regla de visibilidad marca–pieza (#228) y la paginación acotada (NV-7) quedan garantizadas desde el dominio y los contratos antes de exponer la interfaz.
