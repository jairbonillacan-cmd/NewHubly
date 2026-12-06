import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import nextConfig from "../next.config";
import { InvitacionScreen, consumeInvitationHashToken } from "../src/components/InvitacionScreen";
import { NextRequest } from "next/server";
import { middleware } from "../src/middleware";
import {
  acceptWorkspaceInvitationByToken,
  acceptWorkspaceInvitationSafely,
  classifyInvitationError,
  createAgencyWorkspaceUseCase,
  ensureAuthenticatedWorkspace,
  issueWorkspaceInvitation,
  resolveActiveWorkspaceCookie,
  setBetterAuthForTests,
  setD1DatabaseForTests,
  setSessionResolverForTests,
} from "../src/server/composition";
import { createTestD1Database, seedTestUser, type TestD1Handle } from "./helpers/test-d1";

describe("Página /invitacion (#64; revisión de #86, puntos 2 y 3)", () => {
  let d1: TestD1Handle | null = null;

  afterEach(() => {
    setBetterAuthForTests(null);
    setSessionResolverForTests(null);
    setD1DatabaseForTests(null);
    d1?.close();
    d1 = null;
  });

  it("quita el token del fragmento y del historial, y no envía Referer", async () => {
    const replaceState = vi.fn();
    expect(consumeInvitationHashToken({ hash: "#tok_secreto_1234567890" }, { replaceState })).toBe("tok_secreto_1234567890");
    expect(replaceState).toHaveBeenCalledWith(null, "", "/invitacion");
    expect(consumeInvitationHashToken({ hash: "" }, { replaceState })).toBe("");
    expect(replaceState).toHaveBeenCalledTimes(1);
    const headers = await nextConfig.headers?.();
    expect(headers).toContainEqual({ source: "/invitacion", headers: [{ key: "Referrer-Policy", value: "no-referrer" }] });
  });

  it("sin sesión explica qué hacer en vez de ofrecer aceptar; con sesión muestra la cuenta", () => {
    const sinSesion = renderToStaticMarkup(<InvitacionScreen sessionEmail={null} initialToken={"a".repeat(43)} />);
    expect(sinSesion).toContain("inicia sesión con el correo al que llegó la invitación");
    expect(sinSesion).not.toContain("Aceptar invitación");
    const conSesion = renderToStaticMarkup(<InvitacionScreen sessionEmail="ana@estudio.mx" initialToken={"a".repeat(43)} />);
    expect(conSesion).toContain("Aceptar invitación");
    expect(conSesion).toContain("ana@estudio.mx");
    expect(renderToStaticMarkup(<InvitacionScreen sessionEmail="ana@estudio.mx" />)).toContain("Falta el enlace de invitación");
  });

  it("clasifica los fallos con códigos estables, sin depender del texto que oculta Next.js en producción", () => {
    expect(classifyInvitationError(new Error("Sesión caducada"))).toBe("SIN_SESION");
    expect(classifyInvitationError(Object.assign(new Error("El correo verificado de tu cuenta no coincide"), { code: "42501" }))).toBe("CORREO_NO_COINCIDE");
    expect(classifyInvitationError(Object.assign(new Error("Usuario no autenticado"), { code: "42501" }))).toBe("SIN_SESION");
    expect(classifyInvitationError(Object.assign(new Error("x"), { code: "22023" }))).toBe("INVALIDA");
    expect(classifyInvitationError(Object.assign(new Error("x"), { code: "23505" }))).toBe("YA_MIEMBRO");
    expect(classifyInvitationError(new Error("El usuario ya es miembro de esta agencia"))).toBe("YA_MIEMBRO");
    expect(classifyInvitationError(new Error("Invitación inválida, vencida o ya utilizada"))).toBe("INVALIDA");
    expect(classifyInvitationError({ name: "ZodError", message: "token" })).toBe("INVALIDA");
    expect(classifyInvitationError(new Error("conexión perdida"))).toBe("ERROR");
  });

  it("el middleware refresca la sesión en /invitacion y no la redirige a /login", async () => {
    const getSession = vi.fn().mockResolvedValue({ response: null, headers: new Headers() });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    setBetterAuthForTests({ api: { getSession } } as any);
    const res = await middleware(new NextRequest("http://localhost:3100/invitacion"));
    expect(getSession).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(200);
  });

  it("acceptWorkspaceInvitationByToken aprovisiona el espacio personal si no existe y rechaza tokens no-string como INVALIDA (issue 293, D1)", async () => {
    d1 = createTestD1Database();
    setD1DatabaseForTests(d1.binding);
    const ownerId = crypto.randomUUID();
    const invitedId = crypto.randomUUID();
    seedTestUser(d1, { id: ownerId, email: "owner@agencia.es", emailVerified: true });
    seedTestUser(d1, { id: invitedId, email: "inv@agencia.es", emailVerified: true });

    setSessionResolverForTests(() => ({ claims: { sub: ownerId, role: "authenticated" }, email: "owner@agencia.es", emailVerified: true, displayName: null }));
    const ownerCtx = await ensureAuthenticatedWorkspace();
    const agency = await createAgencyWorkspaceUseCase(ownerCtx)({ name: "Agencia Invitada", slug: "ag-invitada" });
    const agencyCtx = await ensureAuthenticatedWorkspace(agency.id);
    const { invitationPath } = await issueWorkspaceInvitation(agencyCtx, { email: "inv@agencia.es", role: "editor" });

    // El invitado todavía no tiene espacio personal en D1; al aceptar se une a la agencia y recibe su espacio personal NV-1.
    setSessionResolverForTests(() => ({ claims: { sub: invitedId, role: "authenticated" }, email: "inv@agencia.es", emailVerified: true, displayName: null }));
    const result = await acceptWorkspaceInvitationByToken(invitationPath, d1.binding);
    expect(result).toEqual({ workspaceId: agency.id });
    expect(await resolveActiveWorkspaceCookie()).toBe(agency.id);

    const personalRows = d1.sqlite
      .prepare("SELECT w.id FROM workspaces w JOIN workspace_members m ON m.workspace_id = w.id WHERE m.user_id = ? AND w.kind = 'personal'")
      .all(invitedId) as Array<{ id: string }>;
    expect(personalRows).toHaveLength(1);

    // Token no-string devuelve INVALIDA sin lanzar TypeError antes de Zod.
    expect(await acceptWorkspaceInvitationSafely(123 as unknown as string, d1.binding)).toMatchObject({ ok: false, code: "INVALIDA" });
  });
});
