# Decisiones de arquitectura (ADR)

Cada decisión relevante de arquitectura o seguridad tiene un ADR breve en esta carpeta. **Un ADR aceptado no se edita:** si una decisión cambia, se crea un ADR nuevo que la reemplaza o enmienda y se actualiza este índice.

## Relación con el PRD y cuándo escribir un ADR

- El [PRD oficial](../producto/PRD.md) define **qué** construimos, **para quién** y **cuándo está hecho**; **nunca sustituye a un ADR**.
- Conforme al [ADR 0016](0016-reglas-agiles-corrections-as-code.md), se exige **Issue + ADR aprobado antes del PR de implementación** siempre que una entrega toque:
  - arquitectura de paquetes o fronteras (`apps → application → domain`),
  - nuevas tablas o migraciones en D1, permisos o frontera cerrada `TenantDb`,
  - autenticación, sesiones, tokens o rutas/enlaces públicos,
  - almacenamiento privado en R2 / cuarentena / saneado binario,
  - colas, workflows durables, pagos, webhooks o integraciones externas,
  - cambios de CI o nuevas dependencias sensibles de producción.
- Fixes pequeños, copy, documentación y mejoras acotadas de UI fuera de esas superficies (`riesgo:normal`) **no** requieren ADR nuevo.

## Índice de ADRs

> **Nota sobre numeración y estados históricos:** el número `0009` no fue emitido (salto histórico entre `0008` y `0010`); no debe reutilizarse. Varios ADRs tempranos (`0006`, `0007`, `0008`, `0012`, `0013`) conservaron `Propuesto` en su encabezado al pasar a producción; se mantiene intacto el texto original de esos archivos y se documenta su estado operativo real en la columna de notas.

