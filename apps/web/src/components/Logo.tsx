/** Ravenote mark: a raven in profile with an amber eye, speaking (voice waves). Source: public/icon.svg */
export function RavenMark({ className = "size-7" }: { className?: string }) {
  return <img src="/icon.svg" alt="" aria-hidden className={`${className} shrink-0`} draggable={false} />;
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 font-semibold tracking-tight ${className ?? ""}`}>
      <RavenMark />
      <span className="text-lg">Ravenote</span>
    </span>
  );
}
