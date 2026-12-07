"use client";

import { Button, Chip, Input, Label, Switch, TextField } from "@heroui/react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Dialog, Heading, Modal, ModalOverlay, Radio, RadioGroup, Tab, TabList, TabPanel, Tabs } from "react-aria-components";
import { Hubi } from "../components/brand/Hubi";
import { MARCA_COLOR_BG, type CalendarioColorMarca } from "../calendario/types";
import { Icon } from "../espacio/icons";

// Pantalla de Clientes (Fase 2): las marcas del espacio. Solo presentación; los datos y el servidor los pone la app.

export interface MarcaItem {
  id: string;
  nombre: string;
  color: CalendarioColorMarca;
  /** `private`: solo la ve quien la creó. */
  visibilidad: "private" | "workspace";
  archivada: boolean;
  /** La creó la persona actual: solo ella puede cambiar su visibilidad. */
  esMia: boolean;
}

export interface MarcaFormValores {
  nombre: string;
  color: CalendarioColorMarca;
  visibilidad: "private" | "workspace";
}

/** Resultado de guardar: `null` si salió bien o el mensaje que se muestra en el formulario. */
export type MarcaGuardado = Promise<string | null>;

export interface ClientesPanelProps {
  /** `null` mientras llega la primera carga. */
  marcas: MarcaItem[] | null;
  /** owner/admin: crean, editan y archivan. */
  puedeGestionar: boolean;
  /** Espacio de agencia: las marcas se comparten con el equipo o son privadas. En un espacio personal no aplica. */
  puedeCompartir: boolean;
  error?: string | null | undefined;
  /** Indicador retrasado de recarga (movimiento.md, regla 4). */
  cargando?: boolean | undefined;
  onReintentar?: (() => void) | undefined;
  onCrear: (valores: MarcaFormValores) => MarcaGuardado;
  onEditar: (id: string, valores: MarcaFormValores) => MarcaGuardado;
  onArchivar: (id: string, archivar: boolean) => void;
  /** Enlace al calendario filtrado por la marca. */
  calendarioHref: (id: string) => string;
}

export const COLORES_MARCA: readonly { id: CalendarioColorMarca; nombre: string }[] = [
  { id: "azul", nombre: "Azul" },
  { id: "arena", nombre: "Arena" },
  { id: "verde", nombre: "Verde" },
  { id: "lila", nombre: "Lila" },
];

const NOMBRE_MAX = 120;
type Pestana = "activas" | "archivadas";
type Formulario = { modo: "crear" } | { modo: "editar"; marca: MarcaItem };

