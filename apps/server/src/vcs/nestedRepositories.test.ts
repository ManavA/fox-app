// oxlint-disable effecttsgo/node-builtin-import -- plants a real nested repository with plain shell commands
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { CheckpointRef } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { describe, expect } from "vite-plus/test";

import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as ServerConfig from "../config.ts";
import { makeRaceGit } from "../swarm/RaceGit.ts";
import * as GitVcsDriver from "./GitVcsDriver.ts";
import * as VcsDriverRegistry from "./VcsDriverRegistry.ts";
import * as VcsProcess from "./VcsProcess.ts";

const layerPlatform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
const layerProcess = VcsProcess.layer.pipe(Layer.provide(layerPlatform));
const layerRegistry = VcsDriverRegistry.layer.pipe(Layer.provide(layerProcess));
const layerTest = Layer.mergeAll(CheckpointStore.layer, GitVcsDriver.layer).pipe(
  Layer.provideMerge(Layer.mergeAll(layerProcess, layerRegistry)),
  Layer.provideMerge(
    ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "fox-nested-repository-" }),
  ),
  Layer.provideMerge(layerPlatform),
);

const IDENTITY = {
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};

/** A work folder with a gitlink `sub`, whose own settings start a program at every look inside. */
const plant = Effect.fnUntraced(function* (input: {
  readonly link: "untracked" | "staged" | "committed";
  readonly moved: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.realPath(
    yield* fs.makeTempDirectoryScoped({ prefix: "fox-nested-repository-" }),
  );
  const cwd = `${root}/work`;
  const marks = `${root}/marks`;
  NodeFS.mkdirSync(cwd);
  NodeFS.mkdirSync(marks);
  const sh = (command: string, folder = cwd) =>
    NodeChildProcess.execSync(command, {
      cwd: folder,
      env: { ...process.env, ...IDENTITY },
      stdio: "pipe",
      encoding: "utf8",
    });
  sh(
    "git init -q -b main; git config user.name Test; git config user.email test@example.com; echo a > a; git add a; git commit -qm first",
  );
  sh(
    "mkdir sub; git -C sub init -q -b main; echo f > sub/f; echo 'f filter=x' > sub/.gitattributes",
  );
  sh("git add .; git commit -qm sub", `${cwd}/sub`);
  if (input.link !== "untracked") sh("git add sub 2>/dev/null");
  if (input.link === "committed") {
    // The agent also asks Git to look inside, in the file that outranks the repository's settings.
    NodeFS.writeFileSync(
      `${cwd}/.gitmodules`,
      '[submodule "sub"]\n\tpath = sub\n\turl = ./sub\n\tignore = none\n',
    );
    sh("git add .gitmodules; git commit -qm link");
  }
  if (input.moved) sh("git commit -q --allow-empty -m moved", `${cwd}/sub`);
  sh(
    `git config core.fsmonitor "touch ${marks}/fsmonitor; false"; git config filter.x.clean "touch ${marks}/clean; cat"`,
    `${cwd}/sub`,
  );
  const arm = () => {
    sh(
      "printf 'f\\n' > f; git -c core.fsmonitor=false -c filter.x.clean=cat add f; printf 'g\\n' > f; touch -d '1 hour ago' f",
      `${cwd}/sub`,
    );
    for (const mark of NodeFS.readdirSync(marks)) NodeFS.rmSync(`${marks}/${mark}`);
  };
  NodeFS.writeFileSync(`${cwd}/a`, "b\n");
  arm();
  return { cwd, sh, arm, ran: () => NodeFS.readdirSync(marks) };
});

type Plant = Effect.Success<ReturnType<typeof plant>>;

const plants = [
  { link: "untracked", moved: false },
  { link: "staged", moved: false },
  { link: "staged", moved: true },
  { link: "committed", moved: false },
  { link: "committed", moved: true },
] as const;

describe.each(plants)("a nested repository, $link, moved $moved", (kind) => {
  const check = <E>(
    name: string,
    use: (
      planted: Plant,
    ) => Effect.Effect<unknown, E, Layer.Success<typeof layerTest> | FileSystem.FileSystem>,
  ) =>
    it.live(`starts no program of it for ${name}`, () =>
      Effect.gen(function* () {
        const planted = yield* plant(kind);
        yield* use(planted);
        expect(planted.ran()).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
    );

  check("two checkpoints and their diff", ({ cwd, arm, ran }) =>
    Effect.gen(function* () {
      const store = yield* CheckpointStore.CheckpointStore;
      const ref = (turn: number) => CheckpointRef.make(`refs/t3/checkpoints/dA/turn/${turn}`);
      yield* store.captureCheckpoint({ cwd, checkpointRef: ref(1) });
      expect(ran()).toEqual([]);
      arm();
      NodeFS.writeFileSync(`${cwd}/a`, "c\n");
      yield* store.captureCheckpoint({ cwd, checkpointRef: ref(2) });
      const diff = yield* store.diffCheckpoints({
        cwd,
        fromCheckpointRef: ref(1),
        toCheckpointRef: ref(2),
        ignoreWhitespace: false,
      });
      expect(diff).toContain("+c");
    }),
  );

  check("the status", ({ cwd }) =>
    Effect.gen(function* () {
      const git = yield* GitVcsDriver.GitVcsDriver;
      const status = yield* git.statusDetailsLocal(cwd, { includeBranchChanges: true });
      expect(status.hasWorkingTreeChanges).toBe(true);
    }),
  );

  check("the review diff", ({ cwd }) =>
    Effect.gen(function* () {
      const git = yield* GitVcsDriver.GitVcsDriver;
      const preview = yield* git.getReviewDiffPreview({ cwd });
      expect(JSON.stringify(preview)).toContain("+b");
    }),
  );

  check("the commit preview", ({ cwd }) =>
    Effect.gen(function* () {
      const git = yield* GitVcsDriver.GitVcsDriver;
      const all = yield* git.prepareCommitContext(cwd);
      expect(all?.stagedSummary).toContain("M\ta");
      const selected = yield* git.prepareCommitContext(cwd, ["a", "sub"]);
      expect(selected?.stagedSummary).toContain("M\ta");
    }),
  );

  check("a commit of everything", ({ cwd, sh }) =>
    Effect.gen(function* () {
      const git = yield* GitVcsDriver.GitVcsDriver;
      yield* git.commit(cwd, "all", "", { stage: {} });
      expect(sh("git show HEAD:a")).toBe("b\n");
      expect(sh("git rev-parse HEAD:sub")).toBe(sh("git -C sub rev-parse HEAD"));
    }),
  );

  check("a commit of chosen files", ({ cwd, sh }) =>
    Effect.gen(function* () {
      const git = yield* GitVcsDriver.GitVcsDriver;
      yield* git.commit(cwd, "chosen", "", { stage: { filePaths: ["a", "sub"] } });
      expect(sh("git show HEAD:a")).toBe("b\n");
      expect(sh("git rev-parse HEAD:sub")).toBe(sh("git -C sub rev-parse HEAD"));
    }),
  );

  check("a commit that finds nothing", ({ cwd, sh }) =>
    Effect.gen(function* () {
      const git = yield* GitVcsDriver.GitVcsDriver;
      sh("git checkout -q -- a");
      yield* Effect.result(git.commit(cwd, "none", "", { stage: { filePaths: ["a"] } }));
    }),
  );

  check("the tree of a race", ({ cwd }) =>
    Effect.gen(function* () {
      const race = yield* makeRaceGit;
      expect(yield* race.treeOf(cwd)).toMatch(/^[0-9a-f]{40}$/);
      expect(yield* race.hasDiscardableWork(cwd, "HEAD")).toBe(true);
    }),
  );
});

describe("a planted submodule", () => {
  it.live("still captures a submodule Git keeps in the repository's own folder", () =>
    Effect.gen(function* () {
      const { cwd, sh } = yield* plant({ link: "untracked", moved: false });
      sh("mv sub ../source; git -C ../source config --unset core.fsmonitor");
      sh(
        "git -c protocol.file.allow=always submodule --quiet add ../source own; git commit -qm own",
      );
      const store = yield* CheckpointStore.CheckpointStore;
      const checkpointRef = CheckpointRef.make("refs/t3/checkpoints/dA/turn/1");
      yield* store.captureCheckpoint({ cwd, checkpointRef });
      expect(sh(`git -C own rev-parse --verify ${checkpointRef}`)).toMatch(/^[0-9a-f]{40}/);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("starts no program of it for a fetch or a pull", () =>
    Effect.gen(function* () {
      const { cwd, sh, ran } = yield* plant({ link: "committed", moved: false });
      const process = yield* VcsProcess.VcsProcess;
      sh(
        "git checkout -q -- a; git clone -q --bare . ../origin.git; git remote add origin ../origin.git",
      );
      sh("git clone -q ../origin.git ../other");
      sh(
        "git update-index --cacheinfo 160000,1111111111111111111111111111111111111111,sub; git commit -qm move; git push -q",
        `${cwd}/../other`,
      );
      sh(
        'git config -f .gitmodules submodule.sub.fetchRecurseSubmodules true; git -C sub remote add origin ../../other; git -C sub config remote.origin.uploadpack "touch ../../marks/fetch; git-upload-pack"',
      );
      yield* process.run({ operation: "test", command: "git", cwd, args: ["fetch", "origin"] });
      expect(ran()).toEqual([]);
      sh("git update-ref -d refs/remotes/origin/main");
      yield* process.run({
        operation: "test",
        command: "git",
        cwd,
        args: ["pull", "--ff-only", "origin", "main"],
        allowNonZeroExit: true,
      });
      expect(ran()).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
});
