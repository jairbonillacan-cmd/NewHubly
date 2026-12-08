import { describe, expect, it } from "vitest";
import {
  DEFAULT_EMAIL_FROM, assertSafeEmailActionUrl, buildClientApprovalEmail, buildMagicLinkEmail, buildPasswordResetEmail,
  buildVerificationEmail, buildWorkspaceInvitationEmail, escapeHtml, isValidEmailAddress,
} from "./index.js";

describe("Application: EmailPort y plantillas en español para hubly.mx", () => {
  it("expone remitente oficial de hubly.mx y escapa caracteres HTML peligrosos", () => {
    expect(DEFAULT_EMAIL_FROM).toBe("Hubly <no-responder@send.hubly.mx>");
    expect(escapeHtml(`<script>alert("xss"&'1')</script>`)).toBe("&lt;script&gt;alert(&quot;xss&quot;&amp;&#39;1&#39;)&lt;/script&gt;");
  });

  it("valida direcciones de correo en tiempo lineal O(n) y rechaza entradas maliciosas o polinomiales", () => {
    for (const ok of ["ana@agencia.mx", "no-responder@hubly.mx", "a.b+tag_1%2@sub-1.agencia.com.mx", "a@1.mx"]) {
      expect(isValidEmailAddress(ok)).toBe(true);
    }
    const redosPayload = `!@${"!.".repeat(20000)}`;
    const badEmails = [
      "", "ana@agencia.mx,extra", "ana@agencia.mx;extra", "ana @agencia.mx", "a@...",
      redosPayload, ".ana@agencia.mx", "ana.@agencia.mx", "a..b@agencia.mx",
      "ana@-agencia.mx", "ana@agencia-.mx", "ana@agencia.m", "ana@agencia.12",
      "ana@localhost", "a@b@c.mx", "ana@agencia.mx\u0000", "ana@agencia.mx\r\n", "ana@agencia.mx\u0085", "ana\u009f@agencia.mx",
      `${"a".repeat(65)}@agencia.mx`, `a@${"b".repeat(64)}.mx`, `a@${"b.".repeat(127)}mx`,
    ];
    const start = Date.now();
    for (const bad of badEmails) {
      expect(isValidEmailAddress(bad)).toBe(false);
    }
    expect(Date.now() - start).toBeLessThan(200);
    expect(() => buildMagicLinkEmail({ to: "ana@agencia.mx,extra", actionUrl: "https://hubly.mx/entrar" })).toThrow();
    expect(() => buildMagicLinkEmail({ to: "a@...", actionUrl: "https://hubly.mx/entrar" })).toThrow();
    expect(() => buildMagicLinkEmail({ to: redosPayload, actionUrl: "https://hubly.mx/entrar" })).toThrow();
  });

  it("acepta solo HTTPS o localhost/127.0.0.1 y rechaza javascript:, data: y URLs inseguras", () => {
    expect(assertSafeEmailActionUrl("https://hubly.mx/api/auth/verify?code=abc&lang=es")).toBe("https://hubly.mx/api/auth/verify?code=abc&lang=es");
    expect(assertSafeEmailActionUrl("http://localhost:3100/invitacion#abc")).toBe("http://localhost:3100/invitacion#abc");
    expect(assertSafeEmailActionUrl("http://127.0.0.1:3100/hub")).toBe("http://127.0.0.1:3100/hub");
    for (const bad of [
      "javascript:alert(1)", "JAVASCRIPT:alert(1)", "data:text/html,<script>alert(1)</script>",
      "http://hubly.mx/inseguro", "http://localhost.atacante.mx/phish", "https://user:pass@hubly.mx/auth",
      "https://hubly.mx\\@evil.com", "https://hubly.mx/ok\r\nBcc:otra@persona.mx", "https://hubly.mx/ok\r\n",
      "https://hubly.mx/ok\u0000", "https://hubly.mx/ok\u0085", "https://hubly.mx/ok\u009f",
      "https://-.-/ok", "https://-hubly.mx/ok", "https://hubly-.mx/ok", "https://hubly..mx/ok",
      "https://hubly.mx:99999/ok", "https://hubly.mx:0/ok", "no-es-url",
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

  it("escapa XSS, elimina todos los caracteres de control y falla cerrado con roles inválidos en invitaciones", () => {
    const inv = buildWorkspaceInvitationEmail({
      to: "equipo@agencia.mx",
      actionUrl: "https://hubly.mx/invitacion#codigo",
      workspaceName: `<img src=x onerror="alert('xss')">\u0000\u0007\u001b\r\nBcc:victima@ejemplo.mx\u007f\u0080\u0085\u009f`,
      role: "editor",
    });
    expect(inv.subject).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
    expect(inv.html).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
    expect(inv.text.replace(/\n/g, "")).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
    expect(inv.html).not.toContain("<img");
    expect(inv.html).toContain("&lt;img src=x onerror=&quot;alert(&#39;xss&#39;)&quot;&gt;");
    expect(inv.html).toContain("Editor");
    expect(inv.text).toContain("Aceptar invitación: https://hubly.mx/invitacion#codigo");

    expect(buildWorkspaceInvitationEmail({ to: "equipo@agencia.mx", actionUrl: "https://hubly.mx/invitacion#1", workspaceName: "Agencia", role: "admin" }).html).toContain("Administrador");
    expect(buildWorkspaceInvitationEmail({ to: "equipo@agencia.mx", actionUrl: "https://hubly.mx/invitacion#2", workspaceName: "Agencia", role: "viewer" }).html).toContain("Lector");

    expect(() => buildWorkspaceInvitationEmail({ to: "equipo@agencia.mx", actionUrl: "https://hubly.mx/invitacion#3", workspaceName: "\u0000\u001f\u007f\u0085\u009f", role: "editor" })).toThrow();
    for (const badRole of ["owner", "toString", "constructor", "__proto__", "superadmin", ""]) {
      expect(() =>
        buildWorkspaceInvitationEmail({
          to: "equipo@agencia.mx",
          actionUrl: "https://hubly.mx/invitacion#4",
          workspaceName: "Agencia",
          role: badRole as unknown as "editor",
        }),
      ).toThrow("Rol de invitación inválido");
    }

    expect(() => buildWorkspaceInvitationEmail({ to: "equipo@agencia.mx", actionUrl: "javascript:alert(1)", workspaceName: "Agencia", role: "viewer" })).toThrow();
    expect(() => buildMagicLinkEmail({ to: "victima@agencia.mx\r\nBcc:otro@agencia.mx", actionUrl: "https://hubly.mx/entrar" })).toThrow();
  });

  it("construye correo de aprobación del cliente escapado y exige ruta /aprobar con token base64url de 43 caracteres", () => {
    const validToken = "A".repeat(42) + "_";
    const actionUrl = `https://hubly.mx/aprobar#${validToken}`;

    const onePiece = buildClientApprovalEmail({
      to: "cliente@ejemplo.com",
      actionUrl,
      workspaceName: "Estudio Norte",
      brandName: "Café Aurora",
      label: "Entrega de diciembre",
      pieceCount: 1,
      expiresAt: "2026-12-20T18:00:00.000Z",
    });
    expect(onePiece.to).toBe("cliente@ejemplo.com");
    expect(onePiece.subject).toBe("Estudio Norte: contenido de Café Aurora listo para tu aprobación");
    expect(onePiece.html).toContain("Entrega de diciembre");
    expect(onePiece.html).toContain("1 pieza de «Café Aurora»");
    expect(onePiece.html).toContain("sin crear una cuenta");
    expect(onePiece.html).toContain("20 de diciembre de 2026");
    expect(onePiece.html).toContain(`href="${actionUrl}"`);
    expect(onePiece.text).toContain(`Revisar contenido: ${actionUrl}`);

    const multiNoBrand = buildClientApprovalEmail({
      to: "cliente@ejemplo.com",
      actionUrl: `http://localhost:3100/aprobar#${validToken}`,
      workspaceName: `<script>alert(1)</script>\r\nBcc:x@ejemplo.com`,
      brandName: `<b>Marca</b>\u0007`,
      label: `<img src=x onerror="x">`,
      pieceCount: 3,
      expiresAt: "2026-12-25T12:00:00.000Z",
    });
    expect(multiNoBrand.subject).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
    expect(multiNoBrand.html).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
    expect(multiNoBrand.html).not.toContain("<script>");
    expect(multiNoBrand.html).not.toContain("<img");
    expect(multiNoBrand.html).toContain("3 piezas");

    for (const badUrl of [
      "https://hubly.mx/hub",
      `https://hubly.mx/aprobar#${"A".repeat(42)}`,
      `https://hubly.mx/aprobar?token=${validToken}`,
      `https://hubly.mx?x=/aprobar#${validToken}`,
      `https://hubly.mx/?x=/aprobar#${validToken}`,
      `https://hubly.mx/aprobar?x=1#${validToken}`,
      `https://hubly.mx/otro/aprobar#${validToken}`,
      `https://hubly.mx/aprobar#${validToken}&extra=1`,
      "javascript:alert(1)",
    ]) {
      expect(() =>
        buildClientApprovalEmail({
          to: "cliente@ejemplo.com",
          actionUrl: badUrl,
          workspaceName: "Estudio Norte",
          pieceCount: 1,
          expiresAt: "2026-12-20T18:00:00.000Z",
        }),
      ).toThrow();
    }

    expect(() =>
      buildClientApprovalEmail({
        to: "cliente@ejemplo.com",
        actionUrl,
        workspaceName: "   ",
        pieceCount: 1,
        expiresAt: "2026-12-20T18:00:00.000Z",
      }),
    ).toThrow();
    expect(() =>
      buildClientApprovalEmail({
        to: "cliente@ejemplo.com",
        actionUrl,
        workspaceName: "Estudio Norte",
        pieceCount: 0,
        expiresAt: "2026-12-20T18:00:00.000Z",
      }),
    ).toThrow();
    expect(() =>
      buildClientApprovalEmail({
        to: "cliente@ejemplo.com",
        actionUrl,
        workspaceName: "Estudio Norte",
        pieceCount: 21,
        expiresAt: "2026-12-20T18:00:00.000Z",
      }),
    ).toThrow();
    expect(() =>
      buildClientApprovalEmail({
        to: "cliente@ejemplo.com",
        actionUrl,
        workspaceName: "Estudio Norte",
        pieceCount: 1,
        expiresAt: "fecha-invalida",
      }),
    ).toThrow();
  });
});
