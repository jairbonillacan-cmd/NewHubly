import { readFileSync } from "node:fs";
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
});
