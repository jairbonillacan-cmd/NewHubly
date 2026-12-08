import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/** Clases de la landing de marketing: sus duraciones largas vienen de #127 y quedan fuera (movimiento.md). */
const LANDING = ["hubly-wiggle", "hubly-marquee", "hubly-peek", "hubly-drop", "hubly-underline"];

describe("Movimiento con tokens en tokens.css (issue 252)", () => {
  it("ninguna regla del producto usa segundos ni cubic-bezier sueltos", () => {
    const lines = readFileSync(new URL("../tokens.css", import.meta.url), "utf8").split(/\r?\n/);
    // Tiempo suelto distinto de cero (0.5s, 40ms); ignora «0s» (visibility instantánea) y «300 ms» en comentarios.
    const rawTime = /(?<![\w#.-])(?:0*[1-9]\d*(?:\.\d+)?|0\.\d+)(?:ms|s)\b/;
    const motionTokenDef = /--motion-[a-z-]+\s*:/;
    const failures: string[] = [];
    lines.forEach((line, index) => {
      const stripped = line.replace(/\/\*.*?\*\//g, "");
      if (motionTokenDef.test(stripped)) return; // definiciones de tokens --motion-*
      if (line.includes("exento-movimiento")) return; // mascota y fondos elegidos, con deuda anotada
      if (LANDING.some((name) => line.includes(name))) return;
      if (rawTime.test(stripped) || stripped.includes("cubic-bezier(")) failures.push(`${index + 1}: ${line.trim()}`);
    });
    expect(failures, `Duraciones o curvas sueltas fuera de tokens:\n${failures.join("\n")}`).toEqual([]);
  });

  it("el carril, el lienzo y Enfoque solo animan transform/opacity con tokens <= 300 ms y respetan movimiento reducido", () => {
    const css = readFileSync(new URL("../tokens.css", import.meta.url), "utf8");
    expect(css).not.toMatch(/\.hubly-carril\s*\{[^}]*transition:[^}]*\swidth\b/);
    expect(css).not.toContain("will-change: width");
    expect(css).not.toMatch(/\.hubly-lienzo-item\s*\{[^}]*transition:[^}]*0\.5s/);
    expect(css).not.toContain("hubly-flotar 2.4s");
    expect(css).not.toContain("hubly-asentar 0.52s");
    // El bucle de flotar desapareció: el elemento levantado queda quieto.
    expect(css).not.toContain("@keyframes hubly-flotar");
    // Enfoque usa scaleX y token de producto (<= 300 ms, nunca --motion-base/--motion-slow de landing) y respeta reduced-motion.
    expect(css).toMatch(/\.hubly-widget-avance\s*\{[^}]*transition:\s*transform\s+var\(--motion-space\)\s+linear/);
    expect(css).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[^}]*\.hubly-widget-avance\s*\{\s*transition:\s*none;/);
    // Lienzo usa curva ease-out (--motion-ease), sombras desde tokens y quita transform en movimiento reducido.
    expect(css).toMatch(/\.hubly-lienzo-item\s*\{[^}]*transition:\s*transform\s+var\(--motion-space\)\s+var\(--motion-ease\)/);
    expect(css).toContain("--lienzo-sombra-flotando");
    expect(css).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[^\n]*\.hubly-lienzo-item\[data-estado\]\s*\{[^}]*transform:\s*none;/);
    // Lienzo.tsx y Carril.tsx sincronizados con tokens y movimiento reducido.
    const lienzo = readFileSync(new URL("./Lienzo.tsx", import.meta.url), "utf8");
    const carril = readFileSync(new URL("./Carril.tsx", import.meta.url), "utf8");
    expect(lienzo).toContain("const ASENTAR_MS = 240;");
    expect(carril).not.toContain("duration-300");
    expect(carril).toContain("motion-reduce:transition-none");
    expect(carril).toContain('data-carril-final="true"');
  });

  it("la interfaz de producto usa .hubly-ui-enter (<= 300 ms) y nunca .hubly-enter de la landing (900 ms)", () => {
    const css = readFileSync(new URL("../tokens.css", import.meta.url), "utf8");
    const quick = Number(/--motion-quick:\s*(\d+)ms/.exec(css)![1]);
    const exit = Number(/--motion-exit:\s*(\d+)ms/.exec(css)![1]);
    const fast = Number(/--motion-fast:\s*(\d+)ms/.exec(css)![1]);
    const stepUi = Number(/--motion-step-ui:\s*(\d+)ms/.exec(css)![1]);
    const reduced = Number(/--motion-reduced:\s*(\d+)ms/.exec(css)![1]);
    expect(quick).toBeLessThan(fast);
    expect(exit).toBeLessThanOrEqual(200);
    expect(reduced).toBeLessThanOrEqual(100);
    expect(fast + stepUi * 3).toBeLessThanOrEqual(300);

    // Modales, hojas inferiores y popovers con entrada/salida asimétricas, origen por colocación y fundido breve en movimiento reducido.
    expect(css).toContain(".hubly-modal.hubly-pop[data-exiting]");
    expect(css).toContain(".hubly-modal-overlay:not(.hubly-palette-overlay)[data-exiting]");
    expect(css).toContain('.hubly-pop-surface[data-placement="bottom end"]');
    expect(css).toContain(".hubly-pop-surface[data-exiting]");
    expect(css).toContain("var(--motion-reduced)");

    // Capa nativa móvil y hover acotado a puntero fino.
    expect(css).toContain("-webkit-tap-highlight-color: transparent");
    expect(css).toContain("touch-action: manipulation");
    expect(css).toContain("scroll-padding-bottom:");
    expect(css).toMatch(/@media\s*\(pointer:\s*coarse\)\s*\{[^}]*font-size:\s*var\(--text-base\)/);
    expect(css).toMatch(/@media\s*\(hover:\s*hover\)\s*and\s*\(pointer:\s*fine\)\s*\{[^}]*\.hubly-carril-item\[data-hovered\] svg/);

    // Ninguna pantalla del producto usa .hubly-enter (reservado para la landing de marketing).
    const root = resolve(fileURLToPath(new URL("../../../..", import.meta.url)));
    const walk = (dir: string): string[] => readdirSync(dir).flatMap((entry) => {
      const full = join(dir, entry);
      return statSync(full).isDirectory() ? walk(full) : /\.(ts|tsx)$/.test(entry) && !entry.includes(".test.") && !entry.includes(".stories.") ? [full] : [];
    });
    const productDirs = [
      resolve(root, "packages/ui/src/espacio"),
      resolve(root, "packages/ui/src/calendario"),
      resolve(root, "packages/ui/src/clientes"),
      resolve(root, "packages/ui/src/contenido"),
      resolve(root, "apps/web/src/components"),
      resolve(root, "apps/web/src/app/(public)/login"),
    ];
    const offenders = productDirs.flatMap(walk).filter((file) => /\bhubly-enter\b/.test(readFileSync(file, "utf8")));
    expect(offenders, `Pantallas de producto usando .hubly-enter (900 ms de landing):\n${offenders.join("\n")}`).toEqual([]);

    // Microinteracciones táctiles, tarjetas con elevación acotada a puntero fino y revelación de acordeón/menú móvil.
    expect(css).toContain(".hubly-press:active:not(:disabled) { transform: scale(0.97); }");
    expect(css).toMatch(/@media\s*\(hover:\s*hover\)\s*and\s*\(pointer:\s*fine\)\s*\{[^}]*\.hubly-card-hover:hover/);
    expect(css).toContain(".hubly-faq-panel:not([hidden])");
    expect(css).toContain("details[open] > .hubly-nav-menu");
    expect(css).toContain(".hubly-press:active:not(:disabled), .hubly-card-hover:hover { transform: none; }");

    // Primitivas táctiles v2 (Diseño v2): todas <= 300 ms y con apagado en movimiento reducido.
    for (const token of ["--motion-squash", "--motion-flow", "--motion-morph", "--motion-rebound"]) {
      const value = Number(new RegExp(`${token}:\\s*(\\d+)ms`).exec(css)?.[1] ?? NaN);
      expect(value, `${token} debe existir en ms y ser <= 300 ms`).toBeGreaterThan(0);
      expect(value, `${token} debe ser <= 300 ms`).toBeLessThanOrEqual(300);
    }
    expect(css).toContain(".hubly-morph-pill");
    expect(css).toContain(".hubly-pressable");
    expect(css).toContain(".hubly-orb");
    expect(css).toContain(".hubly-glass-inverted");
  });
});
