# 0020. Envío opcional del enlace de aprobación del cliente por correo vía `EmailPort`

Estado: Propuesto
Fecha: 2026-12-08
Issue: #416
PRD: [docs/producto/PRD.md](../producto/PRD.md) (Módulo 3.1, v1.1)
Riesgo: `riesgo:alto`
Enmienda: [0018](0018-portal-aprobacion-cliente.md) (entrega del enlace público)

## Contexto

Estado real verificado en código (`main` tras completar el Módulo 3.1 en #390):

1. **[ADR 0018](0018-portal-aprobacion-cliente.md) (§4 y §Consecuencias)** dejó el envío del enlace `/aprobar#<token>` por correo fuera de v1: hoy el emisor (`owner`/`admin`) copia manualmente la URL única en `EnviarAprobacionDialog`.
2. **`EmailPort` ya opera en producción** (`packages/application/src/email.ts`, `apps/web/src/server/composition/better-auth.ts`, Resend en `send.hubly.mx` en producción e `InMemoryEmailAdapter` en desarrollo/pruebas).
3. **Riesgo real de abuso si se abre sin topes:** un usuario `owner`/`admin` autenticado (incluso en un espacio `personal`) podría emitir un enlace con `recipientEmail`, revocarlo (la pieza regresa a `revision`, `packages/db/src/repositories/d1-approval.ts`) y repetir el ciclo para enviar correos arbitrarios desde `send.hubly.mx` con nombre de espacio, marca y etiqueta controlados por el atacante, dañando la reputación del dominio y agotando la cuota transaccional compartida con autenticación (`docs/seguridad/borde-cloudflare.md` §4.2).
4. **Superficie pública aislada:** `approval-public.ts` y `apps/web/src/app/api/aprobacion/**` están protegidos por la regla 8 de `boundaries-report.mjs` y no deben tocarse.

## Alternativas evaluadas

- **Opción elegida — Envío opcional síncrono en `issueApprovalLinkWithEmail` con doble defensa (cuota móvil en D1 por espacio y por usuario emisor sobre `approval_links` + Workers Rate Limiting con fallo cerrado en producción) y sin persistir el correo del cliente:**
  - Cierra tanto el bucle emitir→revocar→reemitir en un espacio como la rotación entre múltiples agencias del mismo propietario (hasta 10 agencias + 1 espacio personal, `d1-core.ts:522`) sin añadir tablas ni migraciones SQL (`approval_links` nunca se borra en firme; revocar solo marca `revoked_at`).
  - Minimiza PII: no almacena correos de clientes externos en D1 ni los incluye en `/api/contenido`.
  - Añade `0` dependencias nuevas y mantiene el bundle Worker muy debajo del presupuesto (`~1031 KiB` gzip `< 3 MiB`).
- **Alternativa A (descartada) — Guardar `recipient_email` en `approval_links` o en una tabla nueva de bitácora de envíos (`0010`):**
  - Requiere migración D1 en producción y retención/borrado de PII de terceros sin relación de cuenta con Hubly. Si en el futuro un cliente de agencia exige bitácora auditable de entregas, se puede guardar únicamente `recipient_email_hash` + `sent_at` en un ADR posterior.
- **Alternativa B (descartada) — Enviar correo solo con Workers Rate Limiting sin tope en D1:**
  - El binding `ratelimits` de Workers es aproximado por PoP y en ventana corta (`60 s`). Un atacante lento o distribuido entre PoPs seguiría pudiendo agotar la cuota diaria de Resend mediante revocaciones repetidas.

## Decisión

### 1. Fronteras por paquete

- **`packages/domain/src/approval.ts`:** define los topes duros de envío por espacio y por persona emisora: `APPROVAL_EMAIL_MAX_PER_HOUR = 10`, `APPROVAL_EMAIL_MAX_PER_DAY = 25`, `APPROVAL_EMAIL_USER_MAX_PER_HOUR = 10` y `APPROVAL_EMAIL_USER_MAX_PER_DAY = 25`.
- **`packages/contracts/src/approval.ts`:** añade `recipientEmail` opcional a `createApprovalLinkSchema`, validado en tiempo lineal `O(n)` con las mismas reglas que `isValidEmailAddress` y rechazando caracteres de control (`\p{Cc}`) **antes** de `.trim()`. Así cualquier correo inválido o intento de inyección CRLF aborta antes de tocar D1.
- **`packages/application/src/email.ts`:** agrega `"client_approval"` a `EmailTemplateKind` y `buildClientApprovalEmail`, que:
  - exige `assertSafeEmailActionUrl` (HTTPS o `localhost`/`127.0.0.1`),
  - inspecciona el grupo 3 de `ACTION_URL_RE` y exige coincidencia exacta con `^/aprobar#[A-Za-z0-9_-]{43}$` (rechaza queries como `?x=/aprobar#…` y rutas arbitrarias),
  - sanea controles (`sanitizeInline`) y escapa todo HTML (`escapeHtml`) en asunto, título, cuerpo y enlace.
- **`packages/db/src/repositories/d1-approval.ts`:** agrega `countLinksCreatedSince(workspaceId, sinceIso)` (vía `TenantDb.forWorkspace`) y `countLinksCreatedByCurrentUserSince(sinceIso)` (vía `TenantDb.forUser`, filtrando estrictamente por `created_by = session.userId` para impedir multiplicar la cuota rotando entre agencias sin romper aislamiento multi-tenant), contabilizando incluso enlaces ya revocados.
- **`apps/web/src/server/composition/approval-team.ts`:** `issueApprovalLinkWithEmail` ejecuta en este orden:
  1. Verifica sesión, piloto y rol `owner`/`admin`, resuelve `SITE_URL` y valida `createApprovalLinkSchema` (incluido `recipientEmail`) antes de escribir en D1.
  2. Emite el enlace en D1 (sin persistir `recipientEmail`).
  3. Si se proporcionó `recipientEmail`, verifica primero las **cuotas móviles en D1** (`10/hora` y `25/24 h` por espacio y por usuario emisor) y luego el **limitador de Workers** (`AUTH_EMAIL_LIMITER ?? APPROVAL_LIMITER`, con fallo cerrado en producción si falta el binding) sobre 3 claves sin PII en claro: `mail:ws:<workspaceId>`, `mail:user:<userId>` y `mail:to:<sha256(emailLower)>`.
  4. Separa límites reales (`rate_limited`) de fallos de infraestructura (error D1, binding ausente en producción, error del limitador o fallo de `EmailPort` → `failed`), devolviendo siempre el enlace único (`approvalUrl`) para copiarlo a mano y registrando solo `{ name, code }` vía `logSafeError` (regla 6 de `boundaries-report.mjs`). Jamás registra el token en claro ni el correo destinatario.
- **`packages/ui/src/aprobacion/EnviarAprobacionDialog.tsx`:** añade el campo opcional «Correo del cliente (opcional)» con aviso explícito de verificar la dirección antes de enviar y tres estados claros en la vista de confirmación (`enviado`, `limitado` y `fallo`), todos con tokens semánticos (`--status-*`) y sin ocultar jamás el enlace único.

### 2. Seguridad, permisos y privacidad

- **RBAC:** `editor` y `viewer` reciben `FORBIDDEN` antes de validar el correo, escribir en D1 o tocar `EmailPort`.
- **Minimización de datos:** `recipientEmail` nunca se persiste en D1 ni aparece en `listApprovalLinksAction` ni en la exportación `/api/contenido`.
- **Riesgo de error de escritura en el correo:** si el emisor escribe mal la dirección, el enlace llega a ese tercero. Se mitiga con aviso explícito junto al campo y con revocación inmediata en un clic desde `/contenido`.
- **Sin cambios en migraciones ni en superficie pública:** no modifica `0009_client_approval.sql`, `PublicApprovalDb` ni `/api/aprobacion/**`.

## Verificación («Corrections as Code»)

- **Contratos y plantillas (`@hubly/contracts`, `@hubly/application`):** rechazo de CRLF, caracteres de control, correos inválidos, XSS en asunto/cuerpo y bypass de query (`https://hubly.mx?x=/aprobar#<token>`).
- **Pruebas reales contra D1 local (`apps/web/tests/approval-api.test.ts`):**
  - `editor`/`viewer` bloqueados antes de enviar correo; correo inválido rechazado antes de crear enlace en D1;
  - envío válido entrega la URL exacta por `InMemoryEmailAdapter`, el enlace abre `/api/aprobacion/ver` y el destinatario no aparece en `listApprovalLinksAction`;
  - fallo de `EmailPort` conserva `approvalUrl` y `console.error` recibe únicamente `{ name, code }` sin token ni correo;
  - regresión B1/H1: bucle real emitir→revocar→reemitir choca con la cuota móvil en D1 en el intento #11; rotación del mismo propietario entre dos agencias choca con la cuota por usuario; tope de 25 en 24 h bloquea aun con 0 envíos en la última hora; resolución real `AUTH_EMAIL_LIMITER ?? APPROVAL_LIMITER` desde el entorno Cloudflare; fallo cerrado (`failed`, no `rate_limited`) ante binding ausente en producción, error del limitador o fallo D1.
- **UI y accesibilidad (`packages/ui/src/aprobacion/enviar-aprobacion-dialog.test.tsx`):** formulario + los 3 estados de confirmación con `0` infracciones `axe-core` (WCAG 2.1 A/AA).

## Plan de entregas

1. PR único (`#414`, `riesgo:alto`): este ADR (`Estado: Propuesto`) + contratos, plantilla, cuota móvil en D1, limitador en `approval-team.ts`, UI y pruebas completas. Queda abierto esperando aprobación explícita del dueño sobre este ADR y veredicto `APROBADO` en revisión adversarial independiente antes de fusionar en `main`.

## Consecuencias y trade-offs

- **Mejora:** elimina el copiar/pegar manual cuando el equipo quiere notificar al cliente desde Hubly, manteniendo siempre la copia manual como respaldo ante límites o fallos de correo.
- **Trade-offs y riesgos residuales aceptados conscientemente:**
  - En v1.1 **no existe bitácora persistida de entregas de correo** (decisión de minimización de PII y cero migraciones); la protección contra abuso se apoya en las cuotas móviles en D1 sobre `approval_links` (por espacio y por usuario) y en el limitador por `ws`/`user`/`mail:<sha256>`. Si se requiere auditoría de envíos o reenvío con seguimiento, se abrirá un ADR posterior guardando solo el hash del destinatario.
  - **Riesgo residual de cuota global multi-cuenta ante apertura general (`HUBLY_CONTENT_ROLLOUT=general`):** la cuota diaria en D1 (`25/24 h`) es por usuario y por espacio, no global. Mientras el módulo siga restringido a la lista blanca del piloto (`HUBLY_CONTENT_PILOT_WORKSPACE_IDS`), el volumen total está acotado por los espacios autorizados; antes de graduar a disponibilidad general sobre el plan gratuito de Resend (`3 000` correos/mes compartidos con autenticación, `docs/seguridad/borde-cloudflare.md:235`), deberá añadirse o bien un plan de correo con margen suficiente / subdominio separado, o una cuota global / bandera independiente para envíos de aprobación por correo.
  - **Índice de consulta por usuario (`approval_links(created_by, created_at)`):** hoy `countLinksCreatedByCurrentUserSince` no añade una migración `0010` para mantener este PR libre de DDL; con el volumen del piloto el escaneo es mínimo, y el índice compuesto `(created_by, created_at)` se incorporará en la siguiente migración SQL planificada (`0010`).
  - En espacios con mucha rotación manual (>10 enlaces/hora), los enlaces posteriores siguen creándose normalmente para copiar a mano, pero el envío automático por correo se pausa hasta liberar la ventana móvil.
  - Si `AUTH_EMAIL_LIMITER` (`5 req / 60 s`) se aprovisiona en `wrangler.jsonc` tras pasar a Workers Paid, el código lo adopta automáticamente con mayor estrictez sin cambios adicionales.
