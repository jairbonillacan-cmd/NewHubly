"use client";
import type { PublicApprovalPieceView, PublicApprovalSignedPortalView } from "@hubly/application";
import {
  AprobacionPortal,
  AprobacionPortalEsqueleto,
  EspacioEstado,
  Wallpaper,
  type AprobacionDecisionTipo,
  type AprobacionPortalPieza,
} from "@hubly/ui";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { TurnstileWidget } from "../auth/TurnstileWidget";

/** Ruta pública del portal; el token nunca forma parte de ella (ADR 0018 §4). */
export const APROBACION_PATH = "/aprobar";
export const APROBACION_NO_DISPONIBLE = "Este enlace ya no está disponible. Pide uno nuevo a tu equipo.";
/** Sin Site Key (solo en desarrollo) el servidor omite Turnstile; el contrato exige un valor no vacío. */
const TURNSTILE_LOCAL_PLACEHOLDER = "sin-verificacion-local";

/** Lee el token del fragmento y lo quita de la barra de direcciones y del historial antes de usarlo. */
export function consumeApprovalHashToken(
  loc: { hash: string } | undefined,
  hist?: { replaceState: (data: unknown, unused: string, url?: string | URL | null) => void },
): string {
  const raw = (loc?.hash ?? "").replace(/^#/, "").trim();
  if (raw && hist) hist.replaceState(null, "", APROBACION_PATH);
  return raw;
}

/** Traduce la pieza pública del API a la forma del componente de UI (solo texto: nunca HTML). */
export function piezaPortalDesdeVista(pieza: PublicApprovalPieceView): AprobacionPortalPieza {
  return {
    id: pieza.id,
    titulo: pieza.title,
    canal: pieza.channel,
    fecha: pieza.plannedDate,
    hora: pieza.plannedTime,
    copy: pieza.body,
    estado: pieza.state,
    decision: pieza.decision
      ? { tipo: pieza.decision.decision, nombre: pieza.decision.reviewerName, comentario: pieza.decision.comment }
      : null,
    contenidoReemplazado: pieza.contentSuperseded,
    medios: pieza.media.map((m) => ({
      id: m.assetId,
      url: m.url,
      tipo: m.mimeType.startsWith("video/") ? "video" : "imagen",
      nombre: m.fileName,
      ancho: m.width,
      alto: m.height,
    })),
  };
}

type Carga =
  | { kind: "cargando" }
  | { kind: "no_disponible" }
  | { kind: "error"; mensaje: string }
  | { kind: "listo"; vista: PublicApprovalSignedPortalView };

async function leerError(res: Response, porDefecto: string): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
  return typeof body?.error === "string" && body.error.trim() ? body.error : porDefecto;
}

async function pedirVista(token: string): Promise<Carga> {
  const res = await fetch("/api/aprobacion/ver", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token }),
    cache: "no-store",
    credentials: "omit",
    referrerPolicy: "no-referrer",
  }).catch(() => null);
  if (!res) return { kind: "error", mensaje: "No pudimos conectar. Revisa tu conexión e inténtalo de nuevo." };
  if (res.status === 404) return { kind: "no_disponible" };
  if (!res.ok) return { kind: "error", mensaje: await leerError(res, "No pudimos cargar el contenido. Inténtalo de nuevo.") };
  return { kind: "listo", vista: (await res.json()) as PublicApprovalSignedPortalView };
}

export interface AprobacionScreenProps {
  turnstileSiteKey: string | null;
}

