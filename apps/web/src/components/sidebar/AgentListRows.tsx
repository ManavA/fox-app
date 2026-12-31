import { AgentActivityLine, useActivityLinesSupported } from "../AgentActivityLine";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { AgentListState } from "@t3tools/client-runtime/state/agent-list";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { textDirection } from "@t3tools/shared/textDirection";
import { T, useGT, useMessages } from "gt-react";

import { agentWorkingSince, describeAgentRow } from "../../state/agentList";
import { cn } from "../../lib/utils";
import { trackNeedsYouSection } from "../../state/needsYouInView";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { resolveSidebarThreadStatus, TopStatusIcon } from "./SidebarThreadRow";

export const agentSectionRowId = (state: AgentListState) => `agents:${state}`;

export function AgentSectionHeader(props: {
  state: AgentListState;
  count: number;
  expanded: boolean;
  onToggle: (() => void) | undefined;
  /** Opens the next agent that needs the user; only that section has it. */
  onNext: (() => void) | undefined;
  shortcutLabel: string | null | undefined;
}) {
  const gt = useGT();
  const label = {
    "needs-you": gt({ context: "sidebar section: agents waiting for the user" })`Needs you`,
    done: gt({ context: "sidebar section" })`New results`,
    working: gt({ context: "sidebar section" })`Working`,
    idle: gt({ context: "sidebar section" })`Idle`,
  }[props.state];
  return (
    <li
      data-thread-selection-safe
      data-testid={`sidebar-agents-${props.state}`}
      ref={props.state === "needs-you" ? trackNeedsYouSection : undefined}
      className="relative mx-0.5 flex h-8 list-none items-center"
    >
      <CollapsibleSectionHeader
        data-sidebar-row={agentSectionRowId(props.state)}
        onClick={props.onToggle}
        expanded={props.onToggle ? props.expanded : undefined}
        tone={props.state === "needs-you" ? "emphasized" : "muted"}
        accessory={<span className="font-normal tabular-nums">{props.count}</span>}
      >
        {label}
      </CollapsibleSectionHeader>
      {props.onNext ? (
        <SharedTooltipTrigger
          label={
            <>
              <T>Open the next agent that needs you</T>
              {props.shortcutLabel ? ` (${props.shortcutLabel})` : null}
            </>
          }
          render={<Button variant="ghost-muted" size="micro" onClick={props.onNext} />}
        >
          {gt({ context: "button: go to the next agent" })`Next`}
        </SharedTooltipTrigger>
      ) : null}
    </li>
  );
}

/** A subagent at work, under the thread it works for. */
export function AgentSubagentRow(props: {
  thread: EnvironmentThreadShell;
  parentRowKey: string;
  isActive: boolean;
  onOpen: (threadRef: ScopedThreadRef) => void;
}) {
  const { thread } = props;
  const gt = useGT();
  const m = useMessages();
  const { topStatus } = resolveSidebarThreadStatus(thread, undefined, null, gt);
  const detail = describeAgentRow(thread, m);
  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
  const supported = useActivityLinesSupported(thread.environmentId);
  const workingSince = supported ? agentWorkingSince(thread) : null;
  return (
    <li className="relative list-none ps-5">
      <span
        aria-hidden
        className="pointer-events-none absolute start-4 -top-px h-[calc(50%+1px)] w-2 rounded-es border-s border-b border-sidebar-foreground/20"
      />
      <button
        type="button"
        data-sidebar-row={`subagent:${thread.environmentId}:${thread.id}`}
        data-sidebar-parent={props.parentRowKey}
        aria-label={[thread.title, topStatus?.label, detail].filter(Boolean).join(", ")}
        aria-current={props.isActive ? "page" : undefined}
        onClick={() => props.onOpen(threadRef)}
        className={cn(
          "flex h-7 w-full cursor-pointer items-center gap-2 rounded-md ps-3 pe-2.5 text-left text-xs text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          props.isActive && "bg-sidebar-row-active text-sidebar-foreground",
        )}
      >
        <span className="min-w-0 flex-1 truncate" dir={textDirection(thread.title)}>
          {thread.title}
          {detail !== null ? (
            <span className="ms-2 text-secondary-label">{detail}</span>
          ) : workingSince !== null ? (
            <AgentActivityLine threadRef={threadRef} since={workingSince} className="ms-2" />
          ) : null}
        </span>
        {topStatus ? (
          <span className={cn("inline-flex shrink-0", topStatus.className)}>
            <TopStatusIcon icon={topStatus.icon} />
          </span>
        ) : null}
      </button>
    </li>
  );
}
