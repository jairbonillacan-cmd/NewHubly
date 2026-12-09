"use client";

import { Button } from "@heroui/react";
import { useEffect, useRef, useState } from "react";
import { Icon } from "../espacio/icons";

export interface CalendarioAvisoProps {
  tono: "error" | "info";
  mensaje: string;
  /** «Deshacer» tras mover o «Reintentar» si el servidor falló (movimiento.md, regla 1). */
  accion?: { etiqueta: string; onPress: () => void } | undefined;
  /** Pausa el autocierre (p. ej. mientras hay un modal encima tapando el aviso). */
  pausado?: boolean | undefined;
  onCerrar: () => void;
}

/** Los avisos informativos se cierran solos tras 7 s si no se interactúa con ellos; los de error nunca se cierran solos. */
const AUTO_CLOSE_INFO_MS = 7000;

/** Regla pura de autocierre: solo avisos `info`, sin pausa externa/hover/foco y con la pestaña visible. */
export function debeAutoCerrarAviso(tono: "error" | "info", pausado: boolean, oculto: boolean): boolean {
  return tono === "info" && !pausado && !oculto;
}

/** Aviso flotante del calendario, con la misma superficie y posición que los avisos del espacio. */
export function CalendarioAviso({ tono, mensaje, accion, pausado = false, onCerrar }: CalendarioAvisoProps) {
  const error = tono === "error";
  const [pausadoLocal, setPausadoLocal] = useState(false);
  const estaPausado = pausado || pausadoLocal;
  const onCerrarRef = useRef(onCerrar);
  onCerrarRef.current = onCerrar;

  useEffect(() => {
    if (!debeAutoCerrarAviso(tono, estaPausado, false)) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const programar = () => {
      if (timer) clearTimeout(timer);
      const oculto = typeof document !== "undefined" && document.hidden;
      if (!debeAutoCerrarAviso(tono, estaPausado, oculto)) return;
      timer = setTimeout(() => onCerrarRef.current(), AUTO_CLOSE_INFO_MS);
    };
    const onVisibility = () => {
      if (document.hidden) {
        if (timer) { clearTimeout(timer); timer = null; }
      } else {
        programar();
      }
    };
    programar();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [tono, estaPausado, mensaje]);

  return (
    <div
      role={error ? "alert" : "status"}
      onMouseEnter={() => setPausadoLocal(true)}
      onMouseLeave={() => setPausadoLocal(false)}
      onFocus={() => setPausadoLocal(true)}
      onBlur={() => setPausadoLocal(false)}
      className={error
        ? "hubly-aviso hubly-toast-in fixed inset-x-3 z-40 mx-auto flex w-fit max-w-lg items-center gap-2 rounded-(--radius-pill) border border-(--border-pane) bg-(--surface-raised) py-1.5 pr-2 pl-3.5 text-xs text-(--status-danger-text) shadow-(--shadow-floating)"
        : "hubly-aviso hubly-toast-in hubly-glass-inverted fixed inset-x-3 z-40 mx-auto flex w-fit max-w-lg items-center gap-2 rounded-(--radius-pill) py-1.5 pr-2 pl-4 text-xs"}
    >
      {error && <span className="size-1.5 shrink-0 rounded-full bg-(--status-danger-text)" aria-hidden="true" />}
      <span className="min-w-0 py-0.5 break-words">{mensaje}</span>
      {accion && (
        <Button
          size="sm"
          variant={error ? "danger-soft" : "ghost"}
          className={`hubly-zona-tactil relative h-7 shrink-0 rounded-(--radius-pill) px-2.5 text-xs ${error ? "" : "text-(--glass-inverted-text)"}`}
          onPress={accion.onPress}
        >
          {accion.etiqueta}
        </Button>
      )}
      <Button
        isIconOnly
        size="sm"
        variant="ghost"
        aria-label="Cerrar aviso"
        className={`hubly-zona-tactil relative size-7 min-w-7 shrink-0 rounded-(--radius-pill) ${error ? "" : "text-(--glass-inverted-text)"}`}
        onPress={onCerrar}
      >
        <Icon name="cerrar" className="size-3.5" />
      </Button>
    </div>
  );
}
