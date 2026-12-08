"use client";

import { Button, Chip, Input, Label, ListBox, Select, Switch, TextField } from "@heroui/react";
import { useId, useMemo, useRef, useState, type FormEvent } from "react";
import { Hubi } from "../components/brand/Hubi";
import { MARCA_COLOR_BG } from "../calendario/types";
import { Icon } from "../espacio/icons";
import {
  formatBytes,
  parseMediaTags,
  splitFileName,
  type ContenidoMarcaOption,
  type ContenidoMedioItem,
  type ContenidoSubidaMedioInput,
  type ContenidoUsoFiltro,
  type ContenidoUsoMedios,
} from "./types";

const TODAS = "__todas";
const SIN_MARCA = "__sin";
const ACCEPTED_TYPES = "image/jpeg,image/png,image/webp,image/gif,video/mp4";

export interface BibliotecaMediosProps {
  medios: readonly ContenidoMedioItem[] | null;
  uso: ContenidoUsoMedios | null;
  marcas: readonly ContenidoMarcaOption[];
  puedeSubir: boolean;
  puedeCompartir: boolean;
  filtroMarcaId: string | null;
  filtroUso: ContenidoUsoFiltro;
  mostrarArchivados: boolean;
  cargando?: boolean | undefined;
  error?: string | null | undefined;
  onCambiarFiltroMarca: (brandId: string | null) => void;
  onCambiarFiltroUso: (uso: ContenidoUsoFiltro) => void;
  onToggleArchivados: (mostrar: boolean) => void;
  onReintentar?: (() => void) | undefined;
  onSubir: (input: ContenidoSubidaMedioInput) => Promise<string | null>;
  onArchivar: (assetId: string, archived: boolean) => Promise<string | null>;
  onCambiarVisibilidad?: ((assetId: string, visibility: "private" | "workspace") => Promise<string | null>) | undefined;
  onEliminar: (assetId: string) => Promise<string | null>;
  /** Acción contextual opcional cuando hay una pieza abierta en el compositor. */
  piezaActivaTitulo?: string | null | undefined;
  mediosAdjuntosIds?: ReadonlySet<string> | undefined;
  onAdjuntarAPieza?: ((assetId: string) => Promise<string | null>) | undefined;
}

