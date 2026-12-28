import { SavedSkillError } from "@t3tools/contracts/savedSkills";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import type { SavedSkills } from "./SavedSkills.ts";
import {
  ImprovementState,
  makeSkillImprovement,
  type SkillImprovementHost,
} from "./SkillImprovement.ts";

export type SkillImprovementEvaluator<E> = Pick<
  SkillImprovementHost<E>,
  "readiness" | "evidence" | "cases" | "propose" | "replay"
>;

const StateJson = Schema.fromJsonString(ImprovementState);
const decodeState = Schema.decodeUnknownEffect(StateJson);
const encodeState = Schema.encodeEffect(StateJson);
const filesError = (cause: unknown) => new SavedSkillError({ reason: "files", cause });

export const makeStoredSkillImprovement = Effect.fn("SkillImprovement.stored")(function* <E>(
  stateDir: string,
  skills: SavedSkills["Service"],
  evaluator: SkillImprovementEvaluator<E>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(stateDir, "skill-improvement.json");
  const load = Effect.gen(function* () {
    if (!(yield* fs.exists(file))) return undefined;
    return yield* fs.readFileString(file).pipe(Effect.flatMap(decodeState));
  }).pipe(Effect.mapError(filesError));

  const store = Effect.fn("SkillImprovement.store")(
    function* (state: ImprovementState) {
      const contents = yield* encodeState(state);
      const temp = yield* fs.makeTempFileScoped({
        directory: stateDir,
        prefix: ".skill-improvement-",
      });
      yield* fs.writeFileString(temp, contents, { mode: 0o600 });
      yield* fs.rename(temp, file);
    },
    Effect.scoped,
    Effect.mapError(filesError),
  );

  return yield* makeSkillImprovement<E | SavedSkillError>({
    ...evaluator,
    load,
    store,
    now: Clock.currentTimeMillis,
    readSkill: (projectId, name) =>
      skills.list.pipe(
        Effect.map((saved) =>
          saved.find((skill) => skill.projectId === projectId && skill.name === name),
        ),
      ),
    replaceSkill: skills.replaceExisting,
  });
});
