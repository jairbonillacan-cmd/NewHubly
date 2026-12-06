import { HoyPage } from "../hub/page";

export const dynamic = "force-dynamic";

/** Herramienta del carril con URL limpia (#212). En los espacios del piloto (ADR 0011) muestra el calendario editorial; fuera de él, su página «Próximamente». */
export default async function CalendarioPage() {
  return HoyPage({ herramienta: "calendario" });
}
