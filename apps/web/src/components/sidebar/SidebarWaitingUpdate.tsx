import { Link } from "@tanstack/react-router";
import { DesktopUpdateTiming } from "../DesktopUpdateTiming";
import { waitingUpdateNoticeAt } from "@t3tools/client-runtime/waiting-update";
import { T } from "gt-react";

import { useNowAfterDeadlines } from "~/hooks/useDeadline";
import { useDesktopUpdateState } from "~/state/desktopUpdate";
import { useServerConfigs } from "~/state/entities";
import { resolveServerSelfUpdateCapability } from "~/versionSkew";
import { useServerUpdateNow } from "../ServerUpdateAction";
import { switchDesktopNow, WaitingUpdateText } from "../WaitingUpdate";
import { Button } from "../ui/button";

/** One line for an update that has waited a day, or that only the person can finish. */
export function SidebarWaitingUpdate() {
  const state = useDesktopUpdateState();
  const desktop = state?.waiting;
  const schedule = state?.schedule;
  const servers = [...useServerConfigs()].flatMap(([environmentId, config]) =>
    config.waitingUpdate === undefined
      ? []
      : [{ environmentId, config, waiting: config.waitingUpdate }],
  );
  const updateServerNow = useServerUpdateNow();
  const dueTimes = [
    ...(desktop ? [waitingUpdateNoticeAt(desktop.since)] : []),
    ...servers.map(({ waiting }) => waitingUpdateNoticeAt(waiting.since)),
  ];
  const now = useNowAfterDeadlines(dueTimes);
  const isDue = (since: string) => waitingUpdateNoticeAt(since) <= now;

  const server = servers.find(({ waiting }) => isDue(waiting.since));
  const notice =
    desktop && (desktop.needsPerson === true || isDue(desktop.since))
      ? {
          waiting: desktop,
          updateNow: () => switchDesktopNow(window.desktopBridge!, desktop.blockers),
        }
      : server && {
          waiting: server.waiting,
          updateNow: () =>
            updateServerNow({
              environmentId: server.environmentId,
              serverLabel: server.config.environment.label,
              selfUpdate: resolveServerSelfUpdateCapability(server.config),
              waiting: server.waiting,
            }),
        };
  if (schedule?.mandatory) return null;
  if (schedule && (schedule.required || schedule.countdownUntil !== undefined)) {
    return (
      <div className="mx-(--sidebar-row-content-inset) flex flex-wrap items-center gap-2 text-muted-foreground">
        <DesktopUpdateTiming schedule={schedule} />
        <Link to="/settings/about" className="text-xs underline">
          <T>Update</T>
        </Link>
      </div>
    );
  }
  if (!notice) return null;
  return (
    <div className="mx-(--sidebar-row-content-inset) flex items-center gap-2">
      <span className="min-w-0 flex-1">
        <WaitingUpdateText waiting={notice.waiting} />
      </span>
      <Button size="xs" variant="ghost" onClick={() => void notice.updateNow()}>
        <T>Update now</T>
      </Button>
    </div>
  );
}
