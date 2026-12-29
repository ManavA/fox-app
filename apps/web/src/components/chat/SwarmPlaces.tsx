import { swarmPlaceText } from "@t3tools/client-runtime/state/swarm-places";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { SwarmRunOn } from "@t3tools/contracts/settings";
import type { Swarm, SwarmListResult } from "@t3tools/contracts/swarm";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT, useMessages } from "gt-react";

import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { textDirection } from "../../textDirection";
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

/** Where this chat's group runs its workers, while other computers can take some. */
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
      group.counts.queued + group.counts.working + group.counts.blocked > 0 &&
      (computers.length > 0 ||
        group.runOn !== undefined ||
        group.workers.some(({ places = [] }) => places.length > 1)),
  );
  return groups?.map((group) => (
    <SwarmPlacesSection
      key={group.swarmId}
      group={group}
      computers={computers}
      disabled={!canSet}
      onChange={(runOn) =>
        void setRunOn({ environmentId, input: { swarmId: group.swarmId, runOn } })
      }
    />
  ));
}

export function SwarmPlacesSection({
  group,
  computers,
  disabled,
  onChange,
}: {
  readonly group: Swarm;
  readonly computers: Computers;
  readonly disabled: boolean;
  readonly onChange: (runOn: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const headingId = `thread-details-places-${group.swarmId}`;
  return (
    <ThreadDetailsSection headingId={headingId} title={gt`Workers`}>
      <div className="flex items-center justify-between gap-2 px-2.5 text-xs">
        <T>Run workers on</T>
        <SwarmRunOnSelect
          value={group.runOn ?? null}
          computers={computers}
          disabled={disabled}
          onChange={onChange}
        />
      </div>
      <ul className="space-y-1 px-2.5 pt-1">
        {group.workers.map((worker) => {
          const where = worker.endedAt === null ? swarmPlaceText(worker, m) : null;
          return where === null ? null : (
            <li key={worker.workerId} className="text-xs">
              <span className="block truncate" dir={textDirection(worker.title)}>
                {worker.title}
              </span>
              <span className="block text-2xs text-muted-foreground">{where}</span>
            </li>
          );
        })}
      </ul>
    </ThreadDetailsSection>
  );
}
