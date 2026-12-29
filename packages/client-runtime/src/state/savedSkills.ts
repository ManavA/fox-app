import { WS_METHODS } from "@t3tools/contracts/rpc";
import type {
  SkillImprovementAction,
  SkillImprovementMode,
  SkillImprovementView,
} from "@t3tools/contracts/savedSkills";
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

export const skillLearningModes = ["off", "ask", "automatic"] as const;

export function skillLearningLabels(m: M, view: SkillImprovementView) {
  const { unavailable } = view;
  const reasons = {
    platform: msg("Learning needs macOS or Linux."),
    bubblewrap: msg("Bubblewrap is unavailable."),
    "mac-sandbox": msg("The macOS sandbox is unavailable."),
    node: msg("Node.js is unavailable for checks."),
    "trial-storage": msg("Trial storage is unavailable."),
    "codex-setup": msg("Learning needs the default Codex setup."),
    "codex-sign-in": msg("Learning needs a Codex subscription sign-in."),
    "codex-usage": msg("Codex usage limits are unavailable."),
  };
  return {
    title: m(msg("Recursive learning and self-improvement")),
    description:
      unavailable !== undefined && view.entries.some(({ status }) => status === "waiting")
        ? m(reasons[unavailable])
        : undefined,
    learned: m(msg("What Fox learned")),
    localModel: m(msg("Local model")),
    noLocalModel: m(msg("No local model found")),
    testModel: m(msg({ context: "Try the local model" })`Test`),
    empty: m(msg("Nothing yet")),
    modes: { off: m(msg("Off")), ask: m(msg("Ask me")), automatic: m(msg("Automatic")) },
    actions: {
      try: m(msg("Try it")),
      keep: m(msg("Keep")),
      dismiss: m(msg("Dismiss")),
      undo: m(msg("Undo")),
      "test-model": m(msg({ context: "Try the local model" })`Test`),
      "disable-lesson": m(msg("Undo")),
      "forget-lesson": m(msg({ context: "Remove a learned lesson" })`Forget`),
      "use-lesson": m(msg("Use it")),
      "allow-tests": m(msg("Turn on")),
      "stop-tests": m(msg("Turn off")),
      "improve-writer": m(msg("Turn on")),
      "leave-writer": m(msg("Turn off")),
      "test-locally": m(msg("Turn on")),
      "test-with-codex": m(msg("Turn off")),
    },
  };
}

export function skillLearningMode(value: string): SkillImprovementMode | undefined {
  return skillLearningModes.find((mode) => mode === value);
}

/** The switches for what learning may use. Empty for a server that has none. */
export function skillLearningSwitches({ mode, tests, localModel }: SkillImprovementView, m: M) {
  if (mode === "off" || !tests) return [];
  const { allowed, improveWriter, local, minutesPerRun, runsPerWeek, usedThisWeek } = tests;
  return [
    {
      title: m(msg("Test changes on past tasks")),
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
      action: allowed ? ("stop-tests" as const) : ("allow-tests" as const),
      disabled: false,
    },
    ...(local === undefined
      ? []
      : [
          {
            title: m(msg("Test with the local model")),
            description: localModel
              ? m(msg`Runs Codex with ${{ localModel }}, not your subscription.`)
              : m(msg("No local model found")),
            action: local ? ("test-with-codex" as const) : ("test-locally" as const),
            disabled: !local && !localModel,
          },
        ]),
    {
      title: m(msg("Improve how Fox writes changes")),
      description: m(msg("Needs far more past tasks than most people have.")),
      action: improveWriter ? ("leave-writer" as const) : ("improve-writer" as const),
      disabled: !allowed && !improveWriter,
    },
  ];
}

