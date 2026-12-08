"use client";

import { Button, Input, Label, ListBox, Select, Switch, TextArea, TextField } from "@heroui/react";
import { useEffect, useState, type FormEvent } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { Icon } from "../espacio/icons";
import { CANAL_INFO, type CalendarioCanal } from "./types";

export interface PiezaFormValores {
  titulo: string;
  fecha: string;
  hora: string;
  canal: CalendarioCanal;
  marcaId: string | null;
  campana: string;
  responsableId: string | null;
  compartida: boolean;
  brief: string;
}

export interface PiezaFormMarca { id: string; nombre: string; compartida: boolean; archivada: boolean }
export interface PiezaFormPersona { id: string; nombre: string }

export interface PiezaFormDialogProps {
  isOpen: boolean;
  modo: "crear" | "editar";
  valoresIniciales: PiezaFormValores;
  marcas: readonly PiezaFormMarca[];
  personas: readonly PiezaFormPersona[];
  /** Quien llena el formulario: una pieza privada solo puede tenerle a ella como responsable (#354). */
  usuarioId: string;
  /** Espacio de agencia: se puede compartir la pieza con el equipo. En un espacio personal no aplica. */
  puedeCompartir: boolean;
  /** Solo quien creó la pieza cambia su visibilidad. */
  puedeCambiarVisibilidad: boolean;
  guardando: boolean;
  error: string | null;
  onGuardar: (valores: PiezaFormValores) => void;
  onCerrar: () => void;
}

const CANALES = Object.keys(CANAL_INFO) as CalendarioCanal[];
const SIN = "__sin";

/** Marcas que la pieza puede usar: no archivadas y, si es compartida, solo marcas compartidas (#228). Conserva la actual. */
export function marcasDisponibles(marcas: readonly PiezaFormMarca[], compartida: boolean, actualId: string | null): PiezaFormMarca[] {
  return marcas.filter((marca) => marca.id === actualId || (!marca.archivada && (!compartida || marca.compartida)));
}

/** Responsables posibles: con la pieza privada, solo quien la crea (#354); compartida, cualquier persona del espacio. */
export function responsablesDisponibles(personas: readonly PiezaFormPersona[], compartida: boolean, usuarioId: string): PiezaFormPersona[] {
  return compartida ? [...personas] : personas.filter((persona) => persona.id === usuarioId);
}

function Selector({ etiqueta, valor, opciones, onCambio, vacio }: {
  etiqueta: string; valor: string | null; opciones: readonly { id: string; nombre: string }[]; onCambio: (valor: string | null) => void; vacio?: string;
}) {
  const items = vacio ? [{ id: SIN, nombre: vacio }, ...opciones] : [...opciones];
  return (
    <Select selectedKey={valor ?? (vacio ? SIN : null)} onSelectionChange={(key) => onCambio(key === null || key === SIN ? null : String(key))} className="w-full min-w-0">
      <Label>{etiqueta}</Label>
      <Select.Trigger className="min-h-11 w-full"><Select.Value className="truncate" /><Select.Indicator /></Select.Trigger>
      <Select.Popover className="hubly-pop-surface hubly-popover-scroll rounded-(--radius-card) p-1 text-(--text-primary) shadow-(--shadow-floating)">
        <ListBox>
          {items.map((item) => <ListBox.Item key={item.id} id={item.id} textValue={item.nombre}>{item.nombre}<ListBox.ItemIndicator /></ListBox.Item>)}
        </ListBox>
      </Select.Popover>
    </Select>
  );
}

/** Una fecha `AAAA-MM-DD` que existe en el calendario (el campo puede quedar vacío o a medias en algunos navegadores). */
export function fechaPiezaValida(fecha: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return false;
  const dia = new Date(`${fecha}T00:00:00Z`);
  return !Number.isNaN(dia.getTime()) && dia.toISOString().slice(0, 10) === fecha;
}

