import type { ChatDetail } from "@t3tools/contracts/settings";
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
      <div className="relative flex h-72 w-96 origin-top-left scale-50 items-center justify-center overflow-hidden rounded-3xl border border-border/60 bg-muted/40 bg-linear-to-b from-primary/14 to-transparent select-none">
        {children}
      </div>
    </div>
  );
}

function Line({ className }: { readonly className: string }) {
  return <span className={cn("block h-1.5 rounded-full bg-foreground/15", className)} />;
}

export function FoxIcon({ landing = false }: { readonly landing?: boolean }) {
  return (
    <img
      src="/icon-192x192.png"
      alt=""
      className={cn(
        "relative size-28 drop-shadow-xl drop-shadow-black/20",
        landing && "motion-safe:animate-setup-land",
      )}
    />
  );
}

export function WelcomeDrawing() {
  return (
    <div className="relative flex size-44 items-center justify-center" aria-hidden>
      <span className="absolute inset-0 rounded-full bg-primary/8" />
      <span className="absolute inset-5 rounded-full bg-primary/10" />
      <FoxIcon />
    </div>
  );
}

export function ChatSteps({ detail }: { readonly detail: ChatDetail }) {
  return (
    <span
      aria-hidden
      className="flex h-18 flex-col justify-center gap-1.5 overflow-hidden rounded-lg border border-border/60 bg-background px-3"
    >
      {detail === "brief" ? (
        <Line className="w-5/12 opacity-60" />
      ) : (
        ["w-7/12", "w-5/12"].map((width) => (
          <span key={width} className="flex flex-col gap-1">
            <span className="flex items-center gap-1.5">
              <span className="size-1.5 rounded-full bg-primary/60" />
              <Line className={width} />
            </span>
            {detail === "everything" ? (
              <span className="ml-3 h-3 rounded-sm bg-foreground/8" />
            ) : null}
          </span>
        ))
      )}
      <Line className="w-10/12 bg-foreground/45" />
      {detail === "everything" ? null : <Line className="w-8/12 bg-foreground/45" />}
    </span>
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

function DeviceChat() {
  return (
    <span className="flex h-full flex-col gap-2 p-3 pt-5">
      <span className="ml-auto w-7/12 rounded-lg bg-secondary px-2 py-2">
        <Line className="w-full bg-foreground/35" />
      </span>
      <Line className="w-9/12" />
      <Line className="w-7/12" />
      <span className="mt-auto flex items-center justify-between rounded-full border border-border px-2 py-1.5">
        <Line className="w-5/12" />
        <span className="size-3 rounded-full bg-primary" />
      </span>
    </span>
  );
}

export function PhoneDrawing() {
  return (
    <Stage>
      <div className="flex h-[78%] items-end gap-5">
        <div className="aspect-3/4 h-[88%] rounded-2xl border-4 border-foreground/70 bg-background shadow-xl shadow-black/10">
          <DeviceChat />
        </div>
        <div className="aspect-9/19 h-full rounded-3xl border-4 border-foreground/70 bg-background shadow-xl shadow-black/10">
          <DeviceChat />
        </div>
      </div>
    </Stage>
  );
}

export function ReadyDrawing() {
  return (
    <Stage>
      <span className="absolute bottom-[22%] h-3 w-32 rounded-full bg-foreground/12 blur-md" />
      <FoxIcon landing />
    </Stage>
  );
}
