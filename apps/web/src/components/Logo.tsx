/** Corvo raven mark: a stylised raven head in profile with an amber eye. */
export function RavenMark({ className = "size-7" }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={className} aria-hidden>
      <rect width="64" height="64" rx="14" className="fill-ink dark:fill-paper" />
      <path
        d="M14 40c6-1 10-4 13-9 3-6 8-11 16-11 4 0 7 2 8 4l5 1-5 3c0 9-6 17-17 19l-6 6-1-6c-5 0-10-3-13-7z"
        className="fill-paper dark:fill-ink"
      />
      <circle cx="44" cy="25" r="2.4" fill="#E8A33D" />
    </svg>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 font-semibold tracking-tight ${className ?? ""}`}>
      <RavenMark />
      <span className="text-lg">Corvo</span>
    </span>
  );
}
