import { SavedSkillError } from "@t3tools/contracts/savedSkills";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as ProcessRunner from "../processRunner.ts";

const commitId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;
const trialDirectory = /^trial-[a-zA-Z0-9]{6}$/u;
const filesError = (cause: unknown) => new SavedSkillError({ reason: "files", cause });

export const makeImprovementWorktrees = Effect.fn("SkillImprovement.worktrees")(function* (
  stateDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const processes = yield* ProcessRunner.ProcessRunner;
  const root = path.join(stateDir, "skill-trials");
  const remove = (directory: string) => fs.remove(directory, { recursive: true, force: true });

  // Everything Git registers for a trial lives inside this one directory.
  yield* fs.makeDirectory(root, { recursive: true, mode: 0o700 }).pipe(Effect.mapError(filesError));
  const canonicalState = yield* fs.realPath(stateDir).pipe(Effect.mapError(filesError));
  if (
    (yield* fs.realPath(root).pipe(Effect.mapError(filesError))) !==
    path.join(canonicalState, "skill-trials")
  ) {
    return yield* filesError("Trial directory is outside Fox state.");
  }
  yield* fs
    .readDirectory(root)
    .pipe(
      Effect.flatMap(
        Effect.forEach((name) =>
          trialDirectory.test(name) ? remove(path.join(root, name)) : Effect.void,
        ),
      ),
      Effect.mapError(filesError),
    );

  const checkout = Effect.fn("SkillImprovement.checkout")(function* <A, E, R>(
    source: string,
    commit: string,
    work: (directory: string) => Effect.Effect<A, E, R>,
  ) {
    if (!path.isAbsolute(source) || !commitId.test(commit)) {
      return yield* filesError("Missing absolute repository path or recorded commit.");
    }
    const rootForTrial = yield* fs
      .makeTempDirectoryScoped({ directory: root, prefix: "trial-" })
      .pipe(Effect.mapError(filesError));
    const directory = path.join(rootForTrial, "checkout");
    const repository = path.join(rootForTrial, "objects");
    const git = Effect.fn("SkillImprovement.git")(function* (args: ReadonlyArray<string>) {
      const result = yield* processes
        .run({
          command: "bwrap",
          args: [
            "--unshare-all",
            "--new-session",
            "--die-with-parent",
            "--clearenv",
            "--ro-bind",
            "/",
            "/",
            "--bind",
            rootForTrial,
            rootForTrial,
            "--dev",
            "/dev",
            "--proc",
            "/proc",
            "--chdir",
            rootForTrial,
            ...gitProcess,
            ...args,
          ],
          cwd: rootForTrial,
          timeout: "25 seconds",
          maxOutputBytes: 16_384,
        })
        .pipe(Effect.mapError(filesError));
      if (result.code !== 0) return yield* filesError("Git could not prepare the recorded commit.");
    });

    yield* git([
      "init",
      "--bare",
      `--object-format=${commit.length === 64 ? "sha256" : "sha1"}`,
      repository,
    ]);
    yield* git([
      "--git-dir",
      repository,
      "fetch",
      "--no-tags",
      "--no-write-fetch-head",
      "--depth=1",
      "--",
      source,
      commit,
    ]);
    yield* git(["--git-dir", repository, "worktree", "add", "--detach", "--", directory, commit]);
    return yield* work(directory);
  }, Effect.scoped);

  return { checkout };
});

const gitProcess = [
  "--setenv",
  "PATH",
  "/usr/local/bin:/usr/bin:/bin",
  "--setenv",
  "GIT_CONFIG_NOSYSTEM",
  "1",
  "--setenv",
  "GIT_CONFIG_GLOBAL",
  "/dev/null",
  "--setenv",
  "GIT_TERMINAL_PROMPT",
  "0",
  "--",
  "git",
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "protocol.file.allow=always",
  "-c",
  "protocol.allow=never",
] as const;

export const resolveTrialBase = Effect.fn("SkillImprovement.resolveTrialBase")(function* (
  runner: ProcessRunner.ProcessRunner["Service"],
  source: string,
  ref: string,
  object: "commit" | "tree" = "commit",
) {
  if (!source.startsWith("/") || !/^refs\/[a-zA-Z0-9/_-]+$/u.test(ref)) return;
  const result = yield* runner
    .run({
      command: "bwrap",
      args: [
        "--unshare-all",
        "--new-session",
        "--die-with-parent",
        "--clearenv",
        "--ro-bind",
        "/",
        "/",
        "--dev",
        "/dev",
        "--proc",
        "/proc",
        "--chdir",
        source,
        ...gitProcess,
        "rev-parse",
        "--verify",
        `${ref}^{${object}}`,
      ],
      cwd: source,
      timeout: "5 seconds",
      maxOutputBytes: 256,
    })
    .pipe(Effect.option);
  if (result._tag === "Some" && result.value.code === 0) {
    const oid = result.value.stdout.trim();
    if (commitId.test(oid)) return oid;
  }
});
