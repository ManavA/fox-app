import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import { T, useGT, useMessages } from "gt-react";
import { useDeadlinePassed } from "~/hooks/useDeadline";
import { useNowMinute } from "~/hooks/useNowMinute";
import { formatUpcomingTimestamp } from "../timestampFormat";
import { WaitingUpdateText } from "./WaitingUpdate";

type Schedule = NonNullable<DesktopUpdateState["schedule"]>;

function Countdown({
  until,
  blockers,
  showInstallTime,
}: {
  readonly until: number;
  readonly blockers: Schedule["blockers"];
  readonly showInstallTime: boolean;
}) {
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const minutes = Math.min(10, Math.max(1, Math.ceil((until - now) / 60_000)));
  const passed = useDeadlinePassed(until);
  const gt = useGT();
  const messages = useMessages();
  if (passed && blockers?.length) {
    return <WaitingUpdateText waiting={{ blockers }} />;
  }
  if (passed) return <T>Preparing to install</T>;
  if (showInstallTime) {
    const date = new Date(until);
    const time = formatUpcomingTimestamp(date.toISOString(), "24-hour", now, undefined, messages);
    if (date.toDateString() === new Date(now).toDateString()) {
      return date.getHours() >= 18 ? (
        <>{gt`Installs tonight at ${{ time }}`}</>
      ) : (
        <>{gt`Installs at ${{ time }}`}</>
      );
    }
    return <>{gt`Scheduled for ${{ time }}`}</>;
  }
  return <>{gt`Installing in ${{ minutes }} min`}</>;
}

function PostponedUntil({ until }: { readonly until: number }) {
  const gt = useGT();
  const messages = useMessages();
  const now = Date.parse(`${useNowMinute()}:00Z`);
  if (useDeadlinePassed(until)) return null;
  const time = formatUpcomingTimestamp(
    new Date(until).toISOString(),
    "24-hour",
    now,
    undefined,
    messages,
  );
  return <>{gt`Postponed until ${{ time }}`}</>;
}

export function DesktopUpdateTiming({
  schedule,
  showInstallTime = false,
}: {
  readonly schedule: Schedule;
  readonly showInstallTime?: boolean;
}) {
  return (
    <span className="block text-xs">
      {schedule.reason ? <span className="block">{schedule.reason}</span> : null}
      {schedule.countdownUntil !== undefined ? (
        <Countdown
          until={schedule.countdownUntil}
          blockers={schedule.blockers}
          showInstallTime={showInstallTime}
        />
      ) : schedule.postponeUntil !== undefined && !schedule.required ? (
        showInstallTime ? (
          <PostponedUntil until={schedule.postponeUntil} />
        ) : (
          <T>Update postponed</T>
        )
      ) : schedule.required ? (
        <T>Update required</T>
      ) : null}
    </span>
  );
}
