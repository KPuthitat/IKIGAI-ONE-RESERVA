// The official LINE app icon (owner 2026-12-14): green rounded square, white speech bubble, "LINE" wordmark. Use it on every button/link that sends to or opens LINE.
/** `onGreen`: on a green button the square's edge vanishes, so a thin white ring is added. */
export default function LineLogo({ size = 18, className = "", onGreen = false }: { size?: number; className?: string; onGreen?: boolean }) {
  return (
    <svg aria-hidden viewBox="0 0 1000 1000" width={size} height={size} className={`inline-block shrink-0 ${className}`} style={{ borderRadius: "22%", boxShadow: onGreen ? "0 0 0 1.5px #fff" : undefined }}>
      <rect width="1000" height="1000" fill="#06C755" />
      <path fill="#fff" d="M500 160C300 160 135 290 135 455c0 150 125 258 300 290 5 0 35 8 35 8 5 10 7 40 2 65-3 22-8 38 20 22 40-22 280-165 340-300 38-45 33-130 33-85C865 290 700 160 500 160z" />
      <g fill="#06C755">
        <path d="M268 380h28v132h54v26H268zM400 380h38v158h-38zM470 380h32l62 90v-90h38v158h-32l-62-90v90h-38zM640 380h96v26h-58v28h54v26h-54v28h58v26h-96z" />
      </g>
    </svg>
  );
}
