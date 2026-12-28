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
    title: m(msg("Learn from my work")),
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
    },
  };
}

export function skillLearningMode(value: string): SkillImprovementMode | undefined {
  return skillLearningModes.find((mode) => mode === value);
}

export function skillLearningRows(view: SkillImprovementView, m: M) {
  const undoable = new Set<string>();
  const trials = (view.mode === "off" ? [] : view.entries).flatMap(
    ({ id, projectId, name, status, baseline, candidate, total, summary }) => {
      if (status === "dismissed") return [];
      const skill = JSON.stringify([projectId, name]);
      const acts: Array<{ action: SkillImprovementAction["action"]; disabled: boolean }> = [];
      if (status === "waiting" || status === "ready") {
        if (status === "waiting") {
          acts.push({
            action: "try",
            disabled: view.requestedId === id || view.unavailable !== undefined,
          });
        }
        acts.push(
          { action: "keep", disabled: status !== "ready" },
          { action: "dismiss", disabled: false },
        );
      }
      if (status === "kept" && !undoable.has(skill)) {
        acts.push({ action: "undo", disabled: false });
        undoable.add(skill);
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
      return [{ id, change, proof, acts }];
    },
  );
  const outcomes = {
    insufficient: m(msg("Not enough data yet")),
    helped: m(msg("Helped")),
    "no-effect": m(msg("No effect")),
    harmful: m(msg("Harmful")),
  };
  const lessons = (view.lessons ?? []).map(({ id, text, project, effect, disabled }) => ({
    id,
    change: text,
    proof: [
      project,
      outcomes[effect],
      ...(disabled && effect !== "harmful" ? [m(msg("Off"))] : []),
    ].join(" · "),
    acts: [
      ...(disabled ? [] : [{ action: "disable-lesson" as const, disabled: false }]),
      { action: "forget-lesson" as const, disabled: false },
    ],
  }));
  return [...lessons, ...trials];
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
