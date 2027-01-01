import { BotBranch, type BotRoutineDraft, type BotWhen } from "@t3tools/contracts/bots";
import { weekdayShortLabel } from "@t3tools/client-runtime/weekday-label";
import * as Schema from "effect/Schema";
import { useGT, useLocale } from "gt-react";
import { useId } from "react";

import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { BotField } from "./BotFields";

const WEEK = [1, 2, 3, 4, 5, 6, 0];
const isBranch = Schema.is(BotBranch);

/** What a grey button waits for, or null. */
export function useRoutineLack() {
  const gt = useGT();
  return ({ title, prompt, when }: BotRoutineDraft) =>
    title.trim() === ""
      ? gt`Give the routine a name.`
      : prompt.trim() === ""
        ? gt`Write what the routine should do.`
        : when.type === "time" && when.timeOfDay === ""
          ? gt`Choose a time for the routine.`
          : when.type === "commit" && !isBranch(when.branch)
            ? gt`Write the name of a branch.`
            : null;
}

const START: Record<BotWhen["type"], BotWhen> = {
  time: { type: "time", timeOfDay: "09:00", weekdays: [1, 2, 3, 4, 5] },
  commit: { type: "commit", branch: BotBranch.make("main"), commits: "pushed" },
  "pull-request": { type: "pull-request" },
};

export const NEW_ROUTINE: BotRoutineDraft = { title: "", prompt: "", when: START.time };

export function RoutineFields({
  routine,
  onChange,
}: {
  readonly routine: BotRoutineDraft;
  readonly onChange: (routine: BotRoutineDraft) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const ids = { title: useId(), prompt: useId(), when: useId(), time: useId(), branch: useId() };
  const { when } = routine;
  const setWhen = (next: BotWhen) => onChange({ ...routine, when: next });
  const words: Record<BotWhen["type"], string> = {
    time: gt`At a time`,
    commit: gt`After a new commit`,
    "pull-request": gt`After a pull request changes`,
  };
  const commits = {
    pushed: gt`Pushed commits`,
    local: gt`Commits in the project folder`,
  };
  return (
    <div className="space-y-4">
      <BotField
        label={gt({ context: "label of a routine's name field" })`Name`}
        htmlFor={ids.title}
      >
        <Input
          id={ids.title}
          value={routine.title}
          maxLength={120}
          onChange={(event) => onChange({ ...routine, title: event.target.value })}
        />
      </BotField>
      <BotField label={gt`What to do`} htmlFor={ids.prompt}>
        <Textarea
          id={ids.prompt}
          rows={3}
          maxLength={8_000}
          value={routine.prompt}
          onChange={(event) => onChange({ ...routine, prompt: event.target.value })}
        />
      </BotField>
      <BotField label={gt`When`} htmlFor={ids.when}>
        <Select
          value={when.type}
          onValueChange={(type) => {
            if (type !== null && type !== when.type) setWhen(START[type]);
          }}
        >
          <SelectTrigger id={ids.when} size="sm" className="sm:max-w-72">
            <SelectValue>{words[when.type]}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {(["time", "commit", "pull-request"] as const).map((type) => (
              <SelectItem key={type} value={type}>
                {words[type]}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </BotField>
      {when.type === "time" ? (
        <div className="flex flex-wrap items-end gap-3">
          <BotField label={gt({ context: "time of day field" })`Time`} htmlFor={ids.time}>
            <Input
              id={ids.time}
              type="time"
              size="sm"
              className="w-32"
              value={when.timeOfDay}
              onChange={(event) => setWhen({ ...when, timeOfDay: event.target.value })}
            />
          </BotField>
          <ToggleGroup
            multiple
            variant="ghost"
            size="sm"
            aria-label={gt`Days to run`}
            value={(when.weekdays ?? WEEK).map(String)}
            onValueChange={(days) => {
              if (days.length === 0) return;
              const { weekdays: _, ...daily } = when;
              setWhen(
                days.length === WEEK.length
                  ? daily
                  : { ...daily, weekdays: days.map(Number).toSorted() },
              );
            }}
          >
            {WEEK.map((day) => (
              <Toggle key={day} value={String(day)}>
                {weekdayShortLabel(day, locale)}
              </Toggle>
            ))}
          </ToggleGroup>
        </div>
      ) : null}
      {when.type === "commit" ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <BotField label={gt`Branch`} htmlFor={ids.branch}>
            <Input
              id={ids.branch}
              size="sm"
              value={when.branch}
              aria-invalid={!isBranch(when.branch)}
              onChange={(event) =>
                setWhen({ ...when, branch: event.target.value as typeof when.branch })
              }
            />
          </BotField>
          <BotField label={gt`Which commits`}>
            <Select
              value={when.commits}
              onValueChange={(next) => {
                if (next !== null) setWhen({ ...when, commits: next });
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`Which commits`}>
                <SelectValue>{commits[when.commits]}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="pushed">{commits.pushed}</SelectItem>
                <SelectItem value="local">{commits.local}</SelectItem>
              </SelectPopup>
            </Select>
          </BotField>
        </div>
      ) : null}
    </div>
  );
}