/** Crear o editar una pieza: diálogo en escritorio y hoja inferior en móvil (misma superficie que el resto del espacio). */
export function PiezaFormDialog({
  isOpen, modo, valoresIniciales, marcas, personas, usuarioId, puedeCompartir, puedeCambiarVisibilidad, guardando, error, onGuardar, onCerrar,
}: PiezaFormDialogProps) {
  const [valores, setValores] = useState(valoresIniciales);
  const [tituloVacio, setTituloVacio] = useState(false);
  const [fechaInvalida, setFechaInvalida] = useState(false);
  useEffect(() => { if (isOpen) { setValores(valoresIniciales); setTituloVacio(false); setFechaInvalida(false); } }, [isOpen, valoresIniciales]);

  const cambiar = <K extends keyof PiezaFormValores>(clave: K, valor: PiezaFormValores[K]) => setValores((prev) => ({ ...prev, [clave]: valor }));
  const cambiarCompartida = (compartida: boolean) => setValores((prev) => ({
    ...prev,
    compartida,
    // Al volverla privada, una marca compartida sigue valiendo, pero el responsable solo puede ser quien la crea.
    responsableId: compartida || prev.responsableId === usuarioId ? prev.responsableId : null,
    marcaId: !compartida || prev.marcaId === null || marcas.find((m) => m.id === prev.marcaId)?.compartida ? prev.marcaId : null,
  }));

  const enviar = (event: FormEvent) => {
    event.preventDefault();
    const sinTitulo = !valores.titulo.trim();
    const sinFecha = !fechaPiezaValida(valores.fecha);
    setTituloVacio(sinTitulo);
    setFechaInvalida(sinFecha);
    if (sinTitulo || sinFecha) return;
    onGuardar({ ...valores, titulo: valores.titulo.trim(), campana: valores.campana.trim() });
  };

  const opcionesMarca = marcasDisponibles(marcas, valores.compartida, valoresIniciales.marcaId).map((m) => ({ id: m.id, nombre: m.archivada ? `${m.nombre} (archivada)` : m.nombre }));
  const opcionesResponsable = responsablesDisponibles(personas, valores.compartida, usuarioId);

  return (
    <ModalOverlay isOpen={isOpen} onOpenChange={(open) => { if (!open && !guardando) onCerrar(); }} isDismissable={!guardando} className="hubly-modal-overlay fixed inset-0 z-50 bg-(--glass-hover) backdrop-blur-xs">
      <Modal className="hubly-pop hubly-modal max-w-lg">
        <Dialog className="flex flex-col overflow-hidden rounded-(--radius-modal) border border-(--border-pane) bg-(--surface-raised) text-(--text-primary) shadow-(--shadow-modal) outline-none">
          <div className="flex shrink-0 items-center gap-2.5 border-b border-(--border-subtle) px-5 py-4">
            <Heading slot="title" className="m-0 grow text-base font-medium tracking-(--tracking-tight)">{modo === "crear" ? "Nueva pieza" : "Editar pieza"}</Heading>
            <Button isIconOnly size="sm" variant="ghost" aria-label="Cerrar" className="rounded-(--radius-pill)" isDisabled={guardando} onPress={onCerrar}><Icon name="cerrar" /></Button>
          </div>
          <form onSubmit={enviar} className="flex min-h-0 flex-col" noValidate>
            <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-5">
              <TextField value={valores.titulo} onChange={(v) => { cambiar("titulo", v); if (v.trim()) setTituloVacio(false); }} maxLength={280} isRequired isInvalid={tituloVacio} autoFocus>
                <Label>Título</Label>
                <Input placeholder="Reel del lanzamiento, boletín de enero…" />
                {tituloVacio && <p className="m-0 text-xs text-(--status-danger-text)">Escribe un título.</p>}
              </TextField>
              <div className="grid grid-cols-2 gap-3">
                <TextField value={valores.fecha} onChange={(v) => { cambiar("fecha", v); if (fechaPiezaValida(v)) setFechaInvalida(false); }} isRequired isInvalid={fechaInvalida}>
                  <Label>Fecha</Label>
                  <Input type="date" className="min-h-11" />
                  {fechaInvalida && <p className="m-0 text-xs text-(--status-danger-text)">Elige una fecha.</p>}
                </TextField>
                <TextField value={valores.hora} onChange={(v) => cambiar("hora", v)}>
                  <Label>Hora (opcional)</Label>
                  <Input type="time" className="min-h-11" />
                </TextField>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Selector etiqueta="Canal" valor={valores.canal} opciones={CANALES.map((c) => ({ id: c, nombre: CANAL_INFO[c].label }))} onCambio={(v) => v && cambiar("canal", v as CalendarioCanal)} />
                <Selector etiqueta="Marca" valor={valores.marcaId} opciones={opcionesMarca} vacio="Sin marca" onCambio={(v) => cambiar("marcaId", v)} />
              </div>
              <TextField value={valores.campana} onChange={(v) => cambiar("campana", v)} maxLength={120}>
                <Label>Campaña (opcional)</Label>
                <Input placeholder="Lanzamiento de invierno" />
              </TextField>
              {puedeCompartir && (
                <Switch isSelected={valores.compartida} isDisabled={!puedeCambiarVisibilidad} onChange={cambiarCompartida}>
                  <Switch.Content className="flex min-h-11 flex-row items-center gap-3 text-sm">
                    <Switch.Control><Switch.Thumb /></Switch.Control>
                    <span className="flex flex-col">
                      <span className="font-semibold">Compartir con la agencia</span>
                      <span className="text-xs text-(--text-secondary)">{valores.compartida ? "Todo el equipo la ve en el calendario." : "Solo tú la ves."}</span>
                    </span>
                  </Switch.Content>
                </Switch>
              )}
              {opcionesResponsable.length > 0 && (
                <Selector etiqueta="Responsable" valor={valores.responsableId} opciones={opcionesResponsable} vacio="Sin responsable" onCambio={(v) => cambiar("responsableId", v)} />
              )}
              <TextField value={valores.brief} onChange={(v) => cambiar("brief", v)} maxLength={10000}>
                <Label>Brief (opcional)</Label>
                <TextArea rows={4} placeholder="Qué debe lograr la pieza, mensajes clave, referencias…" />
              </TextField>
              {error && <p role="alert" className="hubly-pop m-0 text-sm text-(--status-danger-text)">{error}</p>}
            </div>
            <div className="flex shrink-0 justify-end gap-2 border-t border-(--border-subtle) px-5 py-3.5">
              <Button variant="ghost" isDisabled={guardando} onPress={onCerrar} className="hubly-pressable min-h-11 rounded-(--radius-pill)">Cancelar</Button>
              <Button type="submit" variant="primary" isPending={guardando} className="hubly-pressable min-h-11 rounded-(--radius-pill) px-5">{guardando ? "Guardando…" : modo === "crear" ? "Crear pieza" : "Guardar cambios"}</Button>
            </div>
          </form>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
