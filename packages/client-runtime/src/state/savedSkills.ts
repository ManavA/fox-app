import { WS_METHODS } from "@t3tools/contracts/rpc";
import type {
  SkillImprovementAction,
  SkillImprovementMode,
  SkillImprovementView,
} from "@t3tools/contracts/savedSkills";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { msg, type M } from "gt-i18n";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createSavedSkillsEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    list: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:saved-skills:list",
      tag: WS_METHODS.savedSkillsList,
      staleTimeMs: 0,
    }),
    draft: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:saved-skills:draft",
      tag: WS_METHODS.savedSkillsDraft,
    }),
    save: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:saved-skills:save",
      tag: WS_METHODS.savedSkillsSave,
    }),
    remove: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:saved-skills:remove",
      tag: WS_METHODS.savedSkillsRemove,
    }),
  };
}

export function createSavedPromptsEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    list: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:saved-prompts:list",
      tag: WS_METHODS.savedPromptsList,
      staleTimeMs: 15_000,
    }),
    save: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:saved-prompts:save",
      tag: WS_METHODS.savedPromptsSave,
    }),
    remove: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:saved-prompts:remove",
      tag: WS_METHODS.savedPromptsRemove,
    }),
  };
}

export function createSkillLearningEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    view: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:skill-learning:view",
      tag: WS_METHODS.skillLearningView,
      staleTimeMs: 0,
      refreshIntervalMs: 10_000,
    }),
    suggestion: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:skill-learning:suggestion",
      tag: WS_METHODS.skillLearningSuggestion,
      staleTimeMs: 60_000,
    }),
    setMode: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:skill-learning:set-mode",
      tag: WS_METHODS.skillLearningSetMode,
    }),
    act: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:skill-learning:act",
      tag: WS_METHODS.skillLearningAct,
    }),
  };
}

type LearningInput =
  | { readonly mode: SkillImprovementMode }
  | { readonly action: SkillImprovementAction["action"] };

export interface LearningToggle {
  readonly title: string;
  readonly description: string;
  readonly on: boolean;
  readonly disabled: boolean;
  /** What to send when the person flips it. */
  readonly input: LearningInput;
}

export interface LearningRow {
  readonly id: string;
  readonly depth: number;
  readonly text: string;
  readonly lines: ReadonlyArray<string>;
  readonly acts: ReadonlyArray<{
    readonly action: SkillImprovementAction["action"];
    readonly label: string;
    readonly disabled: boolean;
  }>;
  readonly threadId: ThreadId | undefined;
}

export interface LearningGroup {
  readonly id: string;
  readonly title: string;
  readonly rows: ReadonlyArray<LearningRow>;
}

type Entry = SkillImprovementView["entries"][number];
type Rule = NonNullable<SkillImprovementView["lessons"]>[number];

const unavailableReasons = {
  platform: msg("Learning needs macOS or Linux."),
  bubblewrap: msg("Bubblewrap is unavailable."),
  "mac-sandbox": msg("The macOS sandbox is unavailable."),
  node: msg("Node.js is unavailable for checks."),
  "trial-storage": msg("Trial storage is unavailable."),
  "codex-setup": msg("Learning needs the default Codex setup."),
  "codex-sign-in": msg("Learning needs a Codex subscription sign-in."),
  "codex-usage": msg("Codex usage limits are unavailable."),
};

const switchLabels = { on: msg("Turn on"), off: msg("Turn off") };

/** The Learning page in reading order. Every client draws it as it is. */
export function skillLearningPage(view: SkillImprovementView, m: M) {
  const on = view.mode !== "off";
  const rules = ruleGroups(view.lessons ?? [], m);
  const skills = on ? skillGroups(view, m) : { shown: [], advanced: [] };
  const groups: ReadonlyArray<LearningGroup> = [...rules.shown, ...skills.shown].filter(
    ({ rows }) => rows.length > 0,
  );
  const { tests } = view;
  const advanced: ReadonlyArray<LearningGroup> = [...rules.advanced, ...skills.advanced].filter(
    ({ rows }) => rows.length > 0,
  );
  return {
    toggle: {
      title: m(msg("Recursive learning and self-improvement")),
      on,
      input: { mode: on ? ("off" as const) : ("ask" as const) },
    },
    empty:
      groups.length === 0
        ? m(msg("When a check fails, Fox suggests a rule here and waits for you."))
        : undefined,
    groups,
    advanced: {
      title: m(msg("Advanced")),
      shown: on || advanced.length > 0,
      pastTasks:
        !on || !tests
          ? undefined
          : tests.pastTasks === undefined
            ? m(msg("Fox has not counted tasks to test with yet."))
            : m(
                msg`Tasks to test with: ${{ past: tests.pastTasks }} from past work, ${{ made: tests.madeUpTasks ?? 0 }} with made-up faults.`,
              ),
      localModel: on
        ? {
            title: m(msg("Local model")),
            value: view.localModel === null ? m(msg("No local model found")) : view.localModel,
            test: m(msg({ context: "Try the local model" })`Test`),
          }
        : undefined,
      toggles: advancedToggles(view, m),
      groups: advanced,
    },
    openChat: m(msg("Open its chat")),
    switchLabels: { on: m(switchLabels.on), off: m(switchLabels.off) },
  };
}

