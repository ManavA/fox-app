import {
  DEFAULT_CHAT_VIEW,
  isDefaultChatView,
  projectOrderPatch,
} from "@t3tools/client-runtime/state/chat-view";
import { ChatViewSettingsRows } from "./ChatViewSettingsRows";
import { changedAlertModeLabels } from "../../alertSettings";
import { PinnedWorkspacePane } from "@t3tools/contracts/settings";
import { WORKSPACE_SPLIT_PANES } from "../../workspace/SplitMenu";
import { resolveAtUsageLimit } from "@t3tools/contracts/settings";
import { CHAT_DETAIL_LABELS } from "../chat/chatDetailLabels";
import { scopedIdleCompaction } from "@t3tools/client-runtime/provider-advanced";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";

import { useAtomValue } from "@effect/atom-react";
import { NotificationSettings } from "./NotificationSettings";
import { PhoneAlertsSettings } from "./PhoneAlertsSettings";
import { TelemetrySettings } from "./TelemetrySettings";
import { SidebarNavigationSettings } from "./SidebarNavigationSettings";
import { useHiddenNavigationEntries } from "../../hooks/useHiddenNavigationEntries";
import { SampleActions } from "../tour/SampleActions";
import { SuperAgentSettings } from "../superAgent/SuperAgent";
import {
  DEFAULT_RESIZE_IMAGE_ATTACHMENTS,
  useResizeImageAttachments,
} from "../../hooks/useResizeImageAttachments";
import { PRIVACY_POLICY_URL } from "../../legalLinks";
import { CheckIcon } from "lucide-react";
import { msg, T, useGT, useMessages, plural, part, type Msg } from "gt-react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";
import type {
  DesktopUpdateChannel,
  DesktopUpdatePreferences,
  DesktopUpdateState,
} from "@t3tools/contracts/ipc";
import { ProviderDriverKind, type ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  AgentFeedbackMode,
  IDLE_COMPACTION_MODES,
  globalIdleCompaction,
  DEFAULT_ALERT_MODES,
  DEFAULT_UNIFIED_SETTINGS,
  MAX_SIDEBAR_AUTO_SETTLE_AFTER_DAYS,
  MIN_SIDEBAR_AUTO_SETTLE_AFTER_DAYS,
  SidebarProjectSortOrder,
  ScreenReaderAnnouncements,
  ChatDetail,
  ToolCallVisibility,
  type IdleCompactionMode,
  type SidebarProjectGroupingMode,
  type DiffLayout,
  type ResponseStreamingMode,
  type QuitConfirmationMode,
} from "@t3tools/contracts/settings";
import { FOX_THEME_ID } from "@t3tools/shared/themePalettes";
import {
  managedUpdatesDenial,
  managedUpdatesMessage,
} from "@t3tools/client-runtime/contract-labels";
import { desktopUpdateChannelOf } from "@t3tools/shared/cliRelease";
import { FOX_RELEASES_PAGE_URL, FOX_RELEASES_PUBLISHED } from "@t3tools/shared/foxReleases";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { resolvePastedPath } from "@t3tools/shared/path";
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import { HOSTED_APP_CHANNEL, HOSTED_APP_CHANNEL_LABEL } from "../../branding";
import { AboutVersionTitle } from "./AboutVersionTitle";
import { CliCommandSettingsRow } from "./CliCommandSettingsRow";
import { MobileAppSettingsRow } from "./MobileAppSettingsRow";
import {
  canCheckForUpdate,
  getDesktopUpdateButtonTooltip,
  getDesktopUpdateDisabledReason,
  getDesktopUpdateReleaseUrl,
  isDesktopUpdateButtonDisabled,
  manualUpdateGuidance,
  resolveDesktopUpdateButtonAction,
} from "../../components/desktopUpdate.logic";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { isElectron } from "../../env";
import { buildHostedChannelSelectionUrl, type HostedAppChannel } from "../../hostedPairing";
import {
  readAppearanceModePreference,
  readThemeHalves,
  readThemePreference,
  useTheme,
} from "../../hooks/useTheme";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";
import { useScopedModelDisabledReason } from "./useScopedModelAvailability";
import { useOptionalSettingsScope, useSettingsScope } from "./SettingsScopeContext";
import { localSidebarRowLayoutSetAt } from "../../hooks/useDefaultTheme";
import { ProjectDefaultsSettings } from "./ProjectDefaultsSettings";
import { ThreadTitleInstructionsSettings } from "./ThreadTitleInstructionsSettings";
import { SnoozePresetsRow, sameSnoozePresets } from "./SnoozePresetsSettings";
import { useDesktopUpdateState, useRunningAppVersion } from "../../state/desktopUpdate";
import { managedTelemetryOffMessage, usePrimaryManagedPolicy } from "../../state/managedPolicy";
import {
  getTextGenerationModelOptionsByInstance,
  resolveAppModelSelectionState,
  selectsPlanAgent,
} from "../../modelSelection";
import { useTextGenerationTargets } from "../../textGenerators";
import { ensureLocalApi, readLocalApi } from "../../localApi";
import { isDefaultSidebarRowLayout, resolveSidebarRowLayout } from "../sidebar/sidebarRowLayout";
import { isMacPlatform } from "../../lib/utils";
import {
  useEnvironmentProvidersIgnoringCheckedAt,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { EMPTY_SERVER_PROVIDERS } from "../../state/server";
import { Button } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import { Input } from "../ui/input";
import { DesktopUpdateTiming } from "../DesktopUpdateTiming";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { KeepTerminalsRow } from "./KeepTerminalsRow";
import { ScopedSwitch } from "./ScopedSwitch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  autoSettleDaysField,
  cancelAutoSettleDaysField,
  commitAutoSettleDaysField,
  editAutoSettleDaysField,
  failAutoSettleDaysField,
  getChangedBrowserSettingLabels,
  getChangedTypographySettingLabels,
  hasChangedBackgroundActivitySettings,
  isProjectGroupingEnabled,
  projectGroupingModeFromToggle,
  readLastEnabledProjectGroupingMode,
  rememberEnabledProjectGroupingMode,
  syncAutoSettleDaysField,
} from "./SettingsPanels.logic";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useSearchableSetting, useSettingsSubsection } from "./settingsSearch";
import { nativeLanguageName, SYSTEM_LANGUAGE } from "@t3tools/client-runtime/locales";
import { SUPPORTED_LOCALES } from "../../i18n/locales";
import { BackgroundActivitySettingsRow } from "./BackgroundActivitySettings";
import { QuitActionSetting } from "./QuitActionSetting";
import { SwarmLimitSettings } from "./SwarmLimitSettings";
import { AdvancedSettings } from "./AdvancedSettings";
import { PullRequestLinksOpenInAppSetting } from "./IntegrationsSettings";
import { StorageCleanupSections } from "./StorageSettings";
import { UpdateTrackSwitchDialog } from "./UpdateTrackSwitchDialog";
import { environmentIdsKey } from "~/state/environmentAtomList";
import { environmentSessionStatesAtom } from "~/state/session";
import { useCheckProviderUpdates } from "../ProviderUpdatesAction";
import { canUpdateServer } from "../ServerUpdateAction";
import { switchDesktopNow, WaitingUpdateText } from "../WaitingUpdate";
import { confirmAndInstallLocalUpdate, downloadLocalUpdate } from "../sidebar/SidebarUpdatePill";
import { useUpdateEverythingRun } from "../sidebar/updateEverythingRun";
import { awaitsTrackSwitch, channelSwitchLabel } from "../sidebar/updateEverything.logic";
import { isHostedByThisApp } from "../sidebar/useUpdateEverything";

const RESPONSE_STREAMING_MODE_LABELS: Record<ResponseStreamingMode, string> = {
  turn: msg("Wait for the full response"),
  paragraph: msg("Show finished paragraphs"),
};

const RESPONSE_STREAMING_MODE_DESCRIPTIONS: Record<ResponseStreamingMode, string> = {
  turn: msg("Text appears once the agent finishes its turn."),
  paragraph: msg("Each paragraph or code block appears as soon as it is complete."),
};

const SIDEBAR_PROJECT_SORT_ORDER_LABELS: Record<SidebarProjectSortOrder, string> = {
  updated_at: msg("Last user message"),
  created_at: msg("Created at"),
  manual: msg("Manual"),
};
const isSidebarProjectSortOrder = Schema.is(SidebarProjectSortOrder);

const TIMESTAMP_FORMAT_LABELS = {
  locale: msg("System default"),
  "12-hour": msg("12-hour"),
  "24-hour": msg("24-hour"),
};

const DIFF_LAYOUT_LABELS: Record<DiffLayout, string | Msg> = {
  stacked: msg({ context: "diff layout" })`Stacked`,
  split: msg({ context: "diff layout" })`Split`,
};

const QUIT_CONFIRMATION_MODE_LABELS: Record<QuitConfirmationMode, string> = {
  direct: msg("Direct"),
  hold: msg("Hold"),
  "double-click": msg("Double press"),
};

