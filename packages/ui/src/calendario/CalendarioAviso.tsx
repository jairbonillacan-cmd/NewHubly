"use client";

import { Button } from "@heroui/react";
import { Icon } from "../espacio/icons";

export interface CalendarioAvisoProps {
  tono: "error" | "info";
  mensaje: string;
  /** «Deshacer» tras mover o «Reintentar» si el servidor falló (movimiento.md, regla 1). */
  accion?: { etiqueta: string; onPress: () => void } | undefined;
  onCerrar: () => void;
}

/** Aviso flotante del calendario, con la misma superficie y posición que los avisos del espacio. */
export function CalendarioAviso({ tono, mensaje, accion, onCerrar }: CalendarioAvisoProps) {
  const error = tono === "error";
  return (
    <div
      role={error ? "alert" : "status"}
      className={`hubly-aviso hubly-pop hubly-pop-surface fixed inset-x-3 z-40 mx-auto flex w-fit max-w-lg items-center gap-2 rounded-2xl py-1 pr-1 pl-3 text-xs ${error ? "text-(--status-danger-text)" : "text-(--text-primary)"}`}
    >
      {error && <span className="size-1.5 shrink-0 rounded-full bg-(--status-danger-text)" aria-hidden="true" />}
      <span className="min-w-0 py-1 break-words">{mensaje}</span>
      {accion && (
        <Button size="sm" variant={error ? "danger-soft" : "ghost"} className="hubly-zona-tactil relative h-7 shrink-0 rounded-full px-2.5 text-xs" onPress={accion.onPress}>
          {accion.etiqueta}
        </Button>
      )}
      <Button isIconOnly size="sm" variant="ghost" aria-label="Cerrar aviso" className="hubly-zona-tactil relative size-7 min-w-7 shrink-0 rounded-full" onPress={onCerrar}>
        <Icon name="cerrar" className="size-3.5" />
      </Button>
    </div>
  );
}