function advancedToggles(
  { mode, tests, localModel }: SkillImprovementView,
  m: M,
): ReadonlyArray<LearningToggle> {
  if (mode === "off" || !tests) return [];
  const { allowed, improveWriter, local, minutesPerRun, runsPerWeek, usedThisWeek } = tests;
  return [
    {
      title: m(msg("Test skill changes")),
      description: allowed
        ? m(
            msg`${{ usedThisWeek }} of ${{ runsPerWeek }} runs used this week, ${{ minutesPerRun }} minutes each at most.`,
          )
        : local
          ? m(
              msg`Uses the local model: at most ${{ runsPerWeek }} runs a week, ${{ minutesPerRun }} minutes each.`,
            )
          : m(
              msg`Uses your Codex subscription: at most ${{ runsPerWeek }} runs a week, ${{ minutesPerRun }} minutes each.`,
            ),
      on: allowed,
      disabled: false,
      input: { action: allowed ? "stop-tests" : "allow-tests" },
    },
    ...(local === undefined
      ? []
      : [
          {
            title: m(msg("Test with the local model")),
            description: localModel
              ? m(msg`Runs Codex with ${{ localModel }}, not your subscription.`)
              : m(msg("No local model found")),
            on: local,
            disabled: !local && !localModel,
            input: { action: local ? ("test-with-codex" as const) : ("test-locally" as const) },
          },
        ]),
    {
      title: m(msg("Start tests without asking")),
      description: m(msg("Every change still waits for you.")),
      on: mode === "automatic",
      disabled: !allowed && mode !== "automatic",
      input: { mode: mode === "automatic" ? "ask" : "automatic" },
    },
    {
      title: m(msg("Improve how Fox writes changes")),
      description: m(msg("Needs far more past tasks than most people have.")),
      on: improveWriter,
      disabled: !allowed && !improveWriter,
      input: { action: improveWriter ? "leave-writer" : "improve-writer" },
    },
  ];
}

function ruleGroups(rules: ReadonlyArray<Rule>, m: M) {
  const useIt = { action: "use-lesson", label: m(msg("Use it")), disabled: false } as const;
  const clear = {
    action: "forget-lesson",
    label: m(msg({ context: "Remove a rule from the list" })`Clear`),
    disabled: false,
  } as const;
  const row = (rule: Rule, lines: ReadonlyArray<string>, acts: LearningRow["acts"]) => ({
    id: rule.id,
    depth: 0,
    text: rule.text,
    lines: [
      m(msg`From a failed check in ${{ project: rule.project }}`),
      ...(rule.source === "repository" ? [m(msg("Contains a file name from the project"))] : []),
      ...lines,
    ],
    acts,
    threadId: rule.threadId,
  });
  const inUse = (rule: Rule) => rule.on ?? !rule.disabled;
  const tested = (rule: Rule) => (rule.tested ? m(msg("Tested")) : m(msg("Not tested")));
  const removed = (harmful: boolean) =>
    rules
      .filter((rule) => !inUse(rule) && rule.disabled && (rule.effect === "harmful") === harmful)
      .map((rule) =>
        row(
          rule,
          [
            ...(harmful ? [m(msg("Its check failed more often with it."))] : []),
            ...(harmful ? useLines(rule, m) : []),
            ...(rule.removing ? [m(msg("Its copy in FoxDB goes when FoxDB is available."))] : []),
          ],
          [useIt, clear],
        ),
      );
  return {
    shown: [
      {
        id: "suggested-rules",
        title: m(msg("Suggested rules")),
        rows: rules
          .filter((rule) => !inUse(rule) && !rule.disabled)
          .map((rule) =>
            row(
              rule,
              [tested(rule)],
              [
                useIt,
                {
                  // Fox does not suggest it again.
                  action: "disable-lesson",
                  label: m(msg({ context: "Remove a learned lesson" })`Forget`),
                  disabled: false,
                },
              ],
            ),
          ),
      },
      {
        id: "rules-in-use",
        title: m(msg("Rules in use")),
        rows: rules
          .filter(inUse)
          .map((rule) =>
            row(
              rule,
              [tested(rule), ...useLines(rule, m)],
              [{ action: "disable-lesson", label: m(msg("Undo")), disabled: false }],
            ),
          ),
      },
      { id: "rules-off", title: m(msg("Turned off by Fox")), rows: removed(true) },
    ],
    advanced: [{ id: "removed-rules", title: m(msg("Removed rules")), rows: removed(false) }],
  };
}

