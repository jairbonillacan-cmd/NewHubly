"use client";

import { Button } from "@heroui/react";
import { useState } from "react";
import {
  CANAL_INFO,
  MARCA_COLOR_BG,
  formatCalendarioDateLong,
  type CalendarioCanal,
  type CalendarioColorMarca,
} from "../calendario/types";
import { Icon } from "../espacio/icons";
import { CONTENIDO_BODY_MAX, CONTENIDO_COPY_LIMITS } from "./types";

export interface VistaPreviaMedio {
  id: string;
  url: string;
  tipo: "imagen" | "video";
  nombre: string;
}

export interface VistaPreviaPiezaProps {
  titulo: string;
  body: string;
  canal: CalendarioCanal;
  marcaNombre: string | null;
  marcaColor: CalendarioColorMarca | null;
  fecha: string;
  hora: string | null;
  medios: readonly VistaPreviaMedio[];
  className?: string | undefined;
}

/** Punto de pliegue realista («Ver más») por canal para revisar el gancho antes de publicar. */
export const COPY_FOLD_BY_CHANNEL: Record<CalendarioCanal, number> = {
  instagram: 125,
  tiktok: 120,
  facebook: 140,
  linkedin: 210,
  x: 280,
  youtube: 150,
  blog: 240,
  email: 240,
  otro: 200,
};

/** Recorta un copy en el límite de pliegue del canal respetando límites de palabra. */
export function truncarCopyPorCanal(body: string, canal: CalendarioCanal): { texto: string; truncado: boolean } {
  const limpio = body.trim();
  const limite = COPY_FOLD_BY_CHANNEL[canal];
  if (limpio.length <= limite) return { texto: limpio, truncado: false };
  const recorte = limpio.slice(0, limite);
  const ultimoEspacio = recorte.lastIndexOf(" ");
  const corte = ultimoEspacio > Math.floor(limite * 0.6) ? recorte.slice(0, ultimoEspacio) : recorte;
  return { texto: `${corte.trimEnd()}…`, truncado: true };
}

/**
 * Vista previa visual honesta de una pieza editorial (Diseño v2):
 * - Marco del canal, carrusel navegable de medios reales y pliegue de copy («Ver más»).
 * - Sin métricas ni interacciones inventadas (Constitución #3).
 */
