// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installMorphOrigin, morphGeometry } from "./MorphOrigin";

const here = dirname(fileURLToPath(import.meta.url));
const leer = (relative: string) => readFileSync(resolve(here, relative), "utf8");
const css = leer("../tokens.css").replace(/\r\n/g, "\n");
const ms = (token: string) => Number(new RegExp(`${token}:\\s*(\\d+)ms`).exec(css)![1]);

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) } as DOMRect;
}

describe("morphGeometry: la superficie nace desde el botÃ³n que la abriÃ³", () => {
  it("pone el origen en el centro del botÃ³n, relativo a la superficie, y escala al tamaÃ±o del botÃ³n", () => {
    const g = morphGeometry({ left: 20, top: 700, width: 100, height: 40 }, { left: 10, top: 400, width: 400, height: 320 });
    expect(g).toEqual({ originX: 60, originY: 320, scaleX: 0.25, scaleY: 0.125 });
  });

  it("nunca arranca como un punto invisible ni mÃ¡s grande que la superficie", () => {
    const diminuto = morphGeometry({ left: 0, top: 0, width: 4, height: 4 }, { left: 0, top: 0, width: 800, height: 600 })!;
    expect(diminuto.scaleX).toBe(0.12);
    expect(diminuto.scaleY).toBe(0.12);
    const enorme = morphGeometry({ left: 0, top: 0, width: 900, height: 900 }, { left: 0, top: 0, width: 300, height: 200 })!;
    expect(enorme.scaleX).toBe(1);
    expect(enorme.scaleY).toBe(1);
  });

  it("ignora superficies sin tamaÃ±o (aÃºn ocultas)", () => {
    expect(morphGeometry({ left: 0, top: 0, width: 10, height: 10 }, { left: 0, top: 0, width: 0, height: 0 })).toBeNull();
  });
});

describe("installMorphOrigin en el DOM", () => {
  let uninstall: (() => void) | null = null;
  afterEach(() => { uninstall?.(); uninstall = null; document.body.replaceChildren(); vi.restoreAllMocks(); });

  const nextFrame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));

  it("tras pulsar un botÃ³n, el modal que se monta recibe origen y escala del botÃ³n", async () => {
    uninstall = installMorphOrigin();
    const boton = document.createElement("button");
    boton.textContent = "Nueva pieza";
    document.body.append(boton);
    vi.spyOn(boton, "getBoundingClientRect").mockReturnValue(rect(1300, 20, 40, 40));
    boton.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));

    const modal = document.createElement("div");
    modal.className = "hubly-modal hubly-pop";
    vi.spyOn(modal, "getBoundingClientRect").mockReturnValue(rect(500, 80, 400, 500));
    document.body.append(modal);
    await Promise.resolve();
    await nextFrame();

    expect(modal.dataset.morph).toBe("trigger");
    // Centro del botón (1320, 40) relativo al modal (500, 80).
    const [originX, originY] = modal.style.transformOrigin.split(" ").map((value) => Number.parseFloat(value));
    expect([originX, originY]).toEqual([820, -40]);
    expect(modal.style.getPropertyValue("--morph-sx")).toBe("0.12");
    expect(modal.style.getPropertyValue("--morph-sy")).toBe("0.12");
  });

  it("sin un clic previo (apertura por cÃ³digo) no toca la superficie", async () => {
    uninstall = installMorphOrigin();
    const popover = document.createElement("div");
    popover.className = "hubly-pop-surface";
    document.body.append(popover);
    await Promise.resolve();
    await nextFrame();
    expect(popover.dataset.morph).toBeUndefined();
    expect(popover.style.transformOrigin).toBe("");
  });

  it("al desinstalar deja de escuchar", async () => {
    uninstall = installMorphOrigin();
    uninstall();
    uninstall = null;
    const boton = document.createElement("button");
    document.body.append(boton);
    vi.spyOn(boton, "getBoundingClientRect").mockReturnValue(rect(0, 0, 40, 40));
    boton.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    const modal = document.createElement("div");
    modal.className = "hubly-modal";
    document.body.append(modal);
    await Promise.resolve();
    await nextFrame();
    expect(modal.dataset.morph).toBeUndefined();
  });
});

describe("Curvas del morph en tokens.css (movimiento.md)", () => {
  it("modales y popovers crecen con muelle <= 300 ms y regresan mÃ¡s rÃ¡pido", () => {
    expect(css).toMatch(/\.hubly-pop-surface\[data-entering\]\s*\{\s*animation:\s*hubly-morph-in var\(--motion-rebound\) var\(--motion-ease-morph\)/);
    expect(css).toMatch(/\.hubly-pop-surface\[data-exiting\]\s*\{\s*animation:\s*hubly-morph-out var\(--motion-exit\)/);
    expect(css).toMatch(/\.hubly-modal\.hubly-pop, \.hubly-modal\.hubly-sheet-enter \{ animation: hubly-morph-in/);
    expect(ms("--motion-rebound")).toBeLessThanOrEqual(300);
    expect(ms("--motion-exit")).toBeLessThan(ms("--motion-rebound"));
    // Escalonado del contenido: 5 escalones como mÃ¡ximo + duraciÃ³n rÃ¡pida = <= 300 ms.
    expect(css).not.toMatch(/\.hubly-morph-stagger[^{]*\{[^}]*--motion-stagger\)\s*\*\s*[6-9]/);
    expect(ms("--motion-stagger") * 5 + ms("--motion-fast")).toBeLessThanOrEqual(300);
  });

  it("el menÃº Opciones anima como popover sin perder su vidrio invertido (texto claro sobre fondo claro)", () => {
    expect(leer("../espacio/OpcionesMenu.tsx")).toMatch(/className="hubly-pop-surface hubly-glass-inverted /);
    expect(css).toMatch(/\.hubly-pop-surface\.hubly-glass-inverted \{ background-color: var\(--glass-inverted-bg\)/);
  });

  it("los avisos se condensan arriba desde el desenfoque", () => {
    expect(css).toMatch(/\.hubly-toast-in\s*\{\s*animation:\s*hubly-toast-in var\(--motion-rebound\) var\(--motion-ease-morph\)/);
    for (const file of ["../espacio/EspacioHoy.tsx", "../calendario/CalendarioAviso.tsx"]) {
      const source = leer(file);
      expect(source).not.toMatch(/hubly-aviso hubly-pop\b/);
    }
  });

  it("con movimiento reducido todo se vuelve un fundido breve sin escala ni desenfoque", () => {
    const reduced = css.slice(css.lastIndexOf("@media (prefers-reduced-motion: reduce) {\n  .hubly-reveal"));
    expect(reduced).toMatch(/\.hubly-pop-surface\[data-entering\], \.hubly-morph, \.hubly-toast-in \{ animation: hubly-fade-in var\(--motion-reduced\)[^}]*filter: none; \}/);
    expect(reduced).toContain(".hubly-morph-stagger > * { animation: none; }");
  });
});
