"use client";

import { Button, Input, Label, TextField } from "@heroui/react";
import { useEffect, useState, type ReactNode } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { Icon } from "../espacio/icons";
import { fechaPiezaValida } from "./PiezaFormDialog";
import {
  CALENDARIO_LOCALE,
  CANAL_INFO,
  ESTADO_BADGE_CLASS,
  ESTADO_PIEZA_LABEL,
  MARCA_COLOR_BG,
  formatCalendarioDateLong,
  sumarDiasIso,
  type CalendarioEstadoPieza,
  type CalendarioPiezaItem,
} from "./types";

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
  /** Hoy en la zona local, para el acceso rápido «Mañana» en «Mover a». */
  todayDate?: string | undefined;
  /** Fecha pasada sin publicar ni medir: muestra aviso semántico en la cabecera. */
  atrasada?: boolean | undefined;
  onCambiarEstado: (estado: CalendarioEstadoPieza) => void;
  onEditar: () => void;
  /** Abre «Nueva pieza» precargada con esta pieza (solo cuando la persona puede crear). */
  onDuplicar?: (() => void) | undefined;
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

function Dato({ etiqueta, valor }: { etiqueta: string; valor: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-xs text-(--text-secondary)">{etiqueta}</dt>
      <dd className="m-0 text-sm font-semibold break-words">{valor}</dd>
    </div>
  );
}

