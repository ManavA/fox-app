import * as Effect from "effect/Effect";

import type * as GitVcsDriver from "./GitVcsDriver.ts";

const NAMED_FILES = 5;

/** The files of one checkout that no commit has yet; none where Git cannot say. */
export const uncommittedFiles = Effect.fn("uncommittedFiles")(function* (
  git: Pick<GitVcsDriver.GitVcsDriver["Service"], "execute">,
  cwd: string,
) {
  return yield* git
    .execute({
      operation: "uncommittedFiles",
      cwd,
      args: ["status", "--porcelain=v1", "--no-renames", "--untracked-files=normal", "-z"],
    })
    .pipe(
      Effect.map(({ stdout }) =>
        stdout.split("\0").flatMap((line) => (line === "" ? [] : [line.slice(3)])),
      ),
      Effect.orElseSucceed((): ReadonlyArray<string> => []),
    );
});

/** "a.ts, b.ts and 3 more" */
export function fileList(files: ReadonlyArray<string>): string {
  const named = files.slice(0, NAMED_FILES).join(", ");
  return files.length > NAMED_FILES ? `${named} and ${files.length - NAMED_FILES} more` : named;
}

/** For an agent whose workers get copies of the last commit. */
export function missingInCopy(files: ReadonlyArray<string>): string | null {
  return files.length === 0
    ? null
    : `Workers start from your last commit and do not have your open changes: ${fileList(files)}. Commit them first if a worker needs them.`;
}
