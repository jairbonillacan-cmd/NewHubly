"use client";

import { Button, Input, Label, TextField } from "@heroui/react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Dialog, Heading, Modal, ModalOverlay, Radio, RadioGroup } from "react-aria-components";
import { MARCA_COLOR_BG, type CalendarioCanal, type CalendarioColorMarca } from "../calendario/types";
import { COLORES_MARCA } from "../clientes/ClientesPanel";
import { Hubi } from "../components/brand/Hubi";
import { ROLE_LABEL, type EspacioRole } from "./types";

export type BienvenidaVariante = "nuevo" | "invitacion";

export interface BienvenidaDialogProps {
  isOpen: boolean;
  onClose: () => void;
  /** Nombre del espacio activo. */
  workspaceName?: string;
  /** «nuevo»: onboarding guiado de hasta 3 pasos (≤ 60 s). «invitacion»: bienvenida breve al entrar a una agencia invitada. */
  variant?: BienvenidaVariante | undefined;
  /** Rol real en la agencia cuando `variant === "invitacion"`. */
  workspaceRole?: EspacioRole | undefined;
  /** Si el espacio actual ya tiene habilitadas marcas y piezas editoriales. */
  contentEnabled?: boolean | undefined;
  /** Crea el primer espacio de agencia desde el paso 1 («Tu agencia»). */
  onCreateAgency?: ((name: string) => Promise<boolean | string | null>) | undefined;
  /** Crea la primera marca real en el paso 2 (solo si `contentEnabled`). */
  onCreateBrand?: ((input: { nombre: string; color: CalendarioColorMarca; compartida: boolean }) => Promise<{ id?: string; error?: string | null }>) | undefined;
  /** Crea la primera pieza real en el último paso (solo si `contentEnabled`). */
  onCreateFirstPiece?: ((input: { titulo: string; canal: CalendarioCanal; marcaId?: string | null }) => Promise<string | null>) | undefined;
  /** Crea el primer pendiente real de hoy en `/hub`. */
  onCreateFirstTodo?: ((title: string) => Promise<boolean>) | undefined;
}

const CANALES_RAPIDOS: readonly { id: CalendarioCanal; label: string }[] = [
  { id: "instagram", label: "Instagram" },
  { id: "tiktok", label: "TikTok" },
  { id: "linkedin", label: "LinkedIn" },
  { id: "x", label: "X" },
];

const ROL_DESCRIPCION: Record<EspacioRole, string> = {
  owner: "Tienes control completo del espacio, el equipo y las marcas.",
  admin: "Puedes gestionar marcas, piezas y miembros del equipo.",
  editor: "Puedes crear y editar piezas, subir medios y colaborar con el equipo.",
  viewer: "Tienes acceso de lectura a las piezas, marcas y medios compartidos.",
};

