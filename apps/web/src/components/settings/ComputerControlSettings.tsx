import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ComputerControlStatus,
  ComputerPermissionHelp,
  ComputerPermissionId,
} from "@t3tools/contracts/computerControl";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { msg, T, useGT, useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { computerControlEnvironment } from "../../state/computerControl";
import { localEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useSuperAgentOn } from "../../state/superAgent";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { readComputerSetupInProgress, saveComputerSetupInProgress } from "./computerSetupProgress";
import { ScopedSwitch } from "./ScopedSwitch";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const CODEX = ProviderDriverKind.make("codex");

interface PermissionCopy {
  readonly title: string;
  readonly instruction: string;
  /** Linux asks again on a click. macOS asks once, so its buttons lead to System Settings. */
  readonly action?: string;
}

/** Apple's own page names, which the user has to find in System Settings. */
function macPermission(id: ComputerPermissionId, systemVersion = "0"): PermissionCopy {
  const [major = 0, minor = 0] = systemVersion.split(".").map(Number);
  if (id === "screen_recording") {
    return {
      title: major < 15 ? msg("Screen Recording") : msg("Screen & System Audio Recording"),
      instruction: msg("Switch on Fox in the list. This lets agents take pictures of windows."),
    };
  }
  if (major > 27 || (major === 27 && minor >= 3)) {
    return {
      title: msg("System & App Protection Override"),
      instruction: msg(
        "Press + and add Fox, then press Override System Protections, not Choose Apps. This lets agents read windows, click and type.",
      ),
    };
  }
  return {
    title: major < 27 ? msg("Accessibility") : msg("Device Control and Data Access"),
    instruction: msg("Switch on Fox in the list. This lets agents read windows, click and type."),
  };
}

const LINUX_PERMISSIONS: Record<ComputerPermissionId, PermissionCopy> = {
  accessibility: {
    title: msg("Read apps"),
    instruction: msg(
      "Lets agents read windows and press buttons. Restart apps that were already open.",
    ),
    action: msg("Turn on app reading"),
  },
  screen_recording: {
    title: msg("Take pictures of windows"),
    instruction: msg("Installs a small helper that your desktop allows to capture windows."),
    action: msg("Install capture helper"),
  },
  input: {
    title: msg("Use the pointer and keyboard"),
    instruction: msg("Your desktop asks you to allow remote control. It remembers your answer."),
    action: msg("Ask for permission"),
  },
};

export function ComputerControlSettingsPanel() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const { environment: selected } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const connected = selected?.connection.phase === "connected" && selected.serverConfig !== null;
  const environmentId = connected ? selected.environmentId : null;
  const turnOn = useAtomCommand(computerControlEnvironment.turnOn);
  const canChange = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const [asking, setAsking] = useState(false);
  const [guided, setGuided] = useState(readComputerSetupInProgress);
  const [answer, setAnswer] = useState<ComputerControlStatus | null>(null);
  const superAgentOn = useSuperAgentOn(environmentId);
  const ask =
    environmentId && canChange
      ? () => {
          setAsking(true);
          void turnOn({ environmentId, input: {} })
            .then((result) => {
              const status = result._tag === "Success" ? result.value : null;
              setAnswer(status);
              if (status?.approved) setGuided(environmentId);
            })
            .finally(() => setAsking(false));
        }
      : null;

  return (
    <SettingsPageContainer>
      <SettingsSection title={gt`Computer control`}>
        <SettingsRow
          {...searchableSetting("computer-control")}
          serverScoped
          settingKeys={["enableComputerControl"]}
          description={gt`Agents in threads with Full access can see the screen and use the apps on this environment's computer, without asking for each step. A window with a Stop button stays on that screen meanwhile. Chats that are already open get it with your next message.`}
          status={<ComputerControlAnswer asking={asking} answer={answer} />}
          control={
            <ScopedSwitch
              settingKeys={["enableComputerControl"]}
              checked={settings.enableComputerControl}
              disabled={asking || (!settings.enableComputerControl && ask === null)}
              aria-label={gt`Computer control`}
              onCheckedChange={(checked) =>
                checked ? ask?.() : updateSettings({ enableComputerControl: false })
              }
            />
          }
        />
      </SettingsSection>
      {environmentId && (settings.enableComputerControl || superAgentOn) ? (
        <ComputerControlState
          key={environmentId}
          environmentId={environmentId}
          guided={guided === environmentId}
          onGuide={() => setGuided(environmentId)}
          onApprove={asking ? null : ask}
        />
      ) : null}
    </SettingsPageContainer>
  );
}

/** What happens after the switch is pressed: the question, or why it stays off. */
export function ComputerControlAnswer({
  asking,
  answer,
}: {
  asking: boolean;
  answer: ComputerControlStatus | null;
}) {
  const gt = useGT();
  if (asking) {
    return (
      <span role="status">{gt`Answer the question in the desktop app on that computer.`}</span>
    );
  }
  if (answer?.availability !== "no-desktop-app") return null;
  return (
    <span role="status">{gt`Computer control needs the desktop app running on the computer that agents control.`}</span>
  );
}