const DEFAULT_DRIVER_KIND = ProviderDriverKind.make("codex");
function UpdatePreferences({ state }: { readonly state: DesktopUpdateState }) {
  const setting = useSearchableSetting();
  const gt = useGT();
  const messages = useMessages();
  const change = (preferences: DesktopUpdatePreferences) =>
    void window.desktopBridge?.setUpdatePreferences?.(preferences).catch((error: unknown) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not change the update settings`,
          description: thrownErrorMessage(error, messages),
        }),
      );
    });
  return (
    <>
      {state.enabled ? (
        <SettingsRow
          {...setting("automatic-updates")}
          description={gt`You choose the time during the first day. After that, Fox installs the update by itself.`}
          control={
            <Select
              value={state.installPreference ?? "away"}
              onValueChange={(value) => {
                if (value === "away" || value === "quit") change({ installPreference: value });
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`Install updates automatically`}>
                <SelectValue>
                  {state.installPreference === "quit" ? gt`When I quit` : gt`When I am away`}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="away">{gt`When I am away`}</SelectItem>
                <SelectItem value="quit">{gt`When I quit`}</SelectItem>
              </SelectPopup>
            </Select>
          }
        />
      ) : null}
      {state.enabled &&
      state.schedule &&
      !state.schedule.required &&
      !state.schedule.mandatory &&
      state.schedule.countdownUntil === undefined ? (
        <SettingsRow
          title={gt`Postpone installation`}
          control={
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => change({ postpone: "hour" })}>
                <T>In 1 hour</T>
              </Button>
              <Button size="sm" variant="outline" onClick={() => change({ postpone: "tonight" })}>
                <T>Tonight</T>
              </Button>
            </div>
          }
        />
      ) : null}
      <SettingsRow
        {...setting("beta-versions")}
        description={gt`Get new versions early. They can have more bugs.`}
        control={
          <Switch
            checked={state.beta === true}
            onCheckedChange={(beta) => change({ beta })}
            aria-label={gt`Beta versions`}
          />
        }
      />
    </>
  );
}

function AboutVersionSection() {
  const setting = useSearchableSetting();
  const gt = useGT();
  const messages = useMessages();
  const updateState = useDesktopUpdateState();
  const appVersion = useRunningAppVersion();
  const [switchChannel, setSwitchChannel] = useState<DesktopUpdateChannel | null>(null);
  const [isUpdateActionPending, setIsUpdateActionPending] = useState(false);
  const { environments } = useEnvironments();
  const sessionStates = useAtomValue(
    environmentSessionStatesAtom(
      environmentIdsKey(environments.map(({ environmentId }) => environmentId)),
    ),
  );
  // A second run would replace the first run's progress and local download.
  const updateRun = useUpdateEverythingRun();
  const checkProviderUpdates = useCheckProviderUpdates();

  const hasDesktopBridge = typeof window !== "undefined" && Boolean(window.desktopBridge);
  const selectedUpdateChannel = updateState?.channel ?? "latest";
  // The desktop updates this machine, whose policy the primary environment reports.
  const primaryPolicy = usePrimaryManagedPolicy();
  const updatesDenial = hasDesktopBridge
    ? managedUpdatesDenial(primaryPolicy, messages)
    : undefined;
  const nightlyDeniedBy =
    hasDesktopBridge && primaryPolicy?.limits?.updates?.allowNightly === false
      ? primaryPolicy.organization
      : undefined;
  const selectedHostedAppChannel = hasDesktopBridge ? null : HOSTED_APP_CHANNEL;
  // A switch that failed part way leaves this app or a server on the other track.
  // With its updater off, a switch cannot move this app, so it is not counted.
  const appOffTrack =
    updateState?.enabled !== false && desktopUpdateChannelOf(appVersion) !== selectedUpdateChannel;
  const unswitchedMachines =
    (appOffTrack ? 1 : 0) +
    environments.filter(
      (environment, index) =>
        environment.connection.phase === "connected" &&
        canUpdateServer(sessionStates[index]!) &&
        awaitsTrackSwitch(
          {
            serverConfig: environment.serverConfig,
            hostedByThisApp: isHostedByThisApp(environment),
          },
          selectedUpdateChannel,
          messages,
        ),
    ).length;

  // A new app version comes before a service that still waits for this one.
  const waiting =
    updateState?.waiting?.target === "app" ||
    (updateState && resolveDesktopUpdateButtonAction(updateState) === "none")
      ? updateState.waiting
      : undefined;

  const handleButtonClick = async () => {
    const bridge = window.desktopBridge;
    if (!bridge) return;
    if (waiting !== undefined) {
      void switchDesktopNow(bridge, waiting.blockers);
      return;
    }

    const action = updateState ? resolveDesktopUpdateButtonAction(updateState) : "none";

    if (action === "download") {
      void downloadLocalUpdate(bridge, { notifyDownloaded: false });
      return;
    }

    if (action === "install" && updateState) {
      if (isUpdateActionPending) return;
      setIsUpdateActionPending(true);
      void confirmAndInstallLocalUpdate(bridge, updateState).finally(() =>
        setIsUpdateActionPending(false),
      );
      return;
    }

    await handleCheckNow();
  };

  const handleCheckNow = async () => {
    const bridge = window.desktopBridge;
    if (typeof bridge?.checkForUpdate !== "function") return;
    void checkProviderUpdates();
    await bridge
      .checkForUpdate()
      .then((result) => {
        if (!result.checked) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Could not check for updates`,
              description:
                updatesDenial ??
                result.state.message ??
                gt`Automatic updates are not available in this build.`,
            }),
          );
        }
      })
      .catch((error: unknown) => {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not check for updates`,
            description:
              error instanceof Error
                ? (thrownErrorMessage(error, messages) ?? error.message)
                : gt`Update check failed.`,
          }),
        );
      });
  };

  const action = updateState ? resolveDesktopUpdateButtonAction(updateState) : "none";
  const disabledReason = getDesktopUpdateDisabledReason(updateState, updatesDenial, messages);
  const buttonTooltip =
    waiting !== undefined || (action === "none" && disabledReason !== null)
      ? null
      : updateState
        ? getDesktopUpdateButtonTooltip(updateState, messages)
        : null;
  const buttonDisabled =
    waiting !== undefined
      ? false
      : action === "none"
        ? !canCheckForUpdate(updateState)
        : isDesktopUpdateButtonDisabled(updateState);

  const actionLabel: Record<string, string> = updateState?.schedule?.belowMinimum
    ? { download: gt`Update`, install: gt`Update` }
    : { download: gt`Download`, install: gt`Install` };
  const statusLabel: Record<string, string> = {
    checking: gt`Checking…`,
    downloading: gt`Downloading…`,
    // Off its track, "up to date" only means no switch is pending; Review moves it.
    ...(appOffTrack ? {} : { "up-to-date": gt`Up to Date` }),
  };
  const buttonLabel =
    (waiting === undefined ? undefined : gt`Update now`) ??
    actionLabel[action] ??
    statusLabel[updateState?.status ?? ""] ??
    gt`Check now`;
  const readyVersion = updateState?.status === "downloaded" ? updateState.downloadedVersion : null;
  const description =
    waiting !== undefined ? (
      <WaitingUpdateText waiting={waiting} />
    ) : updateState?.status === "manual" && updateState.availableVersion && !updatesDenial ? (
      <>
        {gt`Update ${{ version: updateState.availableVersion }} available`}.{" "}
        {messages(manualUpdateGuidance)}{" "}
        <Button
          size="xs"
          variant="link"
          onClick={() =>
            void ensureLocalApi().shell.openExternal(
              getDesktopUpdateReleaseUrl(updateState.availableVersion) ?? FOX_RELEASES_PAGE_URL,
            )
          }
        >
          <T>Open release page</T>
        </Button>
      </>
    ) : updateState?.enabled === false && disabledReason === null ? (
      messages(manualUpdateGuidance)
    ) : updateState?.errorContext && updateState.message ? (
      updateState.message
    ) : action === "download" || action === "install" ? (
      gt`Update available.`
    ) : (
      (disabledReason ?? gt`Current version of the application.`)
    );

  if (updateState?.schedule?.belowMinimum) {
    const schedule = updateState.schedule;
    const manual = updateState.status === "manual";
    const update = () =>
      manual
        ? void ensureLocalApi().shell.openExternal(
            getDesktopUpdateReleaseUrl(schedule.requiredVersion ?? null) ?? FOX_RELEASES_PAGE_URL,
          )
        : void handleButtonClick();
    return (
      <SettingsRow
        id={setting("app-version").id}
        title={gt`Update required`}
        description={
          <>
            {schedule.reason ?? gt`This version of Fox needs an update.`}
            {schedule.countdownUntil !== undefined ? (
              <DesktopUpdateTiming schedule={{ ...schedule, reason: "" }} />
            ) : null}
          </>
        }
        control={
          <Button
            size="sm"
            onClick={update}
            disabled={!manual && (buttonDisabled || isUpdateActionPending)}
          >
            <T>Update</T>
          </Button>
        }
      />
    );
  }

  return (
    <>
      <SettingsRow
        id={setting("app-version").id}
        title={readyVersion ? gt`Fox ${{ version: readyVersion }} is ready` : <AboutVersionTitle />}
        description={
          <>
            {readyVersion ? <AboutVersionTitle /> : null}
            {readyVersion === null || waiting !== undefined || updateState?.errorContext
              ? description
              : null}
            {updateState?.schedule ? (
              <DesktopUpdateTiming schedule={updateState.schedule} showInstallTime />
            ) : null}
          </>
        }
        managed={updatesDenial}
        control={
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="sm"
                  variant="outline"
                  disabled={buttonDisabled || isUpdateActionPending}
                  onClick={handleButtonClick}
                >
                  {buttonLabel}
                </Button>
              }
            />
            {buttonTooltip ? <TooltipPopup>{buttonTooltip}</TooltipPopup> : null}
          </Tooltip>
        }
      />
      {updateState ? (
        <SettingsRow
          title={gt`Last checked`}
          description={
            updateState.checkedAt
              ? new Date(updateState.checkedAt).toLocaleString()
              : gt`Not yet checked`
          }
          control={
            <div className="flex flex-wrap gap-2">
              {buttonLabel !== gt`Check now` && canCheckForUpdate(updateState) ? (
                <Button size="sm" variant="outline" onClick={() => void handleCheckNow()}>
                  <T>Check now</T>
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="link"
                onClick={() =>
                  void ensureLocalApi().shell.openExternal(
                    getDesktopUpdateReleaseUrl(updateState.currentVersion) ?? FOX_RELEASES_PAGE_URL,
                  )
                }
              >
                <T>What is new</T>
              </Button>
            </div>
          }
        />
      ) : null}
      {updateState && updateState.status !== "disabled" ? (
        <UpdatePreferences state={updateState} />
      ) : null}
      {hasDesktopBridge ? (
        !FOX_RELEASES_PUBLISHED ? null : (
          <SettingsRow
            {...setting("update-track")}
            description={
              nightlyDeniedBy !== undefined ? (
                selectedUpdateChannel === "nightly" ? (
                  gt`${{ policy: managedUpdatesMessage(nightlyDeniedBy, messages) }} Nightly builds are not available; switch to Stable to keep getting updates.`
                ) : (
                  gt`${{ policy: managedUpdatesMessage(nightlyDeniedBy, messages) }} Nightly builds are not available.`
                )
              ) : unswitchedMachines > 0 ? (
                <>
                  {gt`${plural(
                    { count: unswitchedMachines },
                    {
                      one: part`${{ count: unswitchedMachines }} computer still runs ${{
                        track: channelSwitchLabel(
                          selectedUpdateChannel === "nightly" ? "latest" : "nightly",
                          messages,
                        ),
                      }}.`,
                      other: part`${{ count: unswitchedMachines }} computers still run ${{
                        track: channelSwitchLabel(
                          selectedUpdateChannel === "nightly" ? "latest" : "nightly",
                          messages,
                        ),
                      }}.`,
                    },
                  )}`}{" "}
                  {/* The dialog moves what it can and says why it skips the rest. */}
                  <Button
                    size="xs"
                    variant="link"
                    disabled={updateRun !== null}
                    onClick={() => setSwitchChannel(selectedUpdateChannel)}
                  >
                    <T>Review</T>
                  </Button>
                </>
              ) : (
                gt`Switches this app and every connected computer whose database the target release supports.`
              )
            }
            managed={updatesDenial}
            control={
              <Select
                value={selectedUpdateChannel}
                onValueChange={(value) => {
                  if (value !== selectedUpdateChannel) {
                    setSwitchChannel(value as DesktopUpdateChannel);
                  }
                }}
              >
                <SelectTrigger
                  size="sm"
                  className="w-full sm:w-40"
                  aria-label={gt`Update track`}
                  disabled={switchChannel !== null || updateRun !== null}
                >
                  <SelectValue>{channelSwitchLabel(selectedUpdateChannel, messages)}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem hideIndicator value="latest">
                    <T>Stable</T>
                  </SelectItem>
                  <SelectItem
                    hideIndicator
                    value="nightly"
                    disabled={nightlyDeniedBy !== undefined && selectedUpdateChannel !== "nightly"}
                  >
                    <T>Nightly</T>
                  </SelectItem>
                </SelectPopup>
              </Select>
            }
          />
        )
      ) : selectedHostedAppChannel ? (
        <SettingsRow
          {...setting("update-track")}
          description={gt`Switches the hosted app release channel.`}
          control={
            <Select
              value={selectedHostedAppChannel}
              onValueChange={(value) => {
                if (value === selectedHostedAppChannel) return;
                window.location.assign(
                  buildHostedChannelSelectionUrl({ channel: value as HostedAppChannel }),
                );
              }}
            >
              <SelectTrigger size="sm" className="w-full sm:w-40" aria-label={gt`Update track`}>
                <SelectValue>{HOSTED_APP_CHANNEL_LABEL}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem hideIndicator value="latest">
                  <T>Latest</T>
                </SelectItem>
                <SelectItem hideIndicator value="nightly">
                  <T>Nightly</T>
                </SelectItem>
              </SelectPopup>
            </Select>
          }
        />
      ) : null}
      {hasDesktopBridge ? <CliCommandSettingsRow /> : null}
      {switchChannel === null ? null : (
        <UpdateTrackSwitchDialog channel={switchChannel} onClose={() => setSwitchChannel(null)} />
      )}
    </>
  );
}

export function useSettingsRestore(onRestored?: () => void) {
  const messages = useMessages();
  const gt = useGT();
  const [hiddenNavigationEntries, setHiddenNavigationEntries] = useHiddenNavigationEntries();
  const [resizeImageAttachments, setResizeImageAttachments] = useResizeImageAttachments();
  const {
    theme,
    setTheme,
    followSystem,
    setFollowSystem,
    setThemeHalf,
    clearThemeHalves,
    themeHalves,
  } = useTheme();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();

  const isTextGenerationModelDirty = !Equal.equals(
    settings.textGenerationModelSelection ?? null,
    DEFAULT_UNIFIED_SETTINGS.textGenerationModelSelection ?? null,
  );
  const isBackgroundActivityDirty = hasChangedBackgroundActivitySettings(settings);

  const changedSettingLabels = [
    ...(hiddenNavigationEntries.length > 0 ? [gt`Navigation entries`] : []),
    ...(theme !== FOX_THEME_ID ? [gt`Theme`] : []),
    ...(!followSystem ? [gt`Follow system`] : []),
    ...(themeHalves !== null ? [gt`Theme mix`] : []),
    ...(settings.appearanceContrast !== DEFAULT_UNIFIED_SETTINGS.appearanceContrast
      ? [gt`Contrast`]
      : []),
    ...(settings.glassOpacity !== DEFAULT_UNIFIED_SETTINGS.glassOpacity ? [gt`Glass opacity`] : []),
    ...(settings.diffColorScheme !== DEFAULT_UNIFIED_SETTINGS.diffColorScheme
      ? [gt`Diff colors`]
      : []),
    ...(settings.chatWidth !== DEFAULT_UNIFIED_SETTINGS.chatWidth ? [gt`Chat width`] : []),
    ...(settings.htmlPreviewWidth !== DEFAULT_UNIFIED_SETTINGS.htmlPreviewWidth
      ? [gt`HTML preview width`]
      : []),
    ...(settings.effortDisplay !== DEFAULT_UNIFIED_SETTINGS.effortDisplay
      ? [gt`Effort display`]
      : []),
    ...(settings.mathRenderingEnabled !== DEFAULT_UNIFIED_SETTINGS.mathRenderingEnabled
      ? [gt`Render math`]
      : []),
    ...(settings.motion !== DEFAULT_UNIFIED_SETTINGS.motion ? [gt`Movement`] : []),
    ...(settings.environmentIdentificationMode !==
    DEFAULT_UNIFIED_SETTINGS.environmentIdentificationMode
      ? [gt`Computer identification`]
      : []),
    ...(settings.language !== DEFAULT_UNIFIED_SETTINGS.language ? [gt`Language`] : []),
    ...(settings.usageLimitsShowUsed ? [gt`Show usage consumed`] : []),
    ...(settings.timestampFormat !== DEFAULT_UNIFIED_SETTINGS.timestampFormat
      ? [gt`Time format`]
      : []),
    ...changedAlertModeLabels(settings, messages),
    ...(isElectron && !settings.hostRequestNotificationsEnabled
      ? [gt`Fox Connect join requests`]
      : []),
    ...(settings.inAppNotificationsEnabled !== DEFAULT_UNIFIED_SETTINGS.inAppNotificationsEnabled
      ? [gt`In-app notifications`]
      : []),
    ...(settings.sidebarProjectGroupingMode !== DEFAULT_UNIFIED_SETTINGS.sidebarProjectGroupingMode
      ? [gt`Project Grouping`]
      : []),
    ...(settings.sidebarProjectSortOrder !== DEFAULT_UNIFIED_SETTINGS.sidebarProjectSortOrder
      ? [gt`Project order`]
      : []),
    ...(isDefaultChatView(settings, settings.windowLayout === "tabs") ? [] : [gt`Chat list view`]),
    ...(settings.sidebarWorkingShelfEnabled !== DEFAULT_UNIFIED_SETTINGS.sidebarWorkingShelfEnabled
      ? [gt`Working section`]
      : []),
    ...(settings.sidebarAutoSettleAfterDays !== DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleAfterDays
      ? [gt`Quiet chats are done`]
      : []),
    ...(settings.sidebarAutoSettleKeepPullRequests !==
    DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleKeepPullRequests
      ? [gt`Keep chats with a PR`]
      : []),
    ...(settings.sidebarAutoSettleOnMerge !== DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleOnMerge
      ? [gt`Merged chats are done`]
      : []),
    ...(resolveAtUsageLimit(settings) !== "ask" ? [gt`At a limit`] : []),
    ...(!sameSnoozePresets(settings.snoozePresets, DEFAULT_UNIFIED_SETTINGS.snoozePresets)
      ? [gt`Snooze options`]
      : []),
    ...(settings.wordWrap !== DEFAULT_UNIFIED_SETTINGS.wordWrap ? [gt`Word wrap`] : []),
    ...(settings.sharedPanelWidth !== DEFAULT_UNIFIED_SETTINGS.sharedPanelWidth
      ? [gt`Shared panel width`]
      : []),
    ...getChangedTypographySettingLabels(settings, messages),
    ...(!isDefaultSidebarRowLayout(resolveSidebarRowLayout(settings.sidebarRowLayout))
      ? [gt`Sidebar chat rows`]
      : []),
    ...(settings.diffFilesCollapsed !== DEFAULT_UNIFIED_SETTINGS.diffFilesCollapsed
      ? [gt`Default diff file state`]
      : []),
    ...(settings.diffIgnoreWhitespace !== DEFAULT_UNIFIED_SETTINGS.diffIgnoreWhitespace
      ? [gt`Diff whitespace changes`]
      : []),
    ...(settings.diffLayout !== DEFAULT_UNIFIED_SETTINGS.diffLayout ? [gt`Diff layout`] : []),
    ...(settings.proactivePanelsEnabled !== DEFAULT_UNIFIED_SETTINGS.proactivePanelsEnabled
      ? [gt`Open subagents, pull requests, and changes panels proactively`]
      : []),
    ...(settings.showSkillsInSlashMenu !== DEFAULT_UNIFIED_SETTINGS.showSkillsInSlashMenu
      ? [gt`Show skills in slash menu`]
      : []),
    ...(settings.composerRichTextEnabled !== DEFAULT_UNIFIED_SETTINGS.composerRichTextEnabled
      ? [gt`Rich text composer`]
      : []),
    ...(settings.sendShortcut !== DEFAULT_UNIFIED_SETTINGS.sendShortcut ? [gt`Send shortcut`] : []),
    ...(resizeImageAttachments !== DEFAULT_RESIZE_IMAGE_ATTACHMENTS
      ? [gt`Resize image attachments`]
      : []),
    ...(settings.followUpBehavior !== DEFAULT_UNIFIED_SETTINGS.followUpBehavior
      ? [gt`Follow-up behavior`]
      : []),
    ...(settings.sideThreadOpenTarget !== DEFAULT_UNIFIED_SETTINGS.sideThreadOpenTarget
      ? [gt`Open subagents and side chats in`]
      : []),
    ...(settings.fileLinkOpenTarget !== DEFAULT_UNIFIED_SETTINGS.fileLinkOpenTarget
      ? [gt`Open file links in`]
      : []),
    ...(settings.chatDetail !== DEFAULT_UNIFIED_SETTINGS.chatDetail ? [gt`Chat detail`] : []),
    ...(settings.toolCallVisibility !== DEFAULT_UNIFIED_SETTINGS.toolCallVisibility
      ? [gt`Tool calls in chat`]
      : []),
    ...(settings.foldBackgroundUpdates !== DEFAULT_UNIFIED_SETTINGS.foldBackgroundUpdates
      ? [gt`Fold background updates`]
      : []),
    ...(settings.openThreadsAtLastUserMessage !==
    DEFAULT_UNIFIED_SETTINGS.openThreadsAtLastUserMessage
      ? [gt`Open chats at your last message`]
      : []),
    ...(settings.screenReaderAnnouncements !== DEFAULT_UNIFIED_SETTINGS.screenReaderAnnouncements
      ? [gt`Screen reader announcements`]
      : []),
    ...(settings.screenReaderWindowTitle !== DEFAULT_UNIFIED_SETTINGS.screenReaderWindowTitle
      ? [gt`Screen reader window title`]
      : []),
    ...(settings.responseStreamingMode !== DEFAULT_UNIFIED_SETTINGS.responseStreamingMode
      ? [gt`Response streaming`]
      : []),
    ...(settings.enableProviderUpdateChecks !== DEFAULT_UNIFIED_SETTINGS.enableProviderUpdateChecks
      ? [gt`Provider update checks`]
      : []),
    ...(settings.continueThreadsAfterServerUpdate !==
    DEFAULT_UNIFIED_SETTINGS.continueThreadsAfterServerUpdate
      ? [gt`Continue chats after restarts`]
      : []),
    ...(isBackgroundActivityDirty ? [gt`Background activity`] : []),
    ...(settings.keepAwakeWhileAgentsWork !== DEFAULT_UNIFIED_SETTINGS.keepAwakeWhileAgentsWork
      ? [gt`Keep awake while agents work`]
      : []),
    ...(settings.defaultThreadEnvMode !== DEFAULT_UNIFIED_SETTINGS.defaultThreadEnvMode
      ? [gt`New chat mode`]
      : []),
    ...(settings.newWorktreesStartFromOrigin !==
    DEFAULT_UNIFIED_SETTINGS.newWorktreesStartFromOrigin
      ? [gt`New folder copies start from remote`]
      : []),
    ...(settings.secondChatOwnCopy !== DEFAULT_UNIFIED_SETTINGS.secondChatOwnCopy
      ? [gt`Own copy for a second chat`]
      : []),
    ...(settings.addProjectBaseDirectory !== DEFAULT_UNIFIED_SETTINGS.addProjectBaseDirectory
      ? [gt`Add project base directory`]
      : []),
    ...(settings.ghqCloneLayout !== DEFAULT_UNIFIED_SETTINGS.ghqCloneLayout
      ? [gt`Clone into host folders`]
      : []),
    ...(settings.confirmThreadUnpin !== DEFAULT_UNIFIED_SETTINGS.confirmThreadUnpin
      ? [gt`Unpin confirmation`]
      : []),
    ...(settings.confirmThreadArchive !== DEFAULT_UNIFIED_SETTINGS.confirmThreadArchive
      ? [gt`Archive confirmation`]
      : []),
    ...(settings.confirmTerminalClose !== DEFAULT_UNIFIED_SETTINGS.confirmTerminalClose
      ? [gt`Terminal close confirmation`]
      : []),
    ...(settings.confirmTerminalPaste !== DEFAULT_UNIFIED_SETTINGS.confirmTerminalPaste
      ? [gt`Paste confirmation`]
      : []),
    ...(settings.terminalOptionAsAlt !== DEFAULT_UNIFIED_SETTINGS.terminalOptionAsAlt
      ? [gt`Option as Alt`]
      : []),
    ...(settings.confirmThreadDelete !== DEFAULT_UNIFIED_SETTINGS.confirmThreadDelete
      ? [gt`Delete confirmation`]
      : []),
    ...(settings.confirmQuit !== DEFAULT_UNIFIED_SETTINGS.confirmQuit ? [gt`Quit shortcut`] : []),
    ...(isTextGenerationModelDirty ? [gt`Text generation model`] : []),
    ...(settings.threadTitleInstructions !== DEFAULT_UNIFIED_SETTINGS.threadTitleInstructions
      ? [gt`Chat title instructions`]
      : []),
    ...getChangedBrowserSettingLabels(settings, messages),
    ...(settings.enableAgentBrowserAccess !== DEFAULT_UNIFIED_SETTINGS.enableAgentBrowserAccess
      ? [gt`Agent browser access`]
      : []),
  ];

  const restoreDefaults = async () => {
    if (changedSettingLabels.length === 0) return;
    const api = readLocalApi();
    const confirmed = await (api ?? ensureLocalApi()).dialogs.confirm(
      [
        gt`Restore default settings?`,
        gt`This will reset: ${{ settings: changedSettingLabels.join(", ") }}.`,
      ].join("\n"),
      { variant: "destructive" },
    );
    if (!confirmed) return;

    // Reset only dirty theme keys so storage failures cannot block other settings; re-read after confirmation
    // for safe rollback.
    let previousTheme = theme;
    try {
      previousTheme = readThemePreference();
    } catch {}
    const liveHalves = readThemeHalves();
    const needsThemeReset = previousTheme !== FOX_THEME_ID;
    const needsMixReset = liveHalves !== null;
    const needsFollowSystemReset = readAppearanceModePreference(previousTheme) !== "system";
    const notifyThemeRestoreFailure = () => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Couldn’t restore theme settings`,
          description: gt`Try again.`,
        }),
      );
    };
    // Restore the base preference before the mix because restoring the base clears the mix.
    const previousHalves = liveHalves;
    const rollbackThemeState = () => {
      if (needsThemeReset) setTheme(previousTheme);
      if (previousHalves?.light) setThemeHalf("light", previousHalves.light);
      if (previousHalves?.dark) setThemeHalf("dark", previousHalves.dark);
    };
    if (needsThemeReset && !setTheme(FOX_THEME_ID)) {
      notifyThemeRestoreFailure();
      return;
    }
    if (needsMixReset && !clearThemeHalves()) {
      rollbackThemeState();
      notifyThemeRestoreFailure();
      return;
    }
    if (needsFollowSystemReset && !setFollowSystem(true)) {
      rollbackThemeState();
      notifyThemeRestoreFailure();
      return;
    }
    updateSettings({
      appearanceContrast: DEFAULT_UNIFIED_SETTINGS.appearanceContrast,
      diffColorScheme: DEFAULT_UNIFIED_SETTINGS.diffColorScheme,
      chatWidth: DEFAULT_UNIFIED_SETTINGS.chatWidth,
      htmlPreviewWidth: DEFAULT_UNIFIED_SETTINGS.htmlPreviewWidth,
      effortDisplay: DEFAULT_UNIFIED_SETTINGS.effortDisplay,
      mathRenderingEnabled: DEFAULT_UNIFIED_SETTINGS.mathRenderingEnabled,
      language: DEFAULT_UNIFIED_SETTINGS.language,
      usageLimitsShowUsed: DEFAULT_UNIFIED_SETTINGS.usageLimitsShowUsed,
      timestampFormat: DEFAULT_UNIFIED_SETTINGS.timestampFormat,
      ...DEFAULT_ALERT_MODES,
      hostRequestNotificationsEnabled: DEFAULT_UNIFIED_SETTINGS.hostRequestNotificationsEnabled,
      inAppNotificationsEnabled: DEFAULT_UNIFIED_SETTINGS.inAppNotificationsEnabled,
      wordWrap: DEFAULT_UNIFIED_SETTINGS.wordWrap,

      sharedPanelWidth: DEFAULT_UNIFIED_SETTINGS.sharedPanelWidth,
      diffFilesCollapsed: DEFAULT_UNIFIED_SETTINGS.diffFilesCollapsed,
      diffIgnoreWhitespace: DEFAULT_UNIFIED_SETTINGS.diffIgnoreWhitespace,
      diffLayout: DEFAULT_UNIFIED_SETTINGS.diffLayout,
      proactivePanelsEnabled: DEFAULT_UNIFIED_SETTINGS.proactivePanelsEnabled,
      showSkillsInSlashMenu: DEFAULT_UNIFIED_SETTINGS.showSkillsInSlashMenu,
      composerRichTextEnabled: DEFAULT_UNIFIED_SETTINGS.composerRichTextEnabled,
      sendShortcut: DEFAULT_UNIFIED_SETTINGS.sendShortcut,
      followUpBehavior: DEFAULT_UNIFIED_SETTINGS.followUpBehavior,
      sideThreadOpenTarget: DEFAULT_UNIFIED_SETTINGS.sideThreadOpenTarget,
      fileLinkOpenTarget: DEFAULT_UNIFIED_SETTINGS.fileLinkOpenTarget,
      chatDetail: DEFAULT_UNIFIED_SETTINGS.chatDetail,
      toolCallVisibility: DEFAULT_UNIFIED_SETTINGS.toolCallVisibility,
      foldBackgroundUpdates: DEFAULT_UNIFIED_SETTINGS.foldBackgroundUpdates,
      openThreadsAtLastUserMessage: DEFAULT_UNIFIED_SETTINGS.openThreadsAtLastUserMessage,
      screenReaderAnnouncements: DEFAULT_UNIFIED_SETTINGS.screenReaderAnnouncements,
      screenReaderWindowTitle: DEFAULT_UNIFIED_SETTINGS.screenReaderWindowTitle,
      environmentIdentificationMode: DEFAULT_UNIFIED_SETTINGS.environmentIdentificationMode,
      glassOpacity: DEFAULT_UNIFIED_SETTINGS.glassOpacity,
      motion: DEFAULT_UNIFIED_SETTINGS.motion,
      sidebarProjectGroupingMode: DEFAULT_UNIFIED_SETTINGS.sidebarProjectGroupingMode,
      ...DEFAULT_CHAT_VIEW,
      sidebarWorkingShelfEnabled: DEFAULT_UNIFIED_SETTINGS.sidebarWorkingShelfEnabled,
      sidebarAutoSettleAfterDays: DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleAfterDays,
      sidebarAutoSettleKeepPullRequests: DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleKeepPullRequests,
      sidebarAutoSettleOnMerge: DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleOnMerge,
      atUsageLimit: "ask",
      autoResumeLimitedThreads: DEFAULT_UNIFIED_SETTINGS.autoResumeLimitedThreads,
      snoozeLimitedThreads: DEFAULT_UNIFIED_SETTINGS.snoozeLimitedThreads,
      snoozePresets: DEFAULT_UNIFIED_SETTINGS.snoozePresets,
      responseStreamingMode: DEFAULT_UNIFIED_SETTINGS.responseStreamingMode,
      enableProviderUpdateChecks: DEFAULT_UNIFIED_SETTINGS.enableProviderUpdateChecks,
      continueThreadsAfterServerUpdate: DEFAULT_UNIFIED_SETTINGS.continueThreadsAfterServerUpdate,
      backgroundActivity: DEFAULT_UNIFIED_SETTINGS.backgroundActivity,
      keepAwakeWhileAgentsWork: DEFAULT_UNIFIED_SETTINGS.keepAwakeWhileAgentsWork,
      backgroundActivityProfile: DEFAULT_UNIFIED_SETTINGS.backgroundActivityProfile,
      automaticGitFetchInterval: DEFAULT_UNIFIED_SETTINGS.automaticGitFetchInterval,
      providerHealthRefreshInterval: DEFAULT_UNIFIED_SETTINGS.providerHealthRefreshInterval,
      defaultThreadEnvMode: DEFAULT_UNIFIED_SETTINGS.defaultThreadEnvMode,
      newWorktreesStartFromOrigin: DEFAULT_UNIFIED_SETTINGS.newWorktreesStartFromOrigin,
      secondChatOwnCopy: DEFAULT_UNIFIED_SETTINGS.secondChatOwnCopy,
      addProjectBaseDirectory: DEFAULT_UNIFIED_SETTINGS.addProjectBaseDirectory,
      ghqCloneLayout: DEFAULT_UNIFIED_SETTINGS.ghqCloneLayout,
      confirmThreadArchive: DEFAULT_UNIFIED_SETTINGS.confirmThreadArchive,
      confirmTerminalClose: DEFAULT_UNIFIED_SETTINGS.confirmTerminalClose,
      confirmTerminalPaste: DEFAULT_UNIFIED_SETTINGS.confirmTerminalPaste,
      terminalOptionAsAlt: DEFAULT_UNIFIED_SETTINGS.terminalOptionAsAlt,
      confirmThreadDelete: DEFAULT_UNIFIED_SETTINGS.confirmThreadDelete,
      confirmThreadUnpin: DEFAULT_UNIFIED_SETTINGS.confirmThreadUnpin,
      confirmQuit: DEFAULT_UNIFIED_SETTINGS.confirmQuit,
      textGenerationModelSelection: DEFAULT_UNIFIED_SETTINGS.textGenerationModelSelection,
      threadTitleInstructions: DEFAULT_UNIFIED_SETTINGS.threadTitleInstructions,
      sidebarRowLayout: DEFAULT_UNIFIED_SETTINGS.sidebarRowLayout,
      sidebarRowLayoutSetAt: localSidebarRowLayoutSetAt(),
      fontFamilySans: DEFAULT_UNIFIED_SETTINGS.fontFamilySans,
      fontFamilyComposer: DEFAULT_UNIFIED_SETTINGS.fontFamilyComposer,
      fontFamilyCode: DEFAULT_UNIFIED_SETTINGS.fontFamilyCode,
      fontFamilyTerminal: DEFAULT_UNIFIED_SETTINGS.fontFamilyTerminal,
      fontSizeInterface: DEFAULT_UNIFIED_SETTINGS.fontSizeInterface,
      fontSizePrompt: DEFAULT_UNIFIED_SETTINGS.fontSizePrompt,
      fontSizeCode: DEFAULT_UNIFIED_SETTINGS.fontSizeCode,
      fontSizeTerminal: DEFAULT_UNIFIED_SETTINGS.fontSizeTerminal,
      terminalCursorStyle: DEFAULT_UNIFIED_SETTINGS.terminalCursorStyle,
      terminalCursorBlink: DEFAULT_UNIFIED_SETTINGS.terminalCursorBlink,
      terminalCursorTrail: DEFAULT_UNIFIED_SETTINGS.terminalCursorTrail,
      terminalSmoothScrolling: DEFAULT_UNIFIED_SETTINGS.terminalSmoothScrolling,
      terminalCopyLight: DEFAULT_UNIFIED_SETTINGS.terminalCopyLight,
      codeTheme: DEFAULT_UNIFIED_SETTINGS.codeTheme,
      terminalLook: DEFAULT_UNIFIED_SETTINGS.terminalLook,
      look: DEFAULT_UNIFIED_SETTINGS.look,
      terminalColors: DEFAULT_UNIFIED_SETTINGS.terminalColors,
      terminalReadableColors: DEFAULT_UNIFIED_SETTINGS.terminalReadableColors,
      fontSmoothing: DEFAULT_UNIFIED_SETTINGS.fontSmoothing,
      browserDefaultViewport: DEFAULT_UNIFIED_SETTINGS.browserDefaultViewport,
      browserDefaultZoomFactor: DEFAULT_UNIFIED_SETTINGS.browserDefaultZoomFactor,
      browserDefaultAppearance: DEFAULT_UNIFIED_SETTINGS.browserDefaultAppearance,
      browserRecordingFrameRate: DEFAULT_UNIFIED_SETTINGS.browserRecordingFrameRate,
      browserRecordingShowKeyPresses: DEFAULT_UNIFIED_SETTINGS.browserRecordingShowKeyPresses,
      browserRecordingShowMousePresses: DEFAULT_UNIFIED_SETTINGS.browserRecordingShowMousePresses,
      browserLinkTarget: DEFAULT_UNIFIED_SETTINGS.browserLinkTarget,
      browserSearchEngine: DEFAULT_UNIFIED_SETTINGS.browserSearchEngine,
      browserCustomSearchUrl: DEFAULT_UNIFIED_SETTINGS.browserCustomSearchUrl,
      browserAutoShowFloatingPreview: DEFAULT_UNIFIED_SETTINGS.browserAutoShowFloatingPreview,
      pullRequestLinksOpenInApp: DEFAULT_UNIFIED_SETTINGS.pullRequestLinksOpenInApp,
      enableAgentBrowserAccess: DEFAULT_UNIFIED_SETTINGS.enableAgentBrowserAccess,
    });
    setHiddenNavigationEntries([]);
    setResizeImageAttachments(DEFAULT_RESIZE_IMAGE_ATTACHMENTS);
    onRestored?.();
  };

  return {
    changedSettingLabels,
    restoreDefaults,
  };
}

