"use client";

import { useEffect } from "react";

/** Superficies que nacen desde su botón: modales, popovers, menús y selectores. */
export const MORPH_SURFACE_SELECTOR = ".hubly-modal, .hubly-pop-surface, .hubly-morph";
const TRIGGER_SELECTOR = 'button, a[href], [role="button"], [role="menuitem"], [role="option"], [role="row"], [data-morph-trigger]';
/** Una superficie que abre más tarde que esto ya no se considera consecuencia del clic. */
const TRIGGER_TTL_MS = 1200;
/** Escala mínima: aunque el botón sea diminuto, la superficie no arranca como un punto invisible. */
const MIN_SCALE = 0.12;

interface TriggerRect { left: number; top: number; width: number; height: number }

export interface MorphGeometry {
  originX: number;
  originY: number;
  scaleX: number;
  scaleY: number;
}

const clampScale = (value: number) => Math.min(1, Math.max(MIN_SCALE, value));

/**
 * Geometría del «container transform»: el origen de la transformación queda en el centro del botón
 * (relativo a la superficie) y la escala inicial reproduce el tamaño del botón.
 */
export function morphGeometry(trigger: TriggerRect, surface: TriggerRect): MorphGeometry | null {
  if (surface.width <= 0 || surface.height <= 0 || trigger.width <= 0 || trigger.height <= 0) return null;
  return {
    originX: Math.round(trigger.left + trigger.width / 2 - surface.left),
    originY: Math.round(trigger.top + trigger.height / 2 - surface.top),
    scaleX: Number(clampScale(trigger.width / surface.width).toFixed(3)),
    scaleY: Number(clampScale(trigger.height / surface.height).toFixed(3)),
  };
}

/**
 * Hace que cada superficie flotante crezca desde el botón que la abrió y regrese a él al cerrar
 * (estilo Stepbro Tasks). Solo escribe variables CSS y `transform-origin`; las curvas, duraciones
 * y el apagado con `prefers-reduced-motion` viven en tokens.css.
 */
export function installMorphOrigin(doc: Document = document): () => void {
  let last: TriggerRect | null = null;
  let lastAt = 0;

  const remember = (element: Element | null) => {
    const trigger = element?.closest?.(TRIGGER_SELECTOR);
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    last = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    lastAt = performance.now();
  };

  const onPointerDown = (event: PointerEvent) => remember(event.target as Element | null);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Enter" || event.key === " ") remember(event.target as Element | null);
  };

  const apply = (surface: HTMLElement) => {
    if (!last || performance.now() - lastAt > TRIGGER_TTL_MS || surface.dataset.morph) return;
    // Se mide sin la animación en curso: el primer fotograma ya viene escalado.
    const previous = surface.style.animation;
    surface.style.animation = "none";
    const rect = surface.getBoundingClientRect();
    surface.style.animation = previous;
    const geometry = morphGeometry(last, rect);
    if (!geometry) return;
    surface.dataset.morph = "trigger";
    surface.style.transformOrigin = `${geometry.originX}px ${geometry.originY}px`;
    surface.style.setProperty("--morph-sx", String(geometry.scaleX));
    surface.style.setProperty("--morph-sy", String(geometry.scaleY));
  };

  const scan = (node: Node) => {
    if (!(node instanceof HTMLElement)) return;
    if (node.matches(MORPH_SURFACE_SELECTOR)) apply(node);
    node.querySelectorAll<HTMLElement>(MORPH_SURFACE_SELECTOR).forEach(apply);
  };

  const observer = new MutationObserver((records) => {
    const added: Node[] = [];
    for (const record of records) record.addedNodes.forEach((node) => added.push(node));
    if (added.length === 0) return;
    // Los popovers se posicionan tras montar: se mide en el siguiente fotograma, aún antes de pintar.
    requestAnimationFrame(() => added.forEach(scan));
  });

  doc.addEventListener("pointerdown", onPointerDown, true);
  doc.addEventListener("keydown", onKeyDown, true);
  observer.observe(doc.body, { childList: true, subtree: true });

  return () => {
    doc.removeEventListener("pointerdown", onPointerDown, true);
    doc.removeEventListener("keydown", onKeyDown, true);
    observer.disconnect();
  };
}

/** Se monta una vez en la raíz de la app. No pinta nada. */
export function MorphOrigin() {
  useEffect(() => installMorphOrigin(), []);
  return null;
}
