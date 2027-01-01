import type { ReactNode, Ref } from "react";

import { APP_BASE_NAME } from "../../branding";
import { useRenderedAppearance } from "../../hooks/useTheme";

export function StandalonePage({ children }: { readonly children: ReactNode }) {
  // These routes can render before the app shell subscribes to the theme.
  useRenderedAppearance();
  return (
    // The page owns scrolling because root cannot scroll; safe centering keeps oversized cards top-aligned.
    <div className="flex h-full items-center-safe justify-center overflow-y-auto scrollbar-gutter-both bg-background px-4 py-10 text-foreground sm:px-6">
      <section className="dialog-glass w-full max-w-xl rounded-2xl border p-6">{children}</section>
    </div>
  );
}

export function StandalonePageHeader({
  context,
  title,
  description,
  titleRef,
  announce,
}: {
  readonly context?: ReactNode;
  readonly title: ReactNode;
  readonly description: ReactNode;
  /** Lets a page with steps move the focus to the new one. */
  readonly titleRef?: Ref<HTMLHeadingElement>;
  readonly announce?: "status" | "alert" | undefined;
}) {
  return (
    <>
      <div className="flex items-baseline justify-between gap-3 text-muted-foreground">
        <span className="text-lg font-medium tracking-tight text-foreground">{APP_BASE_NAME}</span>
        {context ? <span className="text-sm">{context}</span> : null}
      </div>
      <h1
        ref={titleRef}
        tabIndex={titleRef === undefined ? undefined : -1}
        className="mt-6 text-xl leading-tight font-semibold outline-none"
      >
        {title}
      </h1>
      <p role={announce} className="mt-2 text-sm text-muted-foreground">
        {description}
      </p>
    </>
  );
}
