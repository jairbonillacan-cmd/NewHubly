"use client";

import { Button, Input, Label, TextField } from "@heroui/react";
import { useEffect, useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { Icon } from "../espacio/icons";
import { CALENDARIO_LOCALE, CANAL_INFO, ESTADO_PIEZA_LABEL, formatCalendarioDateLong, type CalendarioEstadoPieza, type CalendarioPiezaItem } from "./types";

export interface PiezaHistorialEntrada { id: string; texto: string; momento: string }

export interface PiezaDetalle extends CalendarioPiezaItem { brief: string }

export interface PiezaDetalleDialogProps {
  /** `null` cierra el diálogo. */
  pieza: PiezaDetalle | null;
  /** `null` mientras llega el historial. */
  historial: readonly PiezaHistorialEntrada[] | null;
  /** Estados a los que puede pasar según el flujo v1; vacío si la persona no puede editar. */
  siguientesEstados: readonly CalendarioEstadoPieza[];
  puedeEditar: boolean;
  puedeEliminar: boolean;
  ocupado: boolean;
  error: string | null;
  onCambiarEstado: (estado: CalendarioEstadoPieza) => void;
  onEditar: () => void;
  onEliminar: () => void;
  /** Reprogramar sin arrastrar (WCAG 2.5.7): sin él no se ofrece. */
  onMover?: ((fecha: string) => void) | undefined;
  onCerrar: () => void;
}

/** Fecha y hora de un evento del historial (`at` en ISO UTC), en la zona de quien mira. */
export function formatMomentoHistorial(iso: string): string {
  const fecha = new Date(iso);
  if (Number.isNaN(fecha.getTime())) return "";
  return new Intl.DateTimeFormat(CALENDARIO_LOCALE, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(fecha);
}

const ACCION_ESTADO: Partial<Record<CalendarioEstadoPieza, string>> = {
  idea: "Volver a idea",
  borrador: "Pasar a borrador",
  revision: "Enviar a revisión",
  aprobada: "Aprobar",
  publicada: "Marcar como publicada",
};

/** Verbo del botón que lleva la pieza a `estado` en el flujo editorial. */
export function accionEstado(estado: CalendarioEstadoPieza): string {
  return ACCION_ESTADO[estado] ?? `Pasar a ${ESTADO_PIEZA_LABEL[estado].toLowerCase()}`;
}

function Dato({ etiqueta, valor }: { etiqueta: string; valor: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-xs text-(--text-secondary)">{etiqueta}</dt>
      <dd className="m-0 truncate text-sm font-semibold">{valor}</dd>
    </div>
  );
}

/** Detalle de una pieza: datos, avance en el flujo editorial, historial y acciones según los permisos. */
export function PiezaDetalleDialog({
  pieza, historial, siguientesEstados, puedeEditar, puedeEliminar, ocupado, error, onCambiarEstado, onEditar, onEliminar, onMover, onCerrar,
}: PiezaDetalleDialogProps) {
  const [confirmando, setConfirmando] = useState(false);
  const piezaId = pieza?.id;
  const piezaFecha = pieza?.fecha ?? "";
  const [destino, setDestino] = useState(piezaFecha);
  useEffect(() => setConfirmando(false), [piezaId]);
  useEffect(() => setDestino(piezaFecha), [piezaId, piezaFecha]);

  return (
    <ModalOverlay isOpen={pieza !== null} onOpenChange={(open) => { if (!open && !ocupado) onCerrar(); }} isDismissable={!ocupado} className="hubly-modal-overlay fixed inset-0 z-50 bg-(--glass-hover) backdrop-blur-xs">
      <Modal className="hubly-pop hubly-modal max-w-lg">
        <Dialog className="hubly-pop-surface flex flex-col overflow-hidden rounded-2xl text-(--text-primary) outline-none">
          {pieza && (
            <>
              <div className="flex shrink-0 items-start gap-2.5 border-b border-(--glass-line) px-4 py-3">
                <div className="flex min-w-0 grow flex-col gap-1">
                  <Heading slot="title" className="m-0 text-base font-semibold break-words">{pieza.titulo}</Heading>
                  <span className="text-xs text-(--text-secondary)">
                    {ESTADO_PIEZA_LABEL[pieza.estado]}{pieza.visibilidad === "private" ? " · Solo tú la ves" : ""}
                  </span>
                </div>
                <Button isIconOnly size="sm" variant="ghost" aria-label="Cerrar" isDisabled={ocupado} onPress={onCerrar}><Icon name="cerrar" /></Button>
              </div>
              <div className="flex min-h-0 flex-col gap-5 overflow-y-auto px-4 py-5">
                <dl className="m-0 grid grid-cols-2 gap-3">
                  <Dato etiqueta="Fecha" valor={`${formatCalendarioDateLong(pieza.fecha)}${pieza.hora ? ` · ${pieza.hora.slice(0, 5)}` : ""}`} />
                  <Dato etiqueta="Canal" valor={CANAL_INFO[pieza.canal].label} />
                  <Dato etiqueta="Marca" valor={pieza.marcaNombre?.trim() || "Sin marca"} />
                  <Dato etiqueta="Responsable" valor={pieza.responsableNombre ?? "Sin responsable"} />
                  {pieza.campana && <Dato etiqueta="Campaña" valor={pieza.campana} />}
                </dl>
                {pieza.brief && <p className="m-0 text-sm whitespace-pre-wrap text-(--text-secondary)">{pieza.brief}</p>}
                {siguientesEstados.length > 0 && (
                  <div role="group" aria-label="Cambiar estado" className="flex flex-wrap gap-2">
                    {siguientesEstados.map((estado) => (
                      <Button key={estado} size="sm" variant="outline" className="min-h-11" isDisabled={ocupado} onPress={() => onCambiarEstado(estado)}>
                        {accionEstado(estado)}
                      </Button>
                    ))}
                  </div>
                )}
                {puedeEditar && onMover && (
                  <form
                    className="flex items-end gap-2"
                    onSubmit={(event) => { event.preventDefault(); if (destino && destino !== pieza.fecha) onMover(destino); }}
                  >
                    <TextField value={destino} onChange={setDestino} className="grow">
                      <Label>Mover a</Label>
                      <Input type="date" className="min-h-11" />
                    </TextField>
                    <Button type="submit" variant="outline" className="min-h-11" isDisabled={ocupado || !destino || destino === pieza.fecha}>Mover</Button>
                  </form>
                )}
                <section aria-labelledby="pieza-historial" className="flex flex-col gap-2">
                  <h3 id="pieza-historial" className="m-0 text-sm font-semibold">Historial</h3>
                  {historial === null ? (
                    <div aria-hidden="true" className="flex flex-col gap-2">
                      {Array.from({ length: 2 }, (_, i) => <div key={i} className="min-h-5 rounded-md bg-(--glass-hover)" />)}
                    </div>
                  ) : historial.length === 0 ? (
                    <p className="m-0 text-sm text-(--text-secondary)">Sin cambios registrados.</p>
                  ) : (
                    <ol className="m-0 flex list-none flex-col gap-2 p-0">
                      {historial.map((entrada) => (
                        <li key={entrada.id} className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
                          <span>{entrada.texto}</span>
                          <time dateTime={entrada.momento} className="text-xs text-(--text-muted)">{formatMomentoHistorial(entrada.momento)}</time>
                        </li>
                      ))}
                    </ol>
                  )}
                </section>
                {error && <p role="alert" className="hubly-pop m-0 text-sm text-(--status-danger-text)">{error}</p>}
              </div>
              {(puedeEditar || puedeEliminar) && (
                <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-(--glass-line) px-4 py-3">
                  {confirmando ? (
                    <>
                      <span className="mr-auto text-sm">¿Eliminar esta pieza? No se puede deshacer.</span>
                      <Button variant="ghost" className="min-h-11" isDisabled={ocupado} onPress={() => setConfirmando(false)}>Cancelar</Button>
                      <Button variant="danger" className="min-h-11" isPending={ocupado} onPress={onEliminar}>Eliminar</Button>
                    </>
                  ) : (
                    <>
                      {puedeEliminar && <Button variant="danger-soft" className="mr-auto min-h-11" isDisabled={ocupado} onPress={() => setConfirmando(true)}>Eliminar</Button>}
                      {puedeEditar && <Button variant="primary" className="min-h-11" isDisabled={ocupado} onPress={onEditar}>Editar</Button>}
                    </>
                  )}
                </div>
              )}
            </>
          )}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
