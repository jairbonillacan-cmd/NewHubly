"use client";

import { useId, useState } from "react";

export const LANDING_FAQ = [
  { q: "¿Para quién es Hubly?", a: "Para quien lleva el marketing de su propia marca, aunque trabaje solo, y para agencias y equipos que manejan varias. Es el mismo Hubly: empiezas con tu espacio y creces cuando lo necesites." },
  { q: "¿Qué puedo usar hoy?", a: "Tu espacio personal: tus pendientes del día, tus notas, la captura en una línea y tu propio fondo. Lo de equipo y clientes llega por partes." },
  { q: "¿Funciona en el celular?", a: "Sí. Hubly funciona en el navegador del celular y de la laptop, sin instalar nada. Lo que guardas en uno lo ves en el otro." },
  { q: "¿Mi cliente tiene que crear cuenta?", a: "No. Cuando llegue la aprobación, le mandas un enlace y listo." },
  { q: "¿Cuándo llega la aprobación del cliente?", a: "Está en camino. No damos fechas hasta que funcione de verdad; cuando esté lista, la verás marcada aquí como disponible." },
  { q: "¿Y si un día me quiero ir?", a: "Descargas todo lo que escribiste, cuando quieras y sin pedir permiso." },
] as const;

export function nextFaqIndex(expanded: number | null, selected: number) {
  return expanded === selected ? null : selected;
}

export function FaqAccordion({ expanded, onToggle }: { expanded: number | null; onToggle: (index: number) => void }) {
  const id = useId();

  return (
    <div className="grid gap-2">
      {LANDING_FAQ.map(({ q, a }, index) => {
        const isOpen = expanded === index;
        const buttonId = `${id}-pregunta-${index}`;
        const panelId = `${id}-respuesta-${index}`;
        return (
          <div key={q} data-expanded={isOpen} className="rounded-2xl border border-(--border-default) bg-(--landing-card) transition-[background-color,border-color] duration-(--motion-fast) ease-(--motion-ease) data-[expanded=true]:border-(--border-control) data-[expanded=true]:bg-(--landing-ice)">
            <h3>
              <button type="button" id={buttonId} aria-expanded={isOpen} aria-controls={panelId} onClick={() => onToggle(index)} className="hubly-press flex min-h-16 w-full cursor-pointer items-center justify-between gap-3 rounded-2xl px-4 py-3 text-left text-lg font-semibold hover:bg-(--hover-acento) lg:px-5">
                <span>{q}</span>
                <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true" className="size-5 shrink-0 text-(--landing-accent-text)">
                  <path d="M4 10h12" />
                  <path d="M10 4v12" className={`hubly-faq-icon-v ${isOpen ? "rotate-90 opacity-0" : ""}`} />
                </svg>
              </button>
            </h3>
            <div role="region" id={panelId} aria-labelledby={buttonId} hidden={!isOpen} className="hubly-faq-panel px-4 pb-5 leading-relaxed text-(--text-secondary) lg:px-5">{a}</div>
          </div>
        );
      })}
    </div>
  );
}

export function LandingFaq() {
  const [expanded, setExpanded] = useState<number | null>(0);
  return <FaqAccordion expanded={expanded} onToggle={(index) => setExpanded((current) => nextFaqIndex(current, index))} />;
}
