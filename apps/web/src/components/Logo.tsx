/** Mera mark: a lowercase m with a coral "recording" dot. Source: public/icon.svg */
export function MarkIcon({ className = "size-7" }: { className?: string }) {
  return <img src="/icon.svg" alt="" aria-hidden className={`${className} shrink-0`} draggable={false} />;
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 font-semibold tracking-tight ${className ?? ""}`}>
      <MarkIcon />
      <span className="text-lg">Mera</span>
    </span>
  );
}
