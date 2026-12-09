// @vitest-environment happy-dom
import axe from "axe-core";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  EmptyWell,
  FloatingSheet,
  Icon,
  IconSquircle,
  MatteCard,
  MetaChip,
  PageHeader,
  PillButton,
} from "../index";

const AXE_OPTIONS: axe.RunOptions = {
  runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
  rules: { "color-contrast": { enabled: false } },
  resultTypes: ["violations"],
};

async function axeViolations(element: ReactElement): Promise<string[]> {
  document.documentElement.lang = "es";
  document.title = "Hubly";
  const parsed = new DOMParser().parseFromString(`<main>${renderToStaticMarkup(element)}</main>`, "text/html");
  document.body.replaceChildren(...Array.from(parsed.body.childNodes, (node) => document.importNode(node, true)));
  const { violations } = await axe.run(document.body, AXE_OPTIONS);
  return violations.map((v) => `${v.id}: ${v.help} → ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

describe("Primitivas atómicas minimalistas (Stepbro / Planealo)", () => {
  it("renderiza PageHeader, MatteCard escalonada, PillButton, IconSquircle, MetaChip, EmptyWell y FloatingSheet", () => {
    const html = renderToStaticMarkup(
      <div>
        <PageHeader
          titleId="vista-titulo"
          title="Clientes"
          subtitle="Las marcas con las que trabajas."
          actions={(
            <div className="flex gap-2">
              <PillButton tone="primary">Nueva marca</PillButton>
              <IconSquircle tone="subtle" label="Filtrar">
                <Icon name="ajustes" />
              </IconSquircle>
            </div>
          )}
        />
        <MatteCard variant="tile" interactive staggerIndex={2}>
          <MetaChip tone="neutral">3 activas</MetaChip>
        </MatteCard>
        <EmptyWell title="Sin piezas todavía" description="Crea la primera para empezar." />
        <FloatingSheet title="Café Aurora" closeLabel="Cerrar hoja" onClose={() => {}}>
          <p>Detalle real</p>
        </FloatingSheet>
      </div>,
    );

    expect(html).toContain('id="vista-titulo"');
    expect(html).toContain("hubly-pill-control");
    expect(html).toContain('data-tone="primary"');
    expect(html).toContain("hubly-squircle-btn");
    expect(html).toContain("hubly-tile-interactive");
    expect(html).toContain("hubly-card-enter");
    expect(html).toContain('data-stagger="2"');
    expect(html).toContain("hubly-sheet-enter");
    expect(html).toContain("Sin piezas todavía");
  });

  it("limita el escalonado total a <= 300 ms y apaga las animaciones en prefers-reduced-motion", () => {
    const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../tokens.css"), "utf8");
    const fast = Number(/--motion-fast:\s*(\d+)ms/.exec(css)![1]);
    const stagger = Number(/--motion-stagger:\s*(\d+)ms/.exec(css)![1]);
    expect(fast + stagger * 5).toBeLessThanOrEqual(300);
    expect(css).toContain(".hubly-card-enter");
    expect(css).toContain(".hubly-sheet-enter");
    expect(css).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[^\n]*\.hubly-card-enter[^\n]*\.hubly-sheet-enter/);
  });

  it("cumple WCAG 2.1 A/AA sin infracciones en axe-core", async () => {
    const violations = await axeViolations(
      <section aria-labelledby="demo-titulo">
        <PageHeader
          titleId="demo-titulo"
          as="h1"
          title="Contenido"
          actions={(
            <div className="flex gap-2">
              <PillButton tone="subtle">Exportar</PillButton>
              <IconSquircle tone="primary" label="Nueva pieza">
                <Icon name="mas" />
              </IconSquircle>
            </div>
          )}
        />
        <MatteCard variant="raised" interactive staggerIndex={1}>
          <MetaChip tone="warning">En revisión</MetaChip>
        </MatteCard>
        <EmptyWell title="Sin pendientes" compact />
      </section>,
    );
    expect(violations).toEqual([]);
  });
});
