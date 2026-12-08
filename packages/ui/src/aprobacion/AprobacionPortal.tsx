"use client";

import { Button, Input, Label, TextArea, TextField } from "@heroui/react";
import { useState, type ReactNode } from "react";
import { CALENDARIO_LOCALE, CANAL_INFO, MARCA_COLOR_BG, formatCalendarioDateLong, type CalendarioCanal, type CalendarioColorMarca } from "../calendario/types";

export type AprobacionEstadoPieza = "pendiente" | "aprobada" | "cambios" | "retirada";
export type AprobacionDecisionTipo = "aprobada" | "cambios";

export interface AprobacionPortalMedio {
  id: string;
  url: string;
  tipo: "imagen" | "video";
  nombre: string;
  ancho: number | null;
  alto: number | null;
}

export interface AprobacionPortalPieza {
  id: string;
  titulo: string;
  canal: CalendarioCanal;
  /** Fecha tentativa `YYYY-MM-DD`. */
  fecha: string;
  hora: string | null;
  copy: string;
  estado: AprobacionEstadoPieza;
  decision: { tipo: AprobacionDecisionTipo; nombre: string; comentario: string | null } | null;
  /** El equipo ya cambió la pieza tras la decisión: no se muestra el copy ni los medios en curso. */
  contenidoReemplazado: boolean;
  medios: readonly AprobacionPortalMedio[];
}

export interface AprobacionPortalProps {
  espacioNombre: string;
  marca: { nombre: string; color: CalendarioColorMarca } | null;
  etiqueta: string | null;
  /** Caducidad del enlace en ISO UTC. */
  caducaEl: string;
  piezas: readonly AprobacionPortalPieza[];
  nombre: string;
  onNombre: (nombre: string) => void;
  /** Hueco para la verificación anti-bots (Turnstile), que vive en la app. */
  verificacion?: ReactNode;
  /** `true` cuando hay verificación lista para enviar una decisión. */
  verificacionLista: boolean;
  /** Pieza cuya decisión se está enviando. */
  enviandoId: string | null;
  /** Error por pieza, en español y listo para mostrar. */
  errores: Readonly<Record<string, string>>;
  onDecidir: (piezaId: string, decision: AprobacionDecisionTipo, comentario: string) => void;
}

export const APROBACION_NOMBRE_MAX = 80;
export const APROBACION_COMENTARIO_MAX = 2000;

/** «7 de diciembre, 18:00» en la zona de quien mira. */
export function formatCaducidadAprobacion(iso: string): string {
  const fecha = new Date(iso);
  if (Number.isNaN(fecha.getTime())) return "";
  return new Intl.DateTimeFormat(CALENDARIO_LOCALE, { day: "numeric", month: "long", hour: "numeric", minute: "2-digit" }).format(fecha);
}

/** Cuántas piezas ya tienen respuesta (decididas o retiradas) frente al total. */
export function progresoAprobacion(piezas: readonly Pick<AprobacionPortalPieza, "estado">[]): { revisadas: number; total: number } {
  return { revisadas: piezas.filter((p) => p.estado !== "pendiente").length, total: piezas.length };
}

const ESTADO_TEXTO: Record<Exclude<AprobacionEstadoPieza, "pendiente">, { texto: string; clase: string }> = {
  aprobada: { texto: "Aprobada", clase: "bg-(--status-success-bg) text-(--status-success-text)" },
  cambios: { texto: "Cambios pedidos", clase: "bg-(--status-warning-bg) text-(--status-warning-text)" },
  retirada: { texto: "Retirada por el equipo", clase: "bg-(--surface-subtle) text-(--text-secondary)" },
};

function MedioPieza({ medio }: { medio: AprobacionPortalMedio }) {
  const proporcion = medio.ancho && medio.alto ? { aspectRatio: `${medio.ancho} / ${medio.alto}` } : undefined;
  if (medio.tipo === "video") {
    return (
      <video controls preload="metadata" playsInline src={medio.url} aria-label={medio.nombre} style={proporcion} className="block w-full rounded-(--radius-card) border border-(--border-subtle) bg-(--surface-subtle)" />
    );
  }
  return (
    <img src={medio.url} alt={medio.nombre} loading="lazy" decoding="async" style={proporcion} className="block w-full rounded-(--radius-card) border border-(--border-subtle) bg-(--surface-subtle) object-contain" />
  );
}

interface TarjetaProps {
  pieza: AprobacionPortalPieza;
  puedeDecidir: boolean;
  motivoBloqueo: string | null;
  enviando: boolean;
  error: string | undefined;
  onDecidir: AprobacionPortalProps["onDecidir"];
}