/** Onboarding guiado de 60 segundos (/hub?bienvenida=1, PRD Módulo 2.4): descartable en cualquier paso y persistido por usuario. */
export function BienvenidaDialog({
  isOpen,
  onClose,
  workspaceName,
  variant = "nuevo",
  workspaceRole,
  contentEnabled = false,
  onCreateAgency,
  onCreateBrand,
  onCreateFirstPiece,
  onCreateFirstTodo,
}: BienvenidaDialogProps) {
  const tienePasoMarca = Boolean(contentEnabled && onCreateBrand);
  const totalPasos = tienePasoMarca ? 3 : 2;
  const [paso, setPaso] = useState(1);
  const [contexto, setContexto] = useState<"marca" | "agencia">("marca");
  const [nombreAgencia, setNombreAgencia] = useState("");
  const [creoAgencia, setCreoAgencia] = useState(false);

  const [nombreMarca, setNombreMarca] = useState("");
  const [colorMarca, setColorMarca] = useState<CalendarioColorMarca>("azul");
  const [marcaCreadaId, setMarcaCreadaId] = useState<string | null>(null);

  const [accionTipo, setAccionTipo] = useState<"pendiente" | "pieza">(contentEnabled && onCreateFirstPiece ? "pieza" : "pendiente");
  const [primerTexto, setPrimerTexto] = useState("");
  const [canalPieza, setCanalPieza] = useState<CalendarioCanal>("instagram");

  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (isOpen) {
      setPaso(1);
      setError(null);
      setOcupado(false);
    }
  }, [isOpen]);

  useEffect(() => {
    if (isOpen && paso > 1) headingRef.current?.focus();
  }, [isOpen, paso]);

  const pasoAccion = tienePasoMarca ? 3 : 2;

  const avanzarPaso1 = async (event: FormEvent) => {
    event.preventDefault();
    if (ocupado) return;
    setError(null);
    if (contexto === "agencia" && onCreateAgency) {
      const limpio = nombreAgencia.trim();
      if (!limpio) {
        setError("Escribe el nombre de tu agencia o elige «Tu marca» para empezar en privado.");
        return;
      }
      setOcupado(true);
      const res = await onCreateAgency(limpio).catch(() => "No se pudo crear la agencia. Inténtalo de nuevo.");
      setOcupado(false);
      if (typeof res === "string") { setError(res); return; }
      if (res === false) { setError("No se pudo crear la agencia. Revisa el nombre o inténtalo de nuevo."); return; }
      setCreoAgencia(true);
    }
    setPaso(2);
  };

  const avanzarPasoMarca = async (event: FormEvent) => {
    event.preventDefault();
    if (ocupado) return;
    setError(null);
    const limpio = nombreMarca.trim();
    if (limpio && onCreateBrand) {
      setOcupado(true);
      const res = await onCreateBrand({ nombre: limpio, color: colorMarca, compartida: creoAgencia }).catch(() => ({
        error: "No se pudo crear la marca. Inténtalo de nuevo.",
      }));
      setOcupado(false);
      if (res.error) { setError(res.error); return; }
      if ("id" in res && res.id) setMarcaCreadaId(res.id);
    }
    setPaso(pasoAccion);
  };

  const finalizar = async (event: FormEvent) => {
    event.preventDefault();
    if (ocupado) return;
    setError(null);
    const limpio = primerTexto.trim();
    if (!limpio) {
      onClose();
      return;
    }
    setOcupado(true);
    if (accionTipo === "pieza" && contentEnabled && onCreateFirstPiece) {
      const fallo = await onCreateFirstPiece({ titulo: limpio, canal: canalPieza, marcaId: marcaCreadaId }).catch(() => "No se pudo crear la pieza.");
      setOcupado(false);
      if (fallo) { setError(fallo); return; }
      onClose();
      return;
    }
    if (onCreateFirstTodo) {
      const ok = await onCreateFirstTodo(limpio).catch(() => false);
      setOcupado(false);
      if (!ok) { setError("No se pudo guardar el pendiente. Inténtalo de nuevo."); return; }
    } else {
      setOcupado(false);
    }
    onClose();
  };

  if (variant === "invitacion") {
    const rolTexto = workspaceRole ? ROLE_LABEL[workspaceRole] : null;
    return (
      <ModalOverlay isOpen={isOpen} onOpenChange={(open) => { if (!open) onClose(); }} isDismissable className="hubly-modal-overlay fixed inset-0 z-50 bg-(--glass-hover) backdrop-blur-xs">
        <Modal className="hubly-pop hubly-modal max-w-md">
          <Dialog className="flex flex-col overflow-hidden rounded-(--radius-modal) border border-(--border-pane) bg-(--surface-raised) text-(--text-primary) shadow-(--shadow-modal) outline-none">
            <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 pt-6 pb-4 sm:px-6">
              <div className="flex flex-col items-center gap-2 text-center">
                <div className="hubly-corto-oculto"><Hubi pose="bienvenida" tamano={72} decorativo /></div>
                <Heading slot="title" className="m-0 text-xl leading-tight font-medium tracking-(--tracking-tight)">
                  ¡Te uniste a {workspaceName || "la agencia"}!
                </Heading>
                <p className="m-0 text-sm text-(--text-secondary)">
                  {rolTexto ? <>Entraste con rol de <strong className="text-(--text-primary)">{rolTexto}</strong>. </> : null}
                  {workspaceRole ? ROL_DESCRIPCION[workspaceRole] : "Ya puedes ver el trabajo compartido del equipo y tus borradores privados."}
                </p>
              </div>
              <p className="m-0 rounded-(--radius-subcard) border border-(--border-subtle) bg-(--surface-subtle) px-3.5 py-2.5 text-xs leading-relaxed text-(--text-secondary)">
                {workspaceRole === "viewer"
                  ? "Tu acceso es de solo lectura sobre el contenido compartido del equipo. Tus notas y pendientes personales siguen siendo privados."
                  : <>Lo que crees como <strong className="text-(--text-primary)">privado</strong> solo lo ves tú; cuando esté listo, puedes compartirlo con la agencia.</>}
              </p>
            </div>
            <div className="shrink-0 border-t border-(--border-subtle) px-5 pt-3.5 pb-4 sm:px-6">
              <Button variant="primary" className="hubly-pressable min-h-11 rounded-(--radius-pill)" fullWidth onPress={onClose} autoFocus>Entrar al espacio</Button>
            </div>
          </Dialog>
        </Modal>
      </ModalOverlay>
    );
  }

  return (
    <ModalOverlay isOpen={isOpen} onOpenChange={(open) => { if (!open && !ocupado) onClose(); }} isDismissable={!ocupado} className="hubly-modal-overlay fixed inset-0 z-50 bg-(--glass-hover) backdrop-blur-xs">
      <Modal className="hubly-pop hubly-modal max-w-md">
        <Dialog className="flex flex-col overflow-hidden rounded-(--radius-modal) border border-(--border-pane) bg-(--surface-raised) text-(--text-primary) shadow-(--shadow-modal) outline-none">
          <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 pt-5 pb-3 sm:px-6">
            <div className="flex items-center justify-between gap-2 text-xs text-(--text-muted)">
              <span aria-current="step">Paso {paso} de {totalPasos}</span>
              <button
                type="button"
                disabled={ocupado}
                onClick={onClose}
                className="min-h-11 cursor-pointer rounded-(--radius-pill) px-2.5 text-xs font-medium text-(--text-secondary) hover:bg-(--surface-subtle) hover:text-(--text-primary) focus-visible:outline-2 focus-visible:outline-(--focus-ring-color)"
              >
                Omitir por ahora
              </button>
            </div>
            <progress
              aria-label="Avance de bienvenida"
              max={totalPasos}
              value={paso}
              className="h-1.5 w-full overflow-hidden rounded-full accent-(--accent-primary)"
            >
              Paso {paso} de {totalPasos}
            </progress>

            {paso === 1 && (
              <form id="onboarding-step-1" onSubmit={(event) => void avanzarPaso1(event)} className="flex flex-col gap-4" noValidate>
                <div className="flex flex-col items-center gap-2 text-center">
                  <div className="hubly-corto-oculto"><Hubi pose="bienvenida" tamano={68} decorativo /></div>
                  <Heading slot="title" ref={headingRef} tabIndex={-1} className="m-0 text-xl leading-tight font-medium tracking-(--tracking-tight) outline-none">
                    ¡Te damos la bienvenida a Hubly!
                  </Heading>
                  <p className="m-0 text-sm text-(--text-secondary)">
                    ¿Empiezas con tu marca o con una agencia? Siempre podrás cambiar o sumar espacios después.
                  </p>
                </div>

                <RadioGroup
                  aria-label="¿Cómo empiezas en Hubly?"
                  value={contexto}
                  onChange={(value) => { setContexto(value as "marca" | "agencia"); setError(null); }}
                  className="flex flex-col gap-2"
                >
                  <Radio
                    value="marca"
                    className={({ isSelected, isFocusVisible }) => `hubly-pressable flex cursor-pointer flex-col gap-0.5 rounded-(--radius-card) border p-3.5 text-left outline-none ${isFocusVisible ? "ring-2 ring-(--accent-primary)" : ""} ${isSelected ? "border-(--action-primary) bg-(--surface-subtle)" : "border-(--border-pane) bg-(--surface-raised)"}`}
                  >
                    <span className="text-sm font-medium text-(--text-primary)">Tu marca</span>
                    <span className="text-xs text-(--text-secondary)">
                      Sigue en {workspaceName ? `«${workspaceName}»` : "tu espacio privado"}: sin ruido de equipo ni permisos.
                    </span>
                  </Radio>

                  {onCreateAgency && (
                    <Radio
                      value="agencia"
                      className={({ isSelected, isFocusVisible }) => `hubly-pressable flex cursor-pointer flex-col gap-0.5 rounded-(--radius-card) border p-3.5 text-left outline-none ${isFocusVisible ? "ring-2 ring-(--accent-primary)" : ""} ${isSelected ? "border-(--action-primary) bg-(--surface-subtle)" : "border-(--border-pane) bg-(--surface-raised)"}`}
                    >
                      <span className="text-sm font-medium text-(--text-primary)">Tu agencia</span>
                      <span className="text-xs text-(--text-secondary)">
                        Crea un espacio para tu equipo, separa borradores y gestiona varias marcas.
                      </span>
                    </Radio>
                  )}
                </RadioGroup>

                {contexto === "agencia" && onCreateAgency && (
                  <TextField value={nombreAgencia} onChange={(v) => { setNombreAgencia(v); if (error) setError(null); }} maxLength={80} isRequired autoFocus>
                    <Label>Nombre de tu agencia</Label>
                    <Input placeholder="Por ejemplo, Estudio Norte" className="min-h-11" />
                  </TextField>
                )}

                {error && <p role="alert" className="hubly-pop m-0 text-sm text-(--status-danger-text)">{error}</p>}
              </form>
            )}

            {tienePasoMarca && paso === 2 && (
              <form id="onboarding-step-2" onSubmit={(event) => void avanzarPasoMarca(event)} className="flex flex-col gap-4" noValidate>
                <div className="flex flex-col gap-1">
                  <Heading slot="title" ref={headingRef} tabIndex={-1} className="m-0 text-lg font-medium tracking-(--tracking-tight) outline-none">
                    Crea tu primera marca (opcional)
                  </Heading>
                  <p className="m-0 text-sm text-(--text-secondary)">
                    Cada pieza y archivo de medios puede agruparse por marca. Si prefieres, salta este paso.
                  </p>
                </div>

                <TextField value={nombreMarca} onChange={(v) => { setNombreMarca(v); if (error) setError(null); }} maxLength={120}>
                  <Label>Nombre de la marca</Label>
                  <Input placeholder="Por ejemplo, Café Aurora" className="min-h-11" />
                </TextField>

                <div className="flex flex-col gap-1.5">
                  <span id="onboarding-color-label" className="text-xs font-medium text-(--text-secondary)">Color distintivo</span>
                  <RadioGroup aria-labelledby="onboarding-color-label" orientation="horizontal" value={colorMarca} onChange={(v) => setColorMarca(v as CalendarioColorMarca)} className="flex gap-2">
                    {COLORES_MARCA.map((opcion) => (
                      <Radio
                        key={opcion.id}
                        value={opcion.id}
                        aria-label={opcion.nombre}
                        className={({ isSelected, isFocusVisible }) => `hubly-pressable flex size-11 cursor-pointer items-center justify-center rounded-(--radius-control) border-2 outline-none ${isFocusVisible ? "ring-2 ring-(--accent-primary)" : ""} ${isSelected ? "border-(--action-primary)" : "border-transparent hover:border-(--border-pane)"}`}
                      >
                        <span aria-hidden="true" className={`size-8 rounded-(--radius-control) border border-(--border-subtle) ${MARCA_COLOR_BG[opcion.id]}`} />
                      </Radio>
                    ))}
                  </RadioGroup>
                </div>

                {error && <p role="alert" className="hubly-pop m-0 text-sm text-(--status-danger-text)">{error}</p>}
              </form>
            )}

            {paso === pasoAccion && (
              <form id="onboarding-step-final" onSubmit={(event) => void finalizar(event)} className="flex flex-col gap-4" noValidate>
                <div className="flex flex-col gap-1">
                  <Heading slot="title" ref={headingRef} tabIndex={-1} className="m-0 text-lg font-medium tracking-(--tracking-tight) outline-none">
                    Tu primera acción real
                  </Heading>
                  <p className="m-0 text-sm text-(--text-secondary)">
                    Guarda algo real que quieras sacar hoy. Nada de textos demo: se guarda directo en tu espacio.
                  </p>
                </div>

                {contentEnabled && onCreateFirstPiece && onCreateFirstTodo && (
                  <RadioGroup
                    aria-label="Tipo de primera acción"
                    orientation="horizontal"
                    value={accionTipo}
                    onChange={(v) => { setAccionTipo(v as "pendiente" | "pieza"); setError(null); }}
                    className="grid grid-cols-2 gap-1 rounded-(--radius-pill) bg-(--surface-subtle) p-1"
                  >
                    <Radio
                      value="pieza"
                      className={({ isSelected, isFocusVisible }) => `flex min-h-11 cursor-pointer items-center justify-center rounded-(--radius-pill) text-xs font-medium outline-none ${isFocusVisible ? "ring-2 ring-(--accent-primary)" : ""} ${isSelected ? "bg-(--surface-raised) text-(--text-primary) shadow-(--shadow-soft)" : "text-(--text-secondary)"}`}
                    >
                      Primera pieza
                    </Radio>
                    <Radio
                      value="pendiente"
                      className={({ isSelected, isFocusVisible }) => `flex min-h-11 cursor-pointer items-center justify-center rounded-(--radius-pill) text-xs font-medium outline-none ${isFocusVisible ? "ring-2 ring-(--accent-primary)" : ""} ${isSelected ? "bg-(--surface-raised) text-(--text-primary) shadow-(--shadow-soft)" : "text-(--text-secondary)"}`}
                    >
                      Pendiente de hoy
                    </Radio>
                  </RadioGroup>
                )}

                <TextField value={primerTexto} onChange={(v) => { setPrimerTexto(v); if (error) setError(null); }} maxLength={200}>
                  <Label>{accionTipo === "pieza" && contentEnabled && onCreateFirstPiece ? "Título de tu primera pieza" : "¿Qué quieres sacar hoy?"}</Label>
                  <Input
                    placeholder={accionTipo === "pieza" && contentEnabled && onCreateFirstPiece ? "Por ejemplo, Carrusel de presentación" : "Por ejemplo, Definir calendario de la semana"}
                    className="min-h-11"
                  />
                </TextField>

                {accionTipo === "pieza" && contentEnabled && onCreateFirstPiece && (
                  <RadioGroup
                    aria-label="Canal de la primera pieza"
                    orientation="horizontal"
                    value={canalPieza}
                    onChange={(v) => setCanalPieza(v as CalendarioCanal)}
                    className="flex flex-wrap gap-1.5"
                  >
                    {CANALES_RAPIDOS.map((c) => (
                      <Radio
                        key={c.id}
                        value={c.id}
                        className={({ isSelected, isFocusVisible }) => `hubly-pressable flex min-h-11 cursor-pointer items-center rounded-(--radius-pill) border px-3.5 text-xs font-medium outline-none ${isFocusVisible ? "ring-2 ring-(--accent-primary)" : ""} ${isSelected ? "border-(--action-primary) bg-(--action-primary) text-(--on-action-primary)" : "border-(--border-pane) bg-(--surface-raised) text-(--text-secondary)"}`}
                      >
                        {c.label}
                      </Radio>
                    ))}
                  </RadioGroup>
                )}

                {error && <p role="alert" className="hubly-pop m-0 text-sm text-(--status-danger-text)">{error}</p>}
              </form>
            )}
          </div>

          <div className="flex shrink-0 items-center justify-between gap-2 border-t border-(--border-subtle) px-5 pt-3.5 pb-4 sm:px-6">
            {paso === 1 && (
              <Button type="submit" form="onboarding-step-1" variant="primary" className="hubly-pressable min-h-11 rounded-(--radius-pill)" fullWidth isPending={ocupado}>
                {ocupado ? "Creando agencia…" : contexto === "agencia" && onCreateAgency ? "Crear agencia y seguir" : "Continuar"}
              </Button>
            )}
            {tienePasoMarca && paso === 2 && (
              <>
                <Button type="button" variant="ghost" className="hubly-pressable min-h-11 rounded-(--radius-pill)" isDisabled={ocupado} onPress={() => setPaso(pasoAccion)}>
                  Saltar
                </Button>
                <Button type="submit" form="onboarding-step-2" variant="primary" className="hubly-pressable min-h-11 grow rounded-(--radius-pill)" isPending={ocupado}>
                  {ocupado ? "Creando marca…" : nombreMarca.trim() ? "Crear marca y seguir" : "Continuar"}
                </Button>
              </>
            )}
            {paso === pasoAccion && (
              <>
                <Button type="button" variant="ghost" className="hubly-pressable min-h-11 rounded-(--radius-pill)" isDisabled={ocupado} onPress={onClose}>
                  Ir directo al Hub
                </Button>
                <Button type="submit" form="onboarding-step-final" variant="primary" className="hubly-pressable min-h-11 grow rounded-(--radius-pill)" isPending={ocupado}>
                  {ocupado ? "Guardando…" : primerTexto.trim() ? "Guardar y empezar" : "Empezar"}
                </Button>
              </>
            )}
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