export function AprobacionScreen({ turnstileSiteKey }: AprobacionScreenProps) {
  const tokenRef = useRef("");
  const [carga, setCarga] = useState<Carga>({ kind: "cargando" });
  const [nombre, setNombre] = useState("");
  const [turnstileToken, setTurnstileToken] = useState("");
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);
  const [enviandoId, setEnviandoId] = useState<string | null>(null);
  const [errores, setErrores] = useState<Record<string, string>>({});

  const recargar = useCallback(async () => {
    if (!tokenRef.current) { setCarga({ kind: "no_disponible" }); return; }
    const siguiente = await pedirVista(tokenRef.current);
    // Mantener lo anterior: un fallo al refrescar no borra lo que el cliente ya ve.
    setCarga((actual) => (actual.kind === "listo" && siguiente.kind === "error" ? actual : siguiente));
  }, []);

  useEffect(() => {
    tokenRef.current = consumeApprovalHashToken(window.location, window.history);
    void recargar();
  }, [recargar]);

  const decidir = async (piezaId: string, decision: AprobacionDecisionTipo, comentario: string) => {
    if (enviandoId) return;
    setEnviandoId(piezaId);
    setErrores((prev) => {
      const resto = { ...prev };
      delete resto[piezaId];
      return resto;
    });
    const res = await fetch("/api/aprobacion/decision", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token: tokenRef.current,
        pieceId: piezaId,
        decision,
        reviewerName: nombre.trim(),
        ...(comentario ? { comment: comentario } : {}),
        turnstileToken: turnstileSiteKey ? turnstileToken : TURNSTILE_LOCAL_PLACEHOLDER,
      }),
      cache: "no-store",
      credentials: "omit",
      referrerPolicy: "no-referrer",
    }).catch(() => null);
    // Cada token de Turnstile sirve una sola vez: se pide uno nuevo tras cualquier envío.
    if (turnstileSiteKey) { setTurnstileToken(""); setTurnstileResetKey((n) => n + 1); }

    if (res?.ok) {
      setCarga((actual) => actual.kind !== "listo" ? actual : {
        kind: "listo",
        vista: {
          ...actual.vista,
          pieces: actual.vista.pieces.map((p) => p.id !== piezaId ? p : {
            ...p,
            state: decision,
            decision: { decision, reviewerName: nombre.trim(), comment: comentario || null, createdAt: new Date().toISOString() },
          }),
        },
      });
      setEnviandoId(null);
      void recargar();
      return;
    }
    setEnviandoId(null);
    if (!res) {
      setErrores((prev) => ({ ...prev, [piezaId]: "No pudimos conectar. Revisa tu conexión e inténtalo de nuevo." }));
      return;
    }
    const mensaje = await leerError(res, "No pudimos registrar tu respuesta. Inténtalo de nuevo.");
    // El enlace caducó o lo revocaron mientras el cliente revisaba: misma pantalla que al abrirlo.
    if (res.status === 404 && mensaje === APROBACION_NO_DISPONIBLE) { setCarga({ kind: "no_disponible" }); return; }
    // Ya decidida o retirada: se refresca para mostrar el estado real.
    if (res.status === 409) void recargar();
    setErrores((prev) => ({ ...prev, [piezaId]: mensaje }));
  };

  return (
    <main className="relative isolate min-h-dvh text-(--text-primary)">
      <Wallpaper fondo="contornos" />
      {carga.kind === "cargando" && <AprobacionPortalEsqueleto />}
      {carga.kind === "no_disponible" && (
        <EspacioEstado title="Enlace no disponible" message={APROBACION_NO_DISPONIBLE} />
      )}
      {carga.kind === "error" && (
        <EspacioEstado
          title="No pudimos cargar el contenido"
          message={carga.mensaje}
          action={{ label: "Reintentar", onPress: () => { setCarga({ kind: "cargando" }); void recargar(); } }}
        />
      )}
      {carga.kind === "listo" && (
        <AprobacionPortal
          espacioNombre={carga.vista.workspaceName}
          marca={carga.vista.brand ? { nombre: carga.vista.brand.name, color: carga.vista.brand.color } : null}
          etiqueta={carga.vista.label}
          caducaEl={carga.vista.expiresAt}
          piezas={carga.vista.pieces.map(piezaPortalDesdeVista)}
          nombre={nombre}
          onNombre={setNombre}
          verificacion={turnstileSiteKey ? (
            <TurnstileWidget siteKey={turnstileSiteKey} action="approval_decision" onToken={setTurnstileToken} resetKey={turnstileResetKey} />
          ) : null}
          verificacionLista={!turnstileSiteKey || turnstileToken.length > 0}
          enviandoId={enviandoId}
          errores={errores}
          onDecidir={(id, decision, comentario) => void decidir(id, decision, comentario)}
        />
      )}
    </main>
  );
}
