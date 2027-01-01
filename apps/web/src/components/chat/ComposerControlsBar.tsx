import type { RaceStart } from "@t3tools/contracts/swarm";
import { T } from "gt-react";
import { pickRaceAgent, RaceEffortSelect, raceAgentKey, type RaceAgentOption } from "./RacePicker";
import { Button } from "../ui/button";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { useEnvironmentScope } from "../../state/session";
import { shortcutLabelForCommand } from "../../keybindings";
import { useRef, useState, type MouseEvent } from "react";
import type { ChatComposerProps } from "./ChatComposer";
import type { PromptUltrathink } from "./TraitsPicker";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { type AppModelOption } from "../../modelSelection";
import { useGT, useMessages } from "gt-react";
import { CircleAlertIcon } from "lucide-react";
import { CompactComposerControlsMenu } from "./CompactComposerControlsMenu";
import { FastBolt } from "./EffortGlyph";
import { ComposerControl } from "./ComposerControl";
import { BotPickerRows } from "../bots/BotPickerRows";
import { useBotOfChat } from "../bots/useBots";
import { useSuperAgentOn } from "../../state/superAgent";
import {
  ComposerFooterModeControls,
  ComposerModelPicker,
  type RuntimeModeOption,
} from "./ComposerFooterControls";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { EffortDisplay } from "@t3tools/contracts/settings";
import { cn } from "~/lib/utils";
import { resolveComposerTraitsInput } from "./composerProviderState";
import { useApplyThreadModelPick } from "./useApplyThreadModelPick";
import { useConnectAgent } from "../../hooks/useConnectAgent";
import { useStableCallback } from "../../hooks/useStableCallback";
import {
  ComposerEffortColumn,
  ComposerPickerFooter,
  describeComposerEffort,
} from "./ComposerModelEffort";
import type { useComposerProviderModel } from "./useComposerProviderModel";
import { markOpenToEffort } from "./composerEventScope";
import { resolveComposerControlsOwnership } from "./composerControlsOwnership";

/**
 * The composer footer controls: the model picker (which also holds effort, speed and
 * permissions), mode controls and the overflow menu for blocks that do not fit. Rendered in the
 * expanded footer or the resting controls host.
 */
// Model and effort share one trigger; it stays filled while its popup is open.
const MODEL_TRIGGER_STATES = "data-popup-open:bg-accent data-popup-open:text-foreground";