export function ClientesPanel(props: ClientesPanelProps) {
  const { marcas, puedeGestionar } = props;
  const [pestana, setPestana] = useState<Pestana>("activas");
  const [formulario, setFormulario] = useState<Formulario | null>(null);

  const activas = useMemo(() => (marcas ?? []).filter((m) => !m.archivada), [marcas]);
  const archivadas = useMemo(() => (marcas ?? []).filter((m) => m.archivada), [marcas]);
  // Si ya no quedan archivadas (p. ej. tras restaurar la última) el selector desaparece: se vuelve a «Activas» y se
  // sincroniza el estado interno para no saltar de golpe a «Archivadas» la próxima vez que se archive una marca.
  const pestanaVisible: Pestana = archivadas.length === 0 ? "activas" : pestana;
  useEffect(() => {
    if (archivadas.length === 0 && pestana === "archivadas") setPestana("activas");
  }, [archivadas.length, pestana]);
  const visibles = pestanaVisible === "activas" ? activas : archivadas;

  return (
    <section aria-labelledby="clientes-titulo" className="hubly-glass hubly-ui-enter flex min-h-96 grow flex-col gap-4 rounded-2xl p-4 lg:p-5">
      <header className="flex flex-wrap items-center gap-3">
        <div className="flex min-w-0 grow flex-col">
          <h2 id="clientes-titulo" className="m-0 text-xl font-bold tracking-(--tracking-tight)">Clientes</h2>
          <p className="m-0 text-sm text-(--text-secondary)">
            {props.puedeCompartir ? "Las marcas con las que trabaja tu equipo." : "Las marcas con las que trabajas."} Cada pieza del calendario puede llevar una.
          </p>
        </div>
        {props.cargando && <span role="status" className="text-xs text-(--text-muted)">Actualizando…</span>}
        {puedeGestionar && marcas !== null && (
          <Button variant="primary" className="min-h-11" onPress={() => setFormulario({ modo: "crear" })}>
            Nueva marca
          </Button>
        )}
      </header>

      {props.error && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl bg-(--glass-hover) px-4 py-3 text-sm">
          <span className="grow">{props.error}</span>
          {props.onReintentar && (
            <Button variant="ghost" className="min-h-11 font-semibold text-(--accent-primary)" onPress={props.onReintentar}>Reintentar</Button>
          )}
        </div>
      )}

      {marcas === null ? (
        !props.error && (
          <ul aria-hidden="true" className="m-0 grid list-none grid-cols-1 gap-3 p-0 sm:grid-cols-2 xl:grid-cols-3">
            {Array.from({ length: 3 }, (_, i) => <li key={i} className="min-h-28 rounded-xl bg-(--glass-hover)" />)}
          </ul>
        )
      ) : marcas.length === 0 ? (
        <SinMarcas puedeGestionar={puedeGestionar} onCrear={() => setFormulario({ modo: "crear" })} />
      ) : (
        <>
          {archivadas.length > 0 ? (
            <Tabs selectedKey={pestanaVisible} onSelectionChange={(key) => setPestana(key as Pestana)} className="flex grow flex-col gap-4">
              <TabList aria-label="Mostrar marcas" className="flex flex-nowrap gap-1 self-start overflow-x-auto rounded-xl bg-(--glass-hover) p-1">
                {([["activas", `Activas · ${activas.length}`], ["archivadas", `Archivadas · ${archivadas.length}`]] as const).map(([id, texto]) => (
                  <Tab
                    key={id}
                    id={id}
                    className={({ isSelected, isFocusVisible }) => `hubly-press flex min-h-11 shrink-0 cursor-pointer items-center rounded-lg border px-3 text-sm outline-none ${isFocusVisible ? "ring-2 ring-(--accent-primary)" : ""} ${isSelected ? "border-(--accent-primary) bg-(--surface-raised) font-semibold text-(--text-primary) shadow-(--bento-card-shadow)" : "border-transparent text-(--text-secondary) hover:text-(--text-primary)"}`}
                  >
                    {texto}
                  </Tab>
                ))}
              </TabList>
              <TabPanel id={pestanaVisible} className="flex grow flex-col outline-none">
                {visibles.length === 0 ? (
                  <div role="status" className="hubly-ui-enter flex grow flex-col items-center justify-center gap-3 py-8 text-center">
                    <Hubi pose="comunidad" tamano={96} decorativo />
                    <p className="m-0 max-w-sm text-sm text-(--text-secondary)">
                      {pestanaVisible === "activas" ? "Todas las marcas están archivadas. Restaura una para volver a usarla." : "No hay marcas archivadas."}
                    </p>
                  </div>
                ) : (
                  <ul aria-label={pestanaVisible === "activas" ? "Marcas activas" : "Marcas archivadas"} className="m-0 grid list-none grid-cols-1 gap-3 p-0 sm:grid-cols-2 xl:grid-cols-3">
                    {visibles.map((marca) => (
                      <MarcaTarjeta key={marca.id} marca={marca} puedeGestionar={puedeGestionar} puedeCompartir={props.puedeCompartir} calendarioHref={props.calendarioHref(marca.id)}
                        onEditar={() => setFormulario({ modo: "editar", marca })} onArchivar={() => props.onArchivar(marca.id, !marca.archivada)} />
                    ))}
                  </ul>
                )}
              </TabPanel>
            </Tabs>
          ) : (
            <ul aria-label="Marcas activas" className="m-0 grid list-none grid-cols-1 gap-3 p-0 sm:grid-cols-2 xl:grid-cols-3">
              {activas.map((marca) => (
                <MarcaTarjeta key={marca.id} marca={marca} puedeGestionar={puedeGestionar} puedeCompartir={props.puedeCompartir} calendarioHref={props.calendarioHref(marca.id)}
                  onEditar={() => setFormulario({ modo: "editar", marca })} onArchivar={() => props.onArchivar(marca.id, !marca.archivada)} />
              ))}
            </ul>
          )}
        </>
      )}

      {formulario && (
        <MarcaDialog
          key={formulario.modo === "editar" ? formulario.marca.id : "nueva"}
          formulario={formulario}
          puedeCompartir={props.puedeCompartir}
          onClose={() => setFormulario(null)}
          onGuardar={async (valores) => {
            if (formulario.modo === "crear") {
              const err = await props.onCrear(valores);
              if (!err) setPestana("activas");
              return err;
            }
            return props.onEditar(formulario.marca.id, valores);
          }}
        />
      )}
    </section>
  );
}

