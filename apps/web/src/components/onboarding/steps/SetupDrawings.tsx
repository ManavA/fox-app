import type { ServerProvider } from "@t3tools/contracts/server";
import { resolveProviderInstanceDisplayName as agentName } from "@t3tools/client-runtime/state/provider-instance-display";
import type { ReactNode } from "react";

import { cn } from "../../../lib/utils";
import { ProviderInstanceIcon } from "../../chat/ProviderInstanceIcon";

/** Every drawing uses the app's own colors, so it changes with the theme. */
function Stage({ children }: { readonly children: ReactNode }) {
  return (
    // Drawn at twice the size it is shown at.
    <div className="h-36 w-48">
      <div className="relative flex h-72 w-96 origin-top-left scale-50 items-center justify-center select-none">
        {children}
      </div>
    </div>
  );
}

const AGENT_SPOTS = [
  "top-[14%] left-[14%]",
  "top-[10%] right-[16%]",
  "bottom-[14%] left-[18%]",
  "right-[13%] bottom-[18%]",
];

export function AgentsDrawing({ agents }: { readonly agents: ReadonlyArray<ServerProvider> }) {
  return (
    <Stage>
      <svg viewBox="0 0 400 300" className="absolute inset-0 size-full text-foreground/20">
        <g fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="3 5">
          <path d="M200 150 L88 75 M200 150 L304 63 M200 150 L104 225 M200 150 L316 213" />
        </g>
      </svg>
      <span className="relative flex size-24 items-center justify-center rounded-3xl border border-border/60 bg-background shadow-lg shadow-black/10">
        <img src="/icon-192x192.png" alt="" className="size-16" />
      </span>
      {agents.slice(0, AGENT_SPOTS.length).map((agent, at) => (
        <span
          key={agent.instanceId}
          className={cn(
            "absolute flex size-14 items-center justify-center rounded-2xl border border-border/60 bg-background shadow-md shadow-black/8",
            AGENT_SPOTS[at],
          )}
        >
          <ProviderInstanceIcon
            driverKind={agent.driver}
            vendor={agent.vendor}
            displayName={agentName(agent)}
            iconClassName="size-7"
          />
        </span>
      ))}
    </Stage>
  );
}
