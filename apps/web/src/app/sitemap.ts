import type { MetadataRoute } from "next";

const DEFAULT_SITE_URL = "https://hubly.mx";

// Páginas públicas para buscadores (issue 129); el espacio de trabajo queda fuera.
const PUBLIC_PATHS = ["/", "/precios", "/login", "/registro", "/privacidad", "/terminos"] as const;

export default function sitemap(): MetadataRoute.Sitemap {
  const configuredSiteUrl = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  const siteUrl = configuredSiteUrl ? configuredSiteUrl.replace(/\/+$/, "") : DEFAULT_SITE_URL;
  return PUBLIC_PATHS.map((path) => ({
    url: `${siteUrl}${path === "/" ? "" : path}`,
    changeFrequency: "weekly",
    priority: path === "/" ? 1 : 0.6,
  }));
}
