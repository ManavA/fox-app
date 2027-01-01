import { useStore } from "zustand";
import { needsYouInView } from "../../state/needsYouInView";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useAtomValue } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import { plural, part, useGT, useMessages } from "gt-react";
import { CircleAlertIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { openAttentionItem } from "../../lib/openAttention";
import { attentionItemsAtom, type AttentionItem } from "../../state/attention";
import { describeAttention } from "../../state/agentList";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { useSidebarMobile } from "../ui/sidebar";
import { SHOW_ATTENTION_LIST } from "./attentionListNavigation";
import { WaitingTime } from "./WaitingTime";

/** The chat a worker works for comes first, since that is the one the person knows. */
export const attentionTitle = ({ parentName, name }: Pick<AttentionItem, "parentName" | "name">) =>
  parentName === undefined ? name : `${parentName} · ${name}`;

export function AttentionListRow({
  item,
  onOpen,
  onFocus,
  selected,
  buttonRef,
}: {
  readonly item: AttentionItem;
  readonly onOpen: () => void;
  readonly onFocus?: () => void;
  readonly selected?: boolean;
  readonly buttonRef?: ((button: HTMLButtonElement | null) => void) | undefined;
}) {
  const m = useMessages();
  return (
    <button
      ref={buttonRef}
      type="button"
      aria-current={selected || undefined}
      onClick={onOpen}
      onFocus={onFocus}
      className="block w-full rounded px-2 py-1 text-start text-sm hover:bg-muted aria-current:bg-muted"
    >
      <span className="flex items-baseline">
        <span className="min-w-0 truncate" dir="auto">
          {attentionTitle(item)}
        </span>
        <WaitingTime item={item} />
      </span>
      <span className="block truncate text-xs text-muted-foreground" dir="auto">
        {[item.project, item.computer === undefined ? item.place : null, describeAttention(item, m)]
          .filter(Boolean)
          .join(" · ")}
      </span>
    </button>
  );
}

export function SidebarAttention() {
  const gt = useGT();
  const router = useRouter();
  const items = useAtomValue(attentionItemsAtom);
  const [open, setOpen] = useState(false);
  const sectionInView = useStore(needsYouInView);
  const { setOpenMobile } = useSidebarMobile();
  const show = useStableCallback(() => {
    if (window.desktopBridge) return;
    if (items.length === 1 && items[0]) void openAttentionItem(router, items[0]);
    else if (items.length > 1) setOpen(true);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- notification clicks open the sidebar list
  useEffect(() => {
    window.addEventListener(SHOW_ATTENTION_LIST, show);
    return () => window.removeEventListener(SHOW_ATTENTION_LIST, show);
  }, [show]);
  if (items.length === 0 || sectionInView) return null;
  const label =
    items.length === 1
      ? gt`${{ name: attentionTitle(items[0]!) }} needs you`
      : gt`${plural(
          { count: items.length },
          {
            one: part`${{ count: items.length }} needs you`,
            other: part`${{ count: items.length }} need you`,
          },
        )}`;
  const openItem = (item: AttentionItem) => {
    setOpen(false);
    setOpenMobile(false);
    void openAttentionItem(router, item);
  };
  const className =
    "mx-2 flex min-w-0 items-center gap-1.5 rounded px-2 py-1 text-start text-xs text-sidebar-foreground hover:bg-sidebar-row-hover";
  const content = (
    <>
      <CircleAlertIcon aria-hidden className="size-3.5 shrink-0 text-warning-foreground" />
      <span className="min-w-0 truncate" dir="auto">
        {label}
      </span>
    </>
  );
  if (items.length === 1) {
    return (
      <button type="button" className={className} onClick={() => openItem(items[0]!)}>
        {content}
      </button>
    );
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<button type="button" className={className} />}>
        {content}
      </PopoverTrigger>
      <PopoverPopup aria-label={gt`Needs you`} align="start" width="sm" padding="compact">
        <div className="max-h-72 overflow-auto px-1">
          {items.map((item) => (
            <AttentionListRow key={item.key} item={item} onOpen={() => openItem(item)} />
          ))}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
