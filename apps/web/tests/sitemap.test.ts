import { afterEach, describe, expect, it } from "vitest";
import sitemap from "../src/app/sitemap";

const ORIGINAL_SITE_URL = process.env.NEXT_PUBLIC_SITE_URL;

afterEach(() => {
  if (ORIGINAL_SITE_URL === undefined) {
    delete process.env.NEXT_PUBLIC_SITE_URL;
  } else {
    process.env.NEXT_PUBLIC_SITE_URL = ORIGINAL_SITE_URL;
  }
});

describe("sitemap público de Hubly (issues 129 y 332)", () => {
  it("usa https://hubly.mx por defecto y jamás contiene vercel.app", () => {
    delete process.env.NEXT_PUBLIC_SITE_URL;
    const entries = sitemap();
    const urls = entries.map((entry) => entry.url);

    expect(urls).toEqual([
      "https://hubly.mx",
      "https://hubly.mx/precios",
      "https://hubly.mx/login",
      "https://hubly.mx/registro",
      "https://hubly.mx/privacidad",
      "https://hubly.mx/terminos",
    ]);
    for (const url of urls) {
      expect(url).not.toContain("vercel.app");
    }
    expect(entries[0]?.priority).toBe(1);
  });

  it("respeta NEXT_PUBLIC_SITE_URL eliminando barras finales sobrantes y excluye rutas privadas", () => {
    process.env.NEXT_PUBLIC_SITE_URL = "https://hubly.mx/";
    const urls = sitemap().map((entry) => entry.url);
    const pathnames = urls.map((url) => new URL(url).pathname);

    expect(urls).toContain("https://hubly.mx");
    expect(urls).toContain("https://hubly.mx/precios");
    expect(pathnames).not.toContain("/hub");
    expect(pathnames).not.toContain("/chat");
    expect(urls.some((url) => url.includes("//precios"))).toBe(false);
  });
});