function TarjetaPieza({ pieza, puedeDecidir, motivoBloqueo, enviando, error, onDecidir }: TarjetaProps) {
  const [pidiendoCambios, setPidiendoCambios] = useState(false);
  const [comentario, setComentario] = useState("");
  const [comentarioVacio, setComentarioVacio] = useState(false);
  const canal = CANAL_INFO[pieza.canal].label;
  const fecha = `${formatCalendarioDateLong(pieza.fecha).toLowerCase()}${pieza.hora ? `, ${pieza.hora.slice(0, 5)}` : ""}`;
  const estado = pieza.estado === "pendiente" ? null : ESTADO_TEXTO[pieza.estado];
  const tituloId = `pieza-${pieza.id}-titulo`;

  const enviarCambios = () => {
    if (!comentario.trim()) { setComentarioVacio(true); return; }
    onDecidir(pieza.id, "cambios", comentario.trim());
  };

  return (
    <article aria-labelledby={tituloId} className="flex flex-col gap-4 rounded-(--radius-modal) border border-(--border-pane) bg-(--surface-raised) p-5 shadow-(--shadow-soft) sm:p-6">
      <header className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2 text-xs text-(--text-secondary)">
          <span className="rounded-(--radius-pill) bg-(--surface-subtle) px-2.5 py-0.5 font-medium text-(--text-primary)">{canal}</span>
          <span>Publicación tentativa: {fecha}</span>
        </div>
        <div className="flex items-start justify-between gap-3">
          <h2 id={tituloId} className="m-0 text-lg font-medium tracking-(--tracking-tight) break-words">{pieza.titulo}</h2>
          {estado && <span className={`shrink-0 rounded-(--radius-pill) px-2.5 py-1 text-xs font-medium ${estado.clase}`}>{estado.texto}</span>}
        </div>
      </header>

      {pieza.contenidoReemplazado ? (
        <p className="m-0 rounded-(--radius-card) border border-(--border-subtle) bg-(--surface-subtle) p-3.5 text-sm text-(--text-secondary)">
          El equipo ya está trabajando en una nueva versión de esta pieza.
        </p>
      ) : (
        <>
          {pieza.medios.length > 0 && (
            <div className="flex flex-col gap-3">
              {pieza.medios.map((medio) => <MedioPieza key={medio.id} medio={medio} />)}
            </div>
          )}
          {pieza.copy.trim() && <p className="m-0 text-sm leading-relaxed whitespace-pre-wrap break-words">{pieza.copy}</p>}
        </>
      )}

      {pieza.decision && (
        <p className="m-0 rounded-(--radius-card) bg-(--surface-subtle) px-3.5 py-2.5 text-sm text-(--text-secondary)">
          {pieza.decision.tipo === "aprobada" ? "Aprobó" : "Pidió cambios"} {pieza.decision.nombre}
          {pieza.decision.comentario ? <>: <span className="whitespace-pre-wrap break-words text-(--text-primary)">«{pieza.decision.comentario}»</span></> : "."}
        </p>
      )}

      {pieza.estado === "pendiente" && (
        <div className="flex flex-col gap-3 border-t border-(--border-subtle) pt-4">
          {pidiendoCambios ? (
            <>
              <TextField
                value={comentario}
                onChange={(v) => { setComentario(v); if (v.trim()) setComentarioVacio(false); }}
                maxLength={APROBACION_COMENTARIO_MAX}
                isRequired
                isInvalid={comentarioVacio}
                isDisabled={enviando}
                autoFocus
              >
                <Label>¿Qué cambios necesitas?</Label>
                <TextArea rows={4} placeholder="Cambia la foto principal, ajusta el tono del segundo párrafo…" />
                {comentarioVacio && <p className="m-0 text-xs text-(--status-danger-text)">Cuéntale al equipo qué cambiar.</p>}
              </TextField>
              {/* La acción principal va primero en el DOM (orden de foco = orden visual en móvil); en escritorio queda a la derecha. */}
              <div className="flex flex-col gap-2 sm:flex-row-reverse sm:justify-start">
                <Button variant="primary" className="hubly-pressable min-h-11 w-full rounded-(--radius-pill) px-5 sm:w-auto" isPending={enviando} isDisabled={!puedeDecidir} onPress={() => { if (!enviando) enviarCambios(); }}>
                  {enviando ? "Enviando…" : "Enviar cambios"}
                </Button>
                <Button variant="ghost" className="hubly-pressable min-h-11 w-full rounded-(--radius-pill) px-4 sm:w-auto" isDisabled={enviando} onPress={() => { setPidiendoCambios(false); setComentarioVacio(false); }}>
                  Cancelar
                </Button>
              </div>
            </>
          ) : (
            <div className="flex flex-col gap-2 sm:flex-row-reverse sm:justify-start">
              <Button variant="primary" className="hubly-pressable min-h-11 w-full rounded-(--radius-pill) px-5 sm:w-auto" isPending={enviando} isDisabled={!puedeDecidir} onPress={() => { if (!enviando) onDecidir(pieza.id, "aprobada", ""); }}>
                {enviando ? "Enviando…" : "Aprobar"}
              </Button>
              <Button variant="secondary" className="hubly-pressable min-h-11 w-full rounded-(--radius-pill) px-5 sm:w-auto" isDisabled={enviando} onPress={() => setPidiendoCambios(true)}>
                Pedir cambios
              </Button>
            </div>
          )}
          {!puedeDecidir && motivoBloqueo && <p className="m-0 text-xs text-(--text-secondary)">{motivoBloqueo}</p>}
          {error && <p role="alert" className="m-0 text-sm text-(--status-danger-text)">{error}</p>}
        </div>
      )}
    </article>
  );
}

