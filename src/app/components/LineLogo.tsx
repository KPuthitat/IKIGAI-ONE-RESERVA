// The LINE mark (owner 2026-12-14): a green rounded square with the speech bubble, put next to anything that sends or links to LINE so it is recognised at a glance.
/** `onGreen`: for a green button — a white badge with the green bubble, so the mark does not vanish into the button. */
export default function LineLogo({ size = 18, className = "", onGreen = false }: { size?: number; className?: string; onGreen?: boolean }) {
  return (
    <span aria-hidden className={`inline-grid shrink-0 place-items-center rounded-[28%] ${onGreen ? "bg-white text-[#06C755]" : "bg-[#06C755] text-white"} ${className}`} style={{ width: size, height: size }}>
      <svg viewBox="0 0 24 24" fill="currentColor" style={{ width: size * 0.66, height: size * 0.66 }}>
        <path d="M12 3C6.48 3 2 6.58 2 11c0 3.95 3.55 7.26 8.35 7.9.33.07.77.22.88.5.1.25.07.65.03.9l-.14.85c-.04.25-.2.98.86.53 1.06-.45 5.7-3.36 7.78-5.75C20.9 14.3 22 12.77 22 11c0-4.42-4.48-8-10-8z" />
      </svg>
    </span>
  );
}