function SinMarcas({ puedeGestionar, onCrear }: { puedeGestionar: boolean; onCrear: () => void }) {
  return (
    <div className="flex grow flex-col items-center justify-center gap-3 py-10 text-center">
      <Hubi pose="comunidad" tamano={120} decorativo />
      <h3 className="m-0 text-lg font-bold">Aún no hay marcas</h3>
      <p className="m-0 max-w-sm text-sm text-(--text-secondary)">
        {puedeGestionar
          ? "Crea la primera marca para organizar el calendario por cliente."
          : "Cuando alguien con permisos de administración cree una marca, aparecerá aquí."}
      </p>
      {puedeGestionar && <Button variant="primary" className="min-h-11" onPress={onCrear}>Crear la primera marca</Button>}
    </div>
  );
}

function MarcaTarjeta({ marca, puedeGestionar, puedeCompartir, calendarioHref, onEditar, onArchivar }: {
  marca: MarcaItem; puedeGestionar: boolean; puedeCompartir: boolean; calendarioHref: string; onEditar: () => void; onArchivar: () => void;
}) {
  const tituloId = `marca-${marca.id}`;
  return (
    <li aria-labelledby={tituloId} data-brand-color={marca.color} className="hubly-card-hover flex min-h-28 flex-col gap-3 rounded-xl border border-(--glass-line) bg-(--surface-raised) p-4">
      <div className="flex items-start gap-3">
        <span aria-hidden="true" className={`size-10 shrink-0 rounded-lg border border-(--glass-line-strong) ${MARCA_COLOR_BG[marca.color]}`} />
        <div className="flex min-w-0 grow flex-col gap-1">
          <h3 id={tituloId} className="m-0 truncate text-base font-semibold">{marca.nombre}</h3>
          <div className="flex flex-wrap gap-1">
            {puedeCompartir && marca.visibilidad === "private" && <Chip size="sm" variant="soft"><Icon name="candado" className="size-3" />Solo tú</Chip>}
            {marca.archivada && <Chip size="sm" variant="soft">Archivada</Chip>}
          </div>
        </div>
      </div>
      <div className="mt-auto flex flex-wrap items-center gap-1">
        {!marca.archivada && (
          <a href={calendarioHref} className="hubly-press flex min-h-11 items-center rounded-xl px-2 text-sm font-semibold text-(--accent-primary) hover:bg-(--hover-acento)">
            Ver en el calendario
          </a>
        )}
        {puedeGestionar && (
          <span className="ml-auto flex gap-1">
            {!marca.archivada && (
              <Button variant="ghost" isIconOnly className="size-11" aria-label={`Editar ${marca.nombre}`} onPress={onEditar}>
                <Icon name="lapiz" className="size-4" />
              </Button>
            )}
            <Button variant="ghost" className="min-h-11 text-sm" aria-label={`${marca.archivada ? "Restaurar" : "Archivar"} ${marca.nombre}`} onPress={onArchivar}>
              <Icon name={marca.archivada ? "deshacer" : "archivar"} className="size-4" />{marca.archivada ? "Restaurar" : "Archivar"}
            </Button>
          </span>
        )}
      </div>
    </li>
  );
}

