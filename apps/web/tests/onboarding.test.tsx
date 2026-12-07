import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { HoyPage } from "../src/app/(workspace)/hub/page";
import {
  acceptWorkspaceInvitationByToken,
  completeUserOnboardingUseCase,
  createAgencyWorkspaceUseCase,
  ensureAuthenticatedWorkspace,
  getUserPreferencesUseCase,
  issueWorkspaceInvitation,
  saveUserPreferencesUseCase,
  setActiveWorkspaceCookieForTests,
  setD1DatabaseForTests,
  setSessionResolverForTests,
} from "../src/server/composition";
import { createTestD1Database, seedTestUser, type TestD1Handle } from "./helpers/test-d1";

describe("Onboarding 60 s en /hub?bienvenida=1 y variante invitada sobre D1 local (Módulo 2.4, Issue 387)", () => {
  let d1: TestD1Handle | null = null;

  afterEach(() => {
    setSessionResolverForTests(null);
    setActiveWorkspaceCookieForTests(null);
    setD1DatabaseForTests(null);
    d1?.close();
    d1 = null;
  });

  it("abre el onboarding al primer acceso, persiste onboardingCompletedAt en D1 y no reabre al recargar ?bienvenida=1", async () => {
    d1 = createTestD1Database();
    setD1DatabaseForTests(d1.binding);
    const userId = crypto.randomUUID();
    seedTestUser(d1, { id: userId, email: "nueva@hubly.mx", emailVerified: true });
    setSessionResolverForTests(() => ({
      claims: { sub: userId, role: "authenticated" },
      email: "nueva@hubly.mx",
      emailVerified: true,
      displayName: "Nueva",
    }));

    // Primer acceso con ?bienvenida=1: onboarding abierto (onboardingCompletedAt === null).
    const firstEl = await HoyPage({ showWelcome: true, todayDate: "2026-12-07" });
    expect((firstEl as React.ReactElement<{ showWelcome?: boolean; welcomeVariant?: string }>).props.showWelcome).toBe(true);
    expect((firstEl as React.ReactElement<{ welcomeVariant?: string }>).props.welcomeVariant).toBe("nuevo");

    // Al completar/omitir se guarda onboardingCompletedAt en user_preferences (monotónico).
    const ctx = await ensureAuthenticatedWorkspace();
    const completed = await completeUserOnboardingUseCase(ctx)();
    expect(completed.onboardingCompletedAt).toBeTruthy();

    // Un cambio de tema posterior conserva onboardingCompletedAt en D1.
    const afterTheme = await saveUserPreferencesUseCase(ctx)({ theme: "dark" });
    expect(afterTheme.onboardingCompletedAt).toBe(completed.onboardingCompletedAt);
    expect((await getUserPreferencesUseCase(ctx)()).onboardingCompletedAt).toBe(completed.onboardingCompletedAt);

    // Recargar /hub?bienvenida=1 ya NO vuelve a abrir el diálogo.
    const reloadEl = await HoyPage({ showWelcome: true, todayDate: "2026-12-07" });
    expect((reloadEl as React.ReactElement<{ showWelcome?: boolean }>).props.showWelcome).toBe(false);

    // En un espacio personal, ?bienvenida=invitacion nunca abre diálogo de agencia (P1-1).
    const personalInviteEl = await HoyPage({ showWelcome: true, welcomeVariant: "invitacion", todayDate: "2026-12-07" });
    expect((personalInviteEl as React.ReactElement<{ showWelcome?: boolean }>).props.showWelcome).toBe(false);
  });

  it("un usuario ya registrado que acepta una invitación entra con variante invitacion y rol real, incluso tras haber completado onboarding previo", async () => {
    d1 = createTestD1Database();
    setD1DatabaseForTests(d1.binding);
    const ownerId = crypto.randomUUID();
    const invitedId = crypto.randomUUID();
    seedTestUser(d1, { id: ownerId, email: "dueno@agencia.mx", emailVerified: true });
    seedTestUser(d1, { id: invitedId, email: "editora@agencia.mx", emailVerified: true });

    // La persona invitada ya completó onboarding en su cuenta anteriormente.
    setSessionResolverForTests(() => ({
      claims: { sub: invitedId, role: "authenticated" },
      email: "editora@agencia.mx",
      emailVerified: true,
      displayName: "Editora",
    }));
    const prevCtx = await ensureAuthenticatedWorkspace();
    await completeUserOnboardingUseCase(prevCtx)();

    setSessionResolverForTests(() => ({
      claims: { sub: ownerId, role: "authenticated" },
      email: "dueno@agencia.mx",
      emailVerified: true,
      displayName: "Dueño",
    }));
    const ownerCtx = await ensureAuthenticatedWorkspace();
    const agency = await createAgencyWorkspaceUseCase(ownerCtx)({ name: "Estudio Norte", slug: "estudio-norte" });
    const agencyCtx = await ensureAuthenticatedWorkspace(agency.id);
    const { invitationPath } = await issueWorkspaceInvitation(agencyCtx, { email: "editora@agencia.mx", role: "editor" });

    setSessionResolverForTests(() => ({
      claims: { sub: invitedId, role: "authenticated" },
      email: "editora@agencia.mx",
      emailVerified: true,
      displayName: "Editora",
    }));
    await acceptWorkspaceInvitationByToken(invitationPath, d1.binding);

    // ?bienvenida=invitacion abre la bienvenida breve de agencia incluso si onboardingCompletedAt ya estaba guardado (P1-1).
    const inviteEl = await HoyPage({ showWelcome: true, welcomeVariant: "invitacion", todayDate: "2026-12-07" });
    const props = (inviteEl as React.ReactElement<{ showWelcome?: boolean; welcomeVariant?: string }>).props;
    expect(props.showWelcome).toBe(true);
    expect(props.welcomeVariant).toBe("invitacion");

    const html = renderToStaticMarkup(inviteEl);
    expect(html).toContain("Estudio Norte");
    expect(html).not.toContain("Nombre de tu agencia");
  });
});
