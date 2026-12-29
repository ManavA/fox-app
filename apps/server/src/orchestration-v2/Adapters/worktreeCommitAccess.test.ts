import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ProcessRunner from "../../processRunner.ts";
import { worktreeCommitAccess } from "./worktreeCommitAccess.ts";

it.live("opens only what a commit writes, and nothing for a checkout that is not its own", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const runner = yield* ProcessRunner.ProcessRunner;
    const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    const main = `${root}/main`;
    const worktree = `${root}/one`;
    const git = (...args: ReadonlyArray<string>) => runner.run({ command: "git", args, cwd: root });
    yield* git("init", "-b", "main", main);
    const identity = ["-c", "user.name=Test", "-c", "user.email=test@example.com"];
    yield* git("-C", main, ...identity, "commit", "--allow-empty", "-m", "Start");
    yield* git("-C", main, "worktree", "add", "-b", "fox/one", worktree);

    const shared = `${main}/.git`;
    const own = `${shared}/worktrees/one`;
    expect(yield* worktreeCommitAccess(fs, worktree, "fox/one")).toEqual({
      [own]: "write",
      [`${shared}/objects`]: "write",
      [`${shared}/refs/heads/fox`]: "write",
      [`${shared}/logs/refs/heads/fox`]: "write",
      [`${own}/commondir`]: "read",
      [`${own}/gitdir`]: "read",
      [`${own}/config.worktree`]: "read",
      [`${own}/modules`]: "read",
    });

    for (const branch of ["one", "../../hooks/x", "fox/../../../hooks/x", "/x", "fox//x"]) {
      expect(yield* worktreeCommitAccess(fs, worktree, branch), branch).toBeUndefined();
    }
    expect(yield* worktreeCommitAccess(fs, main, "fox/one")).toBeUndefined();
    yield* fs.makeDirectory(`${root}/copy`);
    yield* fs.writeFileString(`${root}/copy/.git`, `gitdir: ${own}\n`);
    expect(yield* worktreeCommitAccess(fs, `${root}/copy`, "fox/one")).toBeUndefined();
    yield* fs.symlink(`${shared}/hooks`, `${shared}/refs/heads/team`);
    expect(yield* worktreeCommitAccess(fs, worktree, "team/one")).toBeUndefined();
    yield* fs.writeFileString(`${own}/commondir`, `${root}/copy\n`);
    expect(yield* worktreeCommitAccess(fs, worktree, "fox/one")).toBeUndefined();
  }).pipe(Effect.provide(ProcessRunner.layer.pipe(Layer.provideMerge(NodeServices.layer)))),
);
