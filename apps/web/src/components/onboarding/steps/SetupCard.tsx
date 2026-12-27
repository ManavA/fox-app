import type { ReactNode } from "react";

/** A titled group of rows inside a setup step. */
export function SetupCard({
  title,
  children,
}: {
  readonly title?: string;
  readonly children: ReactNode;
}) {
  return (
    <section className="space-y-2 not-first:mt-6">
      {title === undefined ? null : (
        <h2 className="text-sm font-medium text-foreground">{title}</h2>
      )}
      <div className="rounded-2xl border border-border/70 bg-card/50 px-4 py-2.5">{children}</div>
    </section>
  );
}