export function VistaPreviaPieza({
  titulo,
  body,
  canal,
  marcaNombre,
  marcaColor,
  fecha,
  hora,
  medios,
  className = "",
}: VistaPreviaPiezaProps) {
  const [indice, setIndice] = useState(0);
  const [expandido, setExpandido] = useState(false);

  const indiceSeguro = medios.length > 0 ? Math.min(indice, medios.length - 1) : 0;
  const medioActivo = medios[indiceSeguro] ?? null;
  const vertical = canal === "instagram" || canal === "tiktok";
  const nombreVisible = marcaNombre?.trim() || "Tu marca";
  const inicial = nombreVisible.charAt(0).toUpperCase();
  const limiteGuia = CONTENIDO_COPY_LIMITS[canal];
  const exceso = body.length > limiteGuia && limiteGuia < CONTENIDO_BODY_MAX;
  const pliegue = truncarCopyPorCanal(body, canal);
  const textoVisible = expandido || !pliegue.truncado ? body.trim() : pliegue.texto;
  const fechaTexto = `${formatCalendarioDateLong(fecha)}${hora ? ` · ${hora.slice(0, 5)}` : ""}`;

  const mover = (delta: number) => {
    if (medios.length <= 1) return;
    setIndice((actual) => (actual + delta + medios.length) % medios.length);
  };

  return (
    <div
      data-vista-previa-canal={canal}
      className={`rounded-(--radius-surface) border border-(--border-pane) bg-(--surface-subtle) p-4 sm:p-5 ${className}`.trim()}
    >
      <article
        aria-label={`Vista previa de publicación en ${CANAL_INFO[canal].label}`}
        className="hubly-card-squircle mx-auto flex w-full max-w-md flex-col overflow-hidden border border-(--border-pane)"
      >
        <header className="flex items-center gap-3 px-4 py-3">
          <span
            aria-hidden="true"
            className={`flex size-9 shrink-0 items-center justify-center rounded-(--radius-pill) border border-(--border-subtle) text-xs font-semibold text-(--text-primary) ${
              marcaColor ? MARCA_COLOR_BG[marcaColor] : "bg-(--surface-subtle)"
            }`}
          >
            {inicial}
          </span>
          <div className="flex min-w-0 grow flex-col">
            <span className="truncate text-sm font-semibold text-(--text-primary)">{nombreVisible}</span>
            <span className="truncate text-xs text-(--text-muted) tabular-nums">{fechaTexto}</span>
          </div>
          <span className="shrink-0 rounded-(--radius-pill) bg-(--surface-subtle) px-2.5 py-1 text-xs font-medium text-(--text-secondary)">
            {CANAL_INFO[canal].label}
          </span>
        </header>

        {medioActivo ? (
          <div className="relative bg-(--surface-subtle)">
            <div className={`w-full overflow-hidden ${vertical ? "aspect-4/5" : "aspect-video"}`}>
              {medioActivo.tipo === "video" ? (
                <video
                  key={medioActivo.id}
                  src={medioActivo.url}
                  controls
                  preload="metadata"
                  playsInline
                  aria-label={medioActivo.nombre}
                  className="size-full object-contain"
                />
              ) : (
                <img
                  key={medioActivo.id}
                  src={medioActivo.url}
                  alt={medioActivo.nombre}
                  loading="lazy"
                  className="size-full object-cover"
                />
              )}
            </div>

            {medios.length > 1 && (
              <>
                <span
                  aria-live="polite"
                  className="absolute top-3 right-3 rounded-(--radius-pill) bg-(--action-primary) px-2.5 py-0.5 text-xs font-medium text-(--on-action-primary) tabular-nums"
                >
                  {indiceSeguro + 1} / {medios.length}
                </span>
                <div className="flex items-center justify-between gap-2 border-t border-(--border-subtle) bg-(--surface-raised) px-3 py-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    isIconOnly
                    aria-label="Medio anterior"
                    onPress={() => mover(-1)}
                    className="hubly-pressable size-11 min-w-11 rounded-(--radius-pill)"
                  >
                    <Icon name="chevron" className="size-4 rotate-180" />
                  </Button>
                  <div className="flex items-center gap-1.5" role="group" aria-label="Posición del carrusel">
                    {medios.map((medio, pos) => (
                      <button
                        key={medio.id}
                        type="button"
                        aria-label={`Ver medio ${pos + 1} de ${medios.length}`}
                        aria-pressed={pos === indiceSeguro}
                        onClick={() => setIndice(pos)}
                        className={`h-2 cursor-pointer rounded-(--radius-pill) border-0 p-0 transition-[background-color,transform] duration-(--motion-fast) ease-(--motion-ease) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--focus-ring-color) motion-reduce:transition-none ${
                          pos === indiceSeguro ? "w-5 bg-(--action-primary)" : "w-2 bg-(--border-control)"
                        }`}
                      />
                    ))}
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    isIconOnly
                    aria-label="Medio siguiente"
                    onPress={() => mover(1)}
                    className="hubly-pressable size-11 min-w-11 rounded-(--radius-pill)"
                  >
                    <Icon name="chevron" className="size-4" />
                  </Button>
                </div>
              </>
            )}
          </div>
        ) : (
          <div className="mx-4 rounded-(--radius-input) border border-dashed border-(--border-default) bg-(--surface-subtle) px-4 py-8 text-center">
            <p className="m-0 text-xs font-medium text-(--text-muted)">Sin medios adjuntos todavía</p>
          </div>
        )}

        <div className="flex flex-col gap-2 px-4 py-3.5">
          {textoVisible ? (
            <div className="text-sm leading-relaxed whitespace-pre-wrap break-words text-(--text-primary)">
              <span className="font-semibold">{nombreVisible}</span>{" "}
              <span>{textoVisible}</span>
            </div>
          ) : (
            <p className="m-0 text-sm text-(--text-muted)">
              {titulo.trim() || "Redacta el copy para ver cómo se leerá en este canal."}
            </p>
          )}
          {pliegue.truncado && (
            <button
              type="button"
              aria-expanded={expandido}
              onClick={() => setExpandido((prev) => !prev)}
              className="self-start rounded-(--radius-control) border-0 bg-transparent px-1 py-1 text-xs font-semibold text-(--accent-primary) hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--focus-ring-color)"
            >
              {expandido ? "Ver menos" : "Ver más"}
            </button>
          )}
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-(--border-subtle) px-4 py-2.5 text-xs text-(--text-muted)">
          <span className="truncate">{titulo.trim() || "Pieza sin título"}</span>
          <span className={`shrink-0 tabular-nums ${exceso ? "font-semibold text-(--status-warning-text)" : ""}`}>
            {body.length.toLocaleString("es-MX")}
            {limiteGuia < CONTENIDO_BODY_MAX ? ` / ${limiteGuia.toLocaleString("es-MX")}` : " caracteres"}
          </span>
        </footer>
      </article>
    </div>
  );
}
