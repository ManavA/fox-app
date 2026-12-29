import * as HostProcess from "@t3tools/shared/HostProcess";
import { SavedSkillError } from "@t3tools/contracts/savedSkills";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as ProcessRunner from "../processRunner.ts";
import { trialCommand } from "./improvementSandbox.ts";

const commitId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;
const secretFile =
  /(?:^|\/)(?:\.env[^/]*|[^/]+\.env|\.npmrc|\.netrc|\.pypirc|id_(?:rsa|ed25519|ecdsa)|[^/]+\.(?:pem|key|p12))$/u;
const trialDirectory = /^trial-[a-zA-Z0-9]{6}$/u;
const filesError = (cause: unknown) => new SavedSkillError({ reason: "files", cause });

export const makeImprovementWorktrees = Effect.fn("SkillImprovement.worktrees")(function* (
  stateDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const processes = yield* ProcessRunner.ProcessRunner;
  const platform = yield* HostProcess.Platform;
  if (platform !== "linux" && platform !== "darwin")
    return yield* filesError("Unsupported trial platform.");
  const trialPlatform = platform;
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

  const temporaryDirectory = fs
    .makeTempDirectoryScoped({ directory: root, prefix: "trial-" })
    .pipe(Effect.flatMap(fs.realPath), Effect.mapError(filesError));
  /** Stays until its owner removes it, or until the next start. */
  const lastingDirectory = fs
    .makeTempDirectory({ directory: root, prefix: "trial-" })
    .pipe(Effect.flatMap(fs.realPath), Effect.mapError(filesError));
  const checkout = Effect.fn("SkillImprovement.checkout")(function* <A, E, R>(
    source: string,
    commit: string,
    work: (directory: string) => Effect.Effect<A, E, R>,
  ) {
    if (!path.isAbsolute(source) || !commitId.test(commit)) {
      return yield* filesError("Missing absolute repository path or recorded commit.");
    }
    const rootForTrial = yield* temporaryDirectory;
    const directory = path.join(rootForTrial, "checkout");
    const repository = path.join(rootForTrial, "objects");
    const git = Effect.fn("SkillImprovement.git")(function* (args: ReadonlyArray<string>) {
      const result = yield* processes
        .run({
          ...trialCommand(
            trialPlatform,
            { kind: "git", cwd: rootForTrial, writable: rootForTrial },
            [...gitProcess, ...args],
          ),
          cwd: rootForTrial,
          timeout: "2 minutes",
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
    // An agent must not read keys that the project saved with its files.
    const secrets = (yield* fs
      .readDirectory(directory, { recursive: true })
      .pipe(Effect.mapError(filesError))).filter((file) => secretFile.test(file));
    for (const file of secrets) {
      yield* git(["-C", directory, "update-index", "--skip-worktree", "--", file]);
      yield* remove(path.join(directory, file)).pipe(Effect.mapError(filesError));
    }
    return yield* work(directory);
  }, Effect.scoped);

  return { checkout, temporaryDirectory, lastingDirectory };
});

const gitProcess = [
  "git",
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.logAllRefUpdates=false",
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
  const platform = yield* HostProcess.Platform;
  if (platform !== "linux" && platform !== "darwin") return;
  if (!source.startsWith("/") || !/^refs\/[a-zA-Z0-9/_-]+$/u.test(ref)) return;
  const result = yield* runner
    .run({
      ...trialCommand(platform, { kind: "git", cwd: source }, [
        ...gitProcess,
        "rev-parse",
        "--verify",
        `${ref}^{${object}}`,
      ]),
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
