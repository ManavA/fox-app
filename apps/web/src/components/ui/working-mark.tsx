import { CircleDashedIcon, type LucideProps } from "lucide-react";

import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { cn } from "~/lib/utils";

/** The sign that an agent or a terminal works. All of them share one beat. */
export function WorkingMark({ className, ...props }: LucideProps) {
  return (
    <CircleDashedIcon
      aria-hidden
      ref={observeVisibleAnimation}
      className={cn("working-mark size-3.5 shrink-0 text-info-foreground", className)}
      onAnimationStart={(event) => {
        for (const animation of event.currentTarget.getAnimations()) animation.startTime = 0;
      }}
      {...props}
    />
  );
}
