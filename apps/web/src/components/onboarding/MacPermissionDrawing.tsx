import { T, useGT } from "gt-react";
import { MousePointer2Icon, PlusIcon } from "lucide-react";

import { FoxMark } from "../FoxMark";

/** Our own drawing of the page in System Settings, so the person knows what to look for. */
export function MacPermissionDrawing({
  page,
  override,
}: {
  /** The page's name in this macOS version. */
  readonly page: string;
  /** macOS 27.3 and later: add Fox with + and choose the override. */
  readonly override: boolean;
}) {
  const gt = useGT();
  return (
    <div
      role="img"
      aria-label={
        override
          ? gt`Drawing of the page ${{ page }} in System Settings. First press the plus button below the list and add Fox. Then press Override System Protections.`
          : gt`Drawing of the page ${{ page }} in System Settings. The switch next to Fox turns on.`
      }
      className="overflow-hidden rounded-xl border bg-muted/40 text-sm select-none"
    >
      <div className="flex items-center gap-3 border-b px-3 py-2">
        <span className="flex gap-1.5">
          <span className="size-2.5 rounded-full bg-muted-foreground/30" />
          <span className="size-2.5 rounded-full bg-muted-foreground/30" />
          <span className="size-2.5 rounded-full bg-muted-foreground/30" />
        </span>
        <span className="min-w-0 truncate font-medium">{page}</span>
      </div>
      <div className="p-4">{override ? <OverridePage /> : <SwitchPage />}</div>
    </div>
  );
}

function OtherApp({ width }: { readonly width: string }) {
  return (
    <div className="flex items-center gap-3 px-3 py-2.5 opacity-50">
      <span className="size-6 rounded-md bg-muted-foreground/30" />
      <span className={`h-2 rounded-full bg-muted-foreground/30 ${width}`} />
      <span className="ml-auto h-5 w-9 rounded-full bg-muted-foreground/25" />
    </div>
  );
}

function FoxRow() {
  return (
    <>
      <FoxMark className="size-6" />
      <span className="font-medium">Fox</span>
    </>
  );
}

function SwitchPage() {
  return (
    <div className="divide-y rounded-lg border bg-background">
      <OtherApp width="w-20" />
      <div className="relative flex items-center gap-3 bg-primary/6 px-3 py-2.5">
        <FoxRow />
        <span className="relative ml-auto h-5 w-9 rounded-full bg-muted-foreground/30">
          <span className="absolute inset-0 rounded-full bg-mac-switch motion-safe:animate-setup-switch-on" />
          <span className="absolute top-0.5 left-0.5 size-4 translate-x-4 rounded-full bg-white shadow-sm motion-safe:animate-setup-switch-knob" />
        </span>
        <MousePointer2Icon className="absolute right-2 -bottom-2 size-5 fill-foreground stroke-background motion-safe:animate-setup-pointer" />
      </div>
      <OtherApp width="w-28" />
    </div>
  );
}

function StepNumber({ children }: { readonly children: string }) {
  return (
    <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">
      {children}
    </span>
  );
}

function OverridePage() {
  return (
    <div className="grid items-start gap-4 sm:grid-cols-2">
      <div className="rounded-lg border bg-background">
        <OtherApp width="w-16" />
        <div className="flex items-center gap-2 border-t px-3 py-2">
          <span className="flex size-6 items-center justify-center rounded-md border-2 border-primary">
            <PlusIcon className="size-3.5" />
          </span>
          <StepNumber>1</StepNumber>
        </div>
      </div>
      <div className="space-y-2.5 rounded-lg border bg-background p-3 shadow-sm">
        <div className="flex items-center gap-2">
          <FoxRow />
        </div>
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 rounded-md border-2 border-primary px-2 py-1 text-center text-xs font-medium">
            <T>Override System Protections</T>
          </span>
          <StepNumber>2</StepNumber>
        </div>
        <div className="mr-7 rounded-md border px-2 py-1 text-center text-xs text-muted-foreground line-through opacity-70">
          <T>Choose Apps</T>
        </div>
      </div>
    </div>
  );
}
