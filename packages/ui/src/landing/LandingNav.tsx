import { HubiWordmark } from "../components/brand/HublyLogo";
import { ThemeToggle } from "./ThemeToggle";
import { MobileNav, type NavLink } from "./MobileNav";

export type { NavLink } from "./MobileNav";

export const LANDING_NAV_LINKS: readonly NavLink[] = [
  { href: "#producto", label: "Producto" },
  { href: "#lo-que-viene", label: "Lo que viene" },
  { href: "/precios", label: "Precios" },
  { href: "#preguntas", label: "Preguntas" },
];

/** La misma barra fuera del landing (acceso, precios, legales y 404): las secciones apuntan a la página principal (issue 129). */
export const SITE_NAV_LINKS: readonly NavLink[] = LANDING_NAV_LINKS.map((link) => (link.href.startsWith("#") ? { ...link, href: `/${link.href}` } : link));

/** Marca como actual el enlace de la página donde está la barra. */
export const navLinksFor = (current: string): readonly NavLink[] => SITE_NAV_LINKS.map((link) => (link.href === current ? { ...link, current: true } : link));

export function LandingNav({ links = LANDING_NAV_LINKS }: { links?: readonly NavLink[] }) {
  return (
    <header className="hubly-enter relative z-10 px-4 pt-4 lg:pt-6" data-landing-section="navegacion">
      <nav aria-label="Principal" className="glass-panel relative mx-auto grid min-h-16 max-w-(--landing-width) grid-cols-[1fr_auto] items-center gap-2 rounded-full! px-3 shadow-(--landing-shadow)! lg:grid-cols-[1fr_auto_1fr] lg:px-5">
        <a href="/" aria-label="Hubly, inicio" className="inline-flex min-h-11 items-center justify-self-start rounded-full px-1">
          <HubiWordmark />
        </a>
        <ul className="m-0 hidden list-none gap-1 p-0 lg:flex">
          {links.map((link) => (
            <li key={link.href}>
              <a href={link.href} aria-current={link.current ? "page" : undefined} className="hubly-press inline-flex min-h-11 items-center rounded-full px-3 text-sm font-medium text-(--text-secondary) hover:bg-(--landing-ice) aria-[current=page]:text-(--landing-accent-text)">
                {link.label}
              </a>
            </li>
          ))}
        </ul>
        <div className="flex items-center justify-self-end gap-2">
          <span className="inline-flex [&>button]:size-11"><ThemeToggle variante="icono" /></span>
          <a href="/login" className="hubly-press inline-flex min-h-11 items-center rounded-full bg-(--landing-ice) px-4 text-sm font-semibold text-(--text-primary) hover:bg-(--hover-acento)">Entrar</a>
          <a href="/registro" className="hubly-press hidden min-h-11 items-center rounded-full bg-(--landing-ink) px-5 text-sm font-semibold text-(--landing-on-ink) hover:opacity-90 lg:inline-flex">Crear cuenta</a>
          <MobileNav links={[...links, { href: "/registro", label: "Crear cuenta" }]} />
        </div>
      </nav>
    </header>
  );
}