function ComputerControlState({
  environmentId,
  guided,
  onGuide,
  onApprove,
}: {
  environmentId: EnvironmentId;
  guided: boolean;
  onGuide: () => void;
  onApprove: (() => void) | null;
}) {
  const status = useEnvironmentQuery(
    computerControlEnvironment.status({ environmentId, input: {} }),
  );
  const { refresh } = status;
  const { ownComputerControl } = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const stop = useAtomCommand(computerControlEnvironment.stop);
  const request = useAtomCommand(computerControlEnvironment.requestPermission);
  const superAgentOn = useSuperAgentOn(environmentId);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync, react/exhaustive-effect-dependencies -- the server's answer changes with the mode, and the server does not push it
  useEffect(() => refresh(), [refresh, superAgentOn]);
  const canStop = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canChange = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const isLocal = useAtomValue(localEnvironmentIdAtom) === environmentId;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window focus listener: the user comes back from System Settings with a new answer
  useEffect(() => {
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);
  return (
    <ComputerControlStatusSections
      status={status.data}
      error={status.error}
      guided={guided}
      onGuide={onGuide}
      onProgress={isLocal ? (open) => saveComputerSetupInProgress(environmentId, open) : undefined}
      onRetry={refresh}
      onApprove={onApprove}
      codexUsesOwn={ownComputerControl.includes(CODEX)}
      onCodexUsesOwn={
        canChange
          ? (own) =>
              updateSettings({
                ownComputerControl: [
                  ...ownComputerControl.filter((driver) => driver !== CODEX),
                  ...(own ? [CODEX] : []),
                ],
              })
          : null
      }
      onStop={canStop ? () => void stop({ environmentId, input: {} }).then(refresh) : null}
      onHelp={
        canChange
          ? async (permission, help) => {
              const result = await request({ environmentId, input: { permission, help } });
              refresh();
              if (result._tag === "Success") return null;
              return squashAtomCommandFailure(result);
            }
          : null
      }
    />
  );
}

export function ComputerControlStatusSections({
  status,
  error,
  guided,
  onGuide,
  onProgress,
  onRetry,
  onApprove,
  codexUsesOwn,
  onCodexUsesOwn,
  onStop,
  onHelp,
}: {
  status: ComputerControlStatus | null;
  error: string | null;
  /** The user has started the setup, so each missing permission is asked for in turn. */
  guided: boolean;
  onGuide: () => void;
  /** Called with whether a step is open, so that the setup goes on after a restart. */
  onProgress?: ((open: boolean) => void) | undefined;
  onRetry: () => void;
  /** Null while the desktop app asks, or when this connection may not change settings. */
  onApprove: (() => void) | null;
  codexUsesOwn: boolean;
  /** Null when this connection may not change settings. */
  onCodexUsesOwn: ((own: boolean) => void) | null;
  /** Null when this connection may not stop agents. */
  onStop: (() => void) | null;
  /** Null when this connection may not change settings. Resolves to what went wrong. */
  onHelp: HelpWithPermission | null;
}) {
  const gt = useGT();
  if (status === null) {
    return (
      <SettingsSection title={gt`Permissions`}>
        <SettingsRow
          title={error ? gt`Could not check permissions` : gt`Checking permissions…`}
          description={error}
          control={
            error ? (
              <Button size="sm" variant="outline" onClick={onRetry}>
                <T>Try again</T>
              </Button>
            ) : null
          }
        />
      </SettingsSection>
    );
  }
  if (status.availability !== "ready") {
    return (
      <SettingsSection title={gt`Permissions`}>
        <SettingsRow
          title={gt`Not available on this environment`}
          description={
            status.availability === "no-desktop-app"
              ? gt`Computer control needs the desktop app running on the computer that agents control.`
              : gt`This version cannot control this computer. It works on macOS and Linux.`
          }
        />
      </SettingsSection>
    );
  }
  return (
    <>
      {status.approved ? null : (
        <SettingsSection title={gt`Not on yet`}>
          <SettingsRow
            title={gt`Needs your answer in the desktop app`}
            description={gt`The setting is on, but nobody has allowed it in the desktop app on this environment's computer. Agents cannot use the computer until then.`}
            control={
              <Button
                size="sm"
                variant="outline"
                disabled={onApprove === null}
                onClick={() => onApprove?.()}
              >
                <T>Ask in the desktop app</T>
              </Button>
            }
          />
        </SettingsSection>
      )}
      {status.controller ? (
        <SettingsSection title={gt`Now`}>
          <SettingsRow
            title={
              status.controller.app === undefined
                ? gt`Fox is controlling this computer`
                : gt`Fox is controlling ${{ app: status.controller.app }}`
            }
            description={status.controller.title}
            control={
              <Button
                size="sm"
                variant="destructive"
                disabled={onStop === null}
                onClick={() => onStop?.()}
              >
                <T>Stop</T>
              </Button>
            }
          />
        </SettingsSection>
      ) : null}
      {status.approved ? (
        <SetupSteps
          status={status}
          guided={guided}
          onGuide={onGuide}
          onProgress={onProgress}
          onHelp={onHelp}
        />
      ) : null}
      {status.platform === "darwin" ? (
        <SettingsSection title={gt`Agents with their own computer use`}>
          <SettingsRow
            title={gt`Codex`}
            description={
              codexUsesOwn
                ? gt`Codex uses its own computer control, and Fox does not offer its tools to Codex. Fox's Stop button does not stop it: press Stop in the chat instead.`
                : gt`Codex uses Fox's computer control in threads with Full access, so Fox's Stop button always works. Codex's own stays off meanwhile. Your Codex settings do not change.`
            }
            control={
              <Select
                value={codexUsesOwn ? "own" : "fox"}
                disabled={onCodexUsesOwn === null}
                onValueChange={(value) => onCodexUsesOwn?.(value === "own")}
              >
                <SelectTrigger size="sm" aria-label={gt`Computer control for Codex`}>
                  <SelectValue>{codexUsesOwn ? gt`Codex's own` : "Fox"}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="fox">Fox</SelectItem>
                  <SelectItem value="own">{gt`Codex's own`}</SelectItem>
                </SelectPopup>
              </Select>
            }
          />
        </SettingsSection>
      ) : null}
    </>
  );
}

type HelpWithPermission = (
  permission: ComputerPermissionId,
  help: ComputerPermissionHelp,
) => Promise<unknown>;

function SetupSteps({
  status: { permissions, platform, systemVersion },
  guided,
  onGuide,
  onProgress,
  onHelp,
}: {
  status: ComputerControlStatus;
  guided: boolean;
  onGuide: () => void;
  onProgress: ((open: boolean) => void) | undefined;
  onHelp: HelpWithPermission | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [failure, setFailure] = useState<{ permission: ComputerPermissionId; cause: unknown }>();
  const [pending, setPending] = useState(false);
  const isMac = platform === "darwin";
  const current = permissions.find(({ granted }) => !granted)?.id;
  const active = guided && onHelp !== null ? current : undefined;

  const help = (permission: ComputerPermissionId, kind: ComputerPermissionHelp) => {
    setPending(true);
    setFailure(undefined);
    void onHelp?.(permission, kind)
      .then((cause) => setFailure(cause === null ? undefined : { permission, cause }))
      .finally(() => setPending(false));
  };
  const asked = useRef<ComputerPermissionId>(undefined);
  const askOnce = useStableCallback((permission: ComputerPermissionId) => {
    if (asked.current === permission) return;
    asked.current = permission;
    help(permission, "ask");
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the system for the next permission once it reports the last one as allowed
  useEffect(() => {
    if (active !== undefined) askOnce(active);
  }, [active, askOnce]);

  const reportProgress = useStableCallback((open: boolean) => onProgress?.(open));
  const isOpen = active !== undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- macOS quits Fox after some answers, so an open step stays in storage until it is done or left
  useEffect(() => {
    reportProgress(isOpen);
    return () => reportProgress(false);
  }, [isOpen, reportProgress]);

  return (
    <SettingsSection title={gt`Permissions`}>
      {current === undefined ? (
        <SettingsRow
          title={
            isMac
              ? gt`All set. Fox can control this Mac`
              : gt`All set. Fox can control this computer`
          }
        />
      ) : null}
      {permissions.map(({ id, granted, detail }, index) => {
        const copy = isMac ? macPermission(id, systemVersion) : LINUX_PERMISSIONS[id];
        const name = messages(copy.title);
        const isCurrent = id === current;
        return (
          <SettingsRow
            key={id}
            title={
              current === undefined
                ? name
                : gt`Step ${{ step: index + 1 }} of ${{ total: permissions.length }}: ${{ name }}`
            }
            description={isCurrent ? messages(copy.instruction) : undefined}
            status={
              <span role="status">
                {granted ? gt`Allowed` : isCurrent ? gt`Not allowed yet` : gt`Comes next`}
                {detail ? `. ${detail}` : null}
                {failure?.permission === id
                  ? `. ${errorDisplayMessage(failure.cause, messages) ?? gt`Could not ask for this permission.`}`
                  : null}
              </span>
            }
            control={
              !isCurrent ? null : !guided ? (
                <Button size="sm" disabled={onHelp === null} onClick={onGuide}>
                  <T>Set up</T>
                </Button>
              ) : copy.action !== undefined ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={onHelp === null || pending}
                  onClick={() => help(id, "ask")}
                >
                  {messages(copy.action)}
                </Button>
              ) : (
                <div className="flex flex-wrap justify-end gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={onHelp === null}
                    onClick={() => help(id, "settings")}
                  >
                    <T>Open System Settings</T>
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={onHelp === null}
                    onClick={() => help(id, "finder")}
                  >
                    <T>Show Fox in Finder</T>
                  </Button>
                </div>
              )
            }
          >
            {isCurrent && guided && isMac ? (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>
                  <T>
                    Fox is not in the list? Drag it there from Finder. Already switched on? Fox may
                    have to restart, and then goes on here.
                  </T>
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={onHelp === null}
                  onClick={() => help(id, "restart")}
                >
                  <T>Restart Fox</T>
                </Button>
              </div>
            ) : null}
          </SettingsRow>
        );
      })}
    </SettingsSection>
  );
}
