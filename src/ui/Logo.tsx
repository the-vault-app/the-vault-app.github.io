/** The vault door from the app icon. */
export function Logo({ size = 72 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="60 60 392 392" fill="none" aria-hidden>
      <defs>
        <linearGradient id="logo-gold" x1="112" y1="80" x2="400" y2="440" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#fdebb8" />
          <stop offset=".5" stopColor="#e9bf63" />
          <stop offset="1" stopColor="#c88d22" />
        </linearGradient>
      </defs>
      <g stroke="url(#logo-gold)" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="256" cy="256" r="134" strokeWidth="25" />
        <path d="M359.2 152.8 384.7 127.3M359.2 359.2 384.7 384.7M152.8 359.2 127.3 384.7M152.8 152.8 127.3 127.3" strokeWidth="34" />
        <path d="M207 203 256 309 305 203" strokeWidth="37" />
      </g>
    </svg>
  );
}
