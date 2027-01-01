import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Net from "@t3tools/shared/Net";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as HttpClient from "effect/http/HttpClient";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as ServerConfig from "../config.ts";
import * as CheckoutCloner from "../vcs/CheckoutCloner.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { checkoutCommit, startProject } from "./baseServer.ts";

const layer = Layer.mergeAll(GitVcsDriver.layer, CheckoutCloner.layer, Net.layer).pipe(
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "page-server-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer)),
);

const SERVER = `require("node:http")
  .createServer((_, res) => res.end(require("node:fs").readFileSync("index.html")))
  .listen(process.env.PORT, "127.0.0.1");\n`;

const loopback = (origin: string) => origin.replace("localhost", "127.0.0.1");

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const root = yield* fs.makeTempDirectoryScoped();
  const project = path.join(root, "project");
  yield* fs.makeDirectory(path.join(project, "node_modules/.vite"), { recursive: true });
  yield* fs.writeFileString(path.join(project, "node_modules/kept.js"), "kept");
  yield* fs.writeFileString(path.join(project, ".gitignore"), "node_modules/\n");
  yield* fs.writeFileString(path.join(project, "server.cjs"), SERVER);
  yield* fs.writeFileString(path.join(project, "index.html"), "before");
  const run = (...args: string[]) => git.execute({ cwd: project, args, operation: "test.git" });
  yield* run("init", "-b", "main");
  yield* run("config", "user.name", "Fixture");
  yield* run("config", "user.email", "fixture@example.invalid");
  yield* run("add", ".");
  yield* run("commit", "-m", "Base");
  const commit = (yield* run("rev-parse", "HEAD")).stdout.trim();
  yield* fs.writeFileString(path.join(project, "index.html"), "after");
  yield* run("add", "index.html");
  return { fs, path, project, commit, parent: path.join(root, "copies"), run };
});

it.live("serves the earlier commit beside the changed folder and leaves nothing behind", () =>
  Effect.gen(function* () {
    const { fs, path, project, commit, parent, run } = yield* fixture;
    const status = (yield* run("status", "--porcelain")).stdout;
    const origin = yield* Effect.scoped(
      Effect.gen(function* () {
        const cwd = yield* checkoutCommit({ cwd: project, commit, parent });
        assert.isTrue(yield* fs.exists(path.join(cwd, "node_modules/kept.js")));
        assert.isFalse(yield* fs.exists(path.join(cwd, "node_modules/.vite")));
        const server = yield* startProject({
          cwd,
          command: "node server.cjs",
          previewUrl: "http://localhost:4000",
        });
        const client = yield* HttpClient.HttpClient;
        const text = yield* client
          .get(loopback(server.origin))
          .pipe(Effect.flatMap((response) => response.text));
        assert.equal(text, "before");
        return server.origin;
      }),
    );
    const client = yield* HttpClient.HttpClient;
    const answer = yield* client.get(loopback(origin)).pipe(
      Effect.as("open"),
      Effect.orElseSucceed(() => "closed"),
    );
    assert.equal(answer, "closed");
    assert.deepEqual(yield* fs.readDirectory(parent), []);
    assert.equal((yield* run("status", "--porcelain")).stdout, status);
    assert.isTrue(yield* fs.exists(path.join(project, "node_modules/.vite")));
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("says why the earlier version did not start", () =>
  Effect.gen(function* () {
    const { project } = yield* fixture;
    const error = yield* startProject({
      cwd: project,
      command: "exit 3",
      previewUrl: "http://localhost:4000",
    }).pipe(Effect.scoped, Effect.flip);
    assert.equal(error.reason, "The start command stopped with code 3");
  }).pipe(Effect.scoped, Effect.provide(layer)),
);
