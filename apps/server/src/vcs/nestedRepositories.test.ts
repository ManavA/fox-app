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
const makeLayerTest = (layerFileSystem: typeof layerPlatform) =>
  Layer.mergeAll(CheckpointStore.layer, GitVcsDriver.layer).pipe(
    Layer.provideMerge(Layer.mergeAll(layerProcess, layerRegistry)),
    Layer.provideMerge(
      ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "fox-nested-repository-" }),
    ),
    Layer.provideMerge(layerFileSystem),
  );
const layerTest = makeLayerTest(layerPlatform);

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

/** A repository with a genuine submodule `sub`, and `evil`, whose settings start a program. */
const withOwnSubmodule = Effect.fnUntraced(function* () {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.realPath(
    yield* fs.makeTempDirectoryScoped({ prefix: "fox-own-submodule-" }),
  );
  const cwd = `${root}/work`;
  const sh = (command: string, folder = cwd) =>
    NodeChildProcess.execSync(command, {
      cwd: folder,
      env: { ...process.env, ...IDENTITY },
      stdio: "pipe",
      encoding: "utf8",
    });
  sh(
    "git init -q -b main source; cd source; echo f > f; git add f; git commit -qm f; cd ..; git init -q -b main work",
    root,
  );
  sh(
    "echo a > a; git add a; git -c protocol.file.allow=always submodule --quiet add ../source sub; git commit -qm first",
  );
  sh(
    `git clone -q ../source ../evil; git -C ../evil config filter.x.clean "touch ${root}/started; cat"; echo '* filter=x' > ../evil/.git/info/attributes`,
  );
  sh(`cp sub/.git ../good; echo "gitdir: ${root}/evil/.git" > ../bad`);
  return { root, cwd, sh, started: () => NodeFS.existsSync(`${root}/started`) };
});

/** Swaps `sub/.git` between its own repository and `evil` until the scope closes. */
const swapping = (cwd: string) =>
  Effect.acquireRelease(
    Effect.sync(() =>
      NodeChildProcess.spawn(
        "sh",
        [
          "-c",
          "while [ -d sub ]; do cp ../good t; mv t sub/.git; echo $$ > sub/f; sleep 0.01; cp ../bad t; mv t sub/.git; echo x$$ > sub/f; sleep 0.02; done",
        ],
        { cwd, stdio: "ignore" },
      ),
    ),
    (child) =>
      Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            child.once("exit", () => resolve());
            child.kill("SIGKILL");
          }),
      ),
  );

