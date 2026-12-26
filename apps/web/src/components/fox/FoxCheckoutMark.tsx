import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";

import { cn } from "~/lib/utils";

const COLORS = [
  "bg-blue-500",
  "bg-orange-500",
  "bg-violet-500",
  "bg-teal-500",
  "bg-pink-500",
  "bg-lime-500",
  "bg-cyan-500",
  "bg-fuchsia-500",
] as const;

export const CHECKOUT_COLOR_COUNT = COLORS.length;

/** How the map shows one checkout, the same on a tile, in the list and in the details. */
export interface FoxCheckoutLook {
  readonly name: string;
  readonly slot: number;
  /** The checkout this tab works in. */
  readonly current: boolean;
  readonly thread: { readonly id: ThreadId; readonly title: string } | null;
}

export function FoxCheckoutDot({ slot }: { readonly slot: number }) {
  return (
    <span
      aria-hidden
      className={cn("size-2 shrink-0 rounded-full forced-color-adjust-none", COLORS[slot])}
    />
  );
}

/** A checkout's colour and name. It opens the thread that works there, when one does. */
export function FoxCheckoutMark({
  look,
  onOpenThread,
}: {
  readonly look: FoxCheckoutLook;
  readonly onOpenThread: (id: ThreadId) => void;
}) {
  const gt = useGT();
  const { name, slot, current, thread } = look;
  const className =
    "inline-flex h-5 min-w-0 max-w-full items-center gap-1 rounded-sm border border-border bg-background px-1 text-xs text-foreground";
  const content = (
    <>
      <FoxCheckoutDot slot={slot} />
      <span dir="ltr" className="truncate">
        {name}
        {current ? (
          <span className="text-muted-foreground">
            {" "}
            {gt({ context: "marks the checkout this thread works in" })`(here)`}
          </span>
        ) : null}
      </span>
    </>
  );
  return thread === null ? (
    <span className={className}>{content}</span>
  ) : (
    <button
      type="button"
      aria-label={gt`${{ checkout: name }}: open thread ${{ title: thread.title }}`}
      className={cn(
        className,
        "cursor-pointer underline decoration-dotted underline-offset-2 hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
      )}
      onClick={() => onOpenThread(thread.id)}
    >
      {content}
    </button>
  );
}
