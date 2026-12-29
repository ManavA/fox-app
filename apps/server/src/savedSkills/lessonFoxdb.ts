import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { threadLinkHref } from "@t3tools/shared/threadLinks";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { FoxWorkspace } from "../project/FoxWorkspace.ts";
import type { Lesson } from "./lessonMemory.ts";

const readNote = Schema.Struct({
  text: Schema.String,
  scope: Schema.Literal("project"),
  external: Schema.Literal(true),
});

export function lessonFoxdb(fox: FoxWorkspace["Service"], environmentId: EnvironmentId) {
  const support = new Map<string, { readonly until: number; readonly notes: boolean }>();
  const locate = Effect.fn("LessonMemory.foxdb")(function* (projectId: string) {
    const cwd = yield* fox.resolve({ projectId: ProjectId.make(projectId) });
    const { executable, root } = yield* fox.inspect(cwd);
    if (root !== cwd) return;
    const now = yield* Clock.currentTimeMillis;
    const known = support.get(executable);
    if (known && known.until > now) return known.notes ? { cwd, executable } : undefined;
    const help = yield* fox.run(executable, cwd, ["--help"]);
    const notes = help.stdout.includes("mem note ") && help.stdout.includes("mem delete ");
    support.set(executable, { until: now + 10 * 60_000, notes });
    if (notes) return { cwd, executable };
  });

  return {
    prepare: Effect.fn("LessonMemory.preparePublication")(function* (lesson: Lesson) {
      const place = Option.getOrUndefined(yield* locate(lesson.projectId).pipe(Effect.option));
      if (!place) return;
      const { executable, cwd } = place;
      const source = lesson.sources[0];
      if (!source) return;
      return Effect.gen(function* () {
        const result = yield* fox
          .run(executable, cwd, [
            "mem",
            "note",
            lesson.text,
            "--scope",
            "project",
            "--kind",
            "how-to",
            // External evidence is excluded from automatic FoxDB hooks. Fox meters its own hints.
            "--source-type",
            "tool",
            "--source-ref",
            threadLinkHref({ environmentId, threadId: ThreadId.make(source.threadId) }),
            "--reason",
            `Fox lesson proposal ${lesson.id}`,
          ])
          .pipe(Effect.option);
        if (result._tag === "None" || result.value.code !== 0) return;
        const note = /^saved (g:[\da-f]+)\s*$/u.exec(result.value.stdout)?.[1];
        if (!note) return;
        const read = yield* fox
          .answer(executable, cwd, ["mem", "show", note, "--json"], readNote)
          .pipe(Effect.option);
        if (read._tag === "Some" && read.value.text === lesson.text) return note;
      });
    }),
    remove: Effect.fn("LessonMemory.deleteNote")(function* (projectId: string, note: string) {
      const place = Option.getOrUndefined(yield* locate(projectId).pipe(Effect.option));
      if (!place) return false;
      const result = yield* fox
        .run(place.executable, place.cwd, ["mem", "delete", note])
        .pipe(Effect.option);
      return (
        result._tag === "Some" &&
        (result.value.code === 0 || result.value.stderr.includes("unknown durable memory handle"))
      );
    }),
  };
}
