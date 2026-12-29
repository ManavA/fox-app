import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ComputerControlStatus } from "@t3tools/contracts/computerControl";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { useEffect, useState } from "react";

import { isElectron } from "../../env";
import { computerControlEnvironment } from "../../state/computerControl";
import { localEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useSuperAgentOn } from "../../state/superAgent";
import { useAtomCommand } from "../../state/use-atom-command";
import { computerPermissionCopy } from "../onboarding/computerPermissionCopy";
import {
  macPermissionCount,
  openMacPermissionCard,
  useMacPermissionCard,
  useServiceRuns,
  useTurnOnComputerControlHere,
} from "../onboarding/useMacPermissions";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { ScopedSwitch } from "./ScopedSwitch";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

type MacCard = Pick<
  NonNullable<ReturnType<typeof useMacPermissionCard>>,
  "status" | "action" | "isReady"
>;

const CODEX = ProviderDriverKind.make("codex");

export function ComputerControlSettingsPanel() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const { environment: selected } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const connected = selected?.connection.phase === "connected" && selected.serverConfig !== null;
  const environmentId = connected ? selected.environmentId : null;
  const turnOn = useAtomCommand(computerControlEnvironment.turnOn);
  const turnOnHere = useTurnOnComputerControlHere();
  const canChange = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const [asking, setAsking] = useState(false);
  const isHere = useAtomValue(localEnvironmentIdAtom) === environmentId && isElectron;
  const macCard = useMacPermissionCard(isHere && canChange ? environmentId : null);
  const navigate = useNavigate();
  const openSetup = (machine: EnvironmentId) =>
    void navigate({ to: "/setup/computer", search: { machine, from: "settings" } });
  const [answer, setAnswer] = useState<ComputerControlStatus | null>(null);
  const superAgentOn = useSuperAgentOn(environmentId);
  const serviceRuns = useServiceRuns(isHere);
  const ask =
    environmentId && canChange
      ? () => {
          setAsking(true);
          void (isHere ? turnOnHere(environmentId) : turnOn({ environmentId, input: {} }))
            .then((result) => {
              const status = result._tag === "Success" ? result.value : null;
              setAnswer(serviceRuns ? null : status);
              if (
                isHere &&
                status?.platform === "linux" &&
                status.approved &&
                status.permissions.some(({ granted }) => !granted)
              )
                openSetup(environmentId);
              if (status?.approved && macCard && macPermissionCount(macCard.status).next !== null)
                void macCard.action.run();
            })
            .finally(() => setAsking(false));
        }
      : null;

  return (
    <SettingsPageContainer>
      <SettingsSection title={gt`Computer control`} hideTitle>
        <SettingsRow
          {...searchableSetting("computer-control")}
          serverScoped
          settingKeys={["enableComputerControl"]}
          description={gt`Agents with Full access can use the screen and apps. Use Stop on that computer to end access. Open chats pick up changes on the next message.`}
          status={<ComputerControlAnswer asking={asking && !isHere} answer={answer} />}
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
          macCard={macCard}
          isHere={isHere}
          waits={serviceRuns}
          onSetUp={() => openSetup(environmentId)}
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
  isHere,
  waits,
  macCard,
  onSetUp,
  onApprove,
}: {
  environmentId: EnvironmentId;
  isHere: boolean;
  waits: boolean;
  macCard: MacCard | null;
  onSetUp: () => void;
  onApprove: (() => void) | null;
}) {
  const status = useEnvironmentQuery(
    computerControlEnvironment.status({ environmentId, input: {} }),
  );
  const { refresh } = status;
  const { ownComputerControl } = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const stop = useAtomCommand(computerControlEnvironment.stop);
  const superAgentOn = useSuperAgentOn(environmentId);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync, react/exhaustive-effect-dependencies -- the server's answer changes with the mode, and the server does not push it
  useEffect(() => refresh(), [refresh, superAgentOn]);
  const canStop = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canChange = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window focus listener: the user comes back from System Settings with a new answer
  useEffect(() => {
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);
  return (
    <ComputerControlStatusSections
      status={status.data}
      waits={waits}
      macCard={macCard}
      error={status.error}
      onSetUp={
        isHere && canChange
          ? status.data?.platform === "darwin"
            ? () => void openMacPermissionCard(null)
            : onSetUp
          : null
      }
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
    />
  );
}

export function ComputerControlStatusSections({
  status,
  waits = false,
  macCard = null,
  error,
  onSetUp,
  onRetry,
  onApprove,
  codexUsesOwn,
  onCodexUsesOwn,
  onStop,
}: {
  status: ComputerControlStatus | null;
  /** The background service still runs on this computer, and ends once nothing runs in it. */
  waits?: boolean;
  macCard?: MacCard | null;
  error: string | null;
  /** Opens the guided setup. Null on another device, where the system asks nothing. */
  onSetUp: (() => void) | null;
  onRetry: () => void;
  /** Null while the desktop app asks, or when this connection may not change settings. */
  onApprove: (() => void) | null;
  codexUsesOwn: boolean;
  /** Null when this connection may not change settings. */
  onCodexUsesOwn: ((own: boolean) => void) | null;
  /** Null when this connection may not stop agents. */
  onStop: (() => void) | null;
}) {
  const gt = useGT();
  if (macCard && status === null) {
    return <PermissionList status={null} onSetUp={null} macCard={macCard} />;
  }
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
    return <PermissionList status={status} waits={waits} onSetUp={null} macCard={macCard} />;
  }
  return (
    <>
      {status.approved || macCard ? null : (
        <SettingsSection title={gt`Not on yet`}>
          <SettingsRow
            title={onSetUp ? gt`Needs your answer` : gt`Needs your answer in the desktop app`}
            description={
              onSetUp
                ? gt`The setting is on, but nobody has allowed it on this computer yet. Agents in threads with Full access can then see the screen and use your apps without asking for each step.`
                : gt`The setting is on, but nobody has allowed it in the desktop app on this environment's computer. Agents cannot use the computer until then.`
            }
            control={
              <Button
                size="sm"
                variant="outline"
                disabled={onApprove === null}
                onClick={() => onApprove?.()}
              >
                {onSetUp ? gt`Turn on computer control` : gt`Ask in the desktop app`}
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
      {status.approved || macCard ? (
        <PermissionList status={status} onSetUp={onSetUp} macCard={macCard} />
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

function PermissionList({
  status,
  waits = false,
  onSetUp,
  macCard,
}: {
  status: ComputerControlStatus | null;
  waits?: boolean;
  onSetUp: (() => void) | null;
  macCard: MacCard | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const unavailable = status !== null && status.availability !== "ready";
  const platform = status?.platform ?? "darwin";
  const cardPermissions = macCard?.status.permissions ?? [];
  const permissions =
    status?.availability === "ready"
      ? status.permissions
      : cardPermissions.flatMap<ComputerControlStatus["permissions"][number]>(({ id, granted }) => {
          if (id === "accessibility") return [{ id: "accessibility" as const, granted }];
          if (id === "screen-recording") return [{ id: "screen_recording" as const, granted }];
          return [];
        });
  const disk = cardPermissions.find(({ id }) => id === "full-disk-access");
  const isComplete =
    !unavailable &&
    (status?.approved ?? macCard?.isReady) &&
    permissions.every(({ granted }) => granted) &&
    cardPermissions.every(({ granted, optional }) => granted || optional);
  return (
    <SettingsSection title={gt`Permissions`}>
      <SettingsRow
        title={
          unavailable
            ? waits
              ? gt`Waiting for running work`
              : gt`Not available on this environment`
            : !isComplete
              ? gt`Something is missing`
              : platform === "darwin"
                ? gt`All set. Fox can control this Mac`
                : gt`All set. Fox can control this computer`
        }
        description={
          unavailable
            ? waits
              ? gt`Computer control starts once no agent or terminal is running.`
              : status.availability === "no-desktop-app"
                ? gt`Computer control needs the desktop app running on the computer that agents control.`
                : gt`This version cannot control this computer. It works on macOS and Linux.`
            : isComplete
              ? status?.untilQuit
                ? gt`It turns off when Fox closes, because this computer has no keyring where Fox can keep your permission safely.`
                : undefined
              : macCard
                ? undefined
                : onSetUp === null
                  ? gt`Set it up on the computer itself: open the Fox desktop app there and come to this page.`
                  : gt`Fox leads you through each step and shows what to press.`
        }
        control={
          macCard ? (
            <Button
              size="sm"
              variant={isComplete ? "outline" : "default"}
              onClick={() =>
                void (unavailable ? openMacPermissionCard(null) : macCard.action.run())
              }
            >
              {unavailable ? gt`Show` : isComplete ? gt`Check again` : macCard.action.label}
            </Button>
          ) : onSetUp === null ? null : (
            <Button size="sm" variant={isComplete ? "outline" : "default"} onClick={onSetUp}>
              {isComplete ? gt`Check again` : gt`Set up`}
            </Button>
          )
        }
      />
      {permissions.map(({ id, granted, ...permission }) => {
        const copy = computerPermissionCopy(platform, id, status?.systemVersion);
        const detail = "detail" in permission ? permission.detail : undefined;
        return (
          <SettingsRow
            key={id}
            title={messages(copy.title)}
            description={messages(copy.purpose)}
            status={
              <span role="status">
                {granted ? gt`Allowed` : gt`Not allowed yet`}
                {detail ? `. ${detail}` : null}
              </span>
            }
          />
        );
      })}
      {disk ? (
        <SettingsRow
          title={gt`Full Disk Access`}
          status={<span role="status">{disk.granted ? gt`Allowed` : gt`Not allowed yet`}</span>}
        />
      ) : null}
    </SettingsSection>
  );
}
