import { swarmPlaceText } from "@t3tools/client-runtime/state/swarm-places";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { SwarmRunOn } from "@t3tools/contracts/settings";
import type { Swarm, SwarmListResult, SwarmWorker } from "@t3tools/contracts/swarm";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT, useMessages } from "gt-react";
import type { ReactNode } from "react";

import { useLinkedThreadOpener } from "../../state/linkedThreadView";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { textDirection } from "../../textDirection";
import { InlineButton } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

type Computers = NonNullable<(typeof SwarmListResult.Type)["computers"]>;

export function SwarmRunOnSelect({
  value,
  computers,
  disabled = false,
  onChange,
}: {
  readonly value: SwarmRunOn;
  readonly computers: Computers;
  readonly disabled?: boolean;
  readonly onChange: (runOn: string) => void;
}) {
  const gt = useGT();
  const chosen = value ?? "any";
  const options = [
    { value: "any", label: gt`Automatic` },
    { value: "local", label: gt`This computer` },
    ...computers.map(({ environmentId, label }) => ({ value: environmentId as string, label })),
  ];
  // A computer that was removed or no longer takes work stays visible as the choice.
  if (!options.some((option) => option.value === chosen)) {
    options.push({ value: chosen, label: gt`A computer that takes no work` });
  }
  return (
    <Select
      value={chosen}
      disabled={disabled}
      onValueChange={(next) => {
        if (next !== null && next !== chosen) onChange(next);
      }}
    >
      <SelectTrigger size="sm" aria-label={gt`Run workers on`}>
        <SelectValue>{options.find((option) => option.value === chosen)?.label}</SelectValue>
      </SelectTrigger>
      <SelectPopup>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

const leftOutOfCommits = ({ hooksNotRun, notSigned }: Swarm["workers"][number]) =>
  hooksNotRun !== undefined || notSigned !== undefined;

const isOpen = ({ counts }: Swarm) => counts.queued + counts.working + counts.blocked > 0;

/**
 * Where this chat's group runs its workers, while other computers can take some, and whose
 * commits did not run the repository's hooks.
 */
export function SwarmPlaces({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const { data } = useEnvironmentQuery(
    orchestrationEnvironment.swarm.subscribe({ environmentId, input: { threadId } }),
  );
  const setRunOn = useAtomCommand(orchestrationEnvironment.swarm.setRunOn);
  const canSet = useAtomValue(
    orchestrationEnvironment.swarm.setRunOn.permissionAtom(environmentId),
  );
  const computers = data?.computers ?? [];
  const groups = data?.swarms.filter(
    (group) =>
      group.leadThreadId === threadId &&
      group.race === undefined &&
      (group.workers.some(leftOutOfCommits) ||
        (isOpen(group) &&
          (computers.length > 0 ||
            group.runOn !== undefined ||
            group.workers.some(({ places = [] }) => places.length > 1)))),
  );
  return groups?.map((group) => (
    <SwarmPlacesSection
      key={group.swarmId}
      group={group}
      computers={computers}
      openChat={(worker) => (
        <OpenWorkerChat environmentId={environmentId} threadId={threadId} worker={worker} />
      )}
      disabled={!canSet}
      onChange={(runOn) =>
        void setRunOn({ environmentId, input: { swarmId: group.swarmId, runOn } })
      }
    />
  ));
}

function OpenWorkerChat({
  environmentId,
  threadId,
  worker,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly worker: SwarmWorker & { readonly threadId: ThreadId };
}) {
  const opener = useLinkedThreadOpener(
    { environmentId, threadId },
    {
      environmentId: worker.environmentId,
      threadId: worker.threadId,
      label: worker.machine?.label ?? worker.environmentId,
    },
    worker.title,
  );
  return (
    <InlineButton onClick={() => opener?.open("primary")}>
      <T>Open chat</T>
    </InlineButton>
  );
}

/** What a waiting worker asks for. */
const askOf = ({ state, pendingRequest, endedAt, reason }: SwarmWorker) =>
  state !== "blocked"
    ? null
    : (pendingRequest?.summary ?? (endedAt === null ? "" : (reason ?? "")));

export function SwarmPlacesSection({
  group,
  computers,
  openChat,
  disabled,
  onChange,
}: {
  readonly group: Swarm;
  readonly computers: Computers;
  readonly openChat: (worker: SwarmWorker & { readonly threadId: ThreadId }) => ReactNode;
  readonly disabled: boolean;
  readonly onChange: (runOn: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const headingId = `thread-details-places-${group.swarmId}`;
  return (
    <ThreadDetailsSection headingId={headingId} title={gt`Workers`}>
      {isOpen(group) ? (
        <div className="flex items-center justify-between gap-2 px-2.5 text-xs">
          <T>Run workers on</T>
          <SwarmRunOnSelect
            value={group.runOn ?? null}
            computers={computers}
            disabled={disabled}
            onChange={onChange}
          />
        </div>
      ) : null}
      <ul className="space-y-1 px-2.5 pt-1">
        {group.workers.map((worker) => {
          const place = worker.endedAt === null ? swarmPlaceText(worker, m) : null;
          const ask = askOf(worker);
          const { threadId, model, wantedModel, hooksNotRun, notSigned } = worker;
          return place === null && ask === null && !leftOutOfCommits(worker) ? null : (
            <li key={worker.workerId} className="text-xs">
              <span className="block truncate" dir={textDirection(worker.title)}>
                {worker.title}
              </span>
              {ask === null ? null : (
                <span className="block text-2xs text-warning">
                  <span>{ask === "" ? <T>Needs you</T> : gt`Needs you: ${{ request: ask }}`}</span>{" "}
                  {threadId === null ? null : openChat({ ...worker, threadId })}
                </span>
              )}
              {place === null ? null : place.details === null ? (
                <span className="block text-2xs text-muted-foreground">{place.where}</span>
              ) : (
                <details className="text-2xs text-muted-foreground">
                  <summary>{place.where}</summary>
                  <p>{place.details}</p>
                </details>
              )}
              {worker.disconnected === true ? (
                <span className="block text-2xs text-muted-foreground">
                  <T>This computer does not answer right now.</T>
                </span>
              ) : null}
              {wantedModel === undefined || model === null ? null : (
                <span className="block text-2xs text-muted-foreground">
                  {gt`Uses ${{ model }}. ${{ wanted: wantedModel }} was not ready there.`}
                </span>
              )}
              {hooksNotRun === undefined ? null : (
                <span className="block text-2xs text-muted-foreground">
                  {gt`Fox did not run the commit hooks: ${{ hooks: hooksNotRun.join(", ") }}`}
                </span>
              )}
              {notSigned === undefined ? null : (
                <span className="block text-2xs text-muted-foreground">
                  <T>Fox did not sign the commits</T>
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </ThreadDetailsSection>
  );
}
