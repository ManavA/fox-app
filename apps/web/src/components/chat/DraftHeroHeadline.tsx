import { Combobox as ComboboxPrimitive } from "@base-ui/react/combobox";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { DraftId } from "~/composerDraftStore";
import { useComposerDraftStore } from "~/composerDraftStore";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind, ScopedProjectRef } from "@t3tools/contracts/environment";
import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts/server";
import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { T, useGT, Var } from "gt-react";
import {
  ChevronDownIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  ListTreeIcon,
  MessageSquareDashedIcon,
} from "lucide-react";
import { useAtomValue } from "@effect/atom-react";
import { useRef, useState } from "react";

import { openCommandPalette } from "~/commandPaletteBus";
import { shortcutLabelForCommand } from "~/keybindings";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useOrderWhileOpen } from "~/hooks/useOrderWhileOpen";
import { moveDraftToProject } from "~/lib/moveDraftToProject";
import { readNewThreadProject } from "~/lib/newThreadProject";
import { useProjectPin } from "~/hooks/useProjectGroupUpdate";
import { useScratchProject } from "~/hooks/useScratchProject";
import { requestWorkspaceFocus } from "~/lib/workspaceFocus";
import { NewProjectForm } from "../newProject/NewProjectForm";
import { canMakeProjects } from "../newProject/newProjectPlace";
import { askForNewProject, useIsNamingProject } from "../newProject/newProjectStore";
import { textDirection } from "~/textDirection";
import { useClientSettings } from "~/hooks/useSettings";
import { isTriagePrompt } from "@t3tools/shared/triagePrompt";
import {
  groupIconFallbacks,
  isPickableProjectMember,
  pickableProjectGroups,
  resolveProjectDisplayTitle,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import {
  buildSidebarProjectPickerEntries,
  projectGroupsSpanEnvironments,
  type SidebarProjectPickerEntry,
  type SidebarProjectSnapshot,
} from "~/sidebarProjectGrouping";
import { useProjects } from "~/state/entities";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";
import { ProjectEnvironmentBadge } from "../ProjectEnvironmentBadge";
import { ProjectFavicon } from "../ProjectFavicon";
import { isProjectPinShortcut, ProjectPinButton } from "../ProjectPinButton";
import { useSortedProjectGroups } from "../CommandPaletteLookups";
import { useVirtualizedCombobox, VirtualizedComboboxList } from "../VirtualizedComboboxList";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../ui/combobox";
import { Tooltip, TooltipPopup, TooltipScrollDismissArea, TooltipTrigger } from "../ui/tooltip";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { InlineButton } from "../ui/button";
import { DraftProjectName } from "./DraftProjectName";
import { DraftHeroProjectHeading } from "./DraftHeroProjectHeading";
import { NoProjectButtons } from "./NoProjectButtons";
import { TriageDraftHero } from "./TriageDraftHero";

const NEW_PROJECT_VALUE = "new-project";
const NEW_NAMED_VALUE = "new-project-named";
const OPEN_FOLDER_VALUE = "open-folder";
const NO_PROJECT_VALUE = "no-project";
const ACTION_ICONS: Readonly<Record<string, typeof FolderPlusIcon>> = {
  [NEW_PROJECT_VALUE]: FolderPlusIcon,
  [NEW_NAMED_VALUE]: FolderPlusIcon,
  [OPEN_FOLDER_VALUE]: FolderOpenIcon,
  [NO_PROJECT_VALUE]: MessageSquareDashedIcon,
};

const EMPTY_STRING_LIST: readonly string[] = [];
const EMPTY_PICKER_ENTRY_MAP: ReadonlyMap<string, SidebarProjectPickerEntry> = new Map();

function identityKey(value: string) {
  return value;
}

interface DraftHeroHeadlineProps {
  readonly draftId: DraftId | null;
  readonly activeProjectRef: ScopedProjectRef | null;
  readonly activeProjectTitle: string | null;
}

export function DraftHeroHeadline({
  draftId,
  activeProjectRef,
  activeProjectTitle,
}: DraftHeroHeadlineProps) {
  const gt = useGT();
  const projects = useProjects();
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  // A boolean, so typing in a draft does not re-render the hero.
  const isTriageDraftPrompt = useComposerDraftStore((store) =>
    draftId ? isTriagePrompt(store.getComposerDraft(draftId)?.prompt ?? "") : false,
  );
  const groupName = useComposerDraftStore((store) =>
    draftId ? (store.getDraftSession(draftId)?.group?.name ?? null) : null,
  );
  // A machine with Thread groups off starts the thread ungrouped, so the draft names no group.
  const sendsToGroup =
    environments.find((entry) => entry.environmentId === activeProjectRef?.environmentId)
      ?.serverConfig?.settings.threadGroupsEnabled === true;
  const isNamingProject = useIsNamingProject(draftId);
  const canMakeProject = environments.some(canMakeProjects);
  const browseEnvironmentId =
    environments.find(
      ({ environmentId, connection }) =>
        environmentId === (activeProjectRef?.environmentId ?? primaryEnvironmentId) &&
        connection.phase === "connected",
    )?.environmentId ?? null;
  const openFolder = () =>
    openCommandPalette({
      open: "add-project",
      draftId,
      ...(browseEnvironmentId === null ? {} : { browseEnvironmentId }),
    });
  const openNewProject = (name?: string) => askForNewProject(draftId, name);
  const { scratchEnvironmentId, scratchWorkspaceRootFor, openScratchProject } = useScratchProject();
  const openProjectDraft = useNewThreadHandler();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);

  const environmentLabelById = new Map(
    environments.map((environment) => [environment.environmentId, environment.label] as const),
  );
  const projectGroups = useSortedProjectGroups(environmentLabelById);
  const pickableGroups = pickableProjectGroups(projectGroups);
  const showProjectEnvironments = projectGroupsSpanEnvironments(projectGroups);
  const environmentMachineById = new Map(
    environments.map(
      (environment) =>
        [
          environment.environmentId,
          resolveEnvironmentMachineKind(environment.serverConfig),
        ] as const,
    ),
  );
  const activeProjectGroup =
    activeProjectRef === null
      ? null
      : (projectGroups.find((group) =>
          group.memberProjectRefs.some(
            (projectRef) => scopedProjectKey(projectRef) === scopedProjectKey(activeProjectRef),
          ),
        ) ?? null);
  const activeProjectKey = activeProjectGroup?.projectKey ?? "";
  const hasResolvedProject = activeProjectTitle !== null;
  const canChooseProject = pickableGroups.some((group) =>
    group.memberProjects.some(isPickableProjectMember),
  );
  const activeProject =
    activeProjectRef === null
      ? null
      : (projects.find(
          (project) =>
            project.environmentId === activeProjectRef.environmentId &&
            project.id === activeProjectRef.projectId,
        ) ?? null);
  const resolvedProjectTitle = activeProject
    ? resolveProjectDisplayTitle(activeProject, projects, projectGroupingSettings)
    : activeProjectTitle;
  const scratchTargetEnvironmentId = scratchEnvironmentId(activeProjectRef?.environmentId ?? null);
  const scratchWorkspaceRoot = scratchWorkspaceRootFor(scratchTargetEnvironmentId);
  const isScratchDraft =
    activeProject !== null &&
    isScratchProject(activeProject, scratchWorkspaceRootFor(activeProject.environmentId));

  // The picker can change the draft's target while the no-project home is
  // still being opened; a stale continuation must not retarget it again. Picking
  // a project clears the pending request, and the draft session is compared
  // against the store when the scratch project arrives.
  const pendingScratchRef = useRef<symbol | null>(null);
  const draftTargetKey = () => {
    const session = draftId ? useComposerDraftStore.getState().getDraftSession(draftId) : null;
    return session
      ? `${session.environmentId}:${session.projectId}:${session.logicalProjectKey}`
      : null;
  };
  const selectProject = (project: (typeof projects)[number]) => {
    if (!draftId) {
      return;
    }
    pendingScratchRef.current = null;
    if (!moveDraftToProject(draftId, project)) {
      const projectRef = scopeProjectRef(project.environmentId, project.id);
      const group = useComposerDraftStore.getState().getDraftSession(draftId)?.group;
      return group ? openProjectDraft(projectRef, { group }) : openProjectDraft(projectRef);
    }
  };
  const chooseNewProject = async (project: EnvironmentProject) => {
    pendingScratchRef.current = null;
    if (draftId === null || !moveDraftToProject(draftId, project, { isNew: true }))
      await openProjectDraft(scopeProjectRef(project.environmentId, project.id));
    requestWorkspaceFocus({ area: "composer" });
  };
  const startScratch = async (): Promise<boolean> => {
    if (scratchTargetEnvironmentId === null || isScratchDraft) {
      return false;
    }
    const request = Symbol("scratch");
    pendingScratchRef.current = request;
    const requestedTarget = draftTargetKey();
    const project = await openScratchProject(scratchTargetEnvironmentId);
    if (!project || pendingScratchRef.current !== request || draftTargetKey() !== requestedTarget) {
      return false;
    }
    pendingScratchRef.current = null;
    await selectProject(project);
    return true;
  };

  const canStartScratch = scratchWorkspaceRoot !== null && !isScratchDraft;
  const startWithoutProject = () =>
    void startScratch().then((started) => {
      if (started) document.querySelector<HTMLElement>("[data-draft-project-trigger]")?.focus();
    });
  const projectSelector = (
    <DraftHeroProjectPicker
      pickableGroups={pickableGroups}
      activeProjectRef={activeProjectRef}
      activeProjectKey={activeProjectKey}
      resolvedProjectTitle={resolvedProjectTitle}
      isScratchDraft={isScratchDraft}
      showProjectEnvironments={showProjectEnvironments}
      primaryEnvironmentId={primaryEnvironmentId}
      environmentMachineById={environmentMachineById}
      keybindings={keybindings}
      scratchWorkspaceRootFor={scratchWorkspaceRootFor}
      onSelectProject={selectProject}
      onNewProject={canMakeProject ? openNewProject : null}
      onOpenFolder={openFolder}
      onStartWithoutProject={canStartScratch ? startWithoutProject : null}
    />
  );
  const noProjectButtons = (
    <NoProjectButtons
      onNewProject={canMakeProject ? () => openNewProject() : null}
      onOpenFolder={openFolder}
      onStartWithoutProject={canStartScratch ? startWithoutProject : null}
    />
  );

  if (isScratchDraft && isTriageDraftPrompt && !isNamingProject) {
    const environment = environments.find(
      (entry) => entry.environmentId === activeProject.environmentId,
    );
    return (
      <TriageDraftHero
        machineLabel={environment?.label ?? null}
        serverVersion={environment?.serverConfig?.environment.serverVersion ?? null}
        connected={environment?.connection.phase === "connected"}
      />
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col items-center">
      {isNamingProject ? (
        <>
          <h1 className="mb-4 w-full text-center font-normal text-2xl text-foreground tracking-tight sm:text-3xl">
            <T>New project</T>
          </h1>
          <NewProjectForm
            draftRequest
            preferredEnvironmentId={activeProjectRef?.environmentId ?? null}
            onCreated={(_ref, project) => chooseNewProject(project)}
            onBack={() => requestWorkspaceFocus({ area: "composer" })}
          />
        </>
      ) : hasResolvedProject && !isScratchDraft ? (
        <DraftHeroProjectHeading projectName={resolvedProjectTitle ?? gt`Choose a project`}>
          {projectSelector}
        </DraftHeroProjectHeading>
      ) : (
        <h1 className="w-full text-center font-normal text-2xl text-foreground tracking-tight sm:text-3xl">
          {isScratchDraft ? (
            <T>What should we work on?</T>
          ) : canChooseProject ? (
            <T>
              <Var>{projectSelector}</Var> to start
            </T>
          ) : (
            <T>Start a project</T>
          )}
        </h1>
      )}
      {isNamingProject ? null : isScratchDraft && canChooseProject ? (
        <p className="mt-2 flex h-6 w-full items-center justify-center text-sm">
          {projectSelector}
        </p>
      ) : canChooseProject || (hasResolvedProject && !isScratchDraft) ? null : (
        noProjectButtons
      )}
      {groupName === null || !sendsToGroup ? null : (
        <p className="mt-2 flex max-w-full items-center justify-center gap-1.5 text-muted-foreground text-sm">
          <ListTreeIcon aria-hidden className="size-4 shrink-0" />
          <span className="min-w-0 truncate">{gt`In group ${{ name: groupName }}`}</span>
        </p>
      )}
    </div>
  );
}

function DraftHeroProjectPicker({
  pickableGroups,
  activeProjectRef,
  activeProjectKey,
  resolvedProjectTitle,
  isScratchDraft,
  showProjectEnvironments,
  primaryEnvironmentId,
  environmentMachineById,
  keybindings,
  scratchWorkspaceRootFor,
  onSelectProject,
  onNewProject,
  onOpenFolder,
  onStartWithoutProject,
}: {
  readonly pickableGroups: readonly SidebarProjectSnapshot[];
  readonly activeProjectRef: ScopedProjectRef | null;
  readonly activeProjectKey: string;
  readonly resolvedProjectTitle: string | null;
  readonly isScratchDraft: boolean;
  readonly showProjectEnvironments: boolean;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly environmentMachineById: ReadonlyMap<EnvironmentId, EnvironmentMachineKind>;
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly scratchWorkspaceRootFor: (environmentId: EnvironmentId) => string | null;
  readonly onSelectProject: (project: EnvironmentProject) => void;
  readonly onNewProject: ((name?: string) => void) | null;
  readonly onOpenFolder: () => void;
  readonly onStartWithoutProject: (() => void) | null;
}) {
  const gt = useGT();
  const triggerLabel = isScratchDraft
    ? gt`No project`
    : (resolvedProjectTitle ?? gt`Choose a project`);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [popupMounted, setPopupMounted] = useState(false);
  const hasPopupContent = pickerOpen || popupMounted;
  const [pickerQuery, setPickerQuery] = useState("");
  const baseFilter = ComboboxPrimitive.useFilter();
  const combobox = useVirtualizedCombobox();
  const { canPinProjectGroup, toggleProjectGroupPin } = useProjectPin();

  const projectPickerEntries = hasPopupContent
    ? buildSidebarProjectPickerEntries({
        groups: pickableGroups,
        preferredProjectRef: activeProjectRef,
      })
    : [];
  const projectEntryByKey: ReadonlyMap<string, SidebarProjectPickerEntry> = hasPopupContent
    ? new Map(projectPickerEntries.map((entry) => [entry.group.projectKey, entry] as const))
    : EMPTY_PICKER_ENTRY_MAP;
  const menuEntries = hasPopupContent
    ? projectPickerEntries.filter(
        ({ targetProject }) =>
          !isScratchProject(targetProject, scratchWorkspaceRootFor(targetProject.environmentId)),
      )
    : [];
  const actionKeys = [
    ...(onNewProject ? [NEW_PROJECT_VALUE] : []),
    OPEN_FOLDER_VALUE,
    ...(onStartWithoutProject ? [NO_PROJECT_VALUE] : []),
  ];
  const actionLabels: Readonly<Record<string, string>> = {
    [NEW_PROJECT_VALUE]: gt`New project…`,
    [OPEN_FOLDER_VALUE]: gt`Open a folder…`,
    [NO_PROJECT_VALUE]: gt`Start without a project`,
  };
  // The active project always leads buildSidebarProjectPickerEntries, so seeding it while closed
  // lets Base UI resolve selectedIndex = 0 before open without building every picker entry.
  const baseKeys: readonly string[] = hasPopupContent
    ? [...menuEntries.map(({ group }) => group.projectKey), ...actionKeys]
    : activeProjectKey.length > 0
      ? [activeProjectKey]
      : EMPTY_STRING_LIST;

  // Pinning from a row keeps rows in place while the picker is open.
  const orderedKeys = useOrderWhileOpen(baseKeys, identityKey, hasPopupContent);

  const pickerSearch = hasPopupContent ? pickerQuery.trim().normalize("NFC") : "";
  const matches = (text: string) => baseFilter.contains(text.normalize("NFC"), pickerSearch);
  const matchedKeys =
    pickerSearch.length === 0
      ? orderedKeys
      : orderedKeys.filter((key) => {
          const name = actionLabels[key] ?? projectEntryByKey.get(key)?.group.displayName;
          return name !== undefined && matches(name);
        });
  // A word that no project has can be the name of a new one.
  const newName =
    pickerSearch.length > 0 &&
    onNewProject !== null &&
    !matchedKeys.some((key) => projectEntryByKey.has(key))
      ? pickerQuery.trim()
      : null;
  const filteredKeys = newName === null ? matchedKeys : [NEW_NAMED_VALUE, ...matchedKeys];
  const labelForKey = (key: string) =>
    key === NEW_NAMED_VALUE
      ? gt`New project "${{ name: newName ?? "" }}"`
      : (actionLabels[key] ?? projectEntryByKey.get(key)?.group.displayName ?? key);
  const firstActionKey = matchedKeys.find((key) => key in actionLabels);
  const selectedKey =
    activeProjectKey.length > 0 && orderedKeys.includes(activeProjectKey) ? activeProjectKey : null;
  const initialSelectedIndex =
    hasPopupContent && selectedKey !== null ? orderedKeys.indexOf(selectedKey) : -1;
  const pinShortcutLabel = hasPopupContent
    ? shortcutLabelForCommand(keybindings, "thread.pin")
    : null;

  const commitSelection = (key: string) => {
    setPickerOpen(false);
    setPickerQuery("");
    combobox.clearHighlight();
    if (key === NEW_PROJECT_VALUE) return onNewProject?.();
    if (key === NEW_NAMED_VALUE) return onNewProject?.(newName ?? "");
    if (key === OPEN_FOLDER_VALUE) return onOpenFolder();
    if (key === NO_PROJECT_VALUE) return onStartWithoutProject?.();
    const entry = projectEntryByKey.get(key);
    if (!entry || key === activeProjectKey) {
      return;
    }
    onSelectProject(readNewThreadProject(entry.targetProject));
  };

  const listExtraData = {
    showProjectEnvironments,
    primaryEnvironmentId,
    environmentMachineById,
    pinShortcutLabel,
    pickableGroups,
    firstActionKey,
    newName,
  };

  return (
    <Combobox
      items={orderedKeys}
      filteredItems={filteredKeys}
      autoHighlight
      virtualized
      itemToStringLabel={labelForKey}
      open={pickerOpen}
      onItemHighlighted={(key, eventDetails) => {
        combobox.onItemHighlighted(pickerOpen, key, eventDetails);
      }}
      onOpenChange={(open) => {
        setPickerOpen(open);
        if (open) setPopupMounted(true);
        setPickerQuery("");
        if (!open) combobox.clearHighlight();
      }}
      onOpenChangeComplete={(open) => {
        if (!open) setPopupMounted(false);
      }}
      value={selectedKey}
      onValueChange={(key) => {
        if (!key) return;
        commitSelection(key);
      }}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <ComboboxTrigger
              render={<InlineButton tone="picker" />}
              // A combobox is named only by attributes, never by the project name inside it.
              aria-label={triggerLabel}
              data-draft-project-trigger=""
              className="pointer-events-auto min-w-0 max-w-full align-baseline"
            />
          }
        >
          <DraftProjectName value={triggerLabel} singleLine />
          <ChevronDownIcon
            aria-hidden
            className="size-[0.6em] min-h-3.5 min-w-3.5 shrink-0 self-center text-muted-foreground"
          />
        </TooltipTrigger>
        {resolvedProjectTitle && !isScratchDraft ? (
          <TooltipPopup side="top" dir={textDirection(resolvedProjectTitle)}>
            {resolvedProjectTitle}
          </TooltipPopup>
        ) : null}
      </Tooltip>
      <ComboboxPopup
        align="center"
        className="w-72 overflow-hidden"
        render={<TooltipScrollDismissArea holdPositionOnExit />}
      >
        <ComboboxSearchInput
          aria-label={gt`Search projects`}
          placeholder={gt`Search projects...`}
          value={pickerQuery}
          onChange={(event) => setPickerQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            const highlighted = combobox.getHighlightedKey();
            const group = highlighted ? projectEntryByKey.get(highlighted)?.group : undefined;
            if (group && canPinProjectGroup(group) && isProjectPinShortcut(event, keybindings)) {
              event.preventDefault();
              event.stopPropagation();
              toggleProjectGroupPin(group);
            }
          }}
        />
        <ComboboxEmpty>
          <T>No matching projects.</T>
        </ComboboxEmpty>
        <VirtualizedComboboxList
          items={filteredKeys}
          controller={combobox}
          extraData={listExtraData}
          initialSelectedIndex={initialSelectedIndex}
          searchQuery={pickerQuery}
          renderItem={(key, index) => {
            const label = labelForKey(key);
            const entry = projectEntryByKey.get(key);
            const ActionIcon = ACTION_ICONS[key];
            const item = (
              <ComboboxItem
                key={key}
                index={index}
                aria-posinset={index + 1}
                aria-setsize={filteredKeys.length}
                hideIndicator
                value={key}
              >
                {ActionIcon ? (
                  <ActionIcon className="size-4 shrink-0" />
                ) : entry ? (
                  <ProjectFavicon
                    project={entry.group}
                    fallbackProjects={groupIconFallbacks(entry.group.memberProjects, entry.group)}
                    className="size-4 shrink-0"
                    defer
                  />
                ) : null}
                <SharedTooltipTrigger
                  render={<span className="min-w-0 flex-1 text-sm" />}
                  label={label}
                >
                  <DraftProjectName value={label} />
                </SharedTooltipTrigger>
                {entry && canPinProjectGroup(entry.group) ? (
                  <ProjectPinButton
                    name={entry.group.displayName}
                    pinned={entry.group.pinned}
                    shortcutLabel={pinShortcutLabel}
                    onToggle={() => toggleProjectGroupPin(entry.group)}
                  />
                ) : null}
                {entry && showProjectEnvironments ? (
                  <ProjectEnvironmentBadge
                    group={entry.group}
                    primaryEnvironmentId={primaryEnvironmentId}
                    machineByEnvironmentId={environmentMachineById}
                  />
                ) : null}
              </ComboboxItem>
            );
            return key === firstActionKey && index > 0 ? (
              <div key={key} className="mt-1 border-border/60 border-t pt-1">
                {item}
              </div>
            ) : (
              item
            );
          }}
        />
      </ComboboxPopup>
    </Combobox>
  );
}
