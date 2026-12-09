import "@hubly/ui/tokens.css";
import { MorphOrigin } from "@hubly/ui";
import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import Script from "next/script";
import type { ReactNode } from "react";
import { THEME_BOOTSTRAP } from "./theme-bootstrap";

export const metadata: Metadata = {
  title: "Hubly",
  description: "Sistema de trabajo para agencias de redes sociales",
};

// El contenido llega al borde en móviles con muescas (las zonas seguras se respetan con env()) y, con el teclado virtual abierto, la página se redimensiona en vez de taparse.
export const viewport: Viewport = { viewportFit: "cover", interactiveWidget: "resizes-content" };

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Leer `x-nonce` vuelve dinámico el render para que cada respuesta HTML lleve el nonce de su CSP (#91).
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html lang="es" data-theme="light" suppressHydrationWarning>
      <body>
        <Script id="hubly-theme" strategy="beforeInteractive" nonce={nonce}>
          {THEME_BOOTSTRAP}
        </Script>
        <MorphOrigin />
        {children}
      </body>
    </html>
  );
}
