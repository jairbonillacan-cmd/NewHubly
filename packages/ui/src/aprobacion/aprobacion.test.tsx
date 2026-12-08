import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AprobacionPortal, AprobacionPortalEsqueleto, progresoAprobacion, type AprobacionPortalProps } from "../index";
import { PIEZA_CAMBIOS, PORTAL_PROPS } from "./aprobacion.fixtures";

const render = (props: Partial<AprobacionPortalProps>) => renderToStaticMarkup(createElement(AprobacionPortal, { ...PORTAL_PROPS, ...props }));

/** Etiqueta de apertura del botón «Aprobar» de la primera pieza pendiente. */
const botonAprobar = (html: string) => {
  const texto = html.indexOf("Aprobar<");
  const inicio = html.lastIndexOf("<button", texto);
  return html.slice(inicio, html.indexOf(">", inicio) + 1);
};

describe("Portal público de aprobación del cliente (ADR 0018, PR 5)", () => {
  it("muestra marca, espacio, progreso, caducidad y el aviso de que el nombre queda registrado", () => {
    const html = render({});
    expect(html).toContain("Café Aurora");
    expect(html).toContain("Agencia Norte");
    expect(html).toContain("Entrega de diciembre");
    expect(html).toContain("1 de 2 revisadas");
    expect(html).toContain("Disponible hasta el");
    expect(html).toContain("Tu nombre quedará registrado con tu decisión.");
  });

  it("renderiza el copy como texto (nunca HTML) y los medios firmados con texto alternativo", () => {
    const html = render({});
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain('alt="portada.jpg"');
    expect(html).toContain('aspect-ratio:1080 / 1350');
    expect(html).toContain("<video");
    expect(html).toContain('src="/api/aprobacion/media/l/a2?exp=1&amp;sig=y"');
    expect(html).toContain("Instagram");
    expect(html).toContain("18:30");
  });

  it("sin nombre ni verificación no deja decidir y explica por qué; con ambos sí", () => {
    const bloqueado = render({});
    expect(bloqueado).toContain("Escribe tu nombre arriba para responder.");
    expect(botonAprobar(bloqueado)).toMatch(/^<button[^>]*\sdisabled/);

    const sinVerificar = render({ nombre: "Ana" });
    expect(sinVerificar).toContain("Completa la verificación de seguridad de arriba.");
    expect(botonAprobar(sinVerificar)).toMatch(/\sdisabled/);

    const listo = render({ nombre: "Ana", verificacionLista: true });
    expect(botonAprobar(listo)).toMatch(/^<button/);
    expect(botonAprobar(listo)).not.toMatch(/\sdisabled/);
    expect(listo).not.toContain("Escribe tu nombre arriba");
    expect(listo).not.toContain("Completa la verificación");
  });

  it("una pieza ya decidida muestra la decisión y oculta el contenido que el equipo reemplazó", () => {
    const html = render({ piezas: [PIEZA_CAMBIOS] });
    expect(html).toContain("Cambios pedidos");
    expect(html).toContain("Pidió cambios Lucía");
    expect(html).toContain("«Cambia la foto»");
    expect(html).toContain("El equipo ya está trabajando en una nueva versión de esta pieza.");
    expect(html).not.toContain("portada.jpg");
    expect(html).not.toContain("Pedir cambios");
    // Todo respondido: agradece y ya no pide nombre.
    expect(html).toContain("Ya respondiste todas las piezas");
    expect(html).not.toContain("Tu nombre");
  });

  it("muestra el error de la pieza como alerta", () => {
    const html = render({ nombre: "Ana", verificacionLista: true, errores: { p1: "Demasiadas solicitudes." } });
    expect(html).toContain('role="alert"');
    expect(html).toContain("Demasiadas solicitudes.");
  });

  it("calcula el progreso y el esqueleto anuncia la carga", () => {
    expect(progresoAprobacion([{ estado: "pendiente" }, { estado: "aprobada" }, { estado: "retirada" }])).toEqual({ revisadas: 2, total: 3 });
    expect(renderToStaticMarkup(createElement(AprobacionPortalEsqueleto))).toContain('aria-busy="true"');
  });
});
