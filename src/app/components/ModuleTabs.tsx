"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";

// Top module-tab bar (redesign 2026-08). Replaces the module-switcher
// section that used to live at the top of the dark left sidebar. Renders
// the modules a user can reach as a horizontal, scrollable row of pill
// tabs — PEAK-style — with the active module highlighted by pathname.
//
// Each tab carries a `base` (the clean module path, used for active
// detection + icon lookup) separate from `href` (where the tab actually
// navigates — which may be a branch-picker gate URL when no branch is
// selected yet). `exact` tabs (module picker, help) only light up on an
// exact pathname match so they don't stay active on every nested page.

export type ModuleTab = {
  key: string;
  label: string;
  href: string;
  base: string;
  exact?: boolean;
  badge?: number;
};

// Line icons, keyed by tab.key. Kept intentionally simple (single-stroke,
// currentColor) so they inherit the active/inactive text colour.
function Icon({ k }: { k: string }) {
  const p: Record<string, React.ReactNode> = {
    home: <path d="M3 11l9-8 9 8M5 10v10h14V10" />,
    persona: <><circle cx="9" cy="8" r="3.2" /><path d="M3.5 20c0-3.3 2.5-5.5 5.5-5.5s5.5 2.2 5.5 5.5M16 5.2a3.2 3.2 0 010 5.6M18 20c0-2.6-1.2-4.6-3-5.3" /></>,
    reserva: <><rect x="3" y="4.5" width="18" height="16" rx="2" /><path d="M3 9h18M8 3v4M16 3v4" /></>,
    accounta: <><path d="M3 5.5h18v13H3zM3 10h18" /><path d="M7 14.5h4" /></>,
    inventa: <path d="M21 8l-9-5-9 5 9 5 9-5zM3 8v8l9 5 9-5V8M12 13v8" />,
    ascenda: <path d="M4 19V9M10 19V4M16 19v-7M22 19H2" />,
    insigna: <><circle cx="12" cy="12" r="9" /><path d="M12 3a9 9 0 010 18M3 12h18" /></>,
    recruita: <><circle cx="10" cy="8" r="3.4" /><path d="M4 20c0-3.3 2.7-5.6 6-5.6M17 11v6M14 14h6" /></>,
    reporta: <><path d="M4 4v16h16" /><path d="M7.5 14l3.5-4 3 2.5L20 7" /></>,
    delivera: <><rect x="1.5" y="7" width="14" height="10" rx="1.5" /><path d="M15.5 10h4l3 3v4h-7zM6.5 20a2 2 0 100-4 2 2 0 000 4zM18.5 20a2 2 0 100-4 2 2 0 000 4z" /></>,
    ir: <><path d="M12 3l9 4v5c0 5-3.5 8-9 9-5.5-1-9-4-9-9V7z" /><path d="M12 8.5v4.5" /><circle cx="12" cy="16" r=".6" fill="currentColor" stroke="none" /></>,
    help: <><circle cx="12" cy="12" r="9" /><path d="M9.2 9a3 3 0 015.6 1c0 2-2.8 2.5-2.8 4" /><circle cx="12" cy="17" r=".6" fill="currentColor" stroke="none" /></>,
    // roles: shield with a check (permissions), companies: building, quota: speech bubble — distinct from the settings cog
    roles: <><path d="M12 3l8 3v6c0 4.6-3.2 7.6-8 9-4.8-1.4-8-4.4-8-9V6z" /><path d="M8.6 12.2l2.4 2.4 4.4-4.8" /></>,
    companies: <><path d="M4 21V5.5L13 3v18M13 8.5h7V21M2.5 21h19" /><path d="M7.5 8.5h2.5M7.5 12h2.5M7.5 15.5h2.5M16 12.5h1.5M16 16h1.5" /></>,
    quota: <><path d="M4 5h16v11H9.5L5.5 19.5V16H4z" /><path d="M8 10.5h8" /></>,
    settings: <><circle cx="12" cy="12" r="3" /><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" /></>
  };
  return (
    <svg viewBox="0 0 24 24" className="w-[17px] h-[17px] flex-shrink-0" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {p[k] ?? p.settings}
    </svg>
  );
}

export default function ModuleTabs({ tabs }: { tabs: ModuleTab[] }) {
  const pathname = usePathname() || "";
  const isActive = (t: ModuleTab) =>
    t.exact ? pathname === t.base : pathname === t.base || pathname.startsWith(t.base + "/");

  // Show the right-edge fade only while the row actually overflows and isn't
  // scrolled to the end — so it never dims the last tab on a wide screen or a
  // short list (review 2026-09-18).
  const navRef = useRef<HTMLElement>(null);
  const [showFade, setShowFade] = useState(false);
  useEffect(() => {
    const el = navRef.current;
    if (!el) return;
    const update = () => {
      const atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 1;
      setShowFade(el.scrollWidth > el.clientWidth + 1 && !atEnd);
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      el.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [tabs.length]);

  // Horizontal slider (owner 2026-09-18: keep the left/right swipe row). A soft
  // fade on the right edge signals there are more modules to scroll to, so none
  // ever look "dropped".
  return (
    <div className="relative">
      <nav
        ref={navRef}
        className="flex gap-1 overflow-x-auto no-scrollbar rounded-2xl border border-[color:var(--card-border)] bg-white p-1.5 shadow-card"
        aria-label="โมดูล"
      >
        {tabs.map((t) => {
          const active = isActive(t);
          return (
            <Link
              key={t.key}
              href={t.href}
              aria-current={active ? "page" : undefined}
              className={`flex items-center gap-2 whitespace-nowrap rounded-xl px-3.5 py-2 text-[13.5px] font-normal transition-colors ${
                active
                  ? "bg-brand/10 text-brand-dark"
                  : "text-slate-500 hover:bg-slate-50 hover:text-slate-800"
              }`}
            >
              <Icon k={t.key} />
              {t.label}
              {t.badge ? (
                <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-brand px-1 text-[10px] font-bold leading-none text-white">
                  {t.badge}
                </span>
              ) : null}
            </Link>
          );
        })}
      </nav>
      {showFade && (
        <div className="pointer-events-none absolute inset-y-1.5 right-1.5 w-8 rounded-r-2xl bg-gradient-to-l from-white to-transparent" aria-hidden />
      )}
    </div>
  );
}
