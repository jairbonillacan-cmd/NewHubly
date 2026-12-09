# Constitución de Hubly

Si una decisión choca con este documento, se detiene y se escala. Solo el dueño del producto puede cambiarlo.

## Producto

1. **La pregunta central.** Cada pantalla responde "¿qué sigue y quién lo tiene?".
2. **La pieza es la columna vertebral.** Su ciclo es `idea → borrador → revisión interna → aprobación del cliente → programada → publicada → medida`. Cada transición queda auditada.
3. **Nada se simula.** Una función existe de verdad o no aparece. No hay modo demo con datos falsos ni botones sin efecto.
4. **Código y marca propios con referencias de UX/UI.** El código, la marca Hubly y los assets publicados en el repositorio son propios. El equipo puede basarse abiertamente en referencias externas, análisis propios y patrones de UX/UI o funcionalidad de otros productos, implementándolos siempre con código propio, accesibilidad WCAG 2.2 AA y las reglas de seguridad de Hubly *(enmendado por el dueño, 2026-12-08)*.
5. **Los datos son del cliente.** Siempre se pueden exportar.

## Ingeniería

1. **Monolito modular.** Las dependencias van en una sola dirección: `apps → application → domain`. `db` e `integrations` implementan puertos. El CI lo hace cumplir.
2. **Dominio puro.** Estados y reglas de negocio sin framework ni base de datos.
3. **Multi-tenant desde la primera tabla.** Toda tabla de negocio exige `workspace_id`, pasa por la frontera cerrada `TenantDb` (el cliente D1 crudo jamás se exporta fuera de `packages/db`) y tiene pruebas reales contra Cloudflare D1 local que demuestran el aislamiento multi-tenant, de visibilidad y de roles ([ADR 0015](adr/0015-arquitectura-cloudflare.md)).
4. **Decisiones escritas.** Cada decisión relevante tiene un ADR breve en `docs/adr`.
5. **Sin prueba no está hecho.** Cada cambio de comportamiento lleva prueba. Una prueba inestable se arregla; no se desactiva.
6. **Diseño por tokens.** Se prohíben colores y medidas sueltas. Móvil, modo oscuro, teclado y WCAG 2.2 AA son requisitos desde el primer día.
7. **Los chequeos no se debilitan** para que algo pase.

## Seguridad

- El repo es público: ningún secreto entra en el repo, el chat ni los logs.
- Los agentes no reciben claves de producción ni usan datos reales de clientes.
- La autorización se valida en cada caso de uso, además de la frontera cerrada `TenantDb` en `packages/db`.
- Se valida con Zod en cada frontera.
- CSP con nonce y cabeceras estrictas.
- Tokens de portal hasheados y con caducidad; tokens OAuth cifrados.
- Webhooks con firma verificada. Rate limiting y bitácora inmutable.
- El acceso crudo a D1 vive solo dentro de `packages/db` (`TenantDb`) y las claves de integración nunca llegan al navegador. Archivos privados en R2 servidos tras verificación de sesión y membresía o mediante URLs firmadas.
- Las migraciones de producción requieren aprobación humana.

## Honestidad

"Listo" significa ejecutado y comprobado. Se reporta el resultado real y también lo que no se pudo verificar.
