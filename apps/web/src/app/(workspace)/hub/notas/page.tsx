import { HoyPage } from "../page";

export const dynamic = "force-dynamic";

/** Notas: vista propia que vive dentro del Hub (/hub/notas), con la lista buscable y el editor. */
export default async function HubNotasPage() {
  return HoyPage({ hubVista: "notas" });
}
