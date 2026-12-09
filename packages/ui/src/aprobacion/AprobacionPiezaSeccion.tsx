"use client";

import { Button } from "@heroui/react";
import { useState } from "react";
import { formatMomentoHistorial } from "../calendario/PiezaDetalleDialog";
import { formatCaducidadAprobacion, type AprobacionEstadoPieza } from "./AprobacionPortal";

export type AprobacionEnlaceVigencia = "vivo" | "vencido" | "revocado";

/** Enlace que incluye la pieza activa, visto por el equipo (sin token: solo metadatos). */
export interface AprobacionEnlaceItem {
  id: string;
  etiqueta: string | null;
  creadoEl: string;
  caducaEl: string;
  vigencia: AprobacionEnlaceVigencia;
  estadoPieza: AprobacionEstadoPieza;
}

export interface AprobacionDecisionItem {
  id: string;
  tipo: "aprobada" | "cambios";
  nombre: string;
  comentario: string | null;
  fecha: string;
}

export interface AprobacionPiezaSeccionProps {
  /** `null` mientras carga. */
  enlaces: readonly AprobacionEnlaceItem[] | null;
  decisiones: readonly AprobacionDecisionItem[] | null;
  /** La pieza está ahora en `aprobacion_cliente`. */
  enAprobacion: boolean;
  /** Owner/admin: puede revocar enlaces y retirar la pieza. */
  puedeGestionar: boolean;
  /** La pieza está en revisión y la persona puede enviarla. */
  puedeEnviar: boolean;
  error?: string | null | undefined;
  onEnviar?: (() => void) | undefined;
  onRevocar: (linkId: string) => Promise<string | null>;
  onRetirar: () => Promise<string | null>;
}

const VIGENCIA_TEXTO: Record<AprobacionEnlaceVigencia, { texto: string; clase: string }> = {
  vivo: { texto: "Activo", clase: "bg-(--accent-primary-subtle) text-(--accent-primary)" },
  vencido: { texto: "Vencido", clase: "bg-(--status-warning-bg) text-(--status-warning-text)" },
  revocado: { texto: "Revocado", clase: "bg-(--surface-subtle) text-(--text-secondary)" },
};

const ESTADO_PIEZA_TEXTO: Record<AprobacionEstadoPieza, string> = {
  pendiente: "Esperando respuesta",
  aprobada: "Aprobó el cliente",
  cambios: "Pidió cambios",
  retirada: "Retirada por el equipo",
};