function useLines({ uses, effect }: Rule, m: M): ReadonlyArray<string> {
  if (!uses) return [];
  const { given, givenFailures, heldOut, heldOutFailures } = uses;
  return [
    m(msg`Chats that used it and ran the check: ${{ given }}`),
    effect === "insufficient"
      ? m(msg("Too early to tell"))
      : m(
          msg`The check failed in ${{ givenFailures }} of ${{ given }} chats with it, and in ${{ heldOutFailures }} of ${{ heldOut }} without it.`,
        ),
  ];
}

function skillGroups(view: SkillImprovementView, m: M) {
  const { tests } = view;
  const shown = view.entries.filter(({ status }) => status !== "dismissed");
  const undoable = new Set<string>();
  const seen = new Set<string>();
  for (const { id, name, projectId, status } of view.entries) {
    const key = JSON.stringify([projectId, name]);
    if (status !== "kept" || seen.has(key)) continue;
    seen.add(key);
    undoable.add(id);
  }
  const suggested = shown.filter(
    ({ writer, status }) => !writer && (status === "ready" || status === "waiting"),
  );
  const kept = shown.filter(({ id, writer }) => !writer && undoable.has(id));
  const front = new Set([...suggested, ...kept].map(({ id }) => id));
  const leave = {
    action: "dismiss",
    label: m(msg({ context: "Leave a saved skill as it is" })`Leave`),
    disabled: false,
  } as const;
  const undo = { action: "undo", label: m(msg("Undo")), disabled: false } as const;
  const keep = { action: "keep", label: m(msg("Use it")), disabled: false } as const;
  const test = (entry: Entry) => ({
    action: "try" as const,
    label: m(msg("Try it")),
    disabled:
      view.requestedId === entry.id ||
      view.unavailable !== undefined ||
      (tests?.local === true && !view.localModel),
  });
  const row = (entry: Entry, acts: LearningRow["acts"], depth = 0): LearningRow => ({
    id: entry.id,
    depth,
    text: entry.summary ? `${entry.name}: ${entry.summary}` : entry.name,
    lines: [
      ...(entry.removed ? [m(msg`Before: ${{ text: entry.removed }}`)] : []),
      ...(entry.added ? [m(msg`After: ${{ text: entry.added }}`)] : []),
      ...proofLines(entry, m),
      ...(entry.status === "waiting" && tests?.allowed && view.unavailable !== undefined
        ? [m(unavailableReasons[view.unavailable])]
        : []),
    ],
    acts,
    threadId: undefined,
  });
  return {
    shown: [
      {
        id: "suggested-skills",
        title: m(msg("Suggested skill changes")),
        rows: suggested.map((entry) =>
          row(entry, [
            keep,
            ...(tests?.allowed && entry.status === "waiting" ? [test(entry)] : []),
            leave,
          ]),
        ),
      },
      {
        id: "changed-skills",
        title: m(msg("Changed skills")),
        rows: kept.map((entry) => row(entry, [undo])),
      },
    ],
    advanced: [
      {
        id: "past-tests",
        title: m(msg("Past tests")),
        rows: inFamilyOrder(shown.filter(({ id }) => !front.has(id))).map((entry) => {
          const acts =
            entry.status === "ready"
              ? [keep, leave]
              : entry.status === "waiting"
                ? [leave]
                : undoable.has(entry.id)
                  ? [undo]
                  : [];
          return row(entry, acts, entry.writer ? (entry.depth ?? 0) : 0);
        }),
      },
    ],
  };
}

function inFamilyOrder(entries: ReadonlyArray<Entry>): ReadonlyArray<Entry> {
  const byParent = Map.groupBy(entries, ({ parentId }) => parentId);
  const ids = new Set(entries.map(({ id }) => id));
  const branch = (root: Entry): ReadonlyArray<Entry> => [
    root,
    ...(byParent.get(root.id) ?? []).flatMap(branch),
  ];
  return entries
    .filter(({ parentId }) => parentId === undefined || !ids.has(parentId))
    .flatMap(branch);
}