/** Detalle de una pieza: datos, avance en el flujo editorial, historial y acciones según los permisos. */
export function PiezaDetalleDialog({
  pieza, historial, siguientesEstados, puedeEditar, puedeEliminar, ocupado, error, todayDate, atrasada = false,
  onCambiarEstado, onEditar, onDuplicar, onEliminar, onMover, onCerrar,
}: PiezaDetalleDialogProps) {
  const [confirmando, setConfirmando] = useState(false);
  const piezaId = pieza?.id;
  const piezaFecha = pieza?.fecha ?? "";
  const [destino, setDestino] = useState(piezaFecha);
  useEffect(() => setConfirmando(false), [piezaId]);
  useEffect(() => setDestino(piezaFecha), [piezaId, piezaFecha]);

  const destinoValido = fechaPiezaValida(destino) && destino !== piezaFecha;
  const manana = todayDate && fechaPiezaValida(todayDate) ? sumarDiasIso(todayDate, 1) : null;
  const proximaSemana = piezaFecha && fechaPiezaValida(piezaFecha) ? sumarDiasIso(piezaFecha, 7) : null;
  const hayPie = puedeEditar || puedeEliminar || Boolean(onDuplicar);

  return (
    <ModalOverlay isOpen={pieza !== null} onOpenChange={(open) => { if (!open && !ocupado) onCerrar(); }} isDismissable={!ocupado} className="hubly-modal-overlay fixed inset-0 z-50 bg-(--glass-hover) backdrop-blur-xs">
      <Modal className="hubly-pop hubly-modal max-w-lg">
        <Dialog className="flex flex-col overflow-hidden rounded-(--radius-modal) border border-(--border-pane) bg-(--surface-raised) text-(--text-primary) shadow-(--shadow-modal) outline-none">
          {pieza && (
            <>
              <div className="flex shrink-0 items-start gap-2.5 border-b border-(--border-subtle) px-5 py-4">
                <div className="flex min-w-0 grow flex-col gap-1.5">
                  <Heading slot="title" className="m-0 text-base font-medium tracking-(--tracking-tight) break-words">{pieza.titulo}</Heading>
                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-(--text-secondary)">
                    <span className={`inline-flex items-center rounded-(--radius-pill) px-2.5 py-0.5 font-medium ${ESTADO_BADGE_CLASS[pieza.estado]}`}>
                      {ESTADO_PIEZA_LABEL[pieza.estado]}
                    </span>
                    {atrasada && (
                      <span className="rounded-(--radius-pill) bg-(--status-danger-bg) px-2.5 py-0.5 font-medium text-(--status-danger-text)">
                        Atrasada
                      </span>
                    )}
                    {pieza.visibilidad === "private" && <span>Solo tú la ves</span>}
                  </div>
                </div>
                <Button isIconOnly size="sm" variant="ghost" aria-label="Cerrar" className="rounded-(--radius-pill)" isDisabled={ocupado} onPress={onCerrar}><Icon name="cerrar" /></Button>
              </div>
              <div className="flex min-h-0 flex-col gap-5 overflow-y-auto px-5 py-5">
                <dl className="m-0 grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Dato etiqueta="Fecha" valor={`${formatCalendarioDateLong(pieza.fecha)}${pieza.hora ? ` · ${pieza.hora.slice(0, 5)}` : ""}`} />
                  <Dato etiqueta="Canal" valor={CANAL_INFO[pieza.canal].label} />
                  <Dato
                    etiqueta="Marca"
                    valor={(
                      <span className="inline-flex items-center gap-1.5">
                        {pieza.marcaColor && <span aria-hidden="true" className={`size-2.5 shrink-0 rounded-full border border-(--border-subtle) ${MARCA_COLOR_BG[pieza.marcaColor]}`} />}
                        <span>{pieza.marcaNombre?.trim() || "Sin marca"}</span>
                      </span>
                    )}
                  />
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
                  <div className="flex flex-col gap-2">
                    <form
                      className="flex items-end gap-2"
                      onSubmit={(event) => { event.preventDefault(); if (destinoValido) onMover(destino); }}
                    >
                      <TextField value={destino} onChange={setDestino} className="grow">
                        <Label>Mover a</Label>
                        <Input type="date" className="min-h-11" />
                      </TextField>
                      <Button type="submit" variant="outline" className="min-h-11" isDisabled={ocupado || !destinoValido}>Mover</Button>
                    </form>
                    {(manana || proximaSemana) && (
                      <div className="flex flex-wrap gap-1.5">
                        {manana && manana !== pieza.fecha && (
                          <Button size="sm" variant="ghost" className="min-h-9 text-xs" isDisabled={ocupado} onPress={() => onMover(manana)}>
                            Mañana
                          </Button>
                        )}
                        {proximaSemana && proximaSemana !== pieza.fecha && (
                          <Button size="sm" variant="ghost" className="min-h-9 text-xs" isDisabled={ocupado} onPress={() => onMover(proximaSemana)}>
                            +1 semana
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                )}
                <section aria-labelledby="pieza-historial" className="flex flex-col gap-2">
                  <h3 id="pieza-historial" className="m-0 text-sm font-semibold">Historial</h3>
                  {historial === null ? (
                    <div aria-hidden="true" className="flex flex-col gap-2">
                      {Array.from({ length: 2 }, (_, i) => <div key={i} className="min-h-5 rounded-(--radius-control) bg-(--surface-subtle)" />)}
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
              {hayPie && (
                <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-(--border-subtle) px-5 py-3.5">
                  {confirmando ? (
                    <>
                      <span className="mr-auto text-sm">¿Eliminar esta pieza? No se puede deshacer.</span>
                      <Button variant="ghost" className="hubly-pressable min-h-11 rounded-(--radius-pill)" isDisabled={ocupado} onPress={() => setConfirmando(false)}>Cancelar</Button>
                      <Button variant="danger" className="hubly-pressable min-h-11 rounded-(--radius-pill) px-5" isPending={ocupado} onPress={onEliminar}>Eliminar</Button>
                    </>
                  ) : (
                    <>
                      {puedeEliminar && <Button variant="danger-soft" className="hubly-pressable mr-auto min-h-11 rounded-(--radius-pill)" isDisabled={ocupado} onPress={() => setConfirmando(true)}>Eliminar</Button>}
                      {onDuplicar && <Button variant="outline" className="hubly-pressable min-h-11 rounded-(--radius-pill)" isDisabled={ocupado} onPress={onDuplicar}>Duplicar</Button>}
                      {puedeEditar && <Button variant="primary" className="hubly-pressable min-h-11 rounded-(--radius-pill) px-5" isDisabled={ocupado} onPress={onEditar}>Editar</Button>}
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
