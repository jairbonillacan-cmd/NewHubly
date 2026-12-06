import { describe, expect, it } from "vitest";
import {
  DEFAULT_EMAIL_FROM, assertSafeEmailActionUrl, buildMagicLinkEmail, buildPasswordResetEmail,
  buildVerificationEmail, buildWorkspaceInvitationEmail, escapeHtml,
} from "./index.js";

describe("Application: EmailPort y plantillas en español para hubly.mx", () => {
  it("expone remitente oficial de hubly.mx y escapa caracteres HTML peligrosos", () => {
    expect(DEFAULT_EMAIL_FROM).toBe("Hubly <no-responder@hubly.mx>");
    expect(escapeHtml(`<script>alert("xss"&'1')</script>`)).toBe("&lt;script&gt;alert(&quot;xss&quot;&amp;&#39;1&#39;)&lt;/script&gt;");
  });

  it("acepta solo HTTPS o localhost/127.0.0.1 y rechaza javascript:, data: y URLs inseguras", () => {
    expect(assertSafeEmailActionUrl("https://hubly.mx/api/auth/verify?code=abc&lang=es")).toBe("https://hubly.mx/api/auth/verify?code=abc&lang=es");
    expect(assertSafeEmailActionUrl("http://localhost:3100/invitacion#abc")).toBe("http://localhost:3100/invitacion#abc");
    expect(assertSafeEmailActionUrl("http://127.0.0.1:3100/hub")).toBe("http://127.0.0.1:3100/hub");
    for (const bad of [
      "javascript:alert(1)", "JAVASCRIPT:alert(1)", "data:text/html,<script>alert(1)</script>",
      "http://hubly.mx/inseguro", "http://localhost.atacante.mx/phish", "https://user:pass@hubly.mx/auth",
      "https://hubly.mx\\@evil.com", "https://hubly.mx/ok\r\nBcc:otra@persona.mx", "https://hubly.mx:99999/ok", "no-es-url",
    ]) {
      expect(() => assertSafeEmailActionUrl(bad)).toThrow();
    }
  });

  it("genera plantillas de verificación, enlace mágico y restablecimiento en español con HTML y texto", () => {
    const verify = buildVerificationEmail({ to: "ana@agencia.mx", actionUrl: "https://hubly.mx/verificar?id=1&a=2", workspaceName: "Estudio Norte" });
    expect(verify.subject).toBe("Confirma tu correo en Hubly");
    expect(verify.html).toContain('lang="es"');
    expect(verify.html).toContain("Estudio Norte");
    expect(verify.html).toContain("https://hubly.mx/verificar?id=1&amp;a=2");
    expect(verify.text).toContain("Confirmar correo: https://hubly.mx/verificar?id=1&a=2");

    const magic = buildMagicLinkEmail({ to: "luis@agencia.mx", actionUrl: "https://hubly.mx/entrar?c=xyz" });
    expect(magic.subject).toContain("entrar a Hubly");
    expect(magic.html).toContain("Entrar a Hubly");
    expect(magic.text).toContain("https://hubly.mx/entrar?c=xyz");

    const reset = buildPasswordResetEmail({ to: "sofia@agencia.mx", actionUrl: "https://hubly.mx/restablecer?c=999" });
    expect(reset.subject).toContain("contraseña");
    expect(reset.html).toContain("Restablecer contraseña");
    expect(reset.text).toContain("https://hubly.mx/restablecer?c=999");
  });

  it("escapa XSS en invitaciones, traduce roles y bloquea inyección de cabeceras", () => {
    const inv = buildWorkspaceInvitationEmail({
      to: "equipo@agencia.mx",
      actionUrl: "https://hubly.mx/invitacion#codigo",
      workspaceName: `<img src=x onerror="alert('xss')">\r\nBcc:victima@ejemplo.mx`,
      role: "editor",
    });
    expect(inv.subject).not.toMatch(/[\r\n]/);
    expect(inv.html).not.toContain("<img");
    expect(inv.html).toContain("&lt;img src=x onerror=&quot;alert(&#39;xss&#39;)&quot;&gt;");
    expect(inv.html).toContain("Editor");
    expect(inv.text).toContain("Aceptar invitación: https://hubly.mx/invitacion#codigo");
    expect(() => buildWorkspaceInvitationEmail({ to: "equipo@agencia.mx", actionUrl: "javascript:alert(1)", workspaceName: "Agencia", role: "viewer" })).toThrow();
    expect(() => buildMagicLinkEmail({ to: "victima@agencia.mx\r\nBcc:otro@agencia.mx", actionUrl: "https://hubly.mx/entrar" })).toThrow();
  });
});