export function skillLearningRows(view: SkillImprovementView, m: M) {
  const undoable = new Set<string>();
  const entries = view.mode === "off" ? [] : view.entries;
  const byParent = Map.groupBy(entries, ({ parentId }) => parentId);
  const ids = new Set(entries.map(({ id }) => id));
  const branch = (
    root: SkillImprovementView["entries"][number],
  ): SkillImprovementView["entries"] => [root, ...(byParent.get(root.id) ?? []).flatMap(branch)];
  const ordered = entries
    .filter(({ parentId }) => parentId === undefined || !ids.has(parentId))
    .flatMap(branch);
  for (const { id, name, projectId, status } of entries) {
    if (status === "kept") {
      const key = JSON.stringify([projectId, name]);
      if (!undoable.has(key)) {
        undoable.add(key);
        undoable.add(id);
      }
    }
  }
  const trials = ordered.flatMap(
    ({
      id,
      name,
      status,
      baseline,
      candidate,
      total,
      summary,
      depth,
      writer,
      verdict,
      examSize,
      removed,
      added,
    }) => {
      if (status === "dismissed") return [];
      const acts: Array<LearningAct> = [];
      const lines = [
        ...(removed ? [m(msg`Before: ${{ text: removed }}`)] : []),
        ...(added ? [m(msg`After: ${{ text: added }}`)] : []),
      ];
      if (status === "waiting" || status === "ready") {
        if (status === "waiting" && !writer) {
          acts.push({
            action: "try",
            disabled:
              view.requestedId === id ||
              view.unavailable !== undefined ||
              (view.tests?.local === true && !view.localModel) ||
              view.tests?.allowed === false,
          });
        }
        if (!writer || status === "ready")
          acts.push({ action: "keep", disabled: status !== "ready" });
        acts.push({ action: "dismiss", disabled: false });
      }
      if (status === "kept" && undoable.has(id)) {
        acts.push({ action: "undo", disabled: false });
      }
      if (depth !== undefined || verdict !== undefined) {
        const result =
          status === "undone" || status === "reverted"
            ? m(msg("Undone"))
            : status === "kept"
              ? m(msg("Kept"))
              : status === "ready" || status === "tested"
                ? m(msg("Passed"))
                : status === "superseded"
                  ? m(msg("Superseded"))
                  : status === "waiting" || status === "applying"
                    ? m(msg("Pending"))
                    : verdict === "refused"
                      ? m(msg("Refused"))
                      : m(msg("No clear gain"));
        const version = m(msg`Version ${{ id }}`);
        const change = summary ? `${version} · ${name} · ${summary}` : `${version} · ${name}`;
        const count = writer
          ? m(msg`${{ candidate }} of ${{ total: total ?? 0 }} children passed`)
          : undefined;
        const proof =
          !writer && status === "dropped" && examSize !== undefined && examSize < 12
            ? m(msg`Not enough past tasks to tell: ${{ examSize }} of 12`)
            : count
              ? `${result} · ${count}`
              : result;
        return [{ id, depth: depth ?? 0, change, proof, lines, acts, threadId: undefined }];
      }
      const change =
        status === "waiting" || status === "ready"
          ? view.requestedId === id
            ? m(msg`Fox will try a change to ${{ name }} when idle.`)
            : (summary ?? m(msg`Fox proposed a change to ${{ name }}.`))
          : status === "dropped"
            ? m(msg`No gain for ${{ name }}.`)
            : status === "kept" || status === "applying"
              ? (summary ?? m(msg`Fox updated ${{ name }}.`))
              : status === "superseded"
                ? m(msg`The saved skill ${{ name }} changed before Fox could update it.`)
                : m(msg`Fox restored the earlier version of ${{ name }}.`);
      const proof =
        total === undefined
          ? undefined
          : m(
              msg`${{ baseline }} of ${{ total }} checks before, ${{ candidate }} of ${{ total }} after`,
            );
      return [{ id, depth: 0, change, proof, lines, acts, threadId: undefined }];
    },
  );
  const lessons = (view.lessons ?? []).map((lesson) => {
    const { id, text, project, effect, disabled, tested, removing, source, threadId } = lesson;
    const on = lesson.on ?? !disabled;
    const state = removing
      ? m(msg("Off. The copy in FoxDB goes when FoxDB is available."))
      : on
        ? m(msg("In use"))
        : !disabled
          ? m(msg("Waiting for you"))
          : effect === "harmful"
            ? m(msg("Off. Its check failed more often with it."))
            : m(msg("Removed"));
    const acts: ReadonlyArray<LearningAct> = on
      ? [{ action: "disable-lesson", disabled: false }]
      : [
          { action: "use-lesson", disabled: false },
          disabled
            ? { action: "forget-lesson", disabled: false }
            : { action: "disable-lesson", disabled: false, label: m(msg("Dismiss")) },
        ];
    return {
      id,
      depth: 0,
      change: text,
      proof: [
        project,
        state,
        tested ? m(msg("Tested")) : m(msg("Not tested")),
        ...(source === "repository" ? [m(msg("Contains a file name from the project"))] : []),
      ].join(" · "),
      lines: [],
      acts,
      threadId,
    };
  });
  return [...lessons, ...trials];
}

type LearningAct = {
  readonly action: SkillImprovementAction["action"];
  readonly disabled: boolean;
  readonly label?: string;
};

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
