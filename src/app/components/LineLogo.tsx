// The official LINE app icon (owner 2026-12-14): green rounded square, white speech bubble, "LINE" wordmark. Use it on every button/link that sends to or opens LINE.
/** `onGreen`: on a LINE-green button (.btn-line) only the white bubble with its green "LINE" is drawn — no square, so nothing is clipped or ringed. */
export default function LineLogo({ size = 18, className = "", onGreen = false }: { size?: number; className?: string; onGreen?: boolean }) {
  return (
    <svg aria-hidden viewBox="0 0 1000 1000" width={size} height={size} className={`inline-block shrink-0 ${className}`} style={onGreen ? undefined : { borderRadius: "22%" }}>
      {!onGreen && <rect width="1000" height="1000" fill="#06C755" />}
      <ellipse cx="500" cy="452" rx="368" ry="296" fill="#fff" />
      <path fill="#fff" d="M395 715 L470 742 Q492 760 486 800 Q478 832 482 846 Q505 852 530 836 Q690 738 790 628 Z" />
      <g fill="#06C755">
        <rect x="268" y="376" width="40" height="164" rx="8" /><rect x="268" y="502" width="112" height="38" rx="8" />
        <rect x="402" y="376" width="40" height="164" rx="8" />
        <rect x="470" y="376" width="38" height="164" rx="8" /><rect x="566" y="376" width="38" height="164" rx="8" /><path d="M474 376h36l96 164h-36z" />
        <rect x="636" y="376" width="106" height="36" rx="8" /><rect x="636" y="441" width="96" height="36" rx="8" /><rect x="636" y="504" width="106" height="36" rx="8" /><rect x="636" y="376" width="38" height="164" rx="8" />
      </g>
    </svg>
  );
}
