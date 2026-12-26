import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ComputerControlStatus,
  ComputerPermission,
  ComputerPermissionId,
} from "@t3tools/contracts/computerControl";
import { msg, T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { computerControlEnvironment } from "../../state/computerControl";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { ScopedSwitch } from "./ScopedSwitch";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const MAC_SCREEN_RECORDING = [
  msg("Screen Recording"),
  msg("Lets agents take pictures of windows."),
  msg("Open Screen Recording settings"),
] as const;
/** Apple's own names for this permission, which the user has to find in System Settings. */
function macAccessibility(systemVersion = "0"): readonly [string, string, string] {
  const [major = 0, minor = 0] = systemVersion.split(".").map(Number);
  if (major < 27) {
    return [
      msg("Accessibility"),
      msg("Lets agents read windows, click and type."),
      msg("Open Accessibility settings"),
    ];
  }
  if (major === 27 && minor < 3) {
    return [
      msg("Device Control and Data Access"),
      msg("Lets agents read windows, click and type. Turn on Fox in the list that opens."),
      msg("Open Device Control and Data Access"),
    ];
  }
  return [
    msg("System & App Protection Override"),
    msg(
      "Lets agents read windows, click and type. In Privacy & Security, open System & App Protection Override, press + and add Fox. Then press Override System Protections, not Choose Apps.",
    ),
    msg("Open Privacy & Security"),
  ];
}
const LINUX_PERMISSIONS: Record<ComputerPermissionId, readonly [string, string, string]> = {
  accessibility: [
    msg("Read apps"),
    msg("Lets agents read windows and press buttons. Restart apps that were already open."),
    msg("Turn on app reading"),
  ],
  screen_recording: [
    msg("Take pictures of windows"),
    msg("Installs a small helper that your desktop allows to capture windows."),
    msg("Install capture helper"),
  ],
  input: [
    msg("Use the pointer and keyboard"),
    msg("Your desktop asks you to allow remote control. It remembers your answer."),
    msg("Ask for permission"),
  ],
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
  const [answer, setAnswer] = useState<ComputerControlStatus | null>(null);
  const ask =
    environmentId && canChange
      ? () => {
          setAsking(true);
          void turnOn({ environmentId, input: {} })
            .then((result) => setAnswer(result._tag === "Success" ? result.value : null))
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
          description={gt`Agents in threads with Full access can see the screen and use the apps on this environment's computer, without asking for each step. A window with a Stop button stays on that screen meanwhile. Applies when an agent session next starts.`}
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
      {environmentId && settings.enableComputerControl ? (
        <ComputerControlState environmentId={environmentId} onApprove={asking ? null : ask} />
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
  onApprove,
}: {
  environmentId: EnvironmentId;
  onApprove: (() => void) | null;
}) {
  const status = useEnvironmentQuery(
    computerControlEnvironment.status({ environmentId, input: {} }),
  );
  const stop = useAtomCommand(computerControlEnvironment.stop);
  const request = useAtomCommand(computerControlEnvironment.requestPermission);
  const canStop = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canChange = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  return (
    <ComputerControlStatusSections
      status={status.data}
      error={status.error}
      onRetry={status.refresh}
      onApprove={onApprove}
      onStop={canStop ? () => void stop({ environmentId, input: {} }).then(status.refresh) : null}
      onRequest={
        canChange
          ? (permission) =>
              request({ environmentId, input: { permission } }).then(() => status.refresh())
          : null
      }
    />
  );
}

export function ComputerControlStatusSections({
  status,
  error,
  onRetry,
  onApprove,
  onStop,
  onRequest,
}: {
  status: ComputerControlStatus | null;
  error: string | null;
  onRetry: () => void;
  /** Null while the desktop app asks, or when this connection may not change settings. */
  onApprove: (() => void) | null;
  /** Null when this connection may not stop agents. */
  onStop: (() => void) | null;
  /** Null when this connection may not change settings. */
  onRequest: ((permission: ComputerPermissionId) => Promise<void>) | null;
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
            title={gt`An agent is controlling this computer`}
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
      <SettingsSection title={gt`Permissions`}>
        {status.permissions.map((permission) => (
          <PermissionRow
            key={permission.id}
            platform={status.platform}
            systemVersion={status.systemVersion}
            permission={permission}
            onRequest={onRequest}
          />
        ))}
      </SettingsSection>
      {status.platform === "darwin" ? (
        <SettingsSection title={gt`Agents with their own computer use`}>
          <SettingsRow
            title={gt`Codex uses Fox's computer control`}
            description={gt`In threads with Full access, Codex's own Computer Use plugins stay off while computer control is on here, so that the Stop button always works. Your Codex settings do not change. In all other threads, and when computer control is off, Codex uses its own.`}
          />
        </SettingsSection>
      ) : null}
    </>
  );
}

function PermissionRow({
  platform,
  systemVersion,
  permission,
  onRequest,
}: {
  platform: string;
  systemVersion: string | undefined;
  permission: ComputerPermission;
  onRequest: ((permission: ComputerPermissionId) => Promise<void>) | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [pending, setPending] = useState(false);
  const [title, description, action] =
    platform !== "darwin"
      ? LINUX_PERMISSIONS[permission.id]
      : permission.id === "screen_recording"
        ? MAC_SCREEN_RECORDING
        : macAccessibility(systemVersion);

  return (
    <SettingsRow
      title={messages(title)}
      description={messages(description)}
      status={
        <span role="status">
          {permission.granted ? gt`Allowed` : gt`Not allowed yet`}
          {permission.detail ? `. ${permission.detail}` : null}
        </span>
      }
      control={
        permission.granted ? null : (
          <Button
            size="sm"
            variant="outline"
            disabled={onRequest === null || pending}
            onClick={() => {
              setPending(true);
              void onRequest?.(permission.id).finally(() => setPending(false));
            }}
          >
            {messages(action)}
          </Button>
        )
      }
    />
  );
}
