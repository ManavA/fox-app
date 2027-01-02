import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { readPullRequestConflict } from "./pullRequestConflict.ts";

const layerTest = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "pr-conflict-test-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.effect("names the files in conflict and the base commits that touched them", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const driver = yield* GitVcsDriver.GitVcsDriver;
    const root = yield* fs.makeTempDirectoryScoped();
    const host = `${root}/host`;
    const clone = `${root}/clone`;
    yield* fs.makeDirectory(host);
    const git = (cwd: string, ...args: ReadonlyArray<string>) =>
      driver
        .execute({
          operation: "test",
          cwd,
          args: ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
        })
        .pipe(Effect.map(({ stdout }) => stdout.trim()));
    const commit = Effect.fnUntraced(function* (file: string, text: string, subject: string) {
      yield* fs.writeFileString(`${host}/${file}`, text);
      yield* git(host, "add", ".");
      yield* git(host, "commit", "-m", subject);
      return yield* git(host, "rev-parse", "HEAD");
    });

    yield* git(host, "init", "-b", "main");
    yield* commit("a b.ts", "one\n", "Start");
    yield* git(root, "clone", "--quiet", host, clone);
    yield* git(host, "checkout", "-b", "feature");
    const headSha = yield* commit("a b.ts", "two\n", "Mine");
    yield* git(host, "update-ref", "refs/pull/7/head", headSha);
    yield* git(host, "checkout", "main");
    const input = { cwd: clone, number: 7, baseBranch: "main", headSha };
    yield* commit("other.ts", "other\n", "Unrelated");
    assert.isNull(yield* readPullRequestConflict(input));

    yield* commit("a b.ts", "three\n", "Rename the parser");
    const conflict = yield* readPullRequestConflict(input);
    assert.deepEqual(conflict?.files, ["a b.ts"]);
    assert.deepEqual(
      conflict?.commits.map(({ subject }) => subject),
      ["Rename the parser"],
    );
    assert.equal(yield* git(clone, "status", "--porcelain"), "");
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);