const AUTO_SETTLE_DEFAULT_DAYS = DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleAfterDays ?? 7;

function AutoSettleDaysInput({
  value,
  onCommit,
}: {
  value: number;
  onCommit: (days: number, options: { onFailed: () => void }) => void;
}) {
  const gt = useGT();
  const [stored, setField] = useState(() => autoSettleDaysField(value));
  const field = syncAutoSettleDaysField(stored, value);
  if (field !== stored) setField(field);

  const commit = () => {
    const next = commitAutoSettleDaysField(field);
    setField(next.field);
    if (next.submit === null) return;
    const { revision } = next.field;
    onCommit(next.submit, {
      onFailed: () => setField((current) => failAutoSettleDaysField(current, revision)),
    });
  };

  return (
    <Input
      size="sm"
      type="number"
      min={MIN_SIDEBAR_AUTO_SETTLE_AFTER_DAYS}
      max={MAX_SIDEBAR_AUTO_SETTLE_AFTER_DAYS}
      className="w-full sm:w-24"
      value={field.draft}
      onChange={(event) => setField(editAutoSettleDaysField(field, event.target.value))}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) {
          // Base UI's Escape dismiss skips isComposing, not a bare keyCode 229 from an IME.
          if (event.key === "Escape") event.stopPropagation();
          return;
        }
        if (event.key === "Enter") commit();
        if (event.key === "Escape" && field.dirty) {
          // An unhandled Escape closes the settings page, and the blur that follows would save.
          event.preventDefault();
          event.stopPropagation();
          setField(cancelAutoSettleDaysField(field));
        }
      }}
      aria-label={gt`Quiet days before a chat is done`}
    />
  );
}

