"use client";

import { Button, Checkbox, Input, Label, ListBox, Select, TextField } from "@heroui/react";
import { useEffect, useId, useState, type FormEvent } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { CANAL_INFO, formatCalendarioDateLong, type CalendarioCanal } from "../calendario/types";
import { Icon } from "../espacio/icons";
import { formatCaducidadAprobacion } from "./AprobacionPortal";

/** Pieza que se puede (o no) incluir en un enlace. `motivo` explica por qué no es elegible. */
export interface EnviarAprobacionPieza {
  id: string;
  titulo: string;
  canal: CalendarioCanal;
  fecha: string;
  marcaNombre: string | null;
  motivo: string | null;
}

export interface EnviarAprobacionValores {
  pieceIds: string[];
  etiqueta: string;
  dias: number;
  /** Correo opcional del cliente para enviar el enlace automáticamente vía `EmailPort`. */
  correoCliente?: string;
}

/** Estado del envío opcional por correo tras emitir el enlace. */
export interface EnlaceAprobacionCorreoEstado {
  estado: "enviado" | "limitado" | "fallo";
  correo: string;
}

/** Enlace recién emitido: la URL con el token solo existe en esta respuesta y nunca se vuelve a mostrar. */
export interface EnlaceAprobacionEmitido {
  url: string;
  caducaEl: string;
  totalPiezas: number;
  correoEnvio?: EnlaceAprobacionCorreoEstado | null;
}

export interface EnviarAprobacionDialogProps {
  isOpen: boolean;
  piezas: readonly EnviarAprobacionPieza[];
  preseleccionIds: readonly string[];
  maxPiezas: number;
  diasPorDefecto: number;
  diasMax: number;
  etiquetaMax: number;
  enviando: boolean;
  error: string | null;
  enlace: EnlaceAprobacionEmitido | null;
  onEnviar: (valores: EnviarAprobacionValores) => void;
  onCerrar: () => void;
}

/** Opciones de vigencia ofrecidas: siempre dentro del tope del servidor. */
export function opcionesVigencia(diasMax: number): number[] {
  return [3, 7, 14].filter((d) => d <= diasMax);
}