const problemReasons = {
  "agent-missing": msg("Codex is not installed."),
  "agent-settings": msg("This computer has shared Codex settings."),
  "sign-in": msg("Codex is not signed in."),
  "usage-limit": msg("The Codex usage limit is reached."),
  "agent-failed": msg("Codex stopped with an error."),
  "agent-timeout": msg("Codex reached the time limit."),
  sandbox: msg("The sandbox could not start."),
  packages: msg("The project's packages could not be used."),
  tools: msg("A program for the tests is missing."),
  checkout: msg("Git could not prepare the files."),
  "judge-timeout": msg("The tests took too long."),
  "judge-silent": msg("The tests gave no result."),
};

/** The fewest tasks that can show a gain. */
const MIN_TASKS = 8;

/** What decided a test, in one plain line. */
function measureLine(
  { by, count, of, without = 0, percent = 0 }: NonNullable<Entry["measure"]>,
  verdict: Entry["verdict"],
  m: M,
) {
  if (by === "result") {
    return m(msg`Solved ${{ count }} of ${{ total: of }} tasks with it, ${{ without }} without it`);
  }
  if (by === "habit") {
    return m(
      msg`Kept to it in ${{ count }} of ${{ total: of }} tasks, and in ${{ without }} without it`,
    );
  }
  if (verdict === "not-proven") return m(msg("Same result, no clear difference in work"));
  return percent > 0
    ? m(msg`Same result with ${{ percent }}% more work in ${{ count }} of ${{ total: of }} tasks`)
    : m(
        msg`Same result with ${{ percent: -percent }}% less work in ${{ count }} of ${{ total: of }} tasks`,
      );
}

function proofLines(entry: Entry, m: M): ReadonlyArray<string> {
  const { status, verdict, examSize, writer, candidate, baseline, total, testedOn } = entry;
  const { problem, measure, uncheckable } = entry;
  const result =
    status === "undone" || status === "reverted" || status === "reverting"
      ? m(msg("Undone"))
      : status === "superseded"
        ? m(msg("Superseded"))
        : verdict === "refused"
          ? m(msg("Refused"))
          : verdict === "not-proven"
            ? m(msg("No clear gain"))
            : verdict === "costs-more"
              ? m(msg("Costs more"))
              : status === "ready" || status === "tested"
                ? m(msg("Passed"))
                : verdict === "kept"
                  ? undefined
                  : m(msg("Not tested"));
  const few =
    status === "waiting" && !writer && examSize !== undefined && examSize < MIN_TASKS
      ? m(msg`Tasks to test with: ${{ found: examSize }}. A test needs ${{ needed: MIN_TASKS }}.`)
      : undefined;
  const blocked =
    problem === undefined
      ? undefined
      : m(msg`The last test could not run: ${{ reason: m(problemReasons[problem]) }}`);
  const decided = measure && measure.of > 0 ? measureLine(measure, verdict, m) : undefined;
  const counts = !total
    ? []
    : writer
      ? [m(msg`${{ candidate }} of ${{ total }} children passed`)]
      : testedOn === undefined
        ? [
            m(
              msg`${{ baseline }} of ${{ total }} checks before, ${{ candidate }} of ${{ total }} after`,
            ),
          ]
        : [
            testedOn === "past"
              ? m(msg`Tested on past work: ${{ candidate }} of ${{ total }}`)
              : m(msg`Tested on made-up faults: ${{ candidate }} of ${{ total }}`),
            ...(decided ? [] : [m(msg`Without it: ${{ baseline }} of ${{ total }}`)]),
          ];
  const untested = uncheckable
    ? m(msg("Cannot be tested further: Fox cannot see whether agents keep to it."))
    : undefined;
  return [result, few, blocked, decided, ...counts, untested].filter((line) => line !== undefined);
}

export const skillLearningSuggestionLabel = msg("Did best on tests in this project");

export function skillLearningNotice(
  suggested: { readonly instanceId: string; readonly model: string } | null,
  instanceId: string,
  model: string,
  notice: string | undefined,
  m: M,
): string | undefined {
  if (suggested?.instanceId !== instanceId || suggested.model !== model) return notice;
  const recommendation = m(skillLearningSuggestionLabel);
  return notice ? `${notice} · ${recommendation}` : recommendation;
}
