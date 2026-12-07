"use client";

import { useEffect, useRef } from "react";

export interface NavLink {
  href: string;
  label: string;
  current?: boolean;
}

export function MobileNav({ links }: { links: readonly NavLink[] }) {
  const detailsRef = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const node = detailsRef.current;
      if (node?.open && event.target instanceof Node && !node.contains(event.target)) {
        node.open = false;
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, []);

  return (
    <details ref={detailsRef} className="group lg:hidden" onKeyDown={(event) => {
      if (event.key === "Escape" && event.currentTarget.open) {
        event.currentTarget.open = false;
        event.currentTarget.querySelector("summary")?.focus();
      }
    }}>
      <summary aria-label="Menú" className="hubly-press grid size-11 cursor-pointer list-none place-items-center rounded-full border border-(--border-control) hover:bg-(--hover-acento) [&::-webkit-details-marker]:hidden">
        <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden="true">
          <path d="M4 7h16M4 12h16M4 17h16" />
        </svg>
      </summary>
      <ul className="hubly-nav-menu absolute top-full right-0 mt-2 w-52 list-none rounded-2xl border border-(--border-default) bg-(--landing-card) p-2 shadow-(--landing-shadow)">
        {links.map((link) => (
          <li key={link.href}>
            <a
              href={link.href}
              aria-current={link.current ? "page" : undefined}
              className="hubly-press flex min-h-11 items-center rounded-xl px-3 text-sm font-semibold hover:bg-(--landing-ice)"
              onClick={(event) => event.currentTarget.closest("details")?.removeAttribute("open")}
            >
              {link.label}
            </a>
          </li>
        ))}
      </ul>
    </details>
  );
}
