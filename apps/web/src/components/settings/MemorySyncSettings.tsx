import { memorySyncFailureText, memorySyncStatus } from "@t3tools/client-runtime/state/pairing";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  MemorySyncError,
  type MemorySyncSnapshot,
  type PairedComputer,
} from "@t3tools/contracts/pairing";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { useProjects } from "~/state/entities";
import { pairingEnvironment } from "~/state/pairing";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { textDirection } from "../../textDirection";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";

const isMemorySyncError = Schema.is(MemorySyncError);

type Named = Pick<PairedComputer, "environmentId" | "label">;

/** The server reads the list of projects only when it is asked. */
export function useRefreshAfterChange(value: string, refresh: () => void) {
  const seen = useRef(value);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The server's memory subscription does not follow the project list, so a change of that list asks it again.
  useEffect(() => {
    if (seen.current === value) return;
    seen.current = value;
    refresh();
  }, [value, refresh]);
}

export function MemorySyncSettings({
  environmentId,
  computers,
}: {
  readonly environmentId: EnvironmentId;
  readonly computers: ReadonlyArray<Named>;
}) {
  const m = useMessages();
  const state = useEnvironmentQuery(pairingEnvironment.memory({ environmentId, input: {} }), m);
  const quiet = { reportFailure: false } as const;
  const set = useAtomCommand(pairingEnvironment.setMemory, quiet);
  const connect = useAtomCommand(pairingEnvironment.connectMemory, quiet);
  const sync = useAtomCommand(pairingEnvironment.syncMemory);
  const [problem, setProblem] = useState<string | null>(null);
  const run = async (result: ReturnType<typeof set>) => {
    setProblem(null);
    const done = await result;
    if (done._tag !== "Failure" || isAtomCommandInterrupted(done)) return;
    const failure = squashAtomCommandFailure(done);
    setProblem(m(memorySyncFailureText(isMemorySyncError(failure) ? failure.reason : "failed")));
  };
  const projectIds = useProjects()
    .flatMap((project) => (project.environmentId === environmentId ? [project.id] : []))
    .join(" ");
  useRefreshAfterChange(projectIds, state.refresh);
  if (state.data === null) return null;
  return (
    <MemorySyncRows
      snapshot={state.data}
      computers={computers}
      failure={problem}
      onSet={(projectId, on) => void run(set({ environmentId, input: { projectId, on } }))}
      onConnect={(key, projectId) =>
        void run(connect({ environmentId, input: { key, projectId } }))
      }
      onSync={(computer) => void sync({ environmentId, input: { environmentId: computer } })}
    />
  );
}

export function MemorySyncRows({
  snapshot,
  computers,
  failure,
  onSet,
  onConnect,
  onSync,
}: {
  readonly snapshot: MemorySyncSnapshot;
  readonly computers: ReadonlyArray<Named>;
  readonly failure: string | null;
  readonly onSet: (projectId: ProjectId | null, on: boolean) => void;
  readonly onConnect: (key: string, projectId: ProjectId) => void;
  readonly onSync: (computer: EnvironmentId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const now = useNowMinute();
  const [choosing, setChoosing] = useState(false);
  const { projects, allProjects } = snapshot;
  const shared = projects.filter(({ on }) => on).length;
  const anyOn = shared > 0 || allProjects;
  const labelOf = (id: EnvironmentId) =>
    computers.find(({ environmentId }) => environmentId === id)?.label ?? id;
  return (
    <>
      <SettingsRow
        title={gt`Shared memory`}
        description={gt`Keeps the notes of the projects you choose the same on your computers.`}
        status={
          snapshot.problem !== null ? (
            <span role="alert">{m(memorySyncFailureText(snapshot.problem))}</span>
          ) : failure !== null ? (
            <span role="alert">{failure}</span>
          ) : shared === 0 && allProjects ? (
            gt`Only notes that belong to no project are shared.`
          ) : shared === 0 ? (
            gt`No project is shared.`
          ) : (
            gt`${{ shared }} of ${{ all: projects.length }} projects shared.`
          )
        }
        control={
          <Button
            size="xs"
            variant="outline"
            disabled={snapshot.problem !== null}
            onClick={() => setChoosing(true)}
          >
            <T>Choose projects</T>
          </Button>
        }
      />
      {!anyOn
        ? null
        : snapshot.computers.map((computer) => (
            <SettingsRow
              key={computer.environmentId}
              title={
                <span dir={textDirection(labelOf(computer.environmentId))}>
                  {labelOf(computer.environmentId)}
                </span>
              }
              description={memorySyncStatus(computer, m, now)}
              control={
                <Button
                  size="xs"
                  variant="outline"
                  disabled={computer.syncing}
                  onClick={() => onSync(computer.environmentId)}
                >
                  <T>Sync now</T>
                </Button>
              }
            />
          ))}
      {snapshot.computers.flatMap(({ environmentId, offers }) =>
        offers.map(({ key, label }) => (
          <SettingsRow
            key={`${environmentId} ${key}`}
            title={gt`${{ computer: labelOf(environmentId) }} shares “${{ project: label }}”`}
            description={gt`No project here has the same Git history. Choose the one it belongs to.`}
            control={
              <Select
                value={null}
                onValueChange={(projectId) => {
                  if (projectId !== null) onConnect(key, projectId as ProjectId);
                }}
              >
                <SelectTrigger size="sm" aria-label={gt`Connect ${{ project: label }} to`}>
                  <SelectValue>
                    <T>Connect to</T>
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {projects.map(({ projectId, title }) => (
                    <SelectItem key={projectId} value={projectId}>
                      {title}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            }
          />
        )),
      )}
      {choosing ? (
        <Dialog open onOpenChange={setChoosing}>
          <DialogPopup>
            <DialogHeader>
              <DialogTitle>
                <T>Shared memory</T>
              </DialogTitle>
              <DialogDescription>
                <T>
                  A project is shared with every paired computer where it is on too, also with one
                  you pair later. Each can change and delete the shared notes. What a person wrote
                  there shows that computer's name.
                </T>
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <div className="space-y-3">
                {failure === null ? null : (
                  <p role="alert" className="text-sm text-destructive">
                    {failure}
                  </p>
                )}
                {projects.length > 0 ? null : (
                  <p className="text-sm text-muted-foreground">
                    <T>There are no projects on this computer yet.</T>
                  </p>
                )}
                {projects.map(({ projectId, title, on, heldBack }) => (
                  <label key={projectId} className="flex items-center gap-3 text-sm">
                    <span className="min-w-0 flex-1">
                      <span dir={textDirection(title)}>{title}</span>
                      {heldBack === 0 ? null : (
                        <span className="block text-xs text-muted-foreground">
                          {gt`Notes that look private and stay here: ${{ heldBack }}`}
                        </span>
                      )}
                    </span>
                    <Switch
                      checked={on}
                      aria-label={title}
                      onCheckedChange={(next) => onSet(projectId, next)}
                    />
                  </label>
                ))}
                <label className="flex items-center gap-3 border-t pt-3 text-sm">
                  <span className="flex-1">
                    <T>Notes that belong to no project</T>
                  </span>
                  <Switch
                    checked={allProjects}
                    aria-label={gt`Notes that belong to no project`}
                    onCheckedChange={(next) => onSet(null, next)}
                  />
                </label>
              </div>
            </DialogPanel>
          </DialogPopup>
        </Dialog>
      ) : null}
    </>
  );
}