export function BibliotecaMedios(props: BibliotecaMediosProps) {
  const {
    medios, uso, marcas, puedeSubir, puedeCompartir,
    filtroMarcaId, filtroUso, mostrarArchivados,
    error, onCambiarFiltroMarca, onCambiarFiltroUso, onToggleArchivados, onReintentar,
    onSubir, onArchivar, onCambiarVisibilidad, onEliminar,
    piezaActivaTitulo, mediosAdjuntosIds, onAdjuntarAPieza,
  } = props;

  const fileInputId = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const [archivo, setArchivo] = useState<File | null>(null);
  const [marcaSubida, setMarcaSubida] = useState<string | null>(null);
  const [privado, setPrivado] = useState(false);
  const [etiquetasTexto, setEtiquetasTexto] = useState("");
  const [subiendo, setSubiendo] = useState(false);
  const [subidaError, setSubidaError] = useState<string | null>(null);
  const [subidaOk, setSubidaOk] = useState<string | null>(null);
  const [accionError, setAccionError] = useState<string | null>(null);
  const [ocupadoId, setOcupadoId] = useState<string | null>(null);
  const [confirmandoId, setConfirmandoId] = useState<string | null>(null);

  const marcasActivas = useMemo(() => marcas.filter((m) => !m.archivada), [marcas]);
  const marcasSubidaDisponibles = useMemo(
    () => marcasActivas.filter((m) => !puedeCompartir || privado || m.compartida),
    [marcasActivas, puedeCompartir, privado],
  );

  const subir = async (event: FormEvent) => {
    event.preventDefault();
    if (subiendo) return;
    if (!archivo) {
      setSubidaError("Elige una imagen o un video MP4 antes de subir.");
      return;
    }
    setSubiendo(true);
    setSubidaError(null);
    setSubidaOk(null);
    const visibility: "private" | "workspace" = puedeCompartir && !privado ? "workspace" : "private";
    const fallo = await onSubir({
      file: archivo,
      brandId: marcaSubida,
      visibility,
      tags: parseMediaTags(etiquetasTexto),
    });
    setSubiendo(false);
    if (fallo) {
      setSubidaError(fallo);
      return;
    }
    setArchivo(null);
    setEtiquetasTexto("");
    if (fileRef.current) fileRef.current.value = "";
    setSubidaOk("Archivo subido a la biblioteca.");
  };

  const ejecutarSobreMedio = async (assetId: string, tarea: () => Promise<string | null>) => {
    setOcupadoId(assetId);
    setAccionError(null);
    const fallo = await tarea();
    setOcupadoId(null);
    if (fallo) setAccionError(fallo);
    else if (confirmandoId === assetId) setConfirmandoId(null);
  };

  const pctUso = uso && uso.maxBytes > 0 ? Math.min(100, Math.round((uso.usedBytes / uso.maxBytes) * 100)) : 0;

  return (
    <div className="flex flex-col gap-4">
      {uso && (
        <div className="flex flex-wrap items-center gap-3 rounded-(--radius-card) border border-(--border-pane) bg-(--surface-raised) px-4 py-3.5 shadow-(--shadow-soft)">
          <div className="flex min-w-0 grow flex-col gap-1.5">
            <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
              <span className="font-semibold text-(--text-primary)">Almacenamiento del espacio</span>
              <span className="tabular-nums text-(--text-secondary)">
                {formatBytes(uso.usedBytes)} / {formatBytes(uso.maxBytes)} · {uso.assetCount} / {uso.maxCount} archivos
              </span>
            </div>
            <progress
              aria-label="Uso de almacenamiento de medios"
              max={uso.maxBytes}
              value={uso.usedBytes}
              className="h-2 w-full overflow-hidden rounded-full accent-(--accent-primary)"
            >
              {pctUso}%
            </progress>
          </div>
        </div>
      )}

      {puedeSubir && (
        <form
          onSubmit={(event) => void subir(event)}
          aria-labelledby="biblioteca-subir-titulo"
          className="flex flex-col gap-3 rounded-(--radius-card) border border-(--border-pane) bg-(--surface-raised) p-4 shadow-(--shadow-soft)"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 id="biblioteca-subir-titulo" className="m-0 text-sm font-medium">Subir medio a la biblioteca</h3>
            <span className="text-xs text-(--text-muted)">JPEG, PNG, WebP, GIF (hasta 8 MB) o MP4 (hasta 15 MB)</span>
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <div className="flex min-w-0 flex-col gap-1">
              <label htmlFor={fileInputId} className="text-xs font-medium text-(--text-secondary)">Archivo</label>
              <input
                ref={fileRef}
                id={fileInputId}
                name="mediaFile"
                type="file"
                accept={ACCEPTED_TYPES}
                onChange={(event) => {
                  setArchivo(event.target.files?.[0] ?? null);
                  setSubidaError(null);
                  setSubidaOk(null);
                }}
                className="min-h-11 w-full rounded-(--radius-input) border border-(--border-control) bg-(--surface-subtle) px-3 py-2 text-sm text-(--text-primary) file:mr-3 file:rounded-(--radius-pill) file:border-0 file:bg-(--action-primary) file:px-3 file:py-1 file:text-xs file:font-medium file:text-(--on-action-primary)"
              />
            </div>

            <Select
              selectedKey={marcaSubida ?? SIN_MARCA}
              onSelectionChange={(key) => setMarcaSubida(key === null || key === SIN_MARCA ? null : String(key))}
              className="w-full min-w-0"
            >
              <Label>Marca (opcional)</Label>
              <Select.Trigger className="min-h-11 w-full"><Select.Value className="truncate" /><Select.Indicator /></Select.Trigger>
              <Select.Popover className="hubly-pop-surface hubly-popover-scroll rounded-(--radius-card) p-1 text-(--text-primary) shadow-(--shadow-floating)">
                <ListBox>
                  <ListBox.Item id={SIN_MARCA} textValue="Sin marca">Sin marca<ListBox.ItemIndicator /></ListBox.Item>
                  {marcasSubidaDisponibles.map((m) => (
                    <ListBox.Item key={m.id} id={m.id} textValue={m.nombre}>{m.nombre}<ListBox.ItemIndicator /></ListBox.Item>
                  ))}
                </ListBox>
              </Select.Popover>
            </Select>

            <TextField value={etiquetasTexto} onChange={setEtiquetasTexto} className="w-full min-w-0">
              <Label>Etiquetas (separadas por coma)</Label>
              <Input placeholder="producto, verano, reel" className="min-h-11" />
            </TextField>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="m-0 max-w-2xl text-xs text-(--text-muted)">
              Las imágenes eliminan metadatos EXIF/GPS automáticamente; los videos MP4 (hasta 15 MB) validan estructura sin reescribir metadatos internos.
            </p>
            <div className="flex flex-wrap items-center gap-3">
              {puedeCompartir && (
                <Switch
                  size="sm"
                  isSelected={privado}
                  onChange={(nextPrivado) => {
                    setPrivado(nextPrivado);
                    if (!nextPrivado && marcaSubida && !marcasActivas.find((m) => m.id === marcaSubida)?.compartida) {
                      setMarcaSubida(null);
                    }
                  }}
                >
                  <Switch.Content className="flex min-h-11 flex-row items-center gap-2 text-xs">
                    <Switch.Control><Switch.Thumb /></Switch.Control>
                    <span>Solo yo lo veo</span>
                  </Switch.Content>
                </Switch>
              )}
              <Button type="submit" variant="primary" className="hubly-pressable min-h-11 rounded-(--radius-pill) px-5" isPending={subiendo}>
                {subiendo ? "Subiendo…" : "Subir archivo"}
              </Button>
            </div>
          </div>

          {subidaError && <p role="alert" className="hubly-pop m-0 text-sm text-(--status-danger-text)">{subidaError}</p>}
          {subidaOk && <p role="status" className="hubly-pop m-0 text-sm text-(--status-success-text)">{subidaOk}</p>}
        </form>
      )}

      <div role="search" aria-label="Filtrar biblioteca de medios" className="flex flex-wrap items-end gap-2">
        <Select
          aria-label="Filtrar medios por marca"
          selectedKey={filtroMarcaId ?? TODAS}
          onSelectionChange={(key) => onCambiarFiltroMarca(key === null || key === TODAS ? null : String(key))}
          className="w-full min-w-0 sm:w-48"
        >
          <Label>Marca</Label>
          <Select.Trigger className="min-h-11 w-full"><Select.Value className="truncate" /><Select.Indicator /></Select.Trigger>
          <Select.Popover className="hubly-pop-surface hubly-popover-scroll rounded-xl p-1 text-(--text-primary)">
            <ListBox>
              <ListBox.Item id={TODAS} textValue="Todas las marcas">Todas las marcas<ListBox.ItemIndicator /></ListBox.Item>
              {marcas.map((m) => (
                <ListBox.Item key={m.id} id={m.id} textValue={m.nombre}>
                  {m.archivada ? `${m.nombre} (archivada)` : m.nombre}
                  <ListBox.ItemIndicator />
                </ListBox.Item>
              ))}
            </ListBox>
          </Select.Popover>
        </Select>

        <Select
          aria-label="Filtrar medios por uso"
          selectedKey={filtroUso}
          onSelectionChange={(key) => { if (key === "all" || key === "used" || key === "unused") onCambiarFiltroUso(key); }}
          className="w-full min-w-0 sm:w-44"
        >
          <Label>Uso en piezas</Label>
          <Select.Trigger className="min-h-11 w-full"><Select.Value className="truncate" /><Select.Indicator /></Select.Trigger>
          <Select.Popover className="hubly-pop-surface hubly-popover-scroll rounded-xl p-1 text-(--text-primary)">
            <ListBox>
              <ListBox.Item id="all" textValue="Todos">Todos<ListBox.ItemIndicator /></ListBox.Item>
              <ListBox.Item id="used" textValue="En uso">En uso<ListBox.ItemIndicator /></ListBox.Item>
              <ListBox.Item id="unused" textValue="Sin usar">Sin usar<ListBox.ItemIndicator /></ListBox.Item>
            </ListBox>
          </Select.Popover>
        </Select>

        <Switch size="sm" isSelected={mostrarArchivados} onChange={onToggleArchivados}>
          <Switch.Content className="flex min-h-11 flex-row items-center gap-2 text-sm">
            <Switch.Control><Switch.Thumb /></Switch.Control>
            <span>Mostrar archivados</span>
          </Switch.Content>
        </Switch>
      </div>

      {(error || accionError) && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl bg-(--status-danger-bg) px-4 py-3 text-sm text-(--status-danger-text)">
          <span className="grow">{accionError ?? error}</span>
          {error && onReintentar && (
            <Button variant="ghost" className="min-h-11 font-semibold" onPress={onReintentar}>Reintentar</Button>
          )}
        </div>
      )}

      {medios === null ? (
        !error && (
          <ul aria-hidden="true" className="m-0 grid list-none grid-cols-1 gap-3 p-0 sm:grid-cols-2 xl:grid-cols-3">
            {Array.from({ length: 3 }, (_, i) => <li key={i} className="min-h-48 rounded-(--radius-card) bg-(--surface-subtle)" />)}
          </ul>
        )
      ) : medios.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 py-10 text-center">
          <Hubi pose="ideas" tamano={96} decorativo />
          <h3 className="m-0 text-base font-bold">Sin medios en esta vista</h3>
          <p className="m-0 max-w-sm text-sm text-(--text-secondary)">
            {puedeSubir
              ? "Sube imágenes o videos MP4 arriba para reutilizarlos en las piezas de tus marcas."
              : "Cuando el equipo suba archivos a esta biblioteca, aparecerán aquí."}
          </p>
        </div>
      ) : (
        <ul aria-label="Archivos de la biblioteca" className="m-0 grid list-none grid-cols-1 gap-3 p-0 sm:grid-cols-2 xl:grid-cols-3">
          {medios.map((medio) => {
            const { base, ext } = splitFileName(medio.fileName);
            const esVideo = medio.mimeType.startsWith("video/");
            const ocupado = ocupadoId === medio.id;
            const adjuntado = mediosAdjuntosIds?.has(medio.id) ?? false;
            return (
              <li
                key={medio.id}
                className="hubly-card-hover flex flex-col overflow-hidden rounded-(--radius-card) border border-(--border-pane) bg-(--surface-raised) shadow-(--shadow-soft)"
              >
                <div className="flex aspect-video w-full items-center justify-center overflow-hidden bg-(--surface-subtle)">
                  {esVideo ? (
                    <video
                      src={medio.url}
                      controls
                      preload="metadata"
                      aria-label={medio.fileName}
                      className="size-full object-contain"
                    />
                  ) : (
                    <img
                      src={medio.url}
                      alt={medio.fileName}
                      loading="lazy"
                      className="size-full object-cover"
                    />
                  )}
                </div>

                <div className="flex grow flex-col gap-2.5 p-3">
                  <div className="flex min-w-0 items-center justify-between gap-2">
                    <span className="flex min-w-0 text-sm font-semibold text-(--text-primary)">
                      <span className="truncate">{base}</span>
                      {ext && <span className="shrink-0">{ext}</span>}
                    </span>
                    <span className="shrink-0 text-xs tabular-nums text-(--text-muted)">{formatBytes(medio.byteSize)}</span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {medio.brandNombre && (
                      <Chip size="sm" variant="soft">
                        {medio.brandColor && (
                          <span aria-hidden="true" className={`size-2 rounded-full border border-(--border-subtle) ${MARCA_COLOR_BG[medio.brandColor]}`} />
                        )}
                        {medio.brandNombre}
                      </Chip>
                    )}
                    <Chip size="sm" variant="soft">
                      {medio.usageCount === 1 ? "En 1 pieza" : `En ${medio.usageCount} piezas`}
                    </Chip>
                    {puedeCompartir && medio.visibility === "private" && (
                      <Chip size="sm" variant="soft"><Icon name="candado" className="size-3" />Solo tú</Chip>
                    )}
                    {medio.archived && <Chip size="sm" variant="soft">Archivado</Chip>}
                    {medio.tags.map((tag) => (
                      <Chip key={tag} size="sm" variant="soft">{tag}</Chip>
                    ))}
                  </div>

                  <div className="mt-auto flex flex-wrap items-center gap-1 pt-1">
                    {onAdjuntarAPieza && piezaActivaTitulo && !medio.archived && (
                      <Button
                        size="sm"
                        variant={adjuntado ? "ghost" : "secondary"}
                        className="min-h-11 text-xs"
                        isDisabled={ocupado || adjuntado}
                        onPress={() => void ejecutarSobreMedio(medio.id, () => onAdjuntarAPieza(medio.id))}
                      >
                        {adjuntado ? "Ya adjunto" : "Adjuntar a pieza"}
                      </Button>
                    )}
                    <a
                      href={medio.downloadUrl}
                      download={medio.fileName}
                      className="hubly-press inline-flex min-h-11 items-center gap-1 rounded-xl px-2.5 text-xs font-semibold text-(--accent-primary) hover:bg-(--hover-acento)"
                    >
                      <Icon name="descargar" className="size-3.5" />Descargar
                    </a>
                    {puedeCompartir && medio.puedeEditar && medio.esMio && onCambiarVisibilidad && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="min-h-11 text-xs"
                        isDisabled={ocupado}
                        onPress={() => void ejecutarSobreMedio(
                          medio.id,
                          () => onCambiarVisibilidad(medio.id, medio.visibility === "workspace" ? "private" : "workspace"),
                        )}
                      >
                        {medio.visibility === "workspace" ? "Hacer privado" : "Compartir"}
                      </Button>
                    )}
                    {medio.puedeEditar && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="min-h-11 text-xs"
                        isDisabled={ocupado}
                        onPress={() => void ejecutarSobreMedio(medio.id, () => onArchivar(medio.id, !medio.archived))}
                      >
                        {medio.archived ? "Restaurar" : "Archivar"}
                      </Button>
                    )}
                    {medio.puedeEliminar && (
                      confirmandoId === medio.id ? (
                        <span className="ml-auto flex items-center gap-1">
                          <Button
                            size="sm"
                            variant="danger-soft"
                            className="min-h-11 text-xs"
                            isDisabled={ocupado}
                            onPress={() => void ejecutarSobreMedio(medio.id, () => onEliminar(medio.id))}
                          >
                            Confirmar
                          </Button>
                          <Button size="sm" variant="ghost" className="min-h-11 text-xs" isDisabled={ocupado} onPress={() => setConfirmandoId(null)}>
                            Cancelar
                          </Button>
                        </span>
                      ) : (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="ml-auto min-h-11 text-xs text-(--status-danger-text)"
                          isDisabled={ocupado}
                          onPress={() => setConfirmandoId(medio.id)}
                        >
                          Eliminar
                        </Button>
                      )
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
