import { useClientSettings } from "../../hooks/useSettings";
import { terminalChoiceIndex } from "./terminalSession.logic";

import { WorkWindow } from "../ui/WorkWindow";
import type { RaceStart } from "@t3tools/contracts/swarm";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { Button } from "../ui/button";
import { Dialog, DialogFooter, DialogHeader, DialogPanel, DialogTitle } from "../ui/dialog";

type RaceAgent = RaceStart["agents"][number];
export interface RaceAgentOption extends Omit<RaceAgent, "effort"> {
  readonly name: string;
  readonly preferred: boolean;
  readonly route?: string;
  readonly effort?: {
    readonly id: string;
    readonly defaultValue: string;
    readonly choices: ReadonlyArray<{ readonly value: string; readonly label: string }>;
  };
}
export const raceAgentKey = ({ instanceId, model }: Pick<RaceAgent, "instanceId" | "model">) =>
  JSON.stringify([instanceId, model]);

export function pickRaceAgent(option: RaceAgentOption, value?: string): RaceAgent {
  const { instanceId, model, effort } = option;
  const choice =
    effort?.choices.find((choice) => choice.value === value) ??
    effort?.choices.find((choice) => choice.value === effort.defaultValue);
  return {
    instanceId,
    model,
    ...(effort && choice ? { effort: { id: effort.id, ...choice } } : {}),
  };
}

export function RaceEffortSelect(props: {
  option: RaceAgentOption;
  name: string;
  value?: string | undefined;
  onChange: (value: string) => void;
}) {
  const gt = useGT();
  const { effort } = props.option;
  if (!effort) return null;
  return (
    <select
      aria-label={gt`Effort for ${{ name: props.name }}`}
      className="max-w-28 rounded border bg-background px-1 py-0.5 text-xs"
      value={
        effort.choices.find(({ value }) => value === props.value)?.value ?? effort.defaultValue
      }
      onChange={(event) => props.onChange(event.currentTarget.value)}
    >
      {effort.choices.map(({ value, label }) => (
        <option key={value} value={value}>
          {label}
        </option>
      ))}
    </select>
  );
}

export function RacePicker({
  options,
  unavailable,
  initial,
  onClose,
  onChoose,
  onOpenProvider,
}: {
  readonly options: ReadonlyArray<RaceAgentOption>;
  readonly unavailable: ReadonlyArray<
    Pick<RaceAgentOption, "instanceId" | "name"> & { readonly reason: string }
  >;
  readonly initial: RaceStart["agents"];
  readonly onClose: () => void;
  readonly onChoose: (agents: RaceStart["agents"]) => void;
  readonly onOpenProvider: (instanceId: RaceAgent["instanceId"]) => void;
}) {
  const gt = useGT();
  const terminal = useClientSettings((settings) => settings.look === "terminal");
  const [ids, setIds] = useState(() => new Set(initial.map(raceAgentKey)));
  const [efforts, setEfforts] = useState(
    () =>
      new Map(
        initial.flatMap((agent) =>
          agent.effort ? [[raceAgentKey(agent), agent.effort.value]] : [],
        ),
      ),
  );
  const nameCounts = new Map<string, number>();
  const routeCounts = new Map<string, number>();
  for (const { name, route } of options) {
    nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
    const key = JSON.stringify([name, route]);
    routeCounts.set(key, (routeCounts.get(key) ?? 0) + 1);
  }
  const selected = options.filter((option) => ids.has(raceAgentKey(option)));
  const ordered = options.toSorted(
    (a, b) => Number(ids.has(raceAgentKey(b))) - Number(ids.has(raceAgentKey(a))),
  );
  return (
    <Dialog
      modal={false}
      disablePointerDismissal
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <WorkWindow windowId="race" initialWidth={460} initialHeight={670} showCloseButton>
        <DialogHeader>
          <DialogTitle>
            <T>Race this task</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div
            className="max-h-[min(65dvh,36rem)] space-y-1 overflow-y-auto"
            data-terminal-race-options={terminal ? "" : undefined}
            onKeyDown={
              terminal
                ? (event) => {
                    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
                    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
                    const options = [
                      ...event.currentTarget.querySelectorAll<HTMLInputElement>(
                        'input[type="checkbox"]:enabled',
                      ),
                    ];
                    const current = options.findIndex((option) => option === event.target);
                    if (current === -1) return;
                    const index = terminalChoiceIndex(event.key, current, options.length);
                    if (index === null) return;
                    event.preventDefault();
                    options[index]?.focus();
                  }
                : undefined
            }
          >
            {ordered.map((option) => {
              const key = raceAgentKey(option);
              const route =
                (nameCounts.get(option.name) ?? 0) > 1
                  ? (routeCounts.get(JSON.stringify([option.name, option.route])) ?? 0) > 1
                    ? `${option.route ?? ""} ${option.instanceId}`.trim()
                    : (option.route ?? option.instanceId)
                  : null;
              const name = route === null ? option.name : `${option.name} · ${route}`;
              return (
                <div key={key} className="flex items-center gap-2 px-1 py-1 text-sm">
                  <label className="flex min-w-0 flex-1 items-center gap-2">
                    <input
                      type="checkbox"
                      checked={ids.has(key)}
                      disabled={selected.length >= 4 && !ids.has(key)}
                      onChange={(event) => {
                        const next = new Set(ids);
                        if (event.currentTarget.checked) next.add(key);
                        else next.delete(key);
                        setIds(next);
                      }}
                    />
                    <span className="min-w-0">
                      <span className="block truncate">{option.name}</span>
                      {route === null ? null : (
                        <span className="block break-all text-xs text-muted-foreground">
                          {route}
                        </span>
                      )}
                    </span>
                  </label>
                  {ids.has(key) ? (
                    <RaceEffortSelect
                      option={option}
                      name={name}
                      value={efforts.get(key)}
                      onChange={(value) => setEfforts(new Map(efforts).set(key, value))}
                    />
                  ) : null}
                </div>
              );
            })}
            {unavailable.map(({ instanceId, name, reason }) => (
              <div key={instanceId} className="flex items-center gap-2 px-1 py-1 text-sm">
                <label className="flex min-w-0 flex-1 items-center gap-2 text-muted-foreground">
                  <input type="checkbox" checked={false} disabled readOnly />
                  <span className="min-w-0">
                    <span className="block truncate">{name}</span>
                    <span className="block text-xs">{reason}</span>
                  </span>
                </label>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  aria-label={gt`Provider settings for ${{ name }}`}
                  onClick={() => onOpenProvider(instanceId)}
                >
                  <T>Provider settings</T>
                </Button>
              </div>
            ))}
          </div>
        </DialogPanel>
        <DialogFooter className="sm:items-center">
          <span className="me-auto text-sm text-muted-foreground">{gt`${{ count: selected.length }} selected`}</span>
          <Button size="sm" variant="outline" onClick={() => onChoose([])}>
            <T>Clear race</T>
          </Button>
          <Button
            size="sm"
            disabled={selected.length < 2}
            onClick={() =>
              onChoose(
                selected.map((option) => pickRaceAgent(option, efforts.get(raceAgentKey(option)))),
              )
            }
          >
            <T>Done</T>
          </Button>
        </DialogFooter>
      </WorkWindow>
    </Dialog>
  );
}