export function AprobacionPiezaSeccion({
  enlaces, decisiones, enAprobacion, puedeGestionar, puedeEnviar, error, onEnviar, onRevocar, onRetirar,
}: AprobacionPiezaSeccionProps) {
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [confirmando, setConfirmando] = useState<string | null>(null);
  const [fallo, setFallo] = useState<string | null>(null);

  const ejecutar = async (clave: string, accion: () => Promise<string | null>) => {
    setOcupado(clave);
    setFallo(null);
    const resultado = await accion();
    setOcupado(null);
    setConfirmando(null);
    if (resultado) setFallo(resultado);
  };

  const sinHistorial = enlaces !== null && enlaces.length === 0 && (decisiones?.length ?? 0) === 0;

  return (
    <section aria-labelledby="pieza-aprobacion-titulo" aria-busy={enlaces === null} className="flex flex-col gap-3 border-t border-(--border-subtle) pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="pieza-aprobacion-titulo" className="m-0 text-sm font-medium">Aprobación del cliente</h3>
        <div className="flex flex-wrap gap-1.5">
          {puedeEnviar && onEnviar && (
            <Button size="sm" variant="secondary" className="hubly-pressable min-h-11 rounded-(--radius-pill) px-4" onPress={onEnviar}>Enviar a aprobación</Button>
          )}
          {enAprobacion && puedeGestionar && (
            <Button
              size="sm"
              variant="outline"
              className="hubly-pressable min-h-11 rounded-(--radius-pill) px-4"
              isPending={ocupado === "retirar"}
              isDisabled={ocupado !== null}
              onPress={() => void ejecutar("retirar", onRetirar)}
            >
              {ocupado === "retirar" ? "Retirando…" : "Retirar de aprobación"}
            </Button>
          )}
        </div>
      </div>

      {(fallo ?? error) && <p role="alert" className="hubly-pop m-0 text-sm text-(--status-danger-text)">{fallo ?? error}</p>}

      {enlaces === null ? (
        <div aria-hidden="true" className="flex flex-col gap-2">
          <div className="h-14 rounded-(--radius-subcard) bg-(--surface-subtle)" />
        </div>
      ) : sinHistorial ? (
        <p className="m-0 text-xs text-(--text-secondary)">
          {puedeEnviar
            ? "Cuando la pieza esté lista, envíala a tu cliente para que la apruebe o pida cambios sin crear cuenta."
            : "Esta pieza aún no se ha enviado a tu cliente. Pásala a revisión para poder enviarla."}
        </p>
      ) : (
        <ul aria-label="Enlaces de aprobación de esta pieza" className="m-0 flex list-none flex-col gap-2 p-0">
          {enlaces.map((enlace) => {
            const vigencia = VIGENCIA_TEXTO[enlace.vigencia];
            return (
              <li key={enlace.id} className="flex flex-col gap-1.5 rounded-(--radius-subcard) border border-(--border-subtle) bg-(--surface-subtle) px-3.5 py-2.5">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="min-w-0 grow truncate text-sm font-semibold text-(--text-primary)">
                    {enlace.etiqueta ?? `Envío del ${formatMomentoHistorial(enlace.creadoEl)}`}
                  </span>
                  <span className={`shrink-0 rounded-md px-1.5 py-0.5 font-semibold ${vigencia.clase}`}>{vigencia.texto}</span>
                </div>
                <p className="m-0 text-xs text-(--text-secondary)">
                  {ESTADO_PIEZA_TEXTO[enlace.estadoPieza]}
                  {enlace.vigencia === "vivo" && ` · disponible hasta el ${formatCaducidadAprobacion(enlace.caducaEl)}`}
                </p>
                {enlace.vigencia === "vivo" && puedeGestionar && (
                  confirmando === enlace.id ? (
                    <div className="flex flex-col gap-1.5">
                    <p className="m-0 text-xs text-(--text-secondary)">
                      El enlace dejará de funcionar y las piezas que aún esperan respuesta vuelven a revisión.
                    </p>
                    <div className="flex flex-col gap-1.5 sm:flex-row-reverse sm:justify-end">
                      <Button
                        size="sm"
                        variant="danger-soft"
                        className="min-h-11 w-full sm:w-auto"
                        isPending={ocupado === enlace.id}
                        onPress={() => void ejecutar(enlace.id, () => onRevocar(enlace.id))}
                      >
                        Confirmar revocación
                      </Button>
                      <Button size="sm" variant="ghost" className="min-h-11 w-full sm:w-auto" isDisabled={ocupado !== null} onPress={() => setConfirmando(null)}>
                        Cancelar
                      </Button>
                    </div>
                    </div>
                  ) : (
                    <div>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="min-h-11 text-xs text-(--status-danger-text)"
                        isDisabled={ocupado !== null}
                        onPress={() => setConfirmando(enlace.id)}
                      >
                        Revocar enlace
                      </Button>
                    </div>
                  )
                )}
              </li>
            );
          })}
        </ul>
      )}

      {decisiones && decisiones.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <h4 className="m-0 text-xs font-semibold text-(--text-secondary)">Respuestas del cliente</h4>
          <ul aria-label="Respuestas del cliente" className="m-0 flex list-none flex-col gap-1.5 p-0">
            {decisiones.map((d) => (
              <li key={d.id} className="flex flex-col gap-0.5 rounded-(--radius-subcard) border border-(--border-subtle) bg-(--surface-subtle) px-3.5 py-2.5 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-(--text-primary)">
                    {d.tipo === "aprobada" ? `Aprobó ${d.nombre}` : `${d.nombre} pidió cambios`}
                  </span>
                  <span className="text-(--text-muted)">{formatMomentoHistorial(d.fecha)}</span>
                </div>
                {d.comentario && <p className="m-0 whitespace-pre-wrap text-(--text-primary)">{d.comentario}</p>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
