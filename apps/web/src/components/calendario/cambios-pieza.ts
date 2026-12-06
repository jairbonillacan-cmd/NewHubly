/**
 * Orden de los cambios por pieza: cada cambio pide un turno y solo el último de esa pieza puede tocar la pantalla.
 * Así un movimiento que falla tarde no deshace uno más nuevo que ya salió bien, y un «Deshacer» deja de valer
 * en cuanto la pieza cambia por otra vía (issue 367).
 */
export function createCambiosPieza() {
  const turnos = new Map<string, number>();
  return {
    /** Registra un cambio nuevo en la pieza y devuelve si sigue siendo el último. */
    iniciar(pieceId: string): () => boolean {
      const turno = (turnos.get(pieceId) ?? 0) + 1;
      turnos.set(pieceId, turno);
      return () => turnos.get(pieceId) === turno;
    },
  };
}