export function GeneralSettingsPanel() {
  const subsection = useSettingsSubsection();
  const gt = useGT();
  const m = useMessages();
  const setting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const lastEnabledProjectGroupingMode = useRef<SidebarProjectGroupingMode>(
    readLastEnabledProjectGroupingMode(),
  );
  const languageValue = SUPPORTED_LOCALES.includes(settings.language)
    ? settings.language
    : SYSTEM_LANGUAGE;

  return (
    <SettingsPageContainer>
      <SettingsSection {...subsection("notifications")}>
        <NotificationSettings />
        <PhoneAlertsSettings />
        {isElectron ? (
          <SettingsRow
            {...setting("host-request-notifications")}
            description={
              <T>
                Show a notification when a computer asks to join. Dismissing or rejecting a request
                silences new notifications for 24 hours.
              </T>
            }
            control={
              <Switch
                checked={settings.hostRequestNotificationsEnabled}
                onCheckedChange={(checked) =>
                  updateSettings({ hostRequestNotificationsEnabled: checked })
                }
                aria-label={gt`Fox Connect join requests`}
              />
            }
          />
        ) : null}
      </SettingsSection>

      <SettingsSection {...subsection("sidebar")}>
        <ChatViewSettingsRows />
        <SidebarNavigationSettings />
        <SettingsRow
          {...setting("project-grouping")}
          description={<T>Combine matching repositories across computers.</T>}
          resetAction={
            settings.sidebarProjectGroupingMode !==
            DEFAULT_UNIFIED_SETTINGS.sidebarProjectGroupingMode ? (
              <SettingResetButton
                ariaLabel={gt`Reset project grouping to default`}
                onClick={() =>
                  updateSettings({
                    sidebarProjectGroupingMode: DEFAULT_UNIFIED_SETTINGS.sidebarProjectGroupingMode,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={isProjectGroupingEnabled(settings.sidebarProjectGroupingMode)}
              onCheckedChange={(checked) => {
                if (!checked && settings.sidebarProjectGroupingMode !== "separate") {
                  lastEnabledProjectGroupingMode.current = settings.sidebarProjectGroupingMode;
                  rememberEnabledProjectGroupingMode(settings.sidebarProjectGroupingMode);
                }
                updateSettings({
                  sidebarProjectGroupingMode: projectGroupingModeFromToggle(
                    checked,
                    lastEnabledProjectGroupingMode.current,
                  ),
                });
              }}
              aria-label={gt`Project grouping`}
            />
          }
        />
        <SettingsRow
          {...setting("project-order")}
          description={<T>Order of projects in the sidebar project picker and command palette.</T>}
          resetAction={
            settings.sidebarProjectSortOrder !==
            DEFAULT_UNIFIED_SETTINGS.sidebarProjectSortOrder ? (
              <SettingResetButton
                ariaLabel={gt`Reset project order to default`}
                onClick={() =>
                  updateSettings(
                    projectOrderPatch(settings, DEFAULT_UNIFIED_SETTINGS.sidebarProjectSortOrder),
                  )
                }
              />
            ) : null
          }
          control={
            <Select
              value={settings.sidebarProjectSortOrder}
              onValueChange={(value) => {
                if (isSidebarProjectSortOrder(value)) {
                  updateSettings(projectOrderPatch(settings, value));
                }
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-full sm:w-auto sm:min-w-44!"
                aria-label={gt`Project order`}
              >
                <SelectValue>
                  {m(SIDEBAR_PROJECT_SORT_ORDER_LABELS[settings.sidebarProjectSortOrder])}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {SidebarProjectSortOrder.literals.map((sortOrder) => (
                  <SelectItem hideIndicator key={sortOrder} value={sortOrder}>
                    {m(SIDEBAR_PROJECT_SORT_ORDER_LABELS[sortOrder])}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
        <SettingsRow
          {...setting("working-shelf")}
          description={
            <T>
              Fold working and monitoring chats into a Working section. They return to the top of
              the inbox when they need you. The sidebar has no Working section while chats are
              grouped by project.
            </T>
          }
          resetAction={
            settings.sidebarWorkingShelfEnabled !==
            DEFAULT_UNIFIED_SETTINGS.sidebarWorkingShelfEnabled ? (
              <SettingResetButton
                ariaLabel={gt`Reset working section to default`}
                onClick={() =>
                  updateSettings({
                    sidebarWorkingShelfEnabled: DEFAULT_UNIFIED_SETTINGS.sidebarWorkingShelfEnabled,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.sidebarWorkingShelfEnabled}
              onCheckedChange={(checked) =>
                updateSettings({ sidebarWorkingShelfEnabled: Boolean(checked) })
              }
              aria-label={gt`Working section`}
            />
          }
        />
      </SettingsSection>

      <SettingsSection {...subsection("confirmations")}>
        <SettingsRow
          {...setting("unpin-confirmation")}
          description={<T>Ask before unpinning a chat from the pinned section.</T>}
          resetAction={
            settings.confirmThreadUnpin !== DEFAULT_UNIFIED_SETTINGS.confirmThreadUnpin ? (
              <SettingResetButton
                ariaLabel={gt`Reset unpin confirmation to default`}
                onClick={() =>
                  updateSettings({
                    confirmThreadUnpin: DEFAULT_UNIFIED_SETTINGS.confirmThreadUnpin,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.confirmThreadUnpin}
              onCheckedChange={(checked) =>
                updateSettings({ confirmThreadUnpin: Boolean(checked) })
              }
              aria-label={gt`Confirm chat unpinning`}
            />
          }
        />
        <SettingsRow
          {...setting("archive-confirmation")}
          description={
            <T>Require a second click on the inline archive action before a chat is archived.</T>
          }
          resetAction={
            settings.confirmThreadArchive !== DEFAULT_UNIFIED_SETTINGS.confirmThreadArchive ? (
              <SettingResetButton
                ariaLabel={gt`Reset archive confirmation to default`}
                onClick={() =>
                  updateSettings({
                    confirmThreadArchive: DEFAULT_UNIFIED_SETTINGS.confirmThreadArchive,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.confirmThreadArchive}
              onCheckedChange={(checked) =>
                updateSettings({ confirmThreadArchive: Boolean(checked) })
              }
              aria-label={gt`Confirm chat archiving`}
            />
          }
        />
        <SettingsRow
          {...setting("delete-confirmation")}
          description={<T>Ask before deleting a chat and its history.</T>}
          resetAction={
            settings.confirmThreadDelete !== DEFAULT_UNIFIED_SETTINGS.confirmThreadDelete ? (
              <SettingResetButton
                ariaLabel={gt`Reset delete confirmation to default`}
                onClick={() =>
                  updateSettings({
                    confirmThreadDelete: DEFAULT_UNIFIED_SETTINGS.confirmThreadDelete,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.confirmThreadDelete}
              onCheckedChange={(checked) =>
                updateSettings({ confirmThreadDelete: Boolean(checked) })
              }
              aria-label={gt`Confirm chat deletion`}
            />
          }
        />
        <QuitActionSetting />
        {isElectron ? (
          <SettingsRow
            {...setting("quit-confirmation")}
            description={<T>Hold mode also quits on two quick presses.</T>}
            resetAction={
              settings.confirmQuit !== DEFAULT_UNIFIED_SETTINGS.confirmQuit ? (
                <SettingResetButton
                  ariaLabel={gt`Reset quit shortcut behavior to default`}
                  onClick={() =>
                    updateSettings({ confirmQuit: DEFAULT_UNIFIED_SETTINGS.confirmQuit })
                  }
                />
              ) : null
            }
            control={
              <Select
                value={settings.confirmQuit}
                onValueChange={(value) => {
                  if (value === "direct" || value === "hold" || value === "double-click") {
                    updateSettings({ confirmQuit: value });
                  }
                }}
              >
                <SelectTrigger
                  size="sm"
                  className="w-full sm:w-40"
                  aria-label={gt`Quit shortcut behavior`}
                >
                  <SelectValue>
                    {m(QUIT_CONFIRMATION_MODE_LABELS[settings.confirmQuit])}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {Object.entries(QUIT_CONFIRMATION_MODE_LABELS).map(([value, label]) => (
                    <SelectItem hideIndicator key={value} value={value}>
                      {m(label)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            }
          />
        ) : null}
      </SettingsSection>

      <SettingsSection {...subsection("display")}>
        <SettingsRow
          {...setting("usage-limits-show-used")}
          description={
            <T>
              Fill usage limit bars from 0% to 100% used instead of draining the remaining
              allowance.
            </T>
          }
          resetAction={
            settings.usageLimitsShowUsed !== DEFAULT_UNIFIED_SETTINGS.usageLimitsShowUsed ? (
              <SettingResetButton
                ariaLabel={gt`Reset usage limit bar direction to default`}
                onClick={() =>
                  updateSettings({
                    usageLimitsShowUsed: DEFAULT_UNIFIED_SETTINGS.usageLimitsShowUsed,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.usageLimitsShowUsed}
              onCheckedChange={(checked) =>
                updateSettings({ usageLimitsShowUsed: Boolean(checked) })
              }
              aria-label={gt`Show usage consumed`}
            />
          }
        />
        <SettingsRow
          {...setting("language")}
          description={<T>System default follows your browser or OS language.</T>}
          resetAction={
            settings.language !== DEFAULT_UNIFIED_SETTINGS.language ? (
              <SettingResetButton
                ariaLabel={gt`Reset language to default`}
                onClick={() =>
                  updateSettings({
                    language: DEFAULT_UNIFIED_SETTINGS.language,
                  })
                }
              />
            ) : null
          }
          control={
            <Select
              value={languageValue}
              onValueChange={(value) => {
                if (value) {
                  updateSettings({ language: value });
                }
              }}
            >
              <SelectTrigger size="sm" className="w-full sm:w-40" aria-label={gt`Language`}>
                <SelectValue>
                  {languageValue === SYSTEM_LANGUAGE
                    ? m(TIMESTAMP_FORMAT_LABELS.locale)
                    : nativeLanguageName(languageValue)}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem hideIndicator value={SYSTEM_LANGUAGE}>
                  {m(TIMESTAMP_FORMAT_LABELS.locale)}
                </SelectItem>
                {SUPPORTED_LOCALES.map((locale) => (
                  <SelectItem hideIndicator key={locale} value={locale}>
                    {nativeLanguageName(locale)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
        <SettingsRow
          {...setting("time-format")}
          description={<T>System default follows your browser or OS clock preference.</T>}
          resetAction={
            settings.timestampFormat !== DEFAULT_UNIFIED_SETTINGS.timestampFormat ? (
              <SettingResetButton
                ariaLabel={gt`Reset time format to default`}
                onClick={() =>
                  updateSettings({
                    timestampFormat: DEFAULT_UNIFIED_SETTINGS.timestampFormat,
                  })
                }
              />
            ) : null
          }
          control={
            <Select
              value={settings.timestampFormat}
              onValueChange={(value) => {
                if (value === "locale" || value === "12-hour" || value === "24-hour") {
                  updateSettings({ timestampFormat: value });
                }
              }}
            >
              <SelectTrigger size="sm" className="w-full sm:w-40" aria-label={gt`Timestamp format`}>
                <SelectValue>{m(TIMESTAMP_FORMAT_LABELS[settings.timestampFormat])}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem hideIndicator value="locale">
                  {m(TIMESTAMP_FORMAT_LABELS.locale)}
                </SelectItem>
                <SelectItem hideIndicator value="12-hour">
                  {m(TIMESTAMP_FORMAT_LABELS["12-hour"])}
                </SelectItem>
                <SelectItem hideIndicator value="24-hour">
                  {m(TIMESTAMP_FORMAT_LABELS["24-hour"])}
                </SelectItem>
              </SelectPopup>
            </Select>
          }
        />
      </SettingsSection>

      <SettingsSection id="privacy" title={gt`Privacy & telemetry`}>
        <TelemetrySettings />
      </SettingsSection>
      <SuperAgentSettings />
    </SettingsPageContainer>
  );
}

export function ChatSettingsPanel() {
  const subsection = useSettingsSubsection();
  const setting = useSearchableSetting();
  const messages = useMessages();
  const gt = useGT();
  const modifierLabel = isMacPlatform(navigator.platform) ? "⌘" : "Ctrl";
  const sendShortcutOptions = [
    { value: "enter", label: "Enter" },
    {
      value: "mod-enter-multiline",
      label: gt`${{ modifierLabel }} + Enter for multiline prompts`,
    },
    { value: "mod-enter", label: gt`${{ modifierLabel }} + Enter always` },
  ] as const;
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const [resizeImageAttachments, setResizeImageAttachments] = useResizeImageAttachments();

  return (
    <SettingsPageContainer>
      <SettingsSection {...subsection("composer")}>
        <SettingsRow
          {...setting("composer-rich-text")}
          description={gt`Show formatted Markdown as you type.`}
          resetAction={
            settings.composerRichTextEnabled !==
            DEFAULT_UNIFIED_SETTINGS.composerRichTextEnabled ? (
              <SettingResetButton
                ariaLabel={gt`Reset rich text composer to default`}
                onClick={() =>
                  updateSettings({
                    composerRichTextEnabled: DEFAULT_UNIFIED_SETTINGS.composerRichTextEnabled,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.composerRichTextEnabled}
              onCheckedChange={(checked) =>
                updateSettings({ composerRichTextEnabled: Boolean(checked) })
              }
              aria-label={gt`Rich text composer`}
            />
          }
        />
        <SettingsRow
          {...setting("send-shortcut")}
          description={gt`Choose when Enter sends a prompt or inserts a new line`}
          resetAction={
            settings.sendShortcut !== DEFAULT_UNIFIED_SETTINGS.sendShortcut ? (
              <SettingResetButton
                ariaLabel={gt`Reset send shortcut to default`}
                onClick={() =>
                  updateSettings({ sendShortcut: DEFAULT_UNIFIED_SETTINGS.sendShortcut })
                }
              />
            ) : null
          }
          control={
            <Select
              value={settings.sendShortcut}
              onValueChange={(value) => {
                const option = sendShortcutOptions.find((option) => option.value === value);
                if (option) updateSettings({ sendShortcut: option.value });
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-auto min-w-0 max-w-full"
                aria-label={gt`Send shortcut`}
              >
                <SelectValue>
                  {
                    sendShortcutOptions.find((option) => option.value === settings.sendShortcut)
                      ?.label
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {sendShortcutOptions.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    <span className="flex items-center justify-between gap-4">
                      {option.label}
                      {settings.sendShortcut === option.value && <CheckIcon aria-hidden="true" />}
                    </span>
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
        <SettingsRow
          {...setting("resize-image-attachments")}
          devicePreference
          description={gt`Scale attached images to at most 2000px on the longest edge. Turn off to keep original dimensions up to 10 MB; some providers reject oversized images in long chats. Saved on this device.`}
          resetAction={
            resizeImageAttachments !== DEFAULT_RESIZE_IMAGE_ATTACHMENTS ? (
              <SettingResetButton
                ariaLabel={gt`Reset image attachment resizing to default`}
                onClick={() => setResizeImageAttachments(DEFAULT_RESIZE_IMAGE_ATTACHMENTS)}
              />
            ) : null
          }
          control={
            <Switch
              checked={resizeImageAttachments}
              onCheckedChange={(checked) => setResizeImageAttachments(Boolean(checked))}
              aria-label={gt`Resize image attachments`}
            />
          }
        />
        <AdvancedSettings targetIds={[setting("skills-in-slash-menu").id]}>
          <SettingsRow
            {...setting("skills-in-slash-menu")}
            description={gt`Also include skills in the / command menu. Skills always appear when you type $.`}
            resetAction={
              settings.showSkillsInSlashMenu !== DEFAULT_UNIFIED_SETTINGS.showSkillsInSlashMenu ? (
                <SettingResetButton
                  ariaLabel={gt`Reset skills in slash menu to default`}
                  onClick={() =>
                    updateSettings({
                      showSkillsInSlashMenu: DEFAULT_UNIFIED_SETTINGS.showSkillsInSlashMenu,
                    })
                  }
                />
              ) : null
            }
            control={
              <Switch
                checked={settings.showSkillsInSlashMenu}
                onCheckedChange={(checked) =>
                  updateSettings({ showSkillsInSlashMenu: Boolean(checked) })
                }
                aria-label={gt`Show skills in slash menu`}
              />
            }
          />
        </AdvancedSettings>
      </SettingsSection>

      <SettingsSection id="follow-ups" title={gt`Follow-ups`}>
        <SettingsRow
          {...setting("follow-up-behavior")}
          description={
            settings.sendShortcut === "mod-enter-multiline"
              ? gt`Queue follow-ups while the agent runs or steer the current run. Press ${{ modifier: modifierLabel }} + Enter for single-line prompts or ${{ modifier: modifierLabel }} + Shift + Enter for multiline prompts to do the opposite for one message.`
              : settings.sendShortcut === "mod-enter"
                ? gt`Queue follow-ups while the agent runs or steer the current run. Press ${{ modifier: modifierLabel }} + Shift + Enter to do the opposite for one message.`
                : gt`Queue follow-ups while the agent runs or steer the current run. Press ${{ modifier: modifierLabel }} + Enter to do the opposite for one message.`
          }
          resetAction={
            settings.followUpBehavior !== DEFAULT_UNIFIED_SETTINGS.followUpBehavior ? (
              <SettingResetButton
                ariaLabel={gt`Reset follow-up behavior to default`}
                onClick={() =>
                  updateSettings({
                    followUpBehavior: DEFAULT_UNIFIED_SETTINGS.followUpBehavior,
                  })
                }
              />
            ) : null
          }
          control={
            <Select
              value={settings.followUpBehavior}
              onValueChange={(value) => {
                if (value === "queue" || value === "steer") {
                  updateSettings({ followUpBehavior: value });
                }
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-auto min-w-0"
                aria-label={gt`Follow-up behavior`}
              >
                <SelectValue>
                  {settings.followUpBehavior === "queue" ? gt`Queue` : gt`Steer`}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem value="queue">
                  <T>Queue</T>
                </SelectItem>
                <SelectItem value="steer">
                  <T>Steer</T>
                </SelectItem>
              </SelectPopup>
            </Select>
          }
        />
      </SettingsSection>

      <SettingsSection id="side-threads" title={gt`Subagents and side chats`}>
        <SettingsRow
          {...setting("side-thread-open-target")}
          description={
            settings.sideThreadOpenTarget === "panel"
              ? gt`Where a click opens a subagent, a side chat, or a chat on a linked computer. ${{ modifier: modifierLabel }}-click or middle-click opens it in the main view instead.`
              : gt`Where a click opens a subagent, a side chat, or a chat on a linked computer. ${{ modifier: modifierLabel }}-click or middle-click opens it in the side panel instead.`
          }
          resetAction={
            settings.sideThreadOpenTarget !== DEFAULT_UNIFIED_SETTINGS.sideThreadOpenTarget ? (
              <SettingResetButton
                ariaLabel={gt`Reset where subagents and side chats open to default`}
                onClick={() =>
                  updateSettings({
                    sideThreadOpenTarget: DEFAULT_UNIFIED_SETTINGS.sideThreadOpenTarget,
                  })
                }
              />
            ) : null
          }
          control={
            <Select
              value={settings.sideThreadOpenTarget}
              onValueChange={(value) => {
                if (value === "panel" || value === "main") {
                  updateSettings({ sideThreadOpenTarget: value });
                }
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-auto min-w-0"
                aria-label={gt`Open subagents and side chats in`}
              >
                <SelectValue>
                  {settings.sideThreadOpenTarget === "panel" ? gt`Side panel` : gt`Main view`}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem value="panel">
                  <T>Side panel</T>
                </SelectItem>
                <SelectItem value="main">
                  <T>Main view</T>
                </SelectItem>
              </SelectPopup>
            </Select>
          }
        />
      </SettingsSection>

      <SettingsSection {...subsection("file-links")}>
        <SettingsRow
          {...setting("file-link-open-target")}
          description={gt`Where a click on a file in the chat opens it. The dialog leaves the side panel as it is.`}
          resetAction={
            settings.fileLinkOpenTarget !== DEFAULT_UNIFIED_SETTINGS.fileLinkOpenTarget ? (
              <SettingResetButton
                ariaLabel={gt`Reset where file links open to default`}
                onClick={() =>
                  updateSettings({
                    fileLinkOpenTarget: DEFAULT_UNIFIED_SETTINGS.fileLinkOpenTarget,
                  })
                }
              />
            ) : null
          }
          control={
            <Select
              value={settings.fileLinkOpenTarget}
              onValueChange={(value) => {
                if (value === "dialog" || value === "panel") {
                  updateSettings({ fileLinkOpenTarget: value });
                }
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-auto min-w-0"
                aria-label={gt`Open file links in`}
              >
                <SelectValue>
                  {settings.fileLinkOpenTarget === "dialog" ? gt`Dialog` : gt`Side panel`}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem value="dialog">
                  <T>Dialog</T>
                </SelectItem>
                <SelectItem value="panel">
                  <T>Side panel</T>
                </SelectItem>
              </SelectPopup>
            </Select>
          }
        />
      </SettingsSection>

      <SettingsSection id="window" title={gt`Window`}>
        <SettingsRow
          {...setting("window-layout")}
          control={
            <Switch
              aria-label={gt`Tabs`}
              checked={settings.windowLayout === "tabs"}
              onCheckedChange={(checked) =>
                updateSettings({ windowLayout: checked ? "tabs" : "classic" })
              }
            />
          }
        />
        {settings.windowLayout === "tabs" ? (
          <SettingsRow
            {...setting("pin-workspace-pane")}
            control={
              <Select
                value={settings.pinnedWorkspacePane}
                onValueChange={(value) => {
                  if (isPinnedWorkspacePane(value)) updateSettings({ pinnedWorkspacePane: value });
                }}
              >
                <SelectTrigger size="sm" className="w-full sm:w-40" aria-label={gt`Pin a pane`}>
                  <SelectValue>
                    {settings.pinnedWorkspacePane === "none"
                      ? gt`None`
                      : messages(WORKSPACE_SPLIT_PANES[settings.pinnedWorkspacePane].label)}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {PinnedWorkspacePane.literals.map((value) => (
                    <SelectItem key={value} value={value}>
                      {value === "none" ? gt`None` : messages(WORKSPACE_SPLIT_PANES[value].label)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            }
          />
        ) : null}
      </SettingsSection>

      <SettingsSection id="opening-threads" title={gt`Opening chats`}>
        <SettingsRow
          {...setting("open-threads-at-last-user-message")}
          description={gt`Show your last message at the top with the reply below it, instead of jumping to the end.`}
          resetAction={
            settings.openThreadsAtLastUserMessage !==
            DEFAULT_UNIFIED_SETTINGS.openThreadsAtLastUserMessage ? (
              <SettingResetButton
                ariaLabel={gt`Reset open chats at your last message to default`}
                onClick={() =>
                  updateSettings({
                    openThreadsAtLastUserMessage:
                      DEFAULT_UNIFIED_SETTINGS.openThreadsAtLastUserMessage,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.openThreadsAtLastUserMessage}
              onCheckedChange={(checked) =>
                updateSettings({ openThreadsAtLastUserMessage: Boolean(checked) })
              }
              aria-label={gt`Open chats at your last message`}
            />
          }
        />
      </SettingsSection>

      <SettingsSection {...subsection("activity")}>
        <ChatDetailRow />
        <AdvancedSettings
          label={gt`More`}
          targetIds={[setting("tool-call-visibility").id, setting("fold-background-updates").id]}
        >
          <ToolCallVisibilityRow />
          <FoldBackgroundUpdatesRow />
        </AdvancedSettings>
      </SettingsSection>

      <DiffSection />
      <SettingsSection {...subsection("screen-reader")}>
        <ScreenReaderAnnouncementsRow />
        <ScreenReaderWindowTitleRow />
      </SettingsSection>
    </SettingsPageContainer>
  );
}

const isChatDetail = Schema.is(ChatDetail);
const isPinnedWorkspacePane = Schema.is(PinnedWorkspacePane);

export function ChatDetailRow() {
  const messages = useMessages();
  const setting = useSearchableSetting();
  const gt = useGT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      {...setting("chat-detail")}
      description={gt`For every chat without a choice of its own.`}
      resetAction={
        settings.chatDetail !== DEFAULT_UNIFIED_SETTINGS.chatDetail ? (
          <SettingResetButton
            ariaLabel={gt`Reset chat detail to default`}
            onClick={() => updateSettings({ chatDetail: DEFAULT_UNIFIED_SETTINGS.chatDetail })}
          />
        ) : null
      }
      control={
        <Select
          value={settings.chatDetail}
          onValueChange={(value) => {
            if (isChatDetail(value)) updateSettings({ chatDetail: value });
          }}
        >
          <SelectTrigger size="sm" className="w-full sm:w-40" aria-label={gt`Chat detail`}>
            <SelectValue>{messages(CHAT_DETAIL_LABELS[settings.chatDetail])}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {ChatDetail.literals.map((value) => (
              <SelectItem key={value} value={value}>
                {messages(CHAT_DETAIL_LABELS[value])}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

const TOOL_CALL_VISIBILITY_LABELS: Record<ToolCallVisibility, string | Msg> = {
  showAll: msg("Show all"),
  hideSuccessful: msg("Hide successful"),
  hideAll: msg("Hide all"),
  zen: msg({ context: "tool call visibility" })`Zen`,
};

const isToolCallVisibility = Schema.is(ToolCallVisibility);

function ToolCallVisibilityRow() {
  const messages = useMessages();
  const setting = useSearchableSetting();
  const gt = useGT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      {...setting("tool-call-visibility")}
      description={gt`Hide the commands, edits, and searches agents run. Hide successful keeps failures. Zen shows only final answers. Approvals, questions, and errors always show.`}
      resetAction={
        settings.toolCallVisibility !== DEFAULT_UNIFIED_SETTINGS.toolCallVisibility ? (
          <SettingResetButton
            ariaLabel={gt`Reset tool calls in chat to default`}
            onClick={() =>
              updateSettings({ toolCallVisibility: DEFAULT_UNIFIED_SETTINGS.toolCallVisibility })
            }
          />
        ) : null
      }
      control={
        <Select
          value={settings.toolCallVisibility}
          onValueChange={(value) => {
            if (isToolCallVisibility(value)) updateSettings({ toolCallVisibility: value });
          }}
        >
          <SelectTrigger size="sm" className="w-full sm:w-40" aria-label={gt`Tool calls in chat`}>
            <SelectValue>
              {messages(TOOL_CALL_VISIBILITY_LABELS[settings.toolCallVisibility])}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {ToolCallVisibility.literals.map((value) => (
              <SelectItem key={value} value={value}>
                {messages(TOOL_CALL_VISIBILITY_LABELS[value])}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

function FoldBackgroundUpdatesRow() {
  const setting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  return (
    <SettingsRow
      {...setting("fold-background-updates")}
      devicePreference
      description={gt`Fold short subagent and pull request updates once a newer reply replaces them. Expand the work duration to see them again.`}
      control={
        <Switch
          checked={settings.foldBackgroundUpdates}
          onCheckedChange={(checked) => updateSettings({ foldBackgroundUpdates: Boolean(checked) })}
          aria-label={gt`Fold background updates`}
        />
      }
    />
  );
}

const SCREEN_READER_ANNOUNCEMENTS_LABELS: Record<ScreenReaderAnnouncements, string> = {
  status: msg("Status only"),
  messages: msg("Status and messages"),
  everything: msg("Everything"),
};

const isScreenReaderAnnouncements = Schema.is(ScreenReaderAnnouncements);

function ScreenReaderAnnouncementsRow() {
  const messages = useMessages();
  const setting = useSearchableSetting();
  const gt = useGT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      {...setting("screen-reader-announcements")}
      description={gt`What a screen reader hears from the open chat: a turn starting, needing you, and ending. Status and messages adds what the agent writes before its last message. Everything adds each step.`}
      resetAction={
        settings.screenReaderAnnouncements !==
        DEFAULT_UNIFIED_SETTINGS.screenReaderAnnouncements ? (
          <SettingResetButton
            ariaLabel={gt`Reset screen reader announcements to default`}
            onClick={() =>
              updateSettings({
                screenReaderAnnouncements: DEFAULT_UNIFIED_SETTINGS.screenReaderAnnouncements,
              })
            }
          />
        ) : null
      }
      control={
        <Select
          value={settings.screenReaderAnnouncements}
          onValueChange={(value) => {
            if (isScreenReaderAnnouncements(value)) {
              updateSettings({ screenReaderAnnouncements: value });
            }
          }}
        >
          <SelectTrigger
            size="sm"
            className="w-full sm:w-48"
            aria-label={gt`Screen reader announcements`}
          >
            <SelectValue>
              {messages(SCREEN_READER_ANNOUNCEMENTS_LABELS[settings.screenReaderAnnouncements])}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {ScreenReaderAnnouncements.literals.map((value) => (
              <SelectItem key={value} value={value}>
                {messages(SCREEN_READER_ANNOUNCEMENTS_LABELS[value])}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

function ScreenReaderWindowTitleRow() {
  const setting = useSearchableSetting();
  const gt = useGT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      {...setting("screen-reader-window-title")}
      description={gt`Start the window title with the chat's status, like Needs approval, and its name, so screen readers read them first when you switch apps. Taskbars, shared screens, and time trackers see it too.`}
      resetAction={
        settings.screenReaderWindowTitle !== DEFAULT_UNIFIED_SETTINGS.screenReaderWindowTitle ? (
          <SettingResetButton
            ariaLabel={gt`Reset screen reader window title to default`}
            onClick={() =>
              updateSettings({
                screenReaderWindowTitle: DEFAULT_UNIFIED_SETTINGS.screenReaderWindowTitle,
              })
            }
          />
        ) : null
      }
      control={
        <Switch
          checked={settings.screenReaderWindowTitle}
          onCheckedChange={(checked) => updateSettings({ screenReaderWindowTitle: checked })}
          aria-label={gt`Screen reader window title`}
        />
      }
    />
  );
}

function DiffColorsSettingsRow() {
  const setting = useSearchableSetting();
  const gt = useGT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      {...setting("diff-color-scheme")}
      description={gt`Choose colors for additions and deletions, including change counts.`}
      resetAction={
        settings.diffColorScheme !== DEFAULT_UNIFIED_SETTINGS.diffColorScheme ? (
          <SettingResetButton
            ariaLabel={gt`Reset diff colors to default`}
            onClick={() =>
              updateSettings({ diffColorScheme: DEFAULT_UNIFIED_SETTINGS.diffColorScheme })
            }
          />
        ) : null
      }
      control={
        <div className="w-full sm:w-auto sm:min-w-40">
          <Select
            value={settings.diffColorScheme}
            onValueChange={(value) => {
              if (value === "red-green" || value === "blue-orange")
                updateSettings({ diffColorScheme: value });
            }}
          >
            <SelectTrigger size="sm" className="w-full min-w-0" aria-label={gt`Diff colors`}>
              <span
                aria-hidden="true"
                className={
                  settings.diffColorScheme === "blue-orange"
                    ? "flex shrink-0 flex-row-reverse gap-1"
                    : "flex shrink-0 gap-1"
                }
              >
                <span className="size-2 rounded-full bg-diff-deletion" />
                <span className="size-2 rounded-full bg-diff-addition" />
              </span>
              <SelectValue>
                {settings.diffColorScheme === "blue-orange" ? gt`Blue & orange` : gt`Red & green`}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              <SelectItem value="red-green">
                <T>Red & green (default)</T>
              </SelectItem>
              <SelectItem value="blue-orange">
                <T>Blue & orange</T>
              </SelectItem>
            </SelectPopup>
          </Select>
        </div>
      }
    />
  );
}

function DiffSection() {
  const subsection = useSettingsSubsection();
  const messages = useMessages();
  const setting = useSearchableSetting();
  const gt = useGT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();

  return (
    <SettingsSection {...subsection("diffs")}>
      <SettingsRow
        {...setting("diff-layout")}
        description={gt`Show diffs stacked or side by side. The toggle in the diff toolbar changes this too.`}
        resetAction={
          settings.diffLayout !== DEFAULT_UNIFIED_SETTINGS.diffLayout ? (
            <SettingResetButton
              ariaLabel={gt`Reset diff layout to default`}
              onClick={() => updateSettings({ diffLayout: DEFAULT_UNIFIED_SETTINGS.diffLayout })}
            />
          ) : null
        }
        control={
          <Select
            value={settings.diffLayout}
            onValueChange={(value) => {
              if (value === "stacked" || value === "split") {
                updateSettings({ diffLayout: value });
              }
            }}
          >
            <SelectTrigger size="sm" className="w-full sm:w-40" aria-label={gt`Diff layout`}>
              <SelectValue>{messages(DIFF_LAYOUT_LABELS[settings.diffLayout])}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              <SelectItem hideIndicator value="stacked">
                {messages(DIFF_LAYOUT_LABELS.stacked)}
              </SelectItem>
              <SelectItem hideIndicator value="split">
                {messages(DIFF_LAYOUT_LABELS.split)}
              </SelectItem>
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        {...setting("hide-whitespace-changes")}
        description={gt`Set whether the diff panel ignores whitespace-only edits by default.`}
        resetAction={
          settings.diffIgnoreWhitespace !== DEFAULT_UNIFIED_SETTINGS.diffIgnoreWhitespace ? (
            <SettingResetButton
              ariaLabel={gt`Reset diff whitespace changes to default`}
              onClick={() =>
                updateSettings({
                  diffIgnoreWhitespace: DEFAULT_UNIFIED_SETTINGS.diffIgnoreWhitespace,
                })
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={settings.diffIgnoreWhitespace}
            onCheckedChange={(checked) =>
              updateSettings({ diffIgnoreWhitespace: Boolean(checked) })
            }
            aria-label={gt`Hide whitespace changes by default`}
          />
        }
      />
      <SettingsRow
        {...setting("default-diff-file-state")}
        description={gt`Start with files expanded or collapsed when opening diffs or a pull request's Code tab.`}
        resetAction={
          settings.diffFilesCollapsed !== DEFAULT_UNIFIED_SETTINGS.diffFilesCollapsed ? (
            <SettingResetButton
              ariaLabel={gt`Reset default diff file state to default`}
              onClick={() =>
                updateSettings({
                  diffFilesCollapsed: DEFAULT_UNIFIED_SETTINGS.diffFilesCollapsed,
                })
              }
            />
          ) : null
        }
        control={
          <Select
            value={settings.diffFilesCollapsed ? "collapsed" : "expanded"}
            onValueChange={(value) => {
              if (value === "expanded" || value === "collapsed") {
                updateSettings({ diffFilesCollapsed: value === "collapsed" });
              }
            }}
          >
            <SelectTrigger
              size="sm"
              className="w-full sm:w-40"
              aria-label={gt`Default diff file state`}
            >
              <SelectValue>
                {settings.diffFilesCollapsed ? gt`Collapsed` : gt`Expanded`}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              <SelectItem hideIndicator value="expanded">
                <T>Expanded</T>
              </SelectItem>
              <SelectItem hideIndicator value="collapsed">
                <T>Collapsed</T>
              </SelectItem>
            </SelectPopup>
          </Select>
        }
      />
      <DiffColorsSettingsRow />
      <SettingsRow
        {...setting("proactive-panels")}
        description={gt`Open active subagents and linked pull requests first. Otherwise, open Changes for edits to at least 3 files or 50 lines.`}
        resetAction={
          settings.proactivePanelsEnabled !== DEFAULT_UNIFIED_SETTINGS.proactivePanelsEnabled ? (
            <SettingResetButton
              ariaLabel={gt`Reset proactive panels to default`}
              onClick={() =>
                updateSettings({
                  proactivePanelsEnabled: DEFAULT_UNIFIED_SETTINGS.proactivePanelsEnabled,
                })
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={settings.proactivePanelsEnabled}
            onCheckedChange={(checked) =>
              updateSettings({ proactivePanelsEnabled: Boolean(checked) })
            }
            aria-label={gt`Open subagents, pull requests, and changes panels proactively`}
          />
        }
      />
      <PullRequestLinksOpenInAppSetting />
    </SettingsSection>
  );
}

function PromptSuggestionsRow() {
  const setting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["promptSuggestionsEnabled"]);
  const gt = useGT();
  return (
    <SettingsRow
      serverScoped
      {...setting("prompt-suggestions")}
      settingKeys={["promptSuggestionsEnabled"]}
      description={gt`Show a predicted next message in the empty composer after a turn, for providers that support it. Tab uses it on web and desktop, Space on mobile. Each is an extra cached request on your plan. Open chats may need a restart to pick up a change.`}
      resetAction={
        mixed ||
        settings.promptSuggestionsEnabled !== DEFAULT_UNIFIED_SETTINGS.promptSuggestionsEnabled ? (
          <SettingResetButton
            ariaLabel={gt`Reset suggest next prompt to default`}
            onClick={() =>
              updateSettings({
                promptSuggestionsEnabled: DEFAULT_UNIFIED_SETTINGS.promptSuggestionsEnabled,
              })
            }
          />
        ) : null
      }
      control={
        <ScopedSwitch
          settingKeys={["promptSuggestionsEnabled"]}
          checked={settings.promptSuggestionsEnabled}
          onCheckedChange={(checked) =>
            updateSettings({ promptSuggestionsEnabled: Boolean(checked) })
          }
          aria-label={gt`Suggest next prompt`}
        />
      }
    />
  );
}

/** The Providers panel can render without a settings scope, as its tests do; this row needs one. */
export function CompactIdleThreadsRow() {
  return useOptionalSettingsScope() === null ? null : <ScopedCompactIdleThreadsRow />;
}

const IDLE_COMPACTION_MODE_LABELS: Record<IdleCompactionMode, string | Msg> = {
  onReturn: msg("When you return"),
  beforeCacheExpires: msg("Before the cache expires (beta)"),
  off: msg({ context: "idle thread compaction mode" })`Never`,
};

function ScopedCompactIdleThreadsRow() {
  const setting = useSearchableSetting();
  const gt = useGT();
  const messages = useMessages();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const { targets } = useSettingsScope();
  const idleCompaction = scopedIdleCompaction(targets.length > 0 ? targets : [{ settings }]);

  return (
    <SettingsRow
      serverScoped
      settingKeys={["idleCompaction", "compactIdleThreads"]}
      mixed={idleCompaction.mixed}
      {...setting("compact-idle-threads")}
      description={gt`When to compact an idle Claude chat over 200,000 tokens: after you return, just before its prompt cache expires, or never. Each Claude provider can override this.`}
      resetAction={
        globalIdleCompaction(settings) !== globalIdleCompaction(DEFAULT_UNIFIED_SETTINGS) ? (
          <SettingResetButton
            ariaLabel={gt`Reset compact idle chats to default`}
            onClick={() =>
              updateSettings({ idleCompaction: globalIdleCompaction(DEFAULT_UNIFIED_SETTINGS) })
            }
          />
        ) : null
      }
      control={
        <Select
          value={idleCompaction.mixed ? null : globalIdleCompaction(settings)}
          onValueChange={(value) => {
            const mode = IDLE_COMPACTION_MODES.find((candidate) => candidate.value === value);
            if (mode) updateSettings({ idleCompaction: mode.value });
          }}
        >
          <SelectTrigger size="sm" className="w-full sm:w-56" aria-label={gt`Compact idle chats`}>
            <SelectValue>
              {(value: string | null) =>
                value === null
                  ? gt`Mixed`
                  : IDLE_COMPACTION_MODES.some((mode) => mode.value === value)
                    ? messages(IDLE_COMPACTION_MODE_LABELS[value as IdleCompactionMode])
                    : undefined
              }
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {IDLE_COMPACTION_MODES.map((mode) => (
              <SelectItem
                hideIndicator
                key={mode.value}
                value={mode.value}
                // A server from before modes has only the on/off switch, so it cannot store "Never".
                disabled={mode.value === "off" && !idleCompaction.neverAvailable}
              >
                {messages(IDLE_COMPACTION_MODE_LABELS[mode.value])}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

export function ThreadsSettingsPanel() {
  const subsection = useSettingsSubsection();
  const setting = useSearchableSetting();
  const messages = useMessages();
  const gt = useGT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const navigate = useNavigate();
  const { environment, connectedEnvironments, target, scope, configPending } = useSettingsScope();
  const isProjectScope = scope.kind === "project" || scope.kind === "checkout";
  const environmentId = environment?.environmentId ?? null;
  const hasServerTargets = connectedEnvironments.length > 0;
  const mixedResponseStreamingMode = useScopedSettingsMixed(["responseStreamingMode"]);
  const providersByEnvironment = useEnvironmentProvidersIgnoringCheckedAt();
  const serverProviders =
    (environment?.serverConfig
      ? providersByEnvironment.get(environment.environmentId)
      : undefined) ?? EMPTY_SERVER_PROVIDERS;
  const supportsAutoSettlementScope = connectedEnvironments.every(
    (target) => target.serverConfig?.environment.capabilities.threadAutoSettlementScope === true,
  );

  const textGenerationTargets = useTextGenerationTargets({
    environmentId,
    settings,
    providers: serverProviders.filter((provider) => provider.supportsTextGeneration !== false),
    projectId: target?.projectId ?? null,
    selections: [settings.textGenerationModelSelection],
  });
  const textGenerationProviders = textGenerationTargets.providers;
  const textGenerationModelSelection = resolveAppModelSelectionState(
    settings,
    textGenerationProviders,
    textGenerationTargets.entries,
  );
  const textGenInstanceId = textGenerationModelSelection.instanceId;
  const textGenModel = textGenerationModelSelection.model;
  const textGenModelOptions = textGenerationModelSelection.options;
  const textGenerationModelInstanceEntries = textGenerationTargets.entries;
  const hasTextGenerationProvider = textGenerationModelInstanceEntries.some(
    (entry) => entry.enabled && entry.isAvailable,
  );
  const textGenInstanceEntry = textGenerationModelInstanceEntries.find(
    (entry) => entry.instanceId === textGenInstanceId,
  );
  const textGenProvider: ProviderDriverKind =
    textGenInstanceEntry?.driverKind ?? DEFAULT_DRIVER_KIND;
  const textGenerationModelOptionsByInstance = getTextGenerationModelOptionsByInstance(
    settings,
    textGenerationProviders,
    textGenInstanceId,
    textGenModel,
  );
  const isTextGenerationModelDirty = !Equal.equals(
    settings.textGenerationModelSelection ?? null,
    DEFAULT_UNIFIED_SETTINGS.textGenerationModelSelection ?? null,
  );
  const textGenerationModelDisabledReason = useScopedModelDisabledReason(
    "textGenerationModelSelection",
    settings,
    textGenerationModelInstanceEntries,
  );
  const mixedAddProjectBaseDirectory = useScopedSettingsMixed(["addProjectBaseDirectory"]);
  const mixedTextGenerationModel = useScopedSettingsMixed(["textGenerationModelSelection"]);

  return (
    <SettingsPageContainer>
      <SettingsSection {...subsection("new-projects")}>
        <SettingsRow
          serverScoped
          settingKeys={["addProjectBaseDirectory"]}
          {...setting("add-project-starts-in")}
          description={gt`Leave empty to use "~/" when the Add Project browser opens.`}
          resetAction={
            settings.addProjectBaseDirectory !==
            DEFAULT_UNIFIED_SETTINGS.addProjectBaseDirectory ? (
              <SettingResetButton
                ariaLabel={gt`Reset add project base directory to default`}
                onClick={() =>
                  updateSettings({
                    addProjectBaseDirectory: DEFAULT_UNIFIED_SETTINGS.addProjectBaseDirectory,
                  })
                }
              />
            ) : null
          }
          control={
            <DraftInput
              size="sm"
              className="w-full sm:w-72"
              dir="ltr"
              value={mixedAddProjectBaseDirectory ? "" : settings.addProjectBaseDirectory}
              onCommit={(next) => updateSettings({ addProjectBaseDirectory: next })}
              normalizeDraft={resolvePastedPath}
              placeholder={mixedAddProjectBaseDirectory ? gt`Mixed` : "~/"}
              spellCheck={false}
              aria-label={gt`Add project base directory`}
            />
          }
        />
        <SettingsRow
          serverScoped
          settingKeys={["ghqCloneLayout"]}
          {...setting("ghq-clone-layout")}
          description={gt`Clones go to github.com/owner/repo under the folder above, like ghq.`}
          resetAction={
            settings.ghqCloneLayout !== DEFAULT_UNIFIED_SETTINGS.ghqCloneLayout ? (
              <SettingResetButton
                ariaLabel={gt`Reset clone into host folders to default`}
                onClick={() =>
                  updateSettings({ ghqCloneLayout: DEFAULT_UNIFIED_SETTINGS.ghqCloneLayout })
                }
              />
            ) : null
          }
          control={
            <ScopedSwitch
              settingKeys={["ghqCloneLayout"]}
              checked={settings.ghqCloneLayout}
              onCheckedChange={(checked) => updateSettings({ ghqCloneLayout: Boolean(checked) })}
              aria-label={gt`Clone into host folders`}
            />
          }
        />
      </SettingsSection>

      <ProjectDefaultsSettings category="general" />

      {!isProjectScope ? (
        <SettingsSection id="snooze" title={gt`Snooze`}>
          <SnoozePresetsRow />
        </SettingsSection>
      ) : null}

      <SettingsSection {...subsection("usage-limits")}>
        <SettingsRow
          serverScoped
          {...setting("at-a-limit")}
          settingKeys={["atUsageLimit"]}
          control={
            <Select
              value={resolveAtUsageLimit(settings)}
              onValueChange={(value) => {
                if (value === "ask" || value === "continue" || value === "wait") {
                  updateSettings({ atUsageLimit: value });
                }
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`At a limit`}>
                <SelectValue>
                  {(value) =>
                    value === "continue"
                      ? gt`Continue with another agent`
                      : value === "wait"
                        ? gt`Wait`
                        : gt`Ask`
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="ask">{gt`Ask`}</SelectItem>
                <SelectItem value="continue">{gt`Continue with another agent`}</SelectItem>
                <SelectItem value="wait">{gt`Wait`}</SelectItem>
              </SelectPopup>
            </Select>
          }
        />
      </SettingsSection>

      {!isProjectScope ? (
        <SettingsSection id="agent-groups" title={gt`Agent groups`}>
          <SwarmLimitSettings />
        </SettingsSection>
      ) : null}

      {hasServerTargets ? (
        <SettingsSection {...subsection("auto-settle")}>
          <SettingsRow
            serverScoped
            settingKeys={["sidebarAutoSettleOnMerge"]}
            {...setting("auto-settle-merged-threads")}
            description={gt`A chat is done when its pull request merges. A closed pull request always marks it as done.`}
            resetAction={
              settings.sidebarAutoSettleOnMerge !==
              DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleOnMerge ? (
                <SettingResetButton
                  ariaLabel={gt`Reset merged chats to default`}
                  onClick={() =>
                    updateSettings({
                      sidebarAutoSettleOnMerge: DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleOnMerge,
                    })
                  }
                />
              ) : null
            }
            control={
              <ScopedSwitch
                settingKeys={["sidebarAutoSettleOnMerge"]}
                checked={settings.sidebarAutoSettleOnMerge}
                onCheckedChange={(checked) =>
                  updateSettings({ sidebarAutoSettleOnMerge: Boolean(checked) })
                }
                aria-label={gt`Merged chats are done`}
              />
            }
          />

          <SettingsRow
            serverScoped
            settingKeys={["sidebarAutoSettleAfterDays"]}
            {...setting("auto-settle-inactive-threads")}
            description={gt`Chats with no activity for this long are marked as done.`}
            resetAction={
              settings.sidebarAutoSettleAfterDays !==
              DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleAfterDays ? (
                <SettingResetButton
                  ariaLabel={gt`Reset quiet chats to default`}
                  onClick={() =>
                    updateSettings({
                      sidebarAutoSettleAfterDays:
                        DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleAfterDays,
                    })
                  }
                />
              ) : null
            }
            control={
              <ScopedSwitch
                settingKeys={["sidebarAutoSettleAfterDays"]}
                checked={settings.sidebarAutoSettleAfterDays !== null}
                onCheckedChange={(checked) =>
                  updateSettings({
                    sidebarAutoSettleAfterDays: checked ? AUTO_SETTLE_DEFAULT_DAYS : null,
                  })
                }
                aria-label={gt`Quiet chats are done`}
              />
            }
          />
          {settings.sidebarAutoSettleAfterDays !== null ? (
            <SettingsRow
              serverScoped
              settingKeys={["sidebarAutoSettleAfterDays"]}
              title={setting("days-before-auto-settle").title}
              description={gt`Any new activity brings a chat back.`}
              control={
                <AutoSettleDaysInput
                  value={settings.sidebarAutoSettleAfterDays}
                  onCommit={(days, options) =>
                    updateSettings({ sidebarAutoSettleAfterDays: days }, options)
                  }
                />
              }
            />
          ) : null}
          {settings.sidebarAutoSettleAfterDays !== null && supportsAutoSettlementScope ? (
            <SettingsRow
              serverScoped
              settingKeys={["sidebarAutoSettleKeepPullRequests"]}
              title={gt`Keep chats with a PR`}
              description={gt`Quiet chats with a pull request stay. Merging or closing it marks them as done.`}
              control={
                <ScopedSwitch
                  settingKeys={["sidebarAutoSettleKeepPullRequests"]}
                  checked={settings.sidebarAutoSettleKeepPullRequests}
                  onCheckedChange={(checked) =>
                    updateSettings({ sidebarAutoSettleKeepPullRequests: checked })
                  }
                  aria-label={gt`Keep chats with a PR`}
                />
              }
            />
          ) : null}
        </SettingsSection>
      ) : null}

      <SettingsSection {...subsection("text-generation")}>
        <SettingsRow
          serverScoped
          settingKeys={["textGenerationModelSelection"]}
          {...setting("text-generation-model")}
          description={gt`For chat titles and other generated text. Source control has its own setting. Text generators from Agents & accounts also appear here.`}
          resetAction={
            hasServerTargets && isTextGenerationModelDirty ? (
              <SettingResetButton
                ariaLabel={gt`Reset text generation model to default`}
                onClick={() =>
                  updateSettings({
                    textGenerationModelSelection:
                      DEFAULT_UNIFIED_SETTINGS.textGenerationModelSelection,
                  })
                }
              />
            ) : null
          }
          control={
            !hasServerTargets ? (
              <span className="text-sm text-muted-foreground">
                {configPending ? (
                  <T>Loading…</T>
                ) : (
                  <T>Connect a computer to choose its text generation model.</T>
                )}
              </span>
            ) : !hasTextGenerationProvider ? (
              <span className="text-sm text-muted-foreground">
                <T>No text generation providers available.</T>
              </span>
            ) : (
              <div className="flex flex-wrap items-center justify-end gap-1.5">
                <ProviderModelPicker
                  environmentId={environmentId}
                  activeInstanceId={textGenInstanceId}
                  model={textGenModel}
                  lockedProvider={null}
                  instanceEntries={textGenerationModelInstanceEntries}
                  modelOptionsByInstance={textGenerationModelOptionsByInstance}
                  triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                  settingLabel={gt`Text generation model`}
                  {...(mixedTextGenerationModel ? { triggerLabel: gt`Mixed` } : {})}
                  getModelDisabledReason={textGenerationModelDisabledReason}
                  {...(environmentId
                    ? {
                        onOpenProviderSetup: (instanceId: ProviderInstanceId) => {
                          void navigate({
                            to: "/settings/providers",
                            search: { environmentId, instanceId },
                          });
                        },
                      }
                    : {})}
                  onInstanceModelChange={(instanceId, model) => {
                    const reason = textGenerationModelDisabledReason(instanceId, model);
                    if (reason) {
                      toastManager.add({
                        type: "error",
                        title: gt`Text generation model not saved`,
                        description: reason,
                      });
                      return;
                    }
                    updateSettings({
                      textGenerationModelSelection: resolveAppModelSelectionState(
                        {
                          ...settings,
                          textGenerationModelSelection: pickModelSelection(
                            textGenerationModelSelection,
                            instanceId,
                            model,
                          ),
                        },
                        textGenerationProviders,
                        textGenerationTargets.entries,
                      ),
                    });
                  }}
                />
                {textGenInstanceEntry ? (
                  <TraitsPicker
                    provider={textGenProvider}
                    models={textGenInstanceEntry?.models ?? []}
                    model={textGenModel}
                    modelOptions={textGenModelOptions}
                    allowPromptInjectedEffort={false}
                    includePlanAgent={selectsPlanAgent(textGenModelOptions)}
                    triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                    onModelOptionsChange={(nextOptions) => {
                      updateSettings({
                        textGenerationModelSelection: resolveAppModelSelectionState(
                          {
                            ...settings,
                            textGenerationModelSelection: createModelSelection(
                              textGenInstanceId,
                              textGenModel,
                              nextOptions,
                            ),
                          },
                          textGenerationProviders,
                          textGenerationTargets.entries,
                        ),
                      });
                    }}
                  />
                ) : null}
              </div>
            )
          }
        />
        <PromptSuggestionsRow />
        <AdvancedSettings
          targetIds={[setting("thread-title-instructions").id, setting("response-streaming").id]}
        >
          <ThreadTitleInstructionsSettings />
          <SettingsRow
            serverScoped
            settingKeys={["responseStreamingMode"]}
            {...setting("response-streaming")}
            description={
              mixedResponseStreamingMode
                ? gt`The selected targets use different streaming modes.`
                : messages(RESPONSE_STREAMING_MODE_DESCRIPTIONS[settings.responseStreamingMode])
            }
            resetAction={
              settings.responseStreamingMode !== DEFAULT_UNIFIED_SETTINGS.responseStreamingMode ? (
                <SettingResetButton
                  ariaLabel={gt`Reset response streaming to default`}
                  onClick={() =>
                    updateSettings({
                      responseStreamingMode: DEFAULT_UNIFIED_SETTINGS.responseStreamingMode,
                    })
                  }
                />
              ) : null
            }
            control={
              <Select
                value={mixedResponseStreamingMode ? null : settings.responseStreamingMode}
                onValueChange={(value) => {
                  if (value === "turn" || value === "paragraph") {
                    updateSettings({ responseStreamingMode: value });
                  }
                }}
              >
                <SelectTrigger
                  size="sm"
                  className="w-full sm:w-56"
                  aria-label={gt`Response streaming`}
                >
                  <SelectValue>
                    {(value: ResponseStreamingMode | null) =>
                      value === null ? gt`Mixed` : messages(RESPONSE_STREAMING_MODE_LABELS[value])
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem hideIndicator value="turn">
                    {messages(RESPONSE_STREAMING_MODE_LABELS.turn)}
                  </SelectItem>
                  <SelectItem hideIndicator value="paragraph">
                    {messages(RESPONSE_STREAMING_MODE_LABELS.paragraph)}
                  </SelectItem>
                </SelectPopup>
              </Select>
            }
          />
        </AdvancedSettings>
      </SettingsSection>
    </SettingsPageContainer>
  );
}

const AGENT_FEEDBACK_MODES = AgentFeedbackMode.literals;
const AGENT_FEEDBACK_MODE_LABELS: Record<AgentFeedbackMode, string> = {
  off: msg("Off"),
  "on-request": msg("When I ask"),
  auto: msg("Automatic"),
};
const AGENT_FEEDBACK_MODE_DESCRIPTIONS: Record<AgentFeedbackMode, string> = {
  off: msg("Agents do not save feedback reports."),
  "on-request": msg("You review reports you ask for before saving them."),
  auto: msg("Agents also report problems they run into on their own."),
};

function AgentFeedbackRow() {
  const searchableSetting = useSearchableSetting();
  const { scope, connectedEnvironments } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  const m = useMessages();
  const mixed = useScopedSettingsMixed(["agentFeedback"]);
  if (
    scope.kind === "project" ||
    scope.kind === "checkout" ||
    connectedEnvironments.length === 0 ||
    connectedEnvironments.some(
      (environment) => environment.serverConfig?.environment.capabilities.agentFeedback !== true,
    )
  )
    return null;
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("agent-feedback")}
      settingKeys={["agentFeedback"]}
      description={
        mixed
          ? gt`The selected computers use different agent feedback modes.`
          : gt`${{ modeDetails: m(AGENT_FEEDBACK_MODE_DESCRIPTIONS[settings.agentFeedback.mode]) }} Reports are saved on the host. They can be sent to a configured collector if telemetry allows.`
      }
      control={
        <Select
          value={mixed ? null : settings.agentFeedback.mode}
          onValueChange={(mode) => {
            if (mode !== null) updateSettings({ agentFeedback: { mode } });
          }}
        >
          <div className="w-full sm:w-40">
            <SelectTrigger size="sm" aria-label={gt`Agent feedback`}>
              <SelectValue>
                {(mode: AgentFeedbackMode | null) =>
                  mode === null ? gt`Mixed` : m(AGENT_FEEDBACK_MODE_LABELS[mode])
                }
              </SelectValue>
            </SelectTrigger>
          </div>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {AGENT_FEEDBACK_MODES.map((mode) => (
              <SelectItem key={mode} hideIndicator value={mode}>
                {m(AGENT_FEEDBACK_MODE_LABELS[mode])}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

export function MaintenanceSettingsPanel() {
  const subsection = useSettingsSubsection();
  const setting = useSearchableSetting();
  const gt = useGT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const { scope, environment, connectedEnvironments, configPending } = useSettingsScope();
  const environmentId = environment?.environmentId ?? null;
  const isEnvironmentScope = scope.environmentIds.length === 1 && environmentId !== null;
  const hasServerTargets = connectedEnvironments.length > 0;

  return (
    <SettingsPageContainer>
      <SettingsSection {...subsection("updates")}>
        <SettingsRow
          serverScoped
          settingKeys={["enableProviderUpdateChecks"]}
          {...setting("provider-update-checks")}
          description={gt`Check installed provider CLIs for newer available versions and fetch model catalog updates. When off, new models may not appear.`}
          resetAction={
            settings.enableProviderUpdateChecks !==
            DEFAULT_UNIFIED_SETTINGS.enableProviderUpdateChecks ? (
              <SettingResetButton
                ariaLabel={gt`Reset provider update checks to default`}
                onClick={() =>
                  updateSettings({
                    enableProviderUpdateChecks: DEFAULT_UNIFIED_SETTINGS.enableProviderUpdateChecks,
                  })
                }
              />
            ) : null
          }
          control={
            <ScopedSwitch
              settingKeys={["enableProviderUpdateChecks"]}
              checked={settings.enableProviderUpdateChecks}
              onCheckedChange={(checked) =>
                updateSettings({ enableProviderUpdateChecks: Boolean(checked) })
              }
              aria-label={gt`Check provider versions`}
            />
          }
        />
        <SettingsRow
          {...setting("continue-threads-after-server-update")}
          serverScoped
          settingKeys={["continueThreadsAfterServerUpdate"]}
          description={gt`Automatically resume interrupted chats after an update, crash, or computer restart on the selected computers.`}
          status={
            !configPending && !hasServerTargets
              ? gt`All selected connected computers must support restart continuation.`
              : undefined
          }
          resetAction={
            hasServerTargets &&
            settings.continueThreadsAfterServerUpdate !==
              DEFAULT_UNIFIED_SETTINGS.continueThreadsAfterServerUpdate ? (
              <SettingResetButton
                ariaLabel={gt`Reset continue chats after restarts to default`}
                onClick={() =>
                  updateSettings({
                    continueThreadsAfterServerUpdate:
                      DEFAULT_UNIFIED_SETTINGS.continueThreadsAfterServerUpdate,
                  })
                }
              />
            ) : null
          }
          control={
            <ScopedSwitch
              settingKeys={["continueThreadsAfterServerUpdate"]}
              checked={settings.continueThreadsAfterServerUpdate}
              disabled={!hasServerTargets}
              onCheckedChange={(checked) =>
                updateSettings({ continueThreadsAfterServerUpdate: Boolean(checked) })
              }
              aria-label={gt`Continue chats after restarts`}
            />
          }
        />
        <KeepTerminalsRow />
      </SettingsSection>

      <SettingsSection {...subsection("background")}>
        <BackgroundActivitySettingsRow />
        <SettingsRow
          serverScoped
          settingKeys={["keepAwakeWhileAgentsWork"]}
          {...setting("keep-awake-while-agents-work")}
          description={gt`Stop the computer from going to sleep while agents are working, and let it sleep once they finish. Closing a laptop lid still puts it to sleep.`}
          resetAction={
            settings.keepAwakeWhileAgentsWork !==
            DEFAULT_UNIFIED_SETTINGS.keepAwakeWhileAgentsWork ? (
              <SettingResetButton
                ariaLabel={gt`Reset keep awake while agents work to default`}
                onClick={() =>
                  updateSettings({
                    keepAwakeWhileAgentsWork: DEFAULT_UNIFIED_SETTINGS.keepAwakeWhileAgentsWork,
                  })
                }
              />
            ) : null
          }
          control={
            <ScopedSwitch
              settingKeys={["keepAwakeWhileAgentsWork"]}
              checked={settings.keepAwakeWhileAgentsWork}
              onCheckedChange={(checked) =>
                updateSettings({ keepAwakeWhileAgentsWork: Boolean(checked) })
              }
              aria-label={gt`Keep awake while agents work`}
            />
          }
        />
      </SettingsSection>

      <StorageCleanupSections />

      <SettingsSection {...subsection("diagnostics-section")}>
        <AgentFeedbackRow />
        <SettingsRow
          {...setting("diagnostics")}
          description={
            isEnvironmentScope
              ? gt`Inspect processes, resource use, and logs on this computer.`
              : gt`Inspect processes, resource use, and logs on one computer at a time.`
          }
          control={
            <Button
              render={
                <Link to="/settings/diagnostics" search={{ machine: environmentId ?? undefined }} />
              }
              size="sm"
              variant="outline"
            >
              <T>View diagnostics</T>
            </Button>
          }
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}

export function AboutSettingsPanel() {
  const subsection = useSettingsSubsection();
  const setting = useSearchableSetting();
  const gt = useGT();
  const messages = useMessages();
  const primaryPolicy = usePrimaryManagedPolicy();
  // The Welcome page sets up this computer, so it needs one.
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const telemetryOff = managedTelemetryOffMessage(primaryPolicy, messages);
  return (
    <SettingsPageContainer>
      <SettingsSection {...subsection("about")}>
        {primaryPolicy ? (
          <SettingsRow
            title={gt`Organization`}
            description={gt`This computer is managed by ${{ organization: primaryPolicy.organization }}. Some settings and features follow its policy.`}
            control={
              primaryPolicy.supportUrl ? (
                <Button
                  render={
                    <a href={primaryPolicy.supportUrl} target="_blank" rel="noreferrer noopener" />
                  }
                  size="sm"
                  variant="outline"
                >
                  <T>Get help</T>
                </Button>
              ) : null
            }
          />
        ) : null}
        {isElectron || (FOX_RELEASES_PUBLISHED && HOSTED_APP_CHANNEL) ? (
          <AboutVersionSection />
        ) : (
          <>
            <SettingsRow
              id={setting("app-version").id}
              title={<AboutVersionTitle />}
              description={gt`Current version of the application.`}
            />
          </>
        )}
        <MobileAppSettingsRow />
        {primaryEnvironmentId === null ? null : (
          <SettingsRow
            {...setting("welcome-page")}
            description={gt`Choose a look, set up agents and import projects.`}
            control={
              <Button
                size="sm"
                variant="outline"
                render={<Link to="/welcome" hash={`agents:${primaryEnvironmentId}`} />}
              >
                <T context="verb, opens a page">Open</T>
              </Button>
            }
          />
        )}
        <SettingsRow
          {...setting("walkthrough")}
          description={gt`Fox on a sample project, in about one minute. Then one card for each part.`}
          control={<SampleActions />}
        />
      </SettingsSection>

      <SettingsSection id="legal" title={gt`Legal`}>
        <SettingsRow
          {...setting("privacy-policy")}
          description={
            telemetryOff === undefined
              ? gt`Fox sends no usage data unless you set that up.`
              : telemetryOff
          }
          control={
            <Button
              render={<a href={PRIVACY_POLICY_URL} target="_blank" rel="noreferrer noopener" />}
              size="sm"
              variant="outline"
            >
              <T>View guide</T>
            </Button>
          }
        />
        <SettingsRow
          {...setting("open-source-licenses")}
          description={gt`Notices for dependencies, assets, and optional tools used by Fox.`}
          control={
            <Button
              render={<Link to="/settings/open-source-licenses" />}
              size="sm"
              variant="outline"
            >
              <T>View licenses</T>
            </Button>
          }
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}
