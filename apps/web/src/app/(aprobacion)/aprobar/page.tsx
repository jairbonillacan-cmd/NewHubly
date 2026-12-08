import type { Metadata } from "next";
import { AprobacionScreen } from "../../../components/aprobacion/AprobacionScreen";
import { resolveTurnstileSiteKey } from "../../../server/composition/turnstile";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Aprobación de contenido · Hubly",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

/**
 * Portal público del cliente sin cuenta (ADR 0018 §4). El token viaja en el fragmento (#), que nunca llega al
 * servidor; esta página no lee sesión ni cookies (regla 8 de fronteras).
 */
export default async function AprobarPage() {
  return <AprobacionScreen turnstileSiteKey={await resolveTurnstileSiteKey()} />;
}
