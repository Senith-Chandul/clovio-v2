/** A placeholder in the shape of what's loading. */
export function Skeleton({ className = '' }: { className?: string }) {
  return <span className={`clv-skeleton ${className}`} aria-hidden="true" />;
}

/** Card-shaped placeholders for a page or panel that's loading; screen readers hear `label` instead. */
export function SkeletonCards({ rows = 5, cards = 1, label = 'Loading' }: { rows?: number; cards?: number; label?: string }) {
  return (
    <div className="flex flex-col gap-4" role="status" aria-label={label}>
      {Array.from({ length: cards }, (_, c) => (
        <section key={c} className="clv-card gap-3">
          <Skeleton className="h-5 w-40" />
          {Array.from({ length: rows }, (_, r) => (
            <div key={r} className="flex items-center gap-3 py-1.5">
              <Skeleton className="h-8 w-8 flex-none rounded-full" />
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <Skeleton className={`h-3.5 ${r % 3 === 0 ? 'w-3/4' : r % 3 === 1 ? 'w-1/2' : 'w-2/3'}`} />
                <Skeleton className="h-3 w-1/4" />
              </div>
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}