| N.º | Título | Estado en archivo | Vigencia operativa / referencias |
|---|---|---|---|
| [0001](0001-monorepo.md) | Monorepo con pnpm y Turborepo | Aceptado | Vigente |
| [0002](0002-fronteras.md) | Fronteras entre paquetes | Aceptado | Vigente (actualizado en [0015](0015-arquitectura-cloudflare.md) y [0016](0016-reglas-agiles-corrections-as-code.md)) |
| [0003](0003-multi-tenancy.md) | Multi-tenancy por espacio de trabajo | Aceptado | Vigente (aislamiento aplicado vía `TenantDb` según [0015](0015-arquitectura-cloudflare.md)) |
| [0004](0004-rls.md) | RLS y acceso a datos | Reemplazado por [0015](0015-arquitectura-cloudflare.md) | Reemplazado por D1 + `TenantDb` |
| [0005](0005-modelo-unico-gemini-argon.md) | Excepción de modelo único Gemini 4 Argon y protocolo de revisión | Reemplazado por [0016](0016-reglas-agiles-corrections-as-code.md) | Reemplazado por revisión proporcional al riesgo |
| [0006](0006-componentes-heroui-v3-oss.md) | Adopción de HeroUI v3 OSS para componentes base | Propuesto | Implementado en producción (`@hubly/ui`); prohibición de HeroUI Pro vigente |
| [0007](0007-roles-invitaciones-y-visibilidad-agencia.md) | Modelo de roles de agencia, invitaciones con token hasheado y visibilidad compartida | Propuesto | Implementado en producción sobre D1/`TenantDb` ([0015](0015-arquitectura-cloudflare.md)) + triggers en `0006` |
| [0008](0008-fondo-propio-storage-privado.md) | «Tu imagen»: fondo propio en almacenamiento privado, sin metadatos y con URL firmada | Propuesto | Implementado en producción sobre R2 (`StoragePort`, [0015](0015-arquitectura-cloudflare.md)) |
| `0009` | *(No emitido)* | — | Salto histórico; no asignar |
| [0010](0010-chat-interno-de-agencia.md) | Chat interno de agencia | Aceptado | En piloto (`HUBLY_CHAT_PILOT_WORKSPACE_IDS`), enmendado por [0012](0012-chat-agencia-2.md) y migrado a D1/R2 en [0015](0015-arquitectura-cloudflare.md) |
| [0011](0011-marcas-piezas-y-calendario-editorial.md) | Marcas, piezas y calendario editorial | Aceptado | En piloto (`HUBLY_CONTENT_PILOT_WORKSPACE_IDS`), revisado a Cloudflare D1 conforme a [0015](0015-arquitectura-cloudflare.md) |
| [0012](0012-chat-agencia-2.md) | Chat de agencia 2.0 | Propuesto | En piloto (`HUBLY_CHAT_PILOT_WORKSPACE_IDS`), enmienda [0010](0010-chat-interno-de-agencia.md), sobre D1/R2 ([0015](0015-arquitectura-cloudflare.md)) |
| [0013](0013-rama-produccion.md) | Rama `produccion`: integración en `main` y publicación controlada | Propuesto | Operativo en producción (`main → produccion` + `d1-produccion.yml`) |
| [0014](0014-ilustraciones-de-fondo-generadas-con-ia.md) | Ilustraciones de fondo generadas con IA | Aceptado | Vigente en producción |
| [0015](0015-arquitectura-cloudflare.md) | Arquitectura 100 % Cloudflare: Workers, vinext, D1 con TenantDb, Better Auth, R2 y Turnstile | Aceptado | Vigente en producción (`hubly.mx`); reemplaza [0004](0004-rls.md) |
| [0016](0016-reglas-agiles-corrections-as-code.md) | Reglas ágiles («Corrections as Code»), anti-prompt injection y revisión proporcional al riesgo | Aceptado | Vigente; reemplaza [0005](0005-modelo-unico-gemini-argon.md) |
| [0017](0017-compositor-contenido-medios-r2-y-hub.md) | Compositor `/contenido`, biblioteca de medios privada en R2 por marca e integración con `/hub` | Aceptado | Enmienda [0011](0011-marcas-piezas-y-calendario-editorial.md); habilita implementación de Módulos 2.1–2.3 (Issue #379) |
| [0018](0018-portal-aprobacion-cliente.md) | Portal de aprobación del cliente sin cuenta | Aceptado | Enmienda [0011](0011-marcas-piezas-y-calendario-editorial.md) y [0017](0017-compositor-contenido-medios-r2-y-hub.md); implementado en `main` (Módulo 3.1, Issue #390) |
| [0019](0019-programacion-publicacion-durable-meta.md) | Programación y publicación durable con Cloudflare Workflows y Queues — conector Meta | Aceptado | Enmienda [0011](0011-marcas-piezas-y-calendario-editorial.md), [0017](0017-compositor-contenido-medios-r2-y-hub.md) y [0018](0018-portal-aprobacion-cliente.md); aprobado por el dueño, habilita la implementación en fases del Módulo 3.2 (Issue #415) |
| [0020](0020-envio-correo-aprobacion-cliente.md) | Envío opcional del enlace de aprobación del cliente por correo vía `EmailPort` | Aceptado | Enmienda [0018](0018-portal-aprobacion-cliente.md); cuotas móviles D1 + `ratelimits` sin persistir correo (Módulo 3.1 v1.1, Issue #416) |

> **Próxima numeración disponible:** `0021` (ver cola priorizada en [docs/producto/PRD.md](../producto/PRD.md#pr%C3%B3ximos-adrs-priorizados)).

---

## Plantilla obligatoria (estándar `0011` / `0015` / `0016`)

Usa los ADRs [0011](0011-marcas-piezas-y-calendario-editorial.md), [0015](0015-arquitectura-cloudflare.md) y [0016](0016-reglas-agiles-corrections-as-code.md) como referencia de profundidad y concisión.

```markdown
# NNNN. Título claro y concreto

Estado: Propuesto | Aceptado | Reemplazado por [MMMM](MMMM-slug.md)
Fecha: AAAA-MM-DD
Issue: #N
PRD: docs/producto/PRD.md (Módulo X.Y)
Riesgo: riesgo:alto | riesgo:normal
Reemplaza / Enmienda: [MMMM](MMMM-slug.md) *(omitir si no aplica)*

## Contexto

- Estado real verificado en código (rutas, tablas D1, puertos y restricciones vigentes; nunca suposiciones de docs viejos).
- Problema concreto, conflicto técnico o límite de plataforma que obliga a decidir ahora.

## Alternativas evaluadas

- **Opción elegida:** por qué cumple los requisitos con datos medibles (bundle, latencia, aislamiento, dependencias, costo).
- **Alternativa A (descartada):** razón objetiva y medible por la que se descarta.
- **Alternativa B (descartada):** razón objetiva y medible por la que se descarta.

## Decisión

- **Fronteras y paquetes:** qué vive en `packages/domain`, `packages/contracts`, `packages/application` (puertos y casos de uso), `packages/db`, `packages/integrations`, `packages/ui` y `apps/web` respetando `apps → application → domain`.
- **Datos, aislamiento y atomicidad (si toca persistencia/archivos):** tablas/columnas D1 con `workspace_id`, índices compuestos, triggers o restricciones SQL, acceso exclusivo por `TenantDb`, operaciones compuestas en `db.batch()`, prefijos R2/`quarantine/` y saneado binario.
- **Seguridad, permisos y portabilidad:** matriz de roles (`owner`/`admin`/`editor`/`viewer`), visibilidad `private`/`workspace`, validación Zod, tokens/cifrado/webhooks (si aplica) y reglas de exportación del cliente.
- **Clasificación de riesgo y puertas:** confirmar `riesgo:alto` vs. `riesgo:normal` y si requiere migración con aprobación humana en `produccion`.

## Verificación («Corrections as Code»)

- **Pruebas reales en D1 local (`@cloudflare/vitest-plugin`):** escenarios positivos y negativos (aislamiento cross-tenant, roles, visibilidad, concurrencia/idempotencia, triggers).
- **Contratos y reglas estáticas:** esquemas Zod, reglas de `dependency-cruiser`/ESLint o pruebas de regresión que impiden que el bug vuelva.
- **Evidencia observable:** respuestas/cabeceras HTTP, `build:vinext < 3 MiB` gzip y smoke real (móvil `390 px` y escritorio `1440 px`, claro/oscuro si hay UI).

## Plan de entregas

División en PRs coherentes contra `main` (guía ≤ ~600–800 líneas de código de producción sin contar tests ni migraciones SQL):

1. PR 1 (`riesgo:...`): dominio, contratos y pruebas puras.
2. PR 2 (`riesgo:alto`): migración SQL, esquema Drizzle, `TenantDb`/repositorio y pruebas contra D1 local.
3. PR 3 (`riesgo:...`): casos de uso, composición, endpoints/UI y verificación integral.

## Consecuencias y trade-offs

- Qué mejora o se simplifica de forma permanente.
- Qué costo técnico, operativo o límite aceptamos conscientemente (y qué dispara revisarlo después).
- Qué queda explícitamente fuera de esta decisión.
```

---

## Checklist breve de calidad (antes de aprobar un ADR)

1. **Verificado en código:** ¿el contexto cita el estado real del repo (D1, `TenantDb`, R2, Workers) y no docs desfasados?
2. **Alternativas medibles:** ¿al menos una alternativa real fue descartada con hechos concretos y no por preferencia?
3. **Fronteras y multi-tenant blindados:** ¿respeta `apps → application → domain`, `TenantDb`, `workspace_id`, `db.batch()` y las reglas de `CONSTITUCION.md`?
4. **Seguridad explícita:** ¿están cubiertos roles, visibilidad, Zod, cabeceras privadas, exportación y —si aplica— tokens hasheados, cifrado OAuth o firmas de webhooks?
5. **«Corrections as Code»:** ¿define qué pruebas reales (D1 local, contratos, boundaries o smoke) demuestran y blinden la decisión?
6. **Entregas manejables:** ¿el plan se parte en PRs coherentes ≤ ~600–800 líneas de código de producción, marcando claramente cuáles son `riesgo:alto`?
7. **Honestidad de trade-offs:** ¿explica qué cuesta la decisión, qué puede fallar y qué queda fuera de alcance?