describe("a submodule whose .git file changes while Fox works", () => {
  it.live("starts no program for checkpoints, their restore, or a branch refresh", () =>
    Effect.gen(function* () {
      const { cwd, sh, started } = yield* withOwnSubmodule();
      const store = yield* CheckpointStore.CheckpointStore;
      const git = yield* GitVcsDriver.GitVcsDriver;
      const ref = (turn: number) => CheckpointRef.make(`refs/t3/checkpoints/dA/turn/${turn}`);
      yield* store.captureCheckpoint({ cwd, checkpointRef: ref(0) });
      const first = sh("git rev-parse HEAD").trim();
      yield* swapping(cwd);
      for (let turn = 1; turn <= 25; turn++) {
        yield* Effect.ignore(store.captureCheckpoint({ cwd, checkpointRef: ref(turn) }));
        expect(started()).toBe(false);
        yield* Effect.ignore(
          store.restoreCheckpoint({
            cwd,
            checkpointRef: ref(0),
            submodules: { onNotRestored: () => {} },
          }),
        );
        expect(started()).toBe(false);
        yield* Effect.ignore(
          git.refreshCheckedOutBranch({ cwd, branch: "main", targetCommit: first }),
        );
        yield* Effect.ignore(git.statusDetailsLocal(cwd, {}));
        expect(started()).toBe(false);
      }
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
});

describe("a submodule folder that is swapped with a link", () => {
  const withOutside = Effect.fnUntraced(function* () {
    const own = yield* withOwnSubmodule();
    own.sh("mkdir ../out; echo secret > ../out/secret; echo f > ../out/f; echo more >> sub/f");
    return own;
  });
  const swapping = (cwd: string) =>
    Effect.acquireRelease(
      Effect.sync(() =>
        NodeChildProcess.spawn(
          "sh",
          [
            "-c",
            "while :; do mv sub ../aside; ln -s ../out sub; sleep 0.03; rm sub; mv ../aside sub; sleep 0.2; done",
          ],
          { cwd, stdio: "ignore" },
        ),
      ),
      (child) =>
        Effect.promise(
          () =>
            new Promise<void>((resolve) => {
              child.once("exit", () => resolve());
              child.kill("SIGKILL");
            }),
        ),
    );
  const mend = ({ cwd, sh }: Effect.Success<ReturnType<typeof withOwnSubmodule>>) => {
    if (NodeFS.existsSync(`${cwd}/../aside`)) sh("rm -f sub; mv ../aside sub");
  };
  const refTurn = (turn: number) => CheckpointRef.make(`refs/t3/checkpoints/dA/turn/${turn}`);

  it.live("saves the submodule's own files, or none and says so", () =>
    Effect.gen(function* () {
      const own = yield* withOutside();
      const { cwd, sh } = own;
      const store = yield* CheckpointStore.CheckpointStore;
      const saved = (turn: number) =>
        sh(
          `GIT_WORK_TREE=. git --git-dir=.git/modules/sub ls-tree --name-only ${refTurn(turn)} 2>/dev/null || true`,
        );
      let notSaved = 0;
      const capture = (turn: number) =>
        store.captureCheckpoint({
          cwd,
          checkpointRef: refTurn(turn),
          onSubmoduleNotSaved: () => {
            notSaved += 1;
          },
        });
      yield* Effect.gen(function* () {
        yield* swapping(cwd);
        for (let turn = 1; turn <= 20; turn++) {
          const before = notSaved;
          yield* capture(turn);
          expect(saved(turn)).toBe(notSaved > before ? "" : "f\n");
        }
      }).pipe(Effect.scoped);
      expect(
        sh("GIT_WORK_TREE=. git --git-dir=.git/modules/sub cat-file --batch-all-objects --batch"),
      ).not.toContain("secret");
      mend(own);
      notSaved = 0;
      yield* capture(99);
      expect([saved(99), notSaved]).toEqual(["f\n", 0]);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("writes nothing through the link when the main repository is restored", () =>
    Effect.gen(function* () {
      const { cwd, sh } = yield* withOutside();
      const store = yield* CheckpointStore.CheckpointStore;
      yield* store.captureCheckpoint({ cwd, checkpointRef: refTurn(0) });
      sh("rm ../out/f; echo changed > a; echo changed > sub/f");
      yield* swapping(cwd);
      for (let round = 0; round < 20; round++) {
        sh("echo changed > a");
        yield* Effect.ignore(store.restoreCheckpoint({ cwd, checkpointRef: refTurn(0) }));
        expect(sh("ls -A ../out")).toBe("secret\n");
      }
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("puts the submodule's staging back", () =>
    Effect.gen(function* () {
      const own = yield* withOutside();
      const { cwd, sh } = own;
      const store = yield* CheckpointStore.CheckpointStore;
      sh("git add f", `${cwd}/sub`);
      const staged = () => sh("GIT_WORK_TREE=. git --git-dir=.git/modules/sub ls-files --stage");
      const before = staged();
      yield* swapping(cwd);
      for (let round = 0; round < 10; round++) {
        yield* Effect.gen(function* () {
          const putBack = yield* store.saveIndex(cwd);
          sh("GIT_WORK_TREE=. git --git-dir=.git/modules/sub read-tree HEAD");
          expect(staged()).not.toBe(before);
          yield* putBack;
        }).pipe(Effect.scoped);
        expect(staged()).toBe(before);
      }
      expect(sh("ls -A ../out")).toBe("f\nsecret\n");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("saves the submodule's staging again when the folder moves during the save", () => {
    let duringSave: Effect.Effect<void> | undefined;
    const layerMoving = Layer.effect(
      FileSystem.FileSystem,
      Effect.map(FileSystem.FileSystem, (fs) => ({
        ...fs,
        copyFile: (from: string, to: string) =>
          Effect.suspend(() => {
            const move = duringSave;
            if (move === undefined || !from.includes("/modules/sub/")) return fs.copyFile(from, to);
            duringSave = undefined;
            return Effect.andThen(move, fs.copyFile(`${from}-gone`, to));
          }),
      })),
    ).pipe(Layer.provideMerge(layerPlatform));
    return Effect.gen(function* () {
      const { cwd, sh } = yield* withOutside();
      const store = yield* CheckpointStore.CheckpointStore;
      sh("git add f", `${cwd}/sub`);
      const staged = () => sh("GIT_WORK_TREE=. git --git-dir=.git/modules/sub ls-files --stage");
      const before = staged();
      duringSave = Effect.sync(() => {
        sh("mv sub ../aside; ln -s ../out sub");
        NodeChildProcess.spawn("sh", ["-c", "sleep 0.02; rm sub; mv ../aside sub"], { cwd });
      });
      const putBack = yield* store.saveIndex(cwd);
      expect(duringSave).toBeUndefined();
      sh("GIT_WORK_TREE=. git --git-dir=.git/modules/sub read-tree HEAD");
      yield* putBack;
      expect(staged()).toBe(before);
    }).pipe(Effect.scoped, Effect.provide(makeLayerTest(layerMoving)));
  });
});

it.live("keeps submodule files when the person's Git settings reach into submodules", () =>
  Effect.gen(function* () {
    const { cwd, sh } = yield* withOwnSubmodule();
    const git = yield* GitVcsDriver.GitVcsDriver;
    sh("echo 2 > f; git commit -qam 2", `${cwd}/sub`);
    sh("git add sub; git commit -qm second; git config submodule.recurse true");
    for (const args of [
      ["restore", "--source", "HEAD~", "--staged", "--worktree", "--", "."],
      ["read-tree", "-m", "-u", "HEAD", "HEAD~"],
      ["reset", "--quiet", "--hard", "HEAD~"],
    ]) {
      yield* git.execute({ operation: "test", cwd, args });
      expect(sh("cat sub/f")).toBe("2\n");
      sh("git -c submodule.recurse=false reset -q --hard main@{0}");
    }
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

describe("uncommitted work in a nested repository", () => {
  const look = Effect.fnUntraced(function* (cwd: string) {
    const git = yield* GitVcsDriver.GitVcsDriver;
    const race = yield* makeRaceGit;
    const status = yield* git.statusDetailsLocal(cwd, {});
    return {
      changed: status.hasWorkingTreeChanges,
      discardable: yield* race.hasDiscardableWork(cwd, "HEAD"),
    };
  });

  it.live.each([
    { name: "an edited file", change: "echo more >> sub/f" },
    { name: "a new file", change: "echo new > sub/new" },
    { name: "a staged file", change: "echo new > sub/new; git -C sub add new" },
  ])("is seen in a genuine submodule: $name", ({ change }) =>
    Effect.gen(function* () {
      const { cwd, sh } = yield* withOwnSubmodule();
      expect(yield* look(cwd)).toEqual({ changed: false, discardable: false });
      sh(change);
      expect(yield* look(cwd)).toEqual({ changed: true, discardable: true });
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live.each(["index", "info/exclude", "info/sparse-checkout", "config", "HEAD"])(
    "is assumed when a named pipe is at its .git/%s",
    (file) =>
      Effect.gen(function* () {
        const { cwd, sh } = yield* withOwnSubmodule();
        sh("mv ../evil evil; git add evil 2>/dev/null; git commit -qm evil; echo g > evil/f");
        sh(`rm -f evil/.git/${file}; mkfifo evil/.git/${file}`);
        expect(yield* look(cwd)).toEqual({ changed: true, discardable: true });
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("is assumed when a named pipe is where a submodule's .git file was", () =>
    Effect.gen(function* () {
      const { cwd, sh } = yield* withOwnSubmodule();
      sh("rm sub/.git; mkfifo sub/.git");
      expect(yield* look(cwd)).toEqual({ changed: true, discardable: true });
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live.each([
    {
      name: "a repository of its own",
      make: "git init -q inner; echo i > inner/i; git -C inner add i; git -C inner commit -qm i; git add inner 2>/dev/null; git commit -qm inner",
      change: "echo j > evil/inner/i",
    },
    {
      name: "a split index",
      make: "git update-index --split-index; echo n > n; git add n; git commit -qm n; ls .git/sharedindex.*",
      change: "echo j > evil/n",
    },
  ])("is seen, and not made up, in one with $name", ({ make, change }) =>
    Effect.gen(function* () {
      const { cwd, sh } = yield* withOwnSubmodule();
      sh("mv ../evil evil; git -C evil config --unset filter.x.clean");
      sh(make, `${cwd}/evil`);
      sh("git add evil 2>/dev/null; git commit -qm evil");
      expect(yield* look(cwd)).toEqual({ changed: false, discardable: false });
      sh(change);
      expect(yield* look(cwd)).toEqual({ changed: true, discardable: true });
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live.each([".gitignore", ".gitattributes", ".gitmodules"])(
    "cannot be read with a named pipe at %s, and the status says so at once",
    (file) =>
      Effect.gen(function* () {
        const { cwd, sh } = yield* withOwnSubmodule();
        sh(`rm -f ${file}; mkfifo ${file}`);
        const git = yield* GitVcsDriver.GitVcsDriver;
        const error = yield* Effect.flip(git.statusDetailsLocal(cwd, {}));
        expect(error.message).toContain(`${file} is not a normal file`);
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("does not hold up a checkpoint with a named pipe at its .git/HEAD", () =>
    Effect.gen(function* () {
      const { cwd, sh } = yield* withOwnSubmodule();
      sh("mv ../evil evil; git add evil 2>/dev/null; git commit -qm evil; echo new > a");
      sh("rm evil/.git/HEAD; mkfifo evil/.git/HEAD");
      const store = yield* CheckpointStore.CheckpointStore;
      const checkpointRef = CheckpointRef.make("refs/t3/checkpoints/dA/turn/1");
      let notSaved = 0;
      yield* store.captureCheckpoint({
        cwd,
        checkpointRef,
        onSubmoduleNotSaved: () => {
          notSaved += 1;
        },
      });
      expect([sh(`git show ${checkpointRef}:a`), notSaved]).toEqual(["new\n", 1]);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("is seen in one with its own .git folder inside a genuine submodule", () =>
    Effect.gen(function* () {
      const { cwd, sh } = yield* withOwnSubmodule();
      sh(
        "mv ../../evil inner; git add inner 2>/dev/null; git commit -qm inner; touch -d '1 hour ago' inner/f",
        `${cwd}/sub`,
      );
      sh("git add sub; git commit -qm inner");
      expect(yield* look(cwd)).toEqual({ changed: false, discardable: false });
      sh("echo g > sub/inner/f");
      expect(yield* look(cwd)).toEqual({ changed: true, discardable: true });
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("is seen in one with its own .git folder, and none is made up", () =>
    Effect.gen(function* () {
      const { cwd, sh, started } = yield* withOwnSubmodule();
      sh("mv ../evil evil; git add evil 2>/dev/null; git commit -qm evil");
      sh("touch -d '1 hour ago' evil/f");
      expect(yield* look(cwd)).toEqual({ changed: false, discardable: false });
      sh("echo g > evil/f; touch -d '1 hour ago' evil/f");
      expect(yield* look(cwd)).toEqual({ changed: true, discardable: true });
      expect(started()).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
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
