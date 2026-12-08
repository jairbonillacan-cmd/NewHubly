import { Hubi, LandingNav, SITE_NAV_LINKS } from "@hubly/ui";
import "./landing.css";
import Link from "next/link";

export default function NotFound() {
  return (
    <main className="relative isolate flex min-h-dvh flex-col bg-(--surface-canvas) text-(--text-primary)">
      <LandingNav links={SITE_NAV_LINKS} />
      <div className="flex grow items-center justify-center p-4">
        <section aria-labelledby="not-found-title" className="hubly-ui-enter flex w-full max-w-md flex-col items-center gap-4 rounded-(--radius-modal) border border-(--border-pane) bg-(--surface-raised) px-6 py-8 text-center shadow-(--shadow-floating)">
          <Hubi pose="buscar" tamano={128} decorativo />
          <h1 id="not-found-title" className="m-0 text-2xl font-medium tracking-(--tracking-tight)">No encontramos esa página</h1>
          <p className="m-0 text-sm leading-relaxed text-(--text-secondary)">
            Puede que la dirección haya cambiado o que el enlace ya no esté disponible.
          </p>
          <Link href="/" className="hubly-pressable inline-flex min-h-11 items-center justify-center rounded-(--radius-pill) bg-(--action-primary) px-5 text-sm font-medium text-(--on-action-primary) hover:bg-(--action-primary-hover)">
            Volver al inicio
          </Link>
        </section>
      </div>
    </main>
  );
}
