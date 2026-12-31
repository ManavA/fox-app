import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import { T, useGT } from "gt-react";
import { useDeadlinePassed } from "~/hooks/useDeadline";
import { useNowMinute } from "~/hooks/useNowMinute";
import { WaitingUpdateText } from "./WaitingUpdate";

type Schedule = NonNullable<DesktopUpdateState["schedule"]>;

function Countdown({
  until,
  blockers,
}: {
  readonly until: number;
  readonly blockers: Schedule["blockers"];
}) {
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const minutes = Math.min(10, Math.max(1, Math.ceil((until - now) / 60_000)));
  const passed = useDeadlinePassed(until);
  const gt = useGT();
  if (passed && blockers?.length) {
    return <WaitingUpdateText waiting={{ blockers }} />;
  }
  if (passed) return <T>Preparing to install</T>;
  return <>{gt`Installing in ${{ minutes }} min`}</>;
}

export function DesktopUpdateTiming({ schedule }: { readonly schedule: Schedule }) {
  return (
    <span className="block text-xs">
      {schedule.reason ? <span className="block">{schedule.reason}</span> : null}
      {schedule.countdownUntil !== undefined ? (
        <Countdown until={schedule.countdownUntil} blockers={schedule.blockers} />
      ) : schedule.postponeUntil !== undefined && !schedule.required ? (
        <T>Update postponed</T>
      ) : schedule.required ? (
        <T>Update required</T>
      ) : null}
    </span>
  );
}
