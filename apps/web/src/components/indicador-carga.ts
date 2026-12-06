/** Espera antes de mostrar cualquier indicador de carga (docs/diseno/movimiento.md, regla 4). */
export const INDICADOR_RETRASO_MS = 300;
/** Una vez visible, el indicador dura al menos esto para no parpadear (misma regla). */
export const INDICADOR_MINIMO_MS = 500;

/**
 * Indicador retrasado de la regla 4: no aparece si la carga dura menos de `retraso` y, si aparece,
 * se queda al menos `minimo` aunque la carga termine antes. `onCambio` recibe la visibilidad nueva.
 */
export function createIndicadorCarga(onCambio: (visible: boolean) => void, { retraso = INDICADOR_RETRASO_MS, minimo = INDICADOR_MINIMO_MS } = {}) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let visibleDesde: number | null = null;
  const limpiar = () => { if (timer !== null) { clearTimeout(timer); timer = null; } };
  return {
    iniciar() {
      limpiar();
      if (visibleDesde !== null) return;
      timer = setTimeout(() => { timer = null; visibleDesde = Date.now(); onCambio(true); }, retraso);
    },
    terminar() {
      limpiar();
      if (visibleDesde === null) return;
      const resto = minimo - (Date.now() - visibleDesde);
      const ocultar = () => { timer = null; visibleDesde = null; onCambio(false); };
      if (resto <= 0) ocultar(); else timer = setTimeout(ocultar, resto);
    },
    destruir: limpiar,
  };
}