function MarcaDialog({ formulario, puedeCompartir, onClose, onGuardar }: {
  formulario: Formulario; puedeCompartir: boolean; onClose: () => void; onGuardar: (valores: MarcaFormValores) => MarcaGuardado;
}) {
  const inicial = formulario.modo === "editar" ? formulario.marca : null;
  const [nombre, setNombre] = useState(inicial?.nombre ?? "");
  const [color, setColor] = useState<CalendarioColorMarca>(inicial?.color ?? "azul");
  const [privada, setPrivada] = useState(inicial?.visibilidad === "private");
  const [error, setError] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);
  // Solo quien creó la marca puede cambiar su visibilidad (lo valida también el servidor).
  const puedeCambiarVisibilidad = !inicial || inicial.esMia;
  // Privatizar una marca compartida desvincula las piezas del equipo que la usan (trigger de D1): se avisa antes de guardar.
  const privatizaCompartida = puedeCompartir && inicial?.visibilidad === "workspace" && privada;

  async function enviar(event: FormEvent) {
    event.preventDefault();
    if (guardando) return;
    const limpio = nombre.trim();
    if (!limpio) { setError("Escribe el nombre de la marca."); return; }
    setGuardando(true);
    setError(null);
    const resultado = await onGuardar({ nombre: limpio, color, visibilidad: privada ? "private" : "workspace" }).catch(() => "No se pudo guardar la marca. Inténtalo de nuevo.");
    setGuardando(false);
    if (resultado) setError(resultado); else onClose();
  }

  return (
    <ModalOverlay isOpen onOpenChange={(open) => { if (!open && !guardando) onClose(); }} isDismissable={!guardando} className="hubly-modal-overlay fixed inset-0 z-50 bg-(--glass-hover) backdrop-blur-xs">
      <Modal className="hubly-pop hubly-modal max-w-md">
        <Dialog className="hubly-pop-surface flex flex-col overflow-hidden rounded-2xl text-(--text-primary) outline-none">
          <form onSubmit={(event) => void enviar(event)} className="flex min-h-0 flex-col">
            <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 pt-5 pb-3">
              <Heading slot="title" className="m-0 text-lg font-bold">{inicial ? "Editar marca" : "Nueva marca"}</Heading>
              <TextField value={nombre} onChange={setNombre} maxLength={NOMBRE_MAX} isRequired autoFocus>
                <Label>Nombre</Label>
                <Input placeholder="Por ejemplo, Café Aurora" />
              </TextField>
              <div className="flex flex-col gap-2">
                <span id="marca-color-label" className="text-sm font-medium">Color</span>
                <RadioGroup aria-labelledby="marca-color-label" orientation="horizontal" value={color} onChange={(v) => setColor(v as CalendarioColorMarca)} className="flex gap-2">
                  {COLORES_MARCA.map((opcion) => (
                    <Radio key={opcion.id} value={opcion.id} aria-label={opcion.nombre}
                      className={({ isSelected, isFocusVisible }) => `hubly-press flex size-11 cursor-pointer items-center justify-center rounded-xl border-2 outline-none ${isFocusVisible ? "ring-2 ring-(--accent-primary)" : ""} ${isSelected ? "border-(--accent-primary)" : "border-transparent hover:border-(--glass-line-strong)"}`}>
                      <span aria-hidden="true" className={`size-8 rounded-lg border border-(--glass-line-strong) ${MARCA_COLOR_BG[opcion.id]}`} />
                    </Radio>
                  ))}
                </RadioGroup>
              </div>
              {!puedeCompartir ? null : puedeCambiarVisibilidad ? (
                <Switch size="sm" isSelected={privada} onChange={setPrivada}>
                  <Switch.Content className="flex min-h-11 flex-row items-center gap-2 text-sm">
                    <Switch.Control><Switch.Thumb /></Switch.Control>
                    <span className="flex flex-col">
                      <span>Solo yo la veo</span>
                      <span className="text-xs text-(--text-muted)">Las piezas compartidas con el equipo no pueden usar una marca privada.</span>
                    </span>
                  </Switch.Content>
                </Switch>
              ) : (
                <p className="m-0 text-xs text-(--text-muted)">Solo quien creó la marca puede cambiar quién la ve.</p>
              )}
              {privatizaCompartida && (
                <p role="status" className="m-0 rounded-xl bg-(--glass-hover) px-3 py-2 text-sm">
                  Al hacerla privada, las piezas del equipo que la usan quedarán sin marca. Tus piezas privadas la conservan.
                </p>
              )}
              {error && <p role="alert" className="hubly-pop m-0 text-sm text-(--status-danger-text)">{error}</p>}
            </div>
            <div className="flex shrink-0 justify-end gap-2 border-t border-(--glass-line) px-5 py-3">
              <Button variant="ghost" className="min-h-11" isDisabled={guardando} onPress={onClose}>Cancelar</Button>
              <Button type="submit" variant="primary" className="min-h-11" isPending={guardando}>{guardando ? "Guardando…" : inicial ? "Guardar" : "Crear marca"}</Button>
            </div>
          </form>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