export function EnviarAprobacionDialog({
  isOpen, piezas, preseleccionIds, maxPiezas, diasPorDefecto, diasMax, etiquetaMax,
  enviando, error, enlace, onEnviar, onCerrar,
}: EnviarAprobacionDialogProps) {
  const listaId = useId();
  const [seleccion, setSeleccion] = useState<Set<string>>(new Set());
  const [etiqueta, setEtiqueta] = useState("");
  const [correoCliente, setCorreoCliente] = useState("");
  const [dias, setDias] = useState(diasPorDefecto);
  const [avisoSeleccion, setAvisoSeleccion] = useState<string | null>(null);
  const [copiado, setCopiado] = useState<"si" | "no" | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const elegibles = new Set(piezas.filter((p) => p.motivo === null).map((p) => p.id));
    setSeleccion(new Set(preseleccionIds.filter((id) => elegibles.has(id))));
    setEtiqueta("");
    setCorreoCliente("");
    setDias(diasPorDefecto);
    setAvisoSeleccion(null);
    setCopiado(null);
    // Solo al abrir: la lista puede refrescarse mientras el diálogo sigue abierto sin perder lo elegido.
  }, [isOpen]);

  const alternar = (id: string, marcada: boolean) => {
    if (marcada && !seleccion.has(id) && seleccion.size >= maxPiezas) {
      setAvisoSeleccion(`Puedes incluir hasta ${maxPiezas} piezas por enlace.`);
      return;
    }
    setAvisoSeleccion(null);
    const next = new Set(seleccion);
    if (marcada) next.add(id);
    else next.delete(id);
    setSeleccion(next);
  };

  const enviar = (event: FormEvent) => {
    event.preventDefault();
    if (enviando) return;
    if (seleccion.size === 0) { setAvisoSeleccion("Elige al menos una pieza."); return; }
    const correo = correoCliente.trim();
    onEnviar({
      pieceIds: [...seleccion],
      etiqueta: etiqueta.trim(),
      dias,
      ...(correo ? { correoCliente: correo } : {}),
    });
  };

  const copiar = async () => {
    if (!enlace) return;
    try {
      await navigator.clipboard.writeText(enlace.url);
      setCopiado("si");
    } catch {
      setCopiado("no");
    }
  };

  const elegibles = piezas.filter((p) => p.motivo === null);
  const noElegibles = piezas.filter((p) => p.motivo !== null);

  return (
    <ModalOverlay isOpen={isOpen} onOpenChange={(open) => { if (!open && !enviando) onCerrar(); }} isDismissable={!enviando} className="hubly-modal-overlay fixed inset-0 z-50 bg-(--glass-hover) backdrop-blur-xs">
      <Modal className="hubly-pop hubly-modal max-w-lg">
        <Dialog className="flex flex-col overflow-hidden rounded-(--radius-modal) border border-(--border-pane) bg-(--surface-raised) text-(--text-primary) shadow-(--shadow-modal) outline-none">
          <div className="flex shrink-0 items-center gap-2.5 border-b border-(--border-subtle) px-5 py-4">
            <Heading slot="title" className="m-0 grow text-base font-medium tracking-(--tracking-tight)">
              {enlace ? "Enlace listo para tu cliente" : "Enviar a aprobación"}
            </Heading>
            <Button isIconOnly size="sm" variant="ghost" aria-label="Cerrar" className="rounded-(--radius-pill)" isDisabled={enviando} onPress={onCerrar}><Icon name="cerrar" /></Button>
          </div>

          {enlace ? (
            <div className="flex flex-col gap-4 px-5 py-5">
              <p className="m-0 text-sm text-(--text-secondary)">
                {enlace.totalPiezas === 1 ? "1 pieza quedó" : `${enlace.totalPiezas} piezas quedaron`} en aprobación del cliente.
                El enlace funciona hasta el {formatCaducidadAprobacion(enlace.caducaEl)} y no pide cuenta.
              </p>
              <TextField value={enlace.url} isReadOnly>
                <Label>Enlace de aprobación</Label>
                <Input className="min-h-11 font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
              </TextField>
              <div role="note" className="rounded-xl bg-(--status-warning-bg) px-3 py-2.5 text-sm text-(--status-warning-text)">
                Cópialo ahora: por seguridad no se vuelve a mostrar. Si lo pierdes, revócalo y crea uno nuevo.
              </div>
              {enlace.correoEnvio?.estado === "enviado" && (
                <div role="status" className="rounded-xl bg-(--status-success-bg) px-3 py-2.5 text-sm text-(--status-success-text)">
                  También enviamos el enlace por correo a <span className="font-medium break-all">{enlace.correoEnvio.correo}</span>.
                </div>
              )}
              {enlace.correoEnvio?.estado === "limitado" && (
                <div role="alert" className="rounded-xl bg-(--status-warning-bg) px-3 py-2.5 text-sm text-(--status-warning-text)">
                  El enlace se creó, pero alcanzaste el límite temporal de envíos por correo. Cópialo y compártelo a mano.
                </div>
              )}
              {enlace.correoEnvio?.estado === "fallo" && (
                <div role="alert" className="rounded-xl bg-(--status-danger-bg) px-3 py-2.5 text-sm text-(--status-danger-text)">
                  El enlace se creó, pero no pudimos enviar el correo a <span className="font-medium break-all">{enlace.correoEnvio.correo}</span>. Cópialo y compártelo a mano.
                </div>
              )}
              <p role="status" className="m-0 min-h-5 text-sm">
                {copiado === "si" && <span className="text-(--status-success-text)">Enlace copiado.</span>}
                {copiado === "no" && <span className="text-(--status-danger-text)">No se pudo copiar. Selecciónalo y cópialo a mano.</span>}
              </p>
              <div className="flex flex-col gap-2 sm:flex-row-reverse sm:justify-start">
                <Button variant="primary" className="hubly-pressable min-h-11 w-full rounded-(--radius-pill) px-5 sm:w-auto" onPress={() => void copiar()}>Copiar enlace</Button>
                <Button variant="ghost" className="hubly-pressable min-h-11 w-full rounded-(--radius-pill) sm:w-auto" onPress={onCerrar}>Listo</Button>
              </div>
            </div>
          ) : (
            <form onSubmit={enviar} className="flex min-h-0 flex-col" noValidate>
              <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-5">
                <p className="m-0 text-sm text-(--text-secondary)">
                  Tu cliente verá el copy y los medios de cada pieza y podrá aprobarla o pedir cambios sin crear cuenta.
                </p>

                <fieldset className="m-0 flex flex-col gap-2 border-0 p-0" aria-describedby={`${listaId}-ayuda`}>
                  <legend className="mb-1 text-sm font-medium">Piezas en revisión · {seleccion.size} de {Math.min(maxPiezas, elegibles.length)}</legend>
                  <p id={`${listaId}-ayuda`} className="m-0 text-xs text-(--text-muted)">
                    Un enlace reúne piezas de una sola marca que estén en revisión, compartidas con la agencia y con copy o algún medio.
                  </p>
                  {elegibles.length === 0 ? (
                    <p className="m-0 rounded-(--radius-subcard) border border-(--border-subtle) bg-(--surface-subtle) p-3.5 text-sm text-(--text-secondary)">
                      No hay piezas listas. Pasa una pieza a revisión para poder enviarla.
                    </p>
                  ) : (
                    <ul className="m-0 flex max-h-72 list-none flex-col gap-1 overflow-y-auto p-0">
                      {elegibles.map((p) => (
                        <li key={p.id} className="min-w-0">
                          <Checkbox isSelected={seleccion.has(p.id)} onChange={(v) => alternar(p.id, v)} className="w-full min-w-0">
                            <Checkbox.Content className="flex min-h-11 w-full min-w-0 cursor-pointer flex-row items-center gap-3 rounded-lg px-2 py-1.5 hover:bg-(--hover-acento)">
                              <Checkbox.Control className="size-4.5 shrink-0 rounded-md"><Checkbox.Indicator /></Checkbox.Control>
                              <span className="flex min-w-0 grow flex-col">
                                <span className="truncate text-sm font-medium">{p.titulo}</span>
                                <span className="text-xs wrap-break-word text-(--text-muted)">
                                  {CANAL_INFO[p.canal].label} · {formatCalendarioDateLong(p.fecha)}{p.marcaNombre ? ` · ${p.marcaNombre}` : ""}
                                </span>
                              </span>
                            </Checkbox.Content>
                          </Checkbox>
                        </li>
                      ))}
                    </ul>
                  )}
                  {noElegibles.length > 0 && (
                    <details className="rounded-(--radius-subcard) border border-(--border-subtle) bg-(--surface-subtle) px-3.5 py-2">
                      <summary className="cursor-pointer py-1 text-xs font-semibold text-(--text-secondary)">
                        No disponibles · {noElegibles.length}
                      </summary>
                      <ul className="m-0 mt-1 flex list-none flex-col gap-1 p-0 text-xs text-(--text-secondary)">
                        {noElegibles.map((p) => (
                          <li key={p.id} className="flex flex-wrap justify-between gap-2">
                            <span className="min-w-0 truncate">{p.titulo}</span>
                            <span className="text-(--text-muted)">{p.motivo}</span>
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </fieldset>

                <TextField value={etiqueta} onChange={setEtiqueta} maxLength={etiquetaMax}>
                  <Label>Nombre del envío (opcional)</Label>
                  <Input placeholder="Entrega de diciembre" className="min-h-11" />
                </TextField>

                <TextField value={correoCliente} onChange={setCorreoCliente} type="email" maxLength={254} isDisabled={enviando}>
                  <Label>Correo del cliente (opcional)</Label>
                  <Input inputMode="email" autoComplete="email" placeholder="cliente@ejemplo.com" className="min-h-11" />
                  <p className="m-0 text-xs text-(--text-muted)">
                    Si lo escribes, también enviamos el enlace por correo. Revisa bien la dirección: quien lo reciba podrá ver y responder estas piezas.
                  </p>
                </TextField>

                <Select selectedKey={String(dias)} onSelectionChange={(k) => { if (k !== null) setDias(Number(k)); }} className="w-full min-w-0">
                  <Label>Vigencia del enlace</Label>
                  <Select.Trigger className="min-h-11 w-full"><Select.Value /><Select.Indicator /></Select.Trigger>
                  <Select.Popover className="hubly-pop-surface rounded-(--radius-card) p-1 text-(--text-primary) shadow-(--shadow-floating)">
                    <ListBox>
                      {opcionesVigencia(diasMax).map((d) => (
                        <ListBox.Item key={d} id={String(d)} textValue={`${d} días`}>{d} días<ListBox.ItemIndicator /></ListBox.Item>
                      ))}
                    </ListBox>
                  </Select.Popover>
                </Select>

                {(avisoSeleccion ?? error) && (
                  <p role="alert" className="hubly-pop m-0 text-sm text-(--status-danger-text)">{avisoSeleccion ?? error}</p>
                )}
              </div>
              <div className="flex shrink-0 flex-col gap-2 border-t border-(--border-subtle) px-5 py-3.5 sm:flex-row-reverse sm:justify-start">
                <Button type="submit" variant="primary" isPending={enviando} isDisabled={elegibles.length === 0} className="hubly-pressable min-h-11 w-full rounded-(--radius-pill) px-5 sm:w-auto">
                  {enviando ? "Creando enlace…" : "Crear enlace"}
                </Button>
                <Button variant="ghost" isDisabled={enviando} onPress={onCerrar} className="hubly-pressable min-h-11 w-full rounded-(--radius-pill) sm:w-auto">Cancelar</Button>
              </div>
            </form>
          )}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
