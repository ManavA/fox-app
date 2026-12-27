import type { ChatDetail } from "@t3tools/contracts/settings";
import type { ServerProvider } from "@t3tools/contracts/server";
import { resolveProviderInstanceDisplayName as agentName } from "@t3tools/client-runtime/state/provider-instance-display";
import { CheckIcon, FolderIcon, MousePointer2Icon, SearchIcon, SquareIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useClientSettings } from "../../../hooks/useSettings";
import { useTheme } from "../../../hooks/useTheme";
import { codePreviewColors } from "../../../lib/codeThemes";
import { cn } from "../../../lib/utils";
import { ProviderInstanceIcon } from "../../chat/ProviderInstanceIcon";

/** Every drawing uses the app's own colors, so it changes with the theme. */
function Stage({ children }: { readonly children: ReactNode }) {
  return (
    <div className="relative flex aspect-4/3 w-full items-center justify-center overflow-hidden rounded-3xl border border-border/60 bg-muted/40 bg-linear-to-b from-primary/14 to-transparent select-none">
      {children}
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

const CODE_LINES = [
  [
    ["keyword", "w-3/12"],
    ["function", "w-4/12"],
    ["text", "w-2/12"],
  ],
  [
    ["text", "ml-2 w-2/12"],
    ["string", "w-6/12"],
  ],
  [
    ["text", "ml-2 w-4/12"],
    ["number", "w-2/12"],
  ],
  [["comment", "w-8/12"]],
] as const;

export function CodeLines({ colors }: { readonly colors: ReturnType<typeof codePreviewColors> }) {
  return (
    <span
      aria-hidden
      className="flex h-12 flex-col justify-center gap-1.5 rounded-lg border border-border/60 bg-background px-2"
    >
      {CODE_LINES.map((line) => (
        <span key={line[0][0] + line.at(-1)![0]} className="flex gap-1">
          {line.map(([role, width]) => (
            <span
              key={role}
              className={cn("block h-1 rounded-full", width)}
              style={{ backgroundColor: colors[role] }}
            />
          ))}
        </span>
      ))}
    </span>
  );
}

/** What each chat detail leaves of the same three steps. */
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

const SAMPLE_CODE = [
  [
    ["keyword", "const "],
    ["text", "fox = "],
    ["keyword", "await "],
    ["function", "run"],
    ["text", "("],
    ["string", '"tests"'],
    ["text", ")"],
  ],
  [["comment", "// 42 passed"]],
  [
    ["keyword", "return "],
    ["text", "fox.passed === "],
    ["number", "42"],
  ],
] as const;

export function LookDrawing() {
  const { resolvedTheme } = useTheme();
  const codeTheme = useClientSettings((settings) => settings.codeTheme);
  const chatDetail = useClientSettings((settings) => settings.chatDetail);
  const colors = codePreviewColors(codeTheme, resolvedTheme);
  return (
    <Stage>
      <div className="flex h-[78%] w-[86%] overflow-hidden rounded-xl border border-border bg-background shadow-xl shadow-black/10">
        <div className="flex w-[26%] flex-col gap-2.5 border-r border-sidebar-border bg-sidebar p-2.5">
          <span className="flex gap-1">
            <span className="size-1.5 rounded-full bg-foreground/20" />
            <span className="size-1.5 rounded-full bg-foreground/20" />
            <span className="size-1.5 rounded-full bg-foreground/20" />
          </span>
          <span className="rounded-md bg-sidebar-row-active px-1.5 py-2">
            <Line className="w-9/12 bg-foreground/40" />
          </span>
          <Line className="mx-1.5 w-7/12" />
          <Line className="mx-1.5 w-8/12" />
          <Line className="mx-1.5 w-6/12" />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-2 p-3">
          <span className="ml-auto w-5/12 rounded-lg bg-secondary px-2 py-2">
            <Line className="w-full bg-foreground/35" />
          </span>
          {chatDetail === "brief" ? (
            <Line className="w-4/12" />
          ) : (
            <span className="flex flex-col gap-1.5">
              <Line className="w-7/12" />
              <Line className="w-5/12" />
              {chatDetail === "everything" ? (
                <span className="h-3 w-9/12 rounded-sm bg-foreground/8" />
              ) : null}
            </span>
          )}
          <span className="overflow-hidden rounded-md border border-border/60 bg-muted/40 px-2 py-1.5 font-mono text-3xs whitespace-pre">
            {SAMPLE_CODE.map((line) => (
              <span key={line[0][1]} className="block">
                {line.map(([role, text], at) => (
                  // oxlint-disable-next-line react/no-array-index-key -- fixed tokens, two of them alike
                  <span key={at} style={{ color: colors[role] }}>
                    {text}
                  </span>
                ))}
              </span>
            ))}
          </span>
          <span className="mt-auto flex items-center justify-between rounded-lg border border-border bg-card px-2 py-1.5">
            <Line className="w-4/12" />
            <span className="size-3.5 rounded-full bg-primary" />
          </span>
        </div>
      </div>
    </Stage>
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

export function ComputerDrawing() {
  return (
    <Stage>
      <div className="flex w-[80%] flex-col items-center">
        <div className="relative aspect-16/10 w-full overflow-hidden rounded-xl border-4 border-foreground/70 bg-primary/12">
          <div className="absolute top-[16%] left-[12%] w-[58%] overflow-hidden rounded-lg border border-border bg-background shadow-lg shadow-black/15">
            <span className="flex gap-1 border-b border-border/60 px-2 py-1.5">
              <span className="size-1.5 rounded-full bg-foreground/25" />
              <span className="size-1.5 rounded-full bg-foreground/25" />
              <span className="size-1.5 rounded-full bg-foreground/25" />
            </span>
            <span className="grid grid-cols-3 gap-1.5 p-2.5">
              {["a", "b", "c", "d", "e", "f"].map((key) => (
                <span
                  key={key}
                  className={cn("h-5 rounded-sm bg-foreground/10", key === "f" && "bg-primary/70")}
                />
              ))}
            </span>
          </div>
          <MousePointer2Icon className="absolute top-[58%] left-[62%] size-7 fill-foreground stroke-background" />
          <span className="absolute right-[5%] bottom-[7%] flex items-center gap-1.5 rounded-full border border-border bg-background py-1 pr-2.5 pl-1 shadow-md shadow-black/10">
            <img src="/favicon-32x32.png" alt="" className="size-4" />
            <SquareIcon className="size-2.5 fill-destructive text-destructive" />
          </span>
        </div>
        <span className="h-1.5 w-[116%] rounded-b-xl bg-foreground/70" />
      </div>
    </Stage>
  );
}

export function WorkDrawing() {
  return (
    <Stage>
      <div className="relative h-[70%] w-[78%]">
        {[
          "top-0 left-[4%] -rotate-6 opacity-70",
          "top-[4%] right-[4%] rotate-6 opacity-70",
          "top-[10%] left-1/2 -translate-x-1/2",
        ].map((spot) => (
          <span
            key={spot}
            className={cn(
              "absolute flex size-20 items-center justify-center rounded-2xl border border-border/60 bg-background shadow-md shadow-black/8",
              spot,
            )}
          >
            <FolderIcon className="size-9 fill-primary/20 text-primary" strokeWidth={1.5} />
          </span>
        ))}
        <div className="absolute inset-x-[8%] bottom-0 space-y-2.5 rounded-xl border border-border bg-background p-3 shadow-lg shadow-black/10">
          <span className="flex items-center gap-2 text-muted-foreground">
            <SearchIcon className="size-3.5" />
            <Line className="w-5/12" />
          </span>
          {["w-8/12", "w-6/12"].map((width) => (
            <span key={width} className="flex items-center gap-2">
              <span className="flex size-3.5 items-center justify-center rounded-full bg-success">
                <CheckIcon className="size-2.5 text-white" strokeWidth={3} />
              </span>
              <Line className={cn(width, "bg-foreground/30")} />
            </span>
          ))}
        </div>
      </div>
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