export function ComposerControlsBar(props: {
  terminalLook?: boolean;
  terminalContextUsed?: number | null | undefined;
  environmentId: EnvironmentId;
  onRace?: (() => void) | undefined;
  raceCount?: number | undefined;
  onGoal?: (() => void) | undefined;
  inlineRace?:
    | {
        options: ReadonlyArray<RaceAgentOption>;
        initial: RaceStart["agents"];
        onChoose: (agents: RaceStart["agents"]) => void;
      }
    | undefined;
  workspaceCwd: string | null;
  projectId: ProjectId | null;
  routeKind: ChatComposerProps["routeKind"];
  routeThreadRef: ChatComposerProps["routeThreadRef"];
  draftId: ChatComposerProps["draftId"];
  selectedProvider: ProviderDriverKind;
  selectedInstanceId: ProviderInstanceId;
  selectedModel: string;
  selectedProviderModels: ServerProvider["models"];
  composerModelOptions: ReturnType<typeof useComposerProviderModel>["composerModelOptions"];
  reportedModelSelection: ChatComposerProps["reportedModelSelection"];
  promptUltrathink: PromptUltrathink;
  onPromptEdit: (edit: (prompt: string) => string) => void;
  effortDisplay: EffortDisplay;
  /** The strip under a new thread names the permissions, so the row does not repeat them. */
  permissionsShownInStrip: boolean;
  compatibleRuntimeMode: RuntimeMode;
  defaultRuntimeMode: RuntimeMode | undefined;
  compatibleRuntimeModeOptions: ReadonlyArray<RuntimeModeOption>;
  handleRuntimeModeChange: (mode: RuntimeMode) => void;
  composerControlsCollapsed: boolean;
  composerControlsHidden: boolean;
  restingHiddenBlockCount: number;
  iconOnlyBlockCount: number;
  showProviderUnavailable: boolean;
  providerSetupInstanceId: ProviderInstanceId | undefined;
  onOpenProviderSetup: ChatComposerProps["onOpenProviderSetup"];
  onAddProvider: (() => void) | undefined;
  providerCatalogPending: boolean;
  isSendBusy: boolean;
  multipleModelsEnabled: boolean;
  multipleModelSelections: ChatComposerProps["multipleModelSelections"];
  onMultipleModelSelectionsChange: ChatComposerProps["onMultipleModelSelectionsChange"];
  selectedModelSelection: ModelSelection;
  onProviderModelSelect: ChatComposerProps["onProviderModelSelect"];
  activeThreadModelSelection: ChatComposerProps["activeThreadModelSelection"];
  selectedModelForPickerWithCustomFallback: string;
  lockedProvider: ChatComposerProps["lockedProvider"];
  lockedContinuationGroupKey: string | null;
  providerInstanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  keybindings: ChatComposerProps["keybindings"];
  modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>;
  terminalOpen: boolean;
  modelPickerOpen: boolean;
  onModelPickerOpenChange: (open: boolean) => void;
  modelPickerIconClassName: string | undefined;
  getModelDisabledReason: ChatComposerProps["getModelDisabledReason"];
}) {
  const {
    terminalLook,
    terminalContextUsed,
    environmentId,
    routeKind,
    routeThreadRef,
    draftId,
    selectedProvider,
    selectedInstanceId,
    selectedModel,
    selectedProviderModels,
    composerModelOptions,
    reportedModelSelection,
    promptUltrathink,
    onPromptEdit,
    compatibleRuntimeMode,
    defaultRuntimeMode,
    compatibleRuntimeModeOptions,
    handleRuntimeModeChange,
    composerControlsCollapsed,
    composerControlsHidden,
    restingHiddenBlockCount: measuredHiddenBlockCount,
    iconOnlyBlockCount,
    showProviderUnavailable,
    providerSetupInstanceId,
    onOpenProviderSetup,
    onAddProvider,
    providerCatalogPending,
    isSendBusy,
    multipleModelsEnabled,
    multipleModelSelections,
    onMultipleModelSelectionsChange,
    selectedModelSelection,
    onProviderModelSelect,
    activeThreadModelSelection,
    selectedModelForPickerWithCustomFallback,
    lockedProvider,
    lockedContinuationGroupKey,
    providerInstanceEntries,
    keybindings,
    modelOptionsByInstance,
    terminalOpen,
    modelPickerOpen,
    onModelPickerOpenChange,
    modelPickerIconClassName,
    getModelDisabledReason,
  } = props;
  // Super agent mode always shows, since it is not what the thread is set to.
  const superAgentOn = useSuperAgentOn(environmentId);
  const connectAgent = useConnectAgent();
  const accessMatchesDefault = compatibleRuntimeMode === defaultRuntimeMode && !superAgentOn;
  const {
    accessDisplay,
    showModeBlock,
    hiddenBlockCount: restingHiddenBlockCount,
    hiddenBlockIds: hiddenRestingBlockIds,
    overflowShowsPermissions,
  } = resolveComposerControlsOwnership({
    matchesDefault: props.permissionsShownInStrip,
    collapsed: composerControlsCollapsed,
    measuredHiddenBlockCount,
  });
  const controlSize = composerControlsCollapsed ? "xs" : "sm";
  const defaultModel = useEnvironmentSettings(
    environmentId,
    (settings) => settings.defaultModelSelection,
  );
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const canSaveDefault = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const gt = useGT();
  const m = useMessages();
  const applyThreadModelPick = useApplyThreadModelPick();
  const applyRouteThreadModelPick = useStableCallback(() => applyThreadModelPick(routeThreadRef));
  const traitsInput = resolveComposerTraitsInput({
    provider: selectedProvider,
    instanceId: selectedInstanceId,
    ...(routeKind === "server"
      ? { threadRef: routeThreadRef, onDraftModelOptionsChange: applyRouteThreadModelPick }
      : {}),
    ...(routeKind === "draft" && draftId ? { draftId } : {}),
    model: selectedModel,
    models: selectedProviderModels,
    modelOptions: composerModelOptions?.[selectedInstanceId],
    reportedModelSelection,
    promptUltrathink,
    onPromptEdit,
  });
  const effort = describeComposerEffort(traitsInput, props.effortDisplay, controlSize, m);
  const terminalModelControl = useRef<HTMLDivElement>(null);
  // A Bot's agent and permission are set on its own page, and the bar above the message field names it.
  const ofBot = useBotOfChat(
    environmentId,
    routeKind === "server" ? routeThreadRef.threadId : null,
  );
  const restingBlockDefs =
    showModeBlock && ofBot === null
      ? [
          {
            id: "mode",
            content: (
              <ComposerFooterModeControls
                runtimeMode={compatibleRuntimeMode}
                runtimeModeOptions={compatibleRuntimeModeOptions}
                size={controlSize}
                hidden={composerControlsHidden || restingHiddenBlockCount > 0}
                accessDisplay={accessDisplay}
                emphasized={!accessMatchesDefault}
                onRuntimeModeChange={handleRuntimeModeChange}
              />
            ),
          },
        ]
      : [];
  const [raceDraft, setRaceDraft] = useState<RaceStart["agents"] | null>(null);
  if (!modelPickerOpen && raceDraft !== null) setRaceDraft(null);
  const [pickerSearch, setPickerSearch] = useState("");
  if (!modelPickerOpen && pickerSearch !== "") setPickerSearch("");
  const raceOptions = props.inlineRace?.options ?? [];
  const raceOptionByKey = new Map(raceOptions.map((option) => [raceAgentKey(option), option]));
  const raceAgents = raceDraft?.filter((agent) => raceOptionByKey.has(raceAgentKey(agent))) ?? [];
  const changePickerOpen = (open: boolean) => {
    if (!open) setRaceDraft(null);
    onModelPickerOpenChange(open);
  };
  const toggleRaceModel = (instanceId: ProviderInstanceId, model: string) => {
    const key = raceAgentKey({ instanceId, model });
    const option = raceOptionByKey.get(key);
    if (!option) return;
    const selected = raceAgents.some((agent) => raceAgentKey(agent) === key);
    if (selected) setRaceDraft(raceAgents.filter((agent) => raceAgentKey(agent) !== key));
    else if (raceAgents.length < 4) setRaceDraft([...raceAgents, pickRaceAgent(option)]);
  };
  const raceActive = modelPickerOpen && raceDraft !== null && props.inlineRace !== undefined;
  const showRace = props.inlineRace !== undefined || props.onRace !== undefined;
  const focusPickerSearch = (button: HTMLButtonElement) => {
    const popup = button.closest('[data-slot="popover-popup"]');
    popup
      ?.querySelector<HTMLInputElement>("[data-model-picker-content] input")
      ?.focus({ preventScroll: true });
    return popup;
  };
  const openRace = (event: MouseEvent<HTMLButtonElement>) => {
    if (props.inlineRace) {
      if (event.detail === 0) focusPickerSearch(event.currentTarget);
      setRaceDraft(
        props.inlineRace.initial.flatMap((agent) => {
          const option = raceOptionByKey.get(raceAgentKey(agent));
          return option ? [pickRaceAgent(option, agent.effort?.value)] : [];
        }),
      );
      onModelPickerOpenChange(true);
    } else {
      onModelPickerOpenChange(false);
      props.onRace?.();
    }
  };
  // Its own element, so typing (which rebuilds the controls around it) leaves it cached.
  const composerModelPicker = (
    <ComposerModelPicker
      environmentId={environmentId}
      workspaceCwd={props.workspaceCwd}
      projectId={props.projectId}
      compact={false}
      isComposerOwned
      // The trigger grows away from this edge when its model or effort label changes.
      popupAlign="end"
      // A Bot's page chooses its agent.
      disabled={providerCatalogPending || isSendBusy || ofBot !== null}
      {...(raceActive ? { raceSelection: raceAgents, onToggleRaceModel: toggleRaceModel } : {})}
      multipleModelsEnabled={multipleModelsEnabled}
      multipleModelSelections={multipleModelSelections}
      onMultipleModelSelectionsChange={onMultipleModelSelectionsChange}
      selectedModelSelection={selectedModelSelection}
      onProviderModelSelect={onProviderModelSelect}
      activeInstanceId={
        providerCatalogPending
          ? (activeThreadModelSelection?.instanceId ?? selectedInstanceId)
          : selectedInstanceId
      }
      model={
        providerCatalogPending
          ? (activeThreadModelSelection?.model ?? selectedModelForPickerWithCustomFallback)
          : selectedModelForPickerWithCustomFallback
      }
      lockedProvider={raceActive ? null : lockedProvider}
      lockedContinuationGroupKey={raceActive ? null : lockedContinuationGroupKey}
      instanceEntries={providerInstanceEntries}
      keybindings={keybindings}
      modelOptionsByInstance={modelOptionsByInstance}
      size={controlSize}
      triggerClassName={cn(
        "group/model-trigger",
        MODEL_TRIGGER_STATES,
        composerControlsCollapsed ? "min-w-13 shrink text-xs!" : "min-w-13",
      )}
      terminalLook={terminalLook === true}
      triggerSuffix={terminalLook ? null : effort.suffix}
      triggerSign={
        !terminalLook && effort.speed ? <FastBolt ultra={effort.speed === "ultrafast"} /> : null
      }
      triggerDetail={
        terminalLook
          ? null
          : [effort.detail, effort.standardSpeed ? gt`Standard speed` : null]
              .filter(Boolean)
              .join(" · ")
      }
      triggerShortcuts={terminalLook ? "" : "composer.effort"}
      effortColumn={
        raceActive ? (
          <div className="max-h-28 space-y-1 overflow-y-auto overscroll-contain">
            {raceAgents.map((agent) => {
              const key = raceAgentKey(agent);
              const option = raceOptionByKey.get(key);
              if (!option) return null;
              return (
                <div key={key} className="flex min-h-6 items-center justify-between gap-2">
                  <span className="truncate text-xs">{option.name}</span>
                  <RaceEffortSelect
                    option={option}
                    name={option.name}
                    value={agent.effort?.value}
                    onChange={(value) =>
                      setRaceDraft(
                        raceAgents.map((candidate) =>
                          raceAgentKey(candidate) === key
                            ? pickRaceAgent(option, value)
                            : candidate,
                        ),
                      )
                    }
                  />
                </div>
              );
            })}
          </div>
        ) : (
          <ComposerEffortColumn traits={multipleModelSelections ? null : traitsInput} horizontal />
        )
      }
      header={
        routeKind === "draft" && draftId && !raceActive ? (
          <BotPickerRows
            environmentId={environmentId}
            draftId={draftId}
            search={pickerSearch}
            onPick={() => changePickerOpen(false)}
          />
        ) : null
      }
      onSearch={setPickerSearch}
      footer={
        raceActive ? (
          <div className="flex items-center justify-end gap-2 px-2 pb-2">
            <Button
              size="xs"
              variant="ghost"
              onClick={(event) => {
                if (event.detail === 0) {
                  const popup = focusPickerSearch(event.currentTarget);
                  popup?.ownerDocument.defaultView?.requestAnimationFrame(() => {
                    popup.querySelector<HTMLElement>("[data-picker-start-race]")?.focus();
                  });
                }
                setRaceDraft(null);
              }}
            >
              <T>Cancel</T>
            </Button>
            <Button
              size="xs"
              disabled={raceAgents.length < 2}
              onClick={() => {
                props.inlineRace?.onChoose(raceAgents);
                changePickerOpen(false);
              }}
            >
              <T>Done</T>
            </Button>
          </div>
        ) : multipleModelSelections ? null : (
          <ComposerPickerFooter
            traits={traitsInput}
            canSave={canSaveDefault}
            isDefault={
              defaultModel !== null && modelSelectionsEqual(defaultModel, selectedModelSelection)
            }
            onSave={() => updateSettings({ defaultModelSelection: selectedModelSelection })}
            onRace={showRace ? openRace : undefined}
          />
        )
      }
      terminalOpen={terminalOpen}
      open={modelPickerOpen}
      instanceIndicatorBackground={
        composerControlsCollapsed
          ? "color-mix(in srgb, var(--chat-composer-glass-surface) var(--glass-opacity), transparent)"
          : "var(--contrast-input)"
      }
      {...(modelPickerIconClassName
        ? { activeProviderIconClassName: modelPickerIconClassName }
        : {})}
      onOpenChange={changePickerOpen}
      getModelDisabledReason={
        raceActive
          ? (instanceId, model) =>
              raceOptionByKey.has(raceAgentKey({ instanceId, model })) &&
              (raceAgents.length < 4 ||
                raceAgents.some(
                  (agent) => agent.instanceId === instanceId && agent.model === model,
                ))
                ? null
                : gt`Unavailable`
          : getModelDisabledReason
      }
      onOpenProviderSetup={onOpenProviderSetup}
      {...(onAddProvider ? { onAddProvider } : {})}
    />
  );
  return showProviderUnavailable ? (
    <ComposerControl
      type="button"
      onClick={() => {
        if (providerSetupInstanceId) {
          onOpenProviderSetup(providerSetupInstanceId);
        } else {
          connectAgent(environmentId);
        }
      }}
      data-chat-provider-unavailable="true"
      className="min-w-0 shrink"
    >
      <CircleAlertIcon className="size-4 shrink-0" />
      <span className="truncate">
        {providerSetupInstanceId ? gt`Open agent settings` : gt`Connect an agent`}
      </span>
    </ComposerControl>
  ) : terminalLook ? (
    <>
      {ofBot === null ? (
        <div data-terminal-permissions>
          <ComposerFooterModeControls
            shortcut={shortcutLabelForCommand(keybindings, "composer.mode")}
            runtimeMode={compatibleRuntimeMode}
            runtimeModeOptions={compatibleRuntimeModeOptions}
            size="xs"
            hidden={composerControlsHidden}
            onRuntimeModeChange={handleRuntimeModeChange}
          />
        </div>
      ) : null}
      <div data-terminal-model>
        <div ref={terminalModelControl}>{composerModelPicker}</div>
        {effort.detail ? (
          <>
            <span aria-hidden>·</span>
            <ComposerControl
              type="button"
              size="xs"
              aria-label={gt`Reasoning effort: ${{ effort: effort.detail }}`}
              disabled={composerControlsHidden || providerCatalogPending || isSendBusy}
              data-composer-shortcut="composer.effort"
              onClick={() => {
                const trigger = terminalModelControl.current?.querySelector<HTMLButtonElement>(
                  "[data-chat-provider-model-picker]",
                );
                if (!trigger) return;
                markOpenToEffort(trigger);
                trigger.click();
              }}
            >
              {effort.detail}
            </ComposerControl>
          </>
        ) : null}
        {terminalContextUsed == null ? null : (
          <>
            <span aria-hidden>·</span>
            <span aria-hidden className="sm:hidden">{`${Math.round(terminalContextUsed)}%`}</span>
            <span className="sr-only sm:not-sr-only">
              {gt`${{ percent: Math.round(terminalContextUsed) }}% context`}
            </span>
          </>
        )}
      </div>
    </>
  ) : (
    <>
      {composerModelPicker}

      <>
        {restingBlockDefs.map((def, index) => {
          const hidden = index >= restingBlockDefs.length - restingHiddenBlockCount;
          return (
            <div
              key={def.id}
              data-resting-block={def.id}
              data-composer-block-icon-only={
                index >= restingBlockDefs.length - iconOnlyBlockCount ? "true" : "false"
              }
              aria-hidden={hidden || undefined}
              inert={hidden || undefined}
              className={cn(
                "flex w-max min-w-max shrink-0 items-center gap-1",
                hidden && "pointer-events-none invisible absolute",
                index >= restingBlockDefs.length - iconOnlyBlockCount &&
                  "[&_[data-composer-control-label]]:pointer-events-none [&_[data-composer-control-label]]:invisible [&_[data-composer-control-label]]:absolute [&_[data-composer-control-label]]:w-max [&_[data-composer-control-label]]:max-w-none [&_[data-composer-control-compact-icon]]:[visibility:inherit] [&_[data-composer-control-compact-icon]]:relative",
              )}
            >
              {def.content}
            </div>
          );
        })}
        <div
          data-resting-controls-overflow
          aria-hidden={
            (hiddenRestingBlockIds.length === 0 && !props.onRace && !props.onGoal) || undefined
          }
          inert={
            (hiddenRestingBlockIds.length === 0 && !props.onRace && !props.onGoal) || undefined
          }
          className={cn(
            "min-w-0 shrink-0",
            hiddenRestingBlockIds.length === 0 &&
              !props.onRace &&
              !props.onGoal &&
              "pointer-events-none invisible absolute",
          )}
        >
          <CompactComposerControlsMenu
            runtimeMode={compatibleRuntimeMode}
            runtimeModeOptions={compatibleRuntimeModeOptions}
            size={controlSize}
            hidden={
              composerControlsHidden ||
              (hiddenRestingBlockIds.length === 0 && !props.onRace && !props.onGoal)
            }
            onRace={props.onRace}
            raceCount={props.raceCount}
            onGoal={props.onGoal}
            // Permissions join the overflow only when their normal home is in it.
            showPermissions={overflowShowsPermissions}
            onRuntimeModeChange={handleRuntimeModeChange}
          />
        </div>
      </>
    </>
  );
}
