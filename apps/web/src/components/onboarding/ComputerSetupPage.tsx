import { useAtomValue } from "@effect/atom-react";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  DesktopComputerSetup,
  DesktopComputerSetupAction,
} from "@t3tools/contracts/computerControl";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { T, useGT } from "gt-react";
import { type ReactNode, useEffect, useState } from "react";

import { isElectron } from "../../env";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { useAudioChoice } from "../../speech/voiceConsent";
import { computerControlEnvironment } from "../../state/computerControl";
import { useEnvironmentLabel } from "../../state/environments";
import { localEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { runningThreadCountAtom } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { hasDesktopNotifications } from "../../threadNotifications";
import { Button } from "../ui/button";
import { SidebarInset } from "../ui/sidebar";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { ComputerSetup } from "./ComputerSetup";
import type { ComputerSetupStep } from "./computerSetup.logic";
import {
  type ComputerSetupOrigin,
  readComputerSetupInProgress,
  saveComputerSetupInProgress,
} from "./computerSetupProgress";
import { useTurnOnComputerControlHere } from "./useMacPermissions";

interface PageProps {
  readonly environmentId: EnvironmentId;
  readonly step: ComputerSetupStep | undefined;
  readonly from: ComputerSetupOrigin;
  readonly onTryPrompt: (prompt: string) => void;
  readonly onClose: () => void;
}

/** The guided setup of computer control. It runs only in the desktop app on that computer. */
export function ComputerSetupPage(props: PageProps) {
  const isHere = useAtomValue(localEnvironmentIdAtom) === props.environmentId;
  const gt = useGT();
  const canChange = useEnvironmentScope(props.environmentId, AuthSettingsWriteScope);
  return (
    <SidebarInset
      {...workspaceAreaProps("home", 1, gt`Set up computer control`)}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        {isElectron ? <WorkspacePageHeader electron /> : null}
        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
          {isElectron && isHere && canChange ? (
            <SetupHere {...props} />
          ) : (
            <SetupElsewhere environmentId={props.environmentId} onClose={props.onClose} />
          )}
        </div>
      </div>
    </SidebarInset>
  );
}

function Message({
  title,
  children,
  onClose,
}: {
  readonly title: string;
  readonly children: ReactNode;
  readonly onClose: () => void;
}) {
  return (
    <div className="mx-auto flex max-w-xl flex-col items-start gap-6 px-6 pt-16">
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        <p className="text-muted-foreground">{children}</p>
      </div>
      <Button onClick={onClose}>
        <T>Close</T>
      </Button>
    </div>
  );
}

function SetupElsewhere({ environmentId, onClose }: Pick<PageProps, "environmentId" | "onClose">) {
  const gt = useGT();
  const label = useEnvironmentLabel(environmentId);
  return (
    <Message title={gt`Do this on the computer itself`} onClose={onClose}>
      {label
        ? gt`The system asks its questions on the screen of ${{ label }}. Open the Fox desktop app there, then Settings, Computer control, and press Set up.`
        : gt`The system asks its questions on that computer's screen. Open the Fox desktop app there, then Settings, Computer control, and press Set up.`}
    </Message>
  );
}

/** Read again and again: the person answers for the microphone in another window. */
const COMPUTER_REFRESH_MS = 1_500;

function useDesktopComputer() {
  const [computer, setComputer] = useState<DesktopComputerSetup | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the desktop app: macOS does not report a changed permission
  useEffect(() => {
    let disposed = false;
    const read = () =>
      void window.desktopBridge
        ?.readComputerSetup?.()
        .then((value) => {
          if (!disposed) setComputer(value);
        })
        .catch(() => undefined);
    read();
    const timer = window.setInterval(read, COMPUTER_REFRESH_MS);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, []);
  return computer;
}

const runOnDesktop = async (action: DesktopComputerSetupAction) =>
  (await window.desktopBridge?.runComputerSetup?.(action).catch(() => false)) === true;

function SetupHere({ environmentId, step, from, onTryPrompt, onClose }: PageProps) {
  const gt = useGT();
  const status = useEnvironmentQuery(
    computerControlEnvironment.status({ environmentId, input: {} }),
  );
  const { refresh } = status;
  const computer = useDesktopComputer();
  const choice = useAudioChoice();
  const notificationMode = useClientSettings((settings) => settings.notificationMode);
  const runningChats = useAtomValue(runningThreadCountAtom(environmentId));
  const turnOn = useTurnOnComputerControlHere();
  const request = useAtomCommand(computerControlEnvironment.requestPermission);
  const test = useAtomCommand(computerControlEnvironment.test);
  const [resumed] = useState(readComputerSetupInProgress);
  const restarted =
    resumed?.asked === true && resumed.environmentId === environmentId && resumed.step === step;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window focus listener: the person comes back from System Settings with a new answer
  useEffect(() => {
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);
  const turnOnNotifications = async () => {
    if (hasDesktopNotifications(notificationMode)) return;
    await updateClientSettings({
      notificationMode: notificationMode === "sound" ? "notifications-and-sound" : "notifications",
    });
  };
  const onStep = useStableCallback((open: ComputerSetupStep | null, asked: boolean) =>
    saveComputerSetupInProgress(open === null ? null : { environmentId, step: open, from, asked }),
  );

  if (status.data === null || (computer === null && window.desktopBridge?.readComputerSetup)) {
    return status.error ? (
      <Message title={gt`Could not check permissions`} onClose={onClose}>
        {status.error}
      </Message>
    ) : null;
  }
  if (status.data.availability !== "ready") {
    return (
      <Message title={gt`Not available on this computer`} onClose={onClose}>
        {status.data.availability === "no-desktop-app"
          ? gt`Computer control needs the desktop app running on the computer that agents control.`
          : gt`This version cannot control this computer. It works on macOS and Linux.`}
      </Message>
    );
  }
  return (
    <ComputerSetup
      status={status.data}
      computer={computer}
      dictation={choice !== null && choice !== "off"}
      runningChats={runningChats}
      startAt={step}
      restarted={restarted}
      onStep={onStep}
      onTryPrompt={onTryPrompt}
      onClose={onClose}
      actions={{
        approve: async () => {
          const result = await turnOn(environmentId);
          refresh();
          return result._tag === "Success" ? null : squashAtomCommandFailure(result);
        },
        help: async (permission, help) => {
          const result = await request({ environmentId, input: { permission, help } });
          refresh();
          return result._tag === "Success" ? null : squashAtomCommandFailure(result);
        },
        run: runOnDesktop,
        tryNotifications: async () => {
          // On Linux this is "denied" while no notification service answers, and a send would hang.
          if (Notification.permission === "denied") return false;
          if (!(await runOnDesktop("test-notification"))) return false;
          await turnOnNotifications();
          return true;
        },
        turnOnNotifications,
        test: async () => {
          if (!(await runOnDesktop("show-test-window"))) return null;
          const result = await test({ environmentId, input: {} });
          return result._tag === "Success" ? result.value.title : null;
        },
      }}
    />
  );
}
