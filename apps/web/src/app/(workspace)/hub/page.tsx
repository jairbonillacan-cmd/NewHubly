import { type BienvenidaVariante, type HerramientaId, type HubVista } from "@hubly/ui";
import { redirect, unstable_rethrow } from "next/navigation";
import { loadWorkspaceDashboardAction } from "../../../actions";
import { WorkspaceScreen } from "../../../components/WorkspaceScreen";

export const dynamic = "force-dynamic";

// El espacio activo sale de la cookie httpOnly «hubly_ws», no de la URL (#212): las rutas quedan limpias.
export async function HoyPage({ todayDate, showWelcome = false, welcomeVariant, herramienta, hubVista, chatMode = false, initiallyUnread = false }: {
  todayDate?: string; showWelcome?: boolean; welcomeVariant?: BienvenidaVariante | undefined; herramienta?: HerramientaId; hubVista?: HubVista; chatMode?: boolean; initiallyUnread?: boolean;
} = {}) {
  try {
    const data = await loadWorkspaceDashboardAction();
    // El espacio sale de la cookie: al volver atrás o recargar /chat tras cambiar a un espacio sin chat, se va a Hoy en vez de dar 404.
    if (chatMode && !data.chat) redirect("/hub");
    // Persistencia en user_preferences (#387):
    // - ?bienvenida=invitacion solo se abre en espacios de agencia (incluso para cuentas ya registradas que aceptan una nueva invitación).
    // - ?bienvenida=1 se abre únicamente mientras `onboardingCompletedAt` siga vacío (recargar nunca lo reabre).
    const isInviteWelcome = welcomeVariant === "invitacion";
    const shouldShowWelcome = isInviteWelcome
      ? showWelcome && data.activeWorkspace.kind === "agency"
      : showWelcome && !data.preferences.onboardingCompletedAt;
    const effectiveVariant: BienvenidaVariante = isInviteWelcome
      ? "invitacion"
      : data.activeWorkspace.kind === "agency" && data.activeWorkspace.role !== "owner"
        ? "invitacion"
        : "nuevo";
    return (
      <WorkspaceScreen
        initialChat={data.chat ?? null}
        initialContentEnabled={data.content?.enabled ?? false}
        initialContentWeekCount={data.content?.weekCount ?? null}
        initialContentHubSummary={data.content?.hubSummary ?? null}
        initialContentBrands={data.content?.brands ?? []}
        chatMode={chatMode}
        initiallyUnread={initiallyUnread}
        initialStatus="ready" todayDate={todayDate ?? data.todayDate} initialTimezone={data.timezone}
        initialNotes={data.notes} initialHasMoreNotes={data.hasMoreNotes} initialTodos={data.todos} currentUserId={data.currentUserId}
        initialActiveWorkspace={data.activeWorkspace} initialWorkspaces={data.workspaces}
        initialMembers={data.members} initialPendingInvitations={data.pendingInvitations} initialPreferences={data.preferences} initialWallpaperImageUrl={data.wallpaperImageUrl} showWelcome={shouldShowWelcome} welcomeVariant={effectiveVariant} currentUserEmail={data.currentUserEmail} currentUserName={data.currentUserName} initialAvatarUrl={data.avatarUrl} initialPresence={data.presence} {...(herramienta ? { initialHerramienta: herramienta } : {})} {...(hubVista ? { initialHubVista: hubVista } : {})}
      />
    );
  } catch (err) {
    // La redirección a /login por sesión caducada (#92) no es un fallo: se deja pasar.
    unstable_rethrow(err);
    // Solo un mensaje fijo: el error puede contener valores controlados por la persona (CodeQL, log injection).
    console.error("[hoy] No se pudo cargar el espacio");
    const msg = err instanceof Error ? err.message : "";
    if (msg.includes("Sesión caducada")) redirect("/login");
    return <WorkspaceScreen initialStatus="error" {...(todayDate ? { todayDate } : {})} errorMessage="No se pudo cargar tu espacio de trabajo." />;
  }
}

export default async function WorkspaceTodayPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const bienvenida = params.bienvenida;
  if (bienvenida === "invitacion") {
    return HoyPage({ showWelcome: true, welcomeVariant: "invitacion" });
  }
  return HoyPage({ showWelcome: bienvenida === "1" });
}
