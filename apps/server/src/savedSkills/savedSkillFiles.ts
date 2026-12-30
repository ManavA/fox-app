import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerProviderSkill } from "@t3tools/contracts/server";
import {
  type SavedSkill,
  SAVED_SKILL_NAME_PATTERN,
  type SavedSkillDraft,
  type SavedSkillText,
} from "@t3tools/contracts/savedSkills";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const Quoted = Schema.fromJsonString(Schema.String);
const quote = Schema.encodeSync(Quoted);
const unquote = Schema.decodeUnknownOption(Quoted);
const encodeManifest = Schema.encodeSync(
  Schema.fromJsonString(
    Schema.Struct({ name: Schema.String, description: Schema.String, version: Schema.String }),
  ),
);

/** A JSON string is also a YAML one, whatever the description holds. */
export const toSkillFile = ({ name, description, instructions }: SavedSkillText) =>
  `---\nname: ${name}\ndescription: ${quote(description)}\n---\n\n${instructions}\n`;

/** Reads what `toSkillFile` wrote, also after someone edited the file by hand. */
export const fromSkillFile = (name: string, file: string): SavedSkillDraft => {
  const [, head = "", instructions = file] =
    /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/u.exec(file) ?? [];
  const description = /^description:[ \t]*(.*)$/mu.exec(head)?.[1]?.trim() ?? "";
  return {
    name,
    description: Option.getOrElse(unquote(description), () => description),
    instructions: instructions.trim(),
  };
};

/** Where one project's saved skills are, or those of all projects. Outside every agent's own folders. */
export const savedSkillFolder = (path: Path.Path, stateDir: string, projectId: ProjectId | null) =>
  projectId === null
    ? path.join(stateDir, "saved-skills", "all")
    : path.join(stateDir, "saved-skills", "projects", encodeURIComponent(projectId));

/** Claude and Codex put this name before the skill's, and Claude refuses two plugins of one name. */
const pluginName = (projectId: ProjectId | null) =>
  projectId === null ? "saved" : "saved-project";

const PLUGIN_AGENTS: ReadonlySet<string> = new Set(["claudeAgent", "codex"]);

/** A saved skill as the composer of an agent of `driver` lists it. */
export const savedSkillEntry = (
  path: Path.Path,
  stateDir: string,
  driver: ProviderDriverKind,
  { projectId, name, description }: SavedSkill,
): ServerProviderSkill => ({
  name: PLUGIN_AGENTS.has(driver) ? `${pluginName(projectId)}:${name}` : name,
  ...(description === "" ? {} : { description }),
  path: path.join(savedSkillFolder(path, stateDir, projectId), "skills", name, "SKILL.md"),
  scope: projectId === null ? "user" : "project",
  enabled: true,
});

const skillNames = Effect.fnUntraced(function* (folder: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const names = yield* fs
    .readDirectory(path.join(folder, "skills"))
    .pipe(Effect.orElseSucceed(() => []));
  return yield* Effect.filter(names.toSorted(), (name) =>
    SAVED_SKILL_NAME_PATTERN.test(name)
      ? fs
          .exists(path.join(folder, "skills", name, "SKILL.md"))
          .pipe(Effect.orElseSucceed(() => false))
      : Effect.succeed(false),
  );
});

/** The folders that a chat of this project hands its agent. One without skills is left out. */
export const savedSkillFolders = Effect.fn("savedSkillFolders")(function* (
  stateDir: string,
  projectId: ProjectId | null,
) {
  const path = yield* Path.Path;
  const folders = [
    ...(projectId === null ? [] : [savedSkillFolder(path, stateDir, projectId)]),
    savedSkillFolder(path, stateDir, null),
  ];
  return yield* Effect.filter(folders, (folder) =>
    skillNames(folder).pipe(Effect.map((names) => names.length > 0)),
  );
});

export const readSavedSkill = Effect.fn("readSavedSkill")(function* (
  stateDir: string,
  projectId: ProjectId | null,
  name: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(savedSkillFolder(path, stateDir, projectId), "skills", name, "SKILL.md");
  if (!(yield* fs.exists(file))) return undefined;
  const text = yield* fs.readFileString(file);
  return { projectId, ...fromSkillFile(name, text) } satisfies SavedSkill;
});

export const listSavedSkills = Effect.fn("listSavedSkills")(function* (stateDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const projects = yield* fs
    .readDirectory(path.join(stateDir, "saved-skills", "projects"))
    .pipe(Effect.orElseSucceed(() => []));
  const places = [
    null,
    ...projects.toSorted().map((folder) => ProjectId.make(decodeURIComponent(folder))),
  ];
  const skills = yield* Effect.forEach(places, (projectId) =>
    skillNames(savedSkillFolder(path, stateDir, projectId)).pipe(
      Effect.flatMap(Effect.forEach((name) => readSavedSkill(stateDir, projectId, name))),
    ),
  );
  return skills.flat().filter((skill) => skill !== undefined);
});

export const writeSavedSkill = Effect.fn("writeSavedSkill")(function* (
  stateDir: string,
  projectId: ProjectId | null,
  skill: SavedSkillText,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const folder = savedSkillFolder(path, stateDir, projectId);
  const target = path.join(folder, "skills", skill.name);
  yield* fs.makeDirectory(path.join(folder, ".claude-plugin"), { recursive: true });
  yield* fs.writeFileString(
    path.join(folder, ".claude-plugin", "plugin.json"),
    encodeManifest({
      name: pluginName(projectId),
      description: "Skills saved in Fox",
      version: "1.0.0",
    }),
  );
  yield* fs.makeDirectory(target, { recursive: true });
  const written = path.join(target, ".SKILL.md.new");
  yield* fs.writeFileString(written, toSkillFile(skill));
  yield* fs.rename(written, path.join(target, "SKILL.md"));
});

/** Whether an agent already has its own skill of this name, for the person or in the project. */
export const agentHasSkill = Effect.fn("agentHasSkill")(function* (
  name: string,
  projectRoots: ReadonlyArray<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const env = yield* HostProcess.Environment;
  const own = [
    env.CLAUDE_CONFIG_DIR?.trim() || path.join(home, ".claude"),
    env.CODEX_HOME?.trim() || path.join(home, ".codex"),
    env.DSH_HOME?.trim() || path.join(home, ".dsh"),
    path.join(env.XDG_CONFIG_HOME?.trim() || path.join(home, ".config"), "opencode"),
    ...[home, ...projectRoots].map((root) => path.join(root, ".agents")),
    ...projectRoots.flatMap((root) =>
      [".claude", ".dsh", ".opencode"].map((folder) => path.join(root, folder)),
    ),
  ];
  const found = yield* Effect.forEach(own, (folder) =>
    fs
      .exists(path.join(folder, "skills", name, "SKILL.md"))
      .pipe(Effect.orElseSucceed(() => false)),
  );
  return found.includes(true);
});
