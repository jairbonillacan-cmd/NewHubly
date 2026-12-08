import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AprobacionPiezaSeccion, opcionesVigencia, type AprobacionPiezaSeccionProps } from "../index";
import { SECCION_PROPS } from "./aprobacion.fixtures";

const render = (props: Partial<AprobacionPiezaSeccionProps>) =>
  renderToStaticMarkup(createElement(AprobacionPiezaSeccion, { ...SECCION_PROPS, ...props }));

describe("Aprobación del cliente en /contenido (ADR 0018, PR 5b)", () => {
  it("mientras carga anuncia la espera con un esqueleto, sin texto de estado vacío", () => {
    const html = render({ enlaces: null, decisiones: null });
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain("aún no se ha enviado");
  });

  it("sin historial invita a enviar solo a quien puede hacerlo", () => {
    const gestor = render({ enlaces: [], decisiones: [], puedeEnviar: true });
    expect(gestor).toContain("Enviar a aprobación");
    expect(gestor).toContain("envíala a tu cliente");

    const lector = render({ enlaces: [], decisiones: [], puedeEnviar: false, puedeGestionar: false });
    expect(lector).not.toContain("Enviar a aprobación");
    expect(lector).toContain("Pásala a revisión");
  });

  it("muestra vigencia y estado de la pieza por enlace; solo un enlace activo se puede revocar", () => {
    const html = render({});
    expect(html).toContain("Entrega de diciembre");
    expect(html).toContain("Activo");
    expect(html).toContain("Esperando respuesta");
    expect(html).toContain("disponible hasta el");
    expect(html).toContain("Vencido");
    expect(html).toContain("Revocado");
    expect(html.match(/Revocar enlace/g)?.length).toBe(1);
  });

  it("sin permiso de gestión no ofrece revocar ni retirar", () => {
    const html = render({ puedeGestionar: false, puedeEnviar: false });
    expect(html).not.toContain("Revocar enlace");
    expect(html).not.toContain("Retirar de aprobación");
  });

  it("con la pieza en aprobación ofrece retirarla y lista las respuestas como texto", () => {
    const html = render({ enAprobacion: true });
    expect(html).toContain("Retirar de aprobación");
    expect(html).toContain("Lucía pidió cambios");
    expect(html).toContain("&lt;b&gt;Cambia la foto&lt;/b&gt;");
    expect(html).not.toContain("<b>Cambia la foto</b>");
  });

  it("la vigencia ofrecida nunca supera el tope del servidor", () => {
    expect(opcionesVigencia(14)).toEqual([3, 7, 14]);
    expect(opcionesVigencia(7)).toEqual([3, 7]);
  });
});
