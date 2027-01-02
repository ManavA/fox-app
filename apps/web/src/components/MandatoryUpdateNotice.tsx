import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import { FOX_RELEASES_PAGE_URL } from "@t3tools/shared/foxReleases";
import { useGT, useMessages } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { useState } from "react";

import { useDeadlinePassed } from "../hooks/useDeadline";
import { useNowMinute } from "../hooks/useNowMinute";
import { cn } from "../lib/utils";
import { ensureLocalApi } from "../localApi";
import { useDesktopUpdateState } from "../state/desktopUpdate";
import { formatUpcomingTimestamp } from "../timestampFormat";
import { getDesktopUpdateReleaseUrl, manualUpdateGuidance } from "./desktopUpdate.logic";
import { DesktopUpdateTiming } from "./DesktopUpdateTiming";
import { downloadLocalUpdate, installLocalUpdate } from "./sidebar/SidebarUpdatePill";
import { SidebarUpdateReleaseNotes } from "./sidebar/SidebarUpdateReleaseNotes";
import { Button } from "./ui/button";
import { switchDesktopNow, WaitingUpdateText } from "./WaitingUpdate";

/** A day after Fox offered a new version, the update no longer waits for the person. */
export function MandatoryUpdateNotice() {
  const state = useDesktopUpdateState();
  const manual = state?.status === "manual";
  const shownAgain = useDeadlinePassed((manual && state.schedule?.postponeUntil) || 0);
  return state?.schedule?.mandatory === true && shownAgain ? (
    <MandatoryUpdateCard state={state} schedule={state.schedule} manual={manual} />
  ) : null;
}

function MandatoryUpdateCard({
  state,
  schedule,
  manual,
}: {
  readonly state: DesktopUpdateState;
  readonly schedule: NonNullable<DesktopUpdateState["schedule"]>;
  readonly manual: boolean;
}) {
  const gt = useGT();
  const [showsNews, setShowsNews] = useState(false);
  const [busy, setBusy] = useState(false);
  const failed = state.errorContext !== null && state.message !== null;
  const updateNow = async () => {
    const bridge = window.desktopBridge;
    if (!bridge) return;
    if (state.waiting?.target === "app") return switchDesktopNow(bridge, state.waiting.blockers);
    const version =
      state.downloadedVersion ?? (await downloadLocalUpdate(bridge, { notifyDownloaded: false }));
    if (version === null || (await installLocalUpdate(bridge, version))) return;
    const { waiting } = await bridge.getUpdateState();
    if (waiting?.target === "app") await switchDesktopNow(bridge, waiting.blockers);
  };
  return (
    <aside
      aria-label={gt`Fox must update now`}
      className="mx-3 my-2 rounded-lg border bg-card px-3 py-2 text-sm"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-48 flex-1">
          <p className="font-medium">{gt`Fox must update now`}</p>
          <div className="text-xs text-muted-foreground">
            <UpdateProgress state={state} schedule={schedule} manual={manual} failed={failed} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {state.releaseNotes.length > 0 ? (
            <Button
              size="xs"
              variant="ghost"
              aria-expanded={showsNews}
              onClick={() => setShowsNews(!showsNews)}
            >
              {gt`What is new`}
              <ChevronDownIcon className={cn("transition-transform", showsNews && "rotate-180")} />
            </Button>
          ) : null}
          {manual ? (
            <Button
              size="xs"
              variant="ghost"
              onClick={() =>
                void window.desktopBridge?.setUpdatePreferences?.({ postpone: "hour" })
              }
            >
              {gt`Hide for 1 hour`}
            </Button>
          ) : null}
          {manual || failed ? (
            <Button
              size="xs"
              variant={manual ? "default" : "outline"}
              onClick={() =>
                void ensureLocalApi().shell.openExternal(
                  getDesktopUpdateReleaseUrl(state.availableVersion) ?? FOX_RELEASES_PAGE_URL,
                )
              }
            >
              {gt`Open release page`}
            </Button>
          ) : null}
          {manual ? null : (
            <Button
              size="xs"
              disabled={busy || state.status === "downloading"}
              onClick={() => {
                setBusy(true);
                void updateNow().finally(() => setBusy(false));
              }}
            >
              {gt`Update now`}
            </Button>
          )}
        </div>
      </div>
      {showsNews ? (
        <div className="mt-2 max-h-60 overflow-y-auto border-t pt-2">
          <SidebarUpdateReleaseNotes embedded shell={window.desktopBridge} state={state} />
        </div>
      ) : null}
    </aside>
  );
}

function UpdateProgress({
  state,
  schedule,
  manual,
  failed,
}: {
  readonly state: DesktopUpdateState;
  readonly schedule: NonNullable<DesktopUpdateState["schedule"]>;
  readonly manual: boolean;
  readonly failed: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const waits = useDeadlinePassed(schedule.countdownUntil ?? null);
  if (manual) return <>{messages(manualUpdateGuidance)}</>;
  const problem = failed ? gt`${{ problem: state.message }} Fox tries again by itself.` : null;
  if (problem !== null && schedule.countdownUntil === undefined) return <>{problem}</>;
  if (state.status !== "downloaded") {
    return (
      <>
        {state.status === "downloading"
          ? gt`Downloading… ${{ percent: Math.floor(state.downloadPercent ?? 0) }}%`
          : gt`The download starts by itself.`}
        {schedule.metered ? (
          <span className="block">
            {gt`This connection can cost money. The update can wait no longer.`}
          </span>
        ) : null}
      </>
    );
  }
  if (schedule.countdownUntil === undefined) return <>{gt`Preparing to install`}</>;
  return (
    <>
      {problem === null ? null : <span className="block">{problem}</span>}
      <DesktopUpdateTiming schedule={schedule} />
      {state.waiting?.target === "app" && !(waits && schedule.blockers?.length) ? (
        <WaitingUpdateText waiting={state.waiting} />
      ) : null}
      {waits && schedule.blockers?.length && schedule.endsWorkAt !== undefined ? (
        <EndOfWork at={schedule.endsWorkAt} />
      ) : null}
    </>
  );
}

function EndOfWork({ at }: { readonly at: number }) {
  const gt = useGT();
  const messages = useMessages();
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const time = formatUpcomingTimestamp(
    new Date(at).toISOString(),
    "24-hour",
    now,
    undefined,
    messages,
  );
  return <span className="block">{gt`Fox waits until ${{ time }}, then stops the work.`}</span>;
}
