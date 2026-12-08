// Datos de ejemplo del portal de aprobación para pruebas y Storybook (no se usan en producción).
import type { AprobacionPortalPieza, AprobacionPortalProps } from "./AprobacionPortal";

export const PIEZA_PENDIENTE: AprobacionPortalPieza = {
  id: "p1",
  titulo: "Reel de lanzamiento",
  canal: "instagram",
  fecha: "2026-12-14",
  hora: "18:30:00",
  copy: "Llega el invierno <script>alert(1)</script>\nSegunda línea",
  estado: "pendiente",
  decision: null,
  contenidoReemplazado: false,
  medios: [
    { id: "a1", url: "/api/aprobacion/media/l/a1?exp=1&sig=x", tipo: "imagen", nombre: "portada.jpg", ancho: 1080, alto: 1350 },
    { id: "a2", url: "/api/aprobacion/media/l/a2?exp=1&sig=y", tipo: "video", nombre: "reel.mp4", ancho: null, alto: null },
  ],
};

export const PIEZA_CAMBIOS: AprobacionPortalPieza = {
  ...PIEZA_PENDIENTE,
  id: "p2",
  titulo: "Boletín de enero",
  canal: "email",
  hora: null,
  estado: "cambios",
  decision: { tipo: "cambios", nombre: "Lucía", comentario: "Cambia la foto" },
  contenidoReemplazado: true,
};

export const PORTAL_PROPS: AprobacionPortalProps = {
  espacioNombre: "Agencia Norte",
  marca: { nombre: "Café Aurora", color: "arena" },
  etiqueta: "Entrega de diciembre",
  caducaEl: "2026-12-21T18:00:00.000Z",
  piezas: [PIEZA_PENDIENTE, PIEZA_CAMBIOS],
  nombre: "",
  onNombre: () => {},
  verificacionLista: false,
  enviandoId: null,
  errores: {},
  onDecidir: () => {},
};
