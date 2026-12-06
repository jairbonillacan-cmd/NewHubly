# Decisiones de arquitectura (ADR)

Cada decisión relevante tiene un ADR breve. Un ADR aceptado no se edita: se reemplaza con uno nuevo que lo marca como "Reemplazado por NNNN".

| N.º | Título | Estado |
|---|---|---|
| [0001](0001-monorepo.md) | Monorepo con pnpm y Turborepo | Aceptado |
| [0002](0002-fronteras.md) | Fronteras entre paquetes | Aceptado |
| [0003](0003-multi-tenancy.md) | Multi-tenancy por espacio de trabajo | Aceptado |
| [0004](0004-rls.md) | RLS y acceso a datos | Reemplazado por [0015](0015-arquitectura-cloudflare.md) |
| [0005](0005-modelo-unico-gemini-argon.md) | Modelo único Gemini 4 Argon y protocolo de revisión | Reemplazado por [0016](0016-reglas-agiles-corrections-as-code.md) |
| [0006](0006-componentes-heroui-v3-oss.md) | Adopción de HeroUI v3 OSS para componentes base | Propuesto |
| [0007](0007-roles-invitaciones-y-visibilidad-agencia.md) | Modelo de roles de agencia, invitaciones con token hasheado y visibilidad compartida en RLS | Propuesto |
| [0008](0008-fondo-propio-storage-privado.md) | «Tu imagen»: fondo propio en Storage privado, sin metadatos y con URL firmada | Propuesto |
| [0010](0010-chat-interno-de-agencia.md) | Chat interno de agencia | Aceptado (enmendado por [0012](0012-chat-agencia-2.md)) |
| [0012](0012-chat-agencia-2.md) | Chat de agencia 2.0 | Propuesto |
| [0013](0013-rama-produccion.md) | Rama `produccion`: integración en `main` y publicación controlada | Propuesto |
| [0014](0014-ilustraciones-de-fondo-generadas-con-ia.md) | Ilustraciones de fondo generadas con IA | Aceptado |
| [0015](0015-arquitectura-cloudflare.md) | Arquitectura 100 % Cloudflare (Workers, D1, TenantDb, Better Auth, R2) | Aceptado |
| [0016](0016-reglas-agiles-corrections-as-code.md) | Reglas ágiles («Corrections as Code»), anti-prompt injection y revisión proporcional al riesgo | Aceptado |

## Plantilla

```
# NNNN. Título

Estado: Propuesto | Aceptado | Reemplazado por NNNN
Fecha: AAAA-MM-DD
Issue: #N

## Contexto
## Decisión
## Consecuencias
```