/** Portal público del cliente: revisa piezas sin cuenta y aprueba o pide cambios (ADR 0018). Móvil primero. */
export function AprobacionPortal({
  espacioNombre, marca, etiqueta, caducaEl, piezas, nombre, onNombre, verificacion, verificacionLista, enviandoId, errores, onDecidir,
}: AprobacionPortalProps) {
  const { revisadas, total } = progresoAprobacion(piezas);
  const pendientes = total - revisadas;
  const nombreListo = nombre.trim().length > 0;
  const puedeDecidir = nombreListo && verificacionLista && enviandoId === null;
  const motivoBloqueo = !nombreListo ? "Escribe tu nombre arriba para responder." : !verificacionLista ? "Completa la verificación de seguridad de arriba." : null;

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 px-4 py-6 sm:py-10">
      <header className="hubly-ui-enter flex flex-col gap-3 rounded-(--radius-modal) border border-(--border-pane) bg-(--surface-raised) p-5 shadow-(--shadow-soft) sm:p-6">
        <div className="flex items-center gap-2 text-sm text-(--text-secondary)">
          {marca && <span aria-hidden="true" className={`size-3 shrink-0 rounded-full ${MARCA_COLOR_BG[marca.color]}`} />}
          <span className="font-medium text-(--text-primary)">{marca ? marca.nombre : espacioNombre}</span>
          {marca && <span>· {espacioNombre}</span>}
        </div>
        <h1 className="m-0 text-2xl font-medium tracking-(--tracking-tight)">{etiqueta ?? "Contenido para tu aprobación"}</h1>
        <p className="m-0 text-sm text-(--text-secondary)">
          {pendientes > 0
            ? `${espacioNombre} te pide revisar ${total === 1 ? "esta pieza" : `estas ${total} piezas`}. Apruébalas o pide cambios; no necesitas cuenta.`
            : "Ya respondiste todas las piezas. ¡Gracias! El equipo ya recibió tus respuestas."}
        </p>
        <p className="m-0 text-xs text-(--text-muted)">
          {revisadas} de {total} revisadas · Disponible hasta el {formatCaducidadAprobacion(caducaEl)}
        </p>
        {pendientes > 0 && (
          <div className="flex flex-col gap-3 border-t border-(--border-subtle) pt-3.5">
            <TextField value={nombre} onChange={onNombre} maxLength={APROBACION_NOMBRE_MAX} isRequired>
              <Label>Tu nombre</Label>
              <Input autoComplete="name" placeholder="Ana López" />
              <p className="m-0 text-xs text-(--text-secondary)">Tu nombre quedará registrado con tu decisión.</p>
            </TextField>
            {verificacion}
          </div>
        )}
      </header>

      {piezas.map((pieza) => (
        <TarjetaPieza
          key={pieza.id}
          pieza={pieza}
          puedeDecidir={puedeDecidir}
          motivoBloqueo={motivoBloqueo}
          enviando={enviandoId === pieza.id}
          error={errores[pieza.id]}
          onDecidir={onDecidir}
        />
      ))}
    </div>
  );
}

/** Esqueleto con la forma real del portal mientras llega el enlace (sin indicador giratorio). */
export function AprobacionPortalEsqueleto() {
  return (
    <div aria-busy="true" aria-label="Cargando contenido para aprobar" className="mx-auto flex w-full max-w-2xl flex-col gap-4 px-4 py-6 sm:py-10">
      <div className="flex flex-col gap-3 rounded-(--radius-modal) border border-(--border-pane) bg-(--surface-raised) p-5 shadow-(--shadow-soft) sm:p-6">
        <div className="h-4 w-32 rounded-(--radius-control) bg-(--surface-subtle)" />
        <div className="h-7 w-3/4 rounded-(--radius-control) bg-(--surface-subtle)" />
        <div className="h-4 w-full rounded-(--radius-control) bg-(--surface-subtle)" />
      </div>
      <div className="flex flex-col gap-3 rounded-(--radius-modal) border border-(--border-pane) bg-(--surface-raised) p-5 shadow-(--shadow-soft) sm:p-6">
        <div className="h-5 w-1/2 rounded-(--radius-control) bg-(--surface-subtle)" />
        <div className="aspect-square w-full rounded-(--radius-card) bg-(--surface-subtle)" />
      </div>
    </div>
  );
}
