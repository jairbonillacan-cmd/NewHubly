"use client";
import { Button, EspacioEstado, Hubi } from "@hubly/ui";
import React, { useEffect, useState } from "react";
import { acceptWorkspaceInvitationAction } from "../actions";
import { TurnstileWidget } from "./auth/TurnstileWidget";

/** Lee el token del fragmento y lo quita de la barra de direcciones y del historial. */
export function consumeInvitationHashToken(
  loc: { hash: string } | undefined,
  hist?: { replaceState: (data: unknown, unused: string, url?: string | URL | null) => void },
): string {
  const raw = (loc?.hash ?? "").replace(/^#/, "").trim();
  if (raw && hist) hist.replaceState(null, "", "/invitacion");
  return raw;
}

export interface InvitacionScreenProps {
  /** Correo de la sesión; "" si la sesión no trae correo; null si no hay sesión. */
  sessionEmail: string | null;
  initialToken?: string;
  onNavigate?: (path: string) => void;
  turnstileSiteKey?: string | null;
}

type Estado = { kind: "listo" } | { kind: "enviando" } | { kind: "error"; message: string; retry: boolean };

export function InvitacionScreen({ sessionEmail, initialToken = "", onNavigate, turnstileSiteKey = null }: InvitacionScreenProps) {
  const [token, setToken] = useState(initialToken);
  const [estado, setEstado] = useState<Estado>({ kind: "listo" });
  const [turnstileToken, setTurnstileToken] = useState("");
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);
  const navigate = (path: string) => { if (onNavigate) onNavigate(path); else window.location.assign(path); };

  useEffect(() => {
    const extracted = consumeInvitationHashToken(window.location, window.history);
    if (extracted) setToken(extracted);
  }, []);

  if (sessionEmail === null) {
    return (
      <EspacioEstado
        title="Invitación a una agencia"
        message="Para aceptarla, inicia sesión con el correo al que llegó la invitación y después vuelve a abrir el enlace que recibiste."
        action={{ label: "Iniciar sesión", onPress: () => navigate("/login") }}
      />
    );
  }

  if (!token) {
    return (
      <EspacioEstado
        title="Falta el enlace de invitación"
        message="Abre el enlace completo que te compartieron. Si ya lo usaste o venció, pide uno nuevo a quien administra la agencia."
        action={{ label: "Ir a tu Hub", onPress: () => navigate("/hub") }}
      />
    );
  }

  const aceptar = async () => {
    setEstado({ kind: "enviando" });
    const res = await acceptWorkspaceInvitationAction({
      token,
      ...(turnstileToken ? { turnstileToken } : {}),
    }).catch(() => null);
    if (res?.ok) { navigate("/hub?bienvenida=invitacion"); return; }
    if (turnstileSiteKey) {
      setTurnstileToken("");
      setTurnstileResetKey((prev) => prev + 1);
    }
    setEstado({ kind: "error", message: res?.message ?? "No se pudo aceptar la invitación. Inténtalo de nuevo en unos minutos.", retry: !res || res.code === "ERROR" });
  };

  if (estado.kind === "error" && (!estado.retry || !turnstileSiteKey)) {
    return (
      <EspacioEstado
        title="No se pudo aceptar la invitación"
        message={estado.message}
        action={estado.retry ? { label: "Reintentar", onPress: () => void aceptar() } : { label: "Ir a tu Hub", onPress: () => navigate("/hub") }}
      />
    );
  }

  if (!turnstileSiteKey) {
    return (
      <EspacioEstado
        title="Invitación a una agencia"
        message={`Vas a unirte con la cuenta ${sessionEmail || "actual"}. El correo debe coincidir con el de la invitación.`}
        busy={estado.kind === "enviando"}
        action={{ label: estado.kind === "enviando" ? "Aceptando…" : "Aceptar invitación", onPress: () => { if (estado.kind !== "enviando") void aceptar(); } }}
      />
    );
  }

  const busy = estado.kind === "enviando";
  const isRetryError = estado.kind === "error";

  return (
    <main aria-busy={busy} role={busy ? "status" : "alert"} className="relative isolate flex min-h-dvh items-center justify-center bg-(--surface-canvas) p-4 text-(--text-primary)">
      <div className="hubly-ui-enter flex w-full max-w-md flex-col items-center gap-4 rounded-(--radius-modal) border border-(--border-pane) bg-(--surface-raised) px-6 py-8 text-center shadow-(--shadow-floating)">
        <Hubi acabado="volumen" pose="sentado" tamano={96} decorativo {...(busy ? { className: "hubly-float" } : {})} />
        <h1 className="m-0 text-xl font-medium tracking-(--tracking-tight)">{isRetryError ? "No se pudo aceptar la invitación" : "Invitación a una agencia"}</h1>
        <p className="m-0 text-sm leading-relaxed text-(--text-secondary)">
          {isRetryError ? estado.message : `Vas a unirte con la cuenta ${sessionEmail || "actual"}. El correo debe coincidir con el de la invitación.`}
        </p>
        <TurnstileWidget
          siteKey={turnstileSiteKey}
          action="invitation"
          onToken={setTurnstileToken}
          resetKey={turnstileResetKey}
        />
        <Button
          variant="primary"
          className="hubly-pressable min-h-11 rounded-(--radius-pill) px-5"
          isDisabled={busy || !turnstileToken}
          onPress={() => { if (!busy && turnstileToken) void aceptar(); }}
        >
          {busy ? "Aceptando…" : isRetryError ? "Reintentar" : "Aceptar invitación"}
        </Button>
      </div>
    </main>
  );
}
