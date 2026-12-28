import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

const SUPERPOWERS = [
  "brainstorming",
  "diagnosing-superpowers",
  "dispatching-parallel-agents",
  "executing-plans",
  "finishing-a-development-branch",
  "receiving-code-review",
  "requesting-code-review",
  "subagent-driven-development",
  "systematic-debugging",
  "test-driven-development",
  "using-git-worktrees",
  "using-superpowers",
  "verification-before-completion",
  "writing-plans",
];
const MATT_POCOCK = [
  "claude-handoff",
  "code-review",
  "codebase-design",
  "diagnosing-bugs",
  "domain-modeling",
  "grill-me",
  "grill-with-docs",
  "grilling",
  "handoff",
  "implement",
  "implement-spec",
  "improve-codebase-architecture",
  "pr",
  "research",
  "retro",
  "tdd",
  "to-spec",
  "to-tickets",
  "writing-for-agents",
  "writing-shape",
];
const OVERLAPS = {
  superpowers: SUPERPOWERS,
  "mattpocock-skills": MATT_POCOCK,
  "agent-skills": [
    "api-and-interface-design",
    "code-review-and-quality",
    "code-simplification",
    "constraint-driven-development",
    "debugging-and-error-recovery",
    "doubt-driven-development",
    "git-workflow-and-versioning",
    "idea-refine",
    "incremental-implementation",
    "interview-me",
    "planning-and-task-breakdown",
    "shipping-and-launch",
    "source-driven-development",
    "spec-driven-development",
    "test-driven-development",
    "using-agent-skills",
  ],
};
export type SkillPackName = keyof typeof OVERLAPS;
const PACKS = Object.keys(OVERLAPS) as ReadonlyArray<SkillPackName>;
export interface SkillPack {
  readonly name: SkillPackName;
  readonly skills: ReadonlyArray<string>;
  readonly plugin?: boolean;
}

export const pluginSkillPacks = (plugins: ReadonlyArray<string>): ReadonlyArray<SkillPack> =>
  plugins.flatMap((plugin) => {
    const name = PACKS.find(
      (pack) =>
        plugin === pack ||
        plugin.startsWith(`${pack}@`) ||
        plugin
          .split(/[\\/]/u)
          .some((part) => part === pack || part === `${pack}.js` || part === `${pack}.ts`),
    );
    return name === undefined
      ? []
      : [{ name, plugin: true, skills: OVERLAPS[name].map((skill) => `${name}:${skill}`) }];
  });

const prefix = { superpowers: "sp-", "mattpocock-skills": "mp-", "agent-skills": "" };
export const folderSkillPacks = (names: ReadonlySet<string>): ReadonlyArray<SkillPack> =>
  PACKS.flatMap((pack) => {
    const tag = prefix[pack];
    const known = OVERLAPS[pack];
    const tagged =
      tag === "" ? [] : known.map((name) => `${tag}${name}`).filter((name) => names.has(name));
    const hasBarePack =
      names.has(pack) ||
      (pack === "agent-skills" && names.has("using-agent-skills")) ||
      (pack === "superpowers" && names.has("using-superpowers")) ||
      (pack === "mattpocock-skills" &&
        ["grill-me", "to-spec", "diagnosing-bugs"].filter((name) => names.has(name)).length >= 2);
    if (!hasBarePack && tagged.length === 0) return [];
    return [
      {
        name: pack,
        skills: [...(hasBarePack ? known.filter((name) => names.has(name)) : []), ...tagged],
      },
    ];
  });

export const inspectSkillFolders = Effect.fn("inspectSkillFolders")(function* (
  folders: ReadonlyArray<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const names = new Set<string>();
  for (const folder of new Set(folders)) {
    const entries = yield* fs.readDirectory(folder).pipe(Effect.orElseSucceed(() => []));
    for (const name of entries) names.add(name);
    for (const pack of PACKS) {
      if (!entries.some((name) => name === pack)) continue;
      const members = yield* fs
        .readDirectory(path.join(folder, pack))
        .pipe(Effect.orElseSucceed(() => []));
      for (const name of members) names.add(name);
    }
  }
  const besideNotice = yield* Effect.forEach(folders, (folder) =>
    fs
      .exists(path.join(path.dirname(folder), "fox-dev-NOTICE.md"))
      .pipe(Effect.orElseSucceed(() => false)),
  );
  return {
    foxDev: names.has("fox-dev") || names.has("fox-dev-build") || besideNotice.some(Boolean),
    skillPacks: folderSkillPacks(names),
  };
});
