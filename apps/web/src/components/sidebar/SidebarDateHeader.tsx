import type { ChatDateGroup } from "@t3tools/client-runtime/state/chat-view";
import { useMessages } from "gt-react";

import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { DATE_LABELS } from "./chatViewLabels";

export const dateGroupRowId = (group: ChatDateGroup) => `date:${group}`;

export function SidebarDateHeader(props: {
  readonly group: ChatDateGroup;
  readonly count: number;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}) {
  const m = useMessages();
  return (
    <li
      data-thread-selection-safe
      data-testid={`sidebar-date-${props.group}`}
      className="relative mx-0.5 flex h-8 list-none items-center"
    >
      <CollapsibleSectionHeader
        data-sidebar-row={dateGroupRowId(props.group)}
        onClick={props.onToggle}
        expanded={props.expanded}
        tone="muted"
        accessory={<span className="font-normal tabular-nums">{props.count}</span>}
      >
        {m(DATE_LABELS[props.group])}
      </CollapsibleSectionHeader>
    </li>
  );
}
