import { useAtomValue } from "@effect/atom-react";
import { useParams, useRouter } from "@tanstack/react-router";
import { part, plural, useGT, useMessages } from "gt-react";
import { CircleAlertIcon } from "lucide-react";
import { useRef } from "react";

import { usePageMark } from "../../hooks/usePageMark";
import { openAttentionItem } from "../../lib/openAttention";
import { describeAttention } from "../../state/agentList";
import { attentionItemsAtom, type AttentionItem } from "../../state/attention";
import { useSidebarMobile } from "../ui/sidebar";
import { attentionTitle } from "./AttentionList";
import { WaitingTime } from "./WaitingTime";

/** On a phone the chat list is closed, so a waiting request in another chat shows above the page. */
export function PhoneAttentionBar() {
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const { environmentId, threadId } = useParams({ strict: false }) as {
    readonly environmentId?: string;
    readonly threadId?: string;
  };
  const items = useAtomValue(attentionItemsAtom).filter(
    ({ ref }) => ref.environmentId !== environmentId || ref.threadId !== threadId,
  );
  return isMobile ? (
    <AttentionBar
      items={items}
      onOpen={(item) => {
        setOpenMobile(false);
        void openAttentionItem(router, item);
      }}
    />
  ) : null;
}

export function AttentionBar({
  items,
  onOpen,
}: {
  readonly items: ReadonlyArray<AttentionItem>;
  readonly onOpen: (item: AttentionItem) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const first = items[0];
  const ref = useRef<HTMLDivElement>(null);
  usePageMark(ref, first && "attention-bar");
  if (first === undefined) return null;
  return (
    <div ref={ref} className="shrink-0 bg-background">
      <button
        type="button"
        className="flex h-11 w-full items-center gap-2 border-b border-border bg-warning/10 px-4 text-start text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        onClick={() => onOpen(first)}
      >
        <CircleAlertIcon aria-hidden className="size-4 shrink-0 text-warning-foreground" />
        {items.length === 1 ? (
          <>
            <span className="max-w-[40%] shrink-0 truncate font-medium" dir="auto">
              {attentionTitle(first)}
            </span>
            <span className="min-w-0 truncate text-muted-foreground" dir="auto">
              {[first.computer === undefined ? first.place : null, describeAttention(first, m)]
                .filter(Boolean)
                .join(" · ")}
            </span>
            <WaitingTime item={first} />
          </>
        ) : (
          <>
            <span className="shrink-0 font-medium">
              {gt`${plural(
                { count: items.length },
                {
                  one: part`${{ count: items.length }} needs you`,
                  other: part`${{ count: items.length }} need you`,
                },
              )}`}
            </span>
            <span className="min-w-0 truncate text-muted-foreground" dir="auto">
              {attentionTitle(first)}
            </span>
          </>
        )}
      </button>
    </div>
  );
}
