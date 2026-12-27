import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { fromSkillFile } from "../savedSkills/savedSkillFiles.ts";

export type FoxNotes = NonNullable<ProviderAdapter.ProviderAdapterTurnInput["appContext"]>;

/** The adapters that hand a turn's `appContext` to their agent, each note once until it changes. */
const ADAPTERS_WITH_CONTEXT: ReadonlySet<string> = new Set([
  "claudeAgent",
  "codex",
  "opencode",
  "acpRegistry",
  "antigravity",
  "fx",
  "kiro",
]);
export const adapterTakesNotes = (driver: string) => ADAPTERS_WITH_CONTEXT.has(driver);

/** Notes behind a message, for an agent whose adapter has no other way to pass them on. */
export const withNotes = (text: string, notes: FoxNotes) =>
  notes.length === 0 || text.trimStart().startsWith("/")
    ? text
    : [text, ...notes.map(({ key, text }) => `<external_${key}>${text}</external_${key}>`)].join(
        "\n\n",
      );

/** Lists skills for agents that cannot be handed a skill folder for one session. */
export const describeSkills = Effect.fn("foxNotes.describeSkills")(function* (
  folders: ReadonlyArray<string>,
  hidden: ReadonlyArray<string> = [],
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const seen = new Set(hidden);
  const lines: Array<string> = [];
  for (const folder of folders) {
    const names = yield* fs.readDirectory(folder).pipe(Effect.orElseSucceed(() => []));
    const listed: Array<string> = [];
    for (const name of names.toSorted()) {
      if (seen.has(name)) continue;
      const file = path.join(folder, name, "SKILL.md");
      const text = yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => undefined));
      if (text === undefined) continue;
      seen.add(name);
      const onRequest = /^disable-model-invocation: *true *$/mu.test(text)
        ? " Only when the user names it."
        : "";
      listed.push(`- ${name}: ${fromSkillFile(name, text).description}${onRequest}`);
    }
    if (listed.length > 0) lines.push(`In ${folder}:`, ...listed);
  }
  if (lines.length === 0) return undefined;
  return [
    "Skills you can use in this chat. When a task matches a description, or the user names a skill, first read SKILL.md in the folder with its name and follow it. Paths inside a skill start at its own folder.",
    ...lines,
  ].join("\n");
});
