import {
  foxCheckoutSlots,
  foxMapChanges,
  foxModuleCalls,
  type FoxMapModule,
} from "@t3tools/client-runtime/state/foxMap";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { FoxMapResult } from "@t3tools/contracts/fox";
import { part, plural, useGT } from "gt-react";

import { useFoxPanelSelection, useFoxPanelStore, type FoxMapForm } from "../../foxPanelStore";
import { filesystemEnvironment } from "../../state/filesystem";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { CHECKOUT_COLOR_COUNT, type FoxCheckoutLook } from "./FoxCheckoutMark";
import { FoxLimits } from "./FoxLimits";
import { FoxMapChanges } from "./FoxMapChanges";
import { FoxMapList } from "./FoxMapList";
import { FoxMapTiles } from "./FoxMapTiles";
import { FoxModuleDetails } from "./FoxModuleDetails";
import { FoxNotice, FoxQueryProblem } from "./FoxNotice";
import { FoxRefreshButton } from "./FoxRefreshButton";
import { foxTarget, type FoxWorkspace } from "./foxWorkspace";
import { useFoxCheckoutThreads } from "./useFoxCheckoutThreads";
import { useFoxQuery } from "./useFoxQuery";
import { useOpenFoxThread } from "./useOpenFoxThread";

/** What every part of the map needs to know about the selection and the checkouts. */
export interface FoxMapModel {
  readonly selected: FoxMapModule;
  readonly calls: ReturnType<typeof foxModuleCalls>;
  readonly changes: ReturnType<typeof foxMapChanges>;
  /** By checkout name, for each checkout with changes. */
  readonly looks: ReadonlyMap<string, FoxCheckoutLook>;
  readonly running: ReadonlyMap<string, number>;
  readonly select: (module: string) => void;
  readonly openThread: (id: ThreadId) => void;
}

export default function FoxMapView({ workspace }: { readonly workspace: FoxWorkspace }) {
  const gt = useGT();
  const { threadRef, project, worktreePath } = workspace;
  const query = useFoxQuery(workspace, (fresh) =>
    filesystemEnvironment.foxMap(foxTarget(workspace, fresh)),
  );
  const map = query.data;
  const refreshButton = <FoxRefreshButton isPending={query.isPending} onRefresh={query.refresh} />;
  const [first] = map?.modules ?? [];
  if (query.error !== null || map === null || first === undefined) {
    return (
      <div className="flex items-start justify-between gap-2">
        {query.error !== null ? (
          <FoxQueryProblem
            environmentId={threadRef.environmentId}
            projectId={project.id}
            worktreePath={worktreePath}
            failure={query.failure}
            error={query.error}
            onRetry={query.refresh}
            onIndexWorktree={() => workspace.onRunCommand(gt`Index`, "fox index .")}
          />
        ) : (
          <FoxNotice>
            <p>{map === null ? gt`Loading…` : gt`No indexed code.`}</p>
          </FoxNotice>
        )}
        {refreshButton}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start justify-between gap-2">
        <Summary map={map} />
        {refreshButton}
      </div>
      <ProjectMap map={map} first={first} workspace={workspace} />
      <FoxLimits
        label={gt`Limits of this map (${{ count: map.coverage.notes.length }})`}
        notes={map.coverage.notes}
      />
    </div>
  );
}

function Summary({ map }: { readonly map: FoxMapResult }) {
  const gt = useGT();
  const total = map.modulesTotal;
  const shown = map.modules.length;
  return (
    <div className="flex flex-col gap-1 text-sm">
      <p>
        {total > shown
          ? gt`Showing ${{ shown }} of ${{ total }} modules.`
          : gt`${plural(
              { count: total },
              {
                one: part`This project has ${{ count: total }} module.`,
                other: part`This project has ${{ count: total }} modules.`,
              },
            )}`}
      </p>
      {map.stale ? (
        <p role="status" className="text-warning-foreground">
          {gt`Files changed after Fox indexed them, so the calls can be out of date.`}
        </p>
      ) : null}
    </div>
  );
}

function ProjectMap({
  map,
  first,
  workspace,
}: {
  readonly map: FoxMapResult;
  readonly first: FoxMapModule;
  readonly workspace: FoxWorkspace;
}) {
  const gt = useGT();
  const { threadRef } = workspace;
  const { module, mapForm } = useFoxPanelSelection(threadRef);
  const openThread = useOpenFoxThread(workspace);
  // The folders of all checkouts together show where the main one is.
  const threads = useFoxCheckoutThreads(workspace, map.checkouts, true);
  const changed = map.checkouts.filter(({ changedFiles }) => changedFiles > 0);
  const slots = foxCheckoutSlots(
    changed.map(({ name }) => name),
    CHECKOUT_COLOR_COUNT,
  );
  const looks = new Map(
    changed.map(({ name, current }) => [
      name,
      {
        name,
        slot: slots.get(name)!,
        current,
        thread: threads.get(name)?.find(({ id }) => id !== workspace.threadId) ?? null,
      },
    ]),
  );
  // A module without calls would hide what the map is for.
  const connected = new Set(map.edges.flatMap(({ from, to }) => [from, to]));
  const selected =
    map.modules.find(({ id }) => id === module) ??
    map.modules.find(({ id }) => connected.has(id)) ??
    first;
  const setForm = (form: FoxMapForm) =>
    useFoxPanelStore.getState().select(threadRef, { mapForm: form });
  const model: FoxMapModel = {
    selected,
    calls: foxModuleCalls(map, selected.id),
    changes: foxMapChanges(changed),
    looks,
    running: new Map(
      [...threads].map(([name, rows]) => [name, rows.filter((row) => row.running).length]),
    ),
    select: (id) => useFoxPanelStore.getState().select(threadRef, { module: id }),
    openThread,
  };
  const details = (
    <FoxModuleDetails key={selected.id} map={map} model={model} workspace={workspace} />
  );
  return (
    <>
      <FoxMapChanges
        checkouts={changed}
        listed={new Set(map.modules.map(({ id }) => id))}
        model={model}
      />
      <ToggleGroup
        aria-label={gt`Form of the map`}
        value={[mapForm]}
        onValueChange={([value]) => {
          if (value === "tiles" || value === "list") setForm(value);
        }}
      >
        <Toggle value="tiles">{gt({ context: "form of the map" })`Tiles`}</Toggle>
        <Toggle value="list">{gt({ context: "form of the map" })`List`}</Toggle>
      </ToggleGroup>
      {mapForm === "list" ? (
        <FoxMapList map={map} model={model} details={details} />
      ) : (
        <div className="@container">
          <div className="grid grid-cols-[minmax(0,1fr)] gap-4 @3xl:grid-cols-[minmax(0,1fr)_20rem]">
            <FoxMapTiles map={map} model={model} onShowList={() => setForm("list")} />
            {details}
          </div>
        </div>
      )}
    </>
  );
}
