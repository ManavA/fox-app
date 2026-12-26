import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as ProcessRunner from "../processRunner.ts";
import {
  exited,
  layerFoxWorkspace,
  projectId,
  statusJson,
} from "../project/FoxWorkspace.testkit.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as Fox from "./Fox.ts";

const coverage = { complete: true, notes: [] };
const agent = {
  id: "cl-12",
  harness: "claude",
  role: null,
  status: "running",
  seen: "2026-12-24T22:00:00Z",
};
const checkout = {
  name: "feature-x",
  branch: "feature-x",
  worktree: ".claude/worktrees/x",
  current: true,
  head: "3f1c0a9b77",
  dirty: true,
  changed_files: 4,
  agents: [agent],
};
const row = {
  kind: "stale_call",
  level: "conflict",
  certainty: "certain",
  definition: "Parser.parse",
  git: "clean",
  left: {
    checkout: "feature-x",
    path: "src/parser.rs",
    line: 12,
    change: "signature",
    before: "fn parse(a: u8)",
    after: "fn parse(a: u8, b: u8)",
    caller: null,
  },
  right: {
    checkout: "feature-y",
    path: "src/parser.rs",
    line: 40,
    change: "call",
    before: null,
    after: "parse(1)",
    caller: "run",
  },
};
const samples: Record<string, object> = {
  ready: {
    version: 1,
    state: "blocked",
    branch: "feature-x",
    head: "3f1c0a9b77",
    tree: "9b77",
    dirty: true,
    base: "0a9b",
    base_ref: "origin/main",
    callers: {
      status: "failed",
      changed: 2,
      untouched: 2,
      guessed: 0,
      rows: [
        { path: "src/parser.rs", line: 4, caller: "run", targets: ["parse"] },
        { path: "../outside.rs", line: 5, caller: null, targets: ["parse"] },
      ],
    },
    radar: { status: "passed", checkouts: 2, conflicts: 0, risks: 1, rows: [row] },
    tests: { status: "not_run", selected: 5, certain: 4, complete: true, at: null },
    notes: {
      status: "warning",
      stale: 1,
      rows: [{ path: "~/notes.md", line: 3, text: "Call parse with one argument." }],
    },
    next: [{ why: "1 certain caller still uses the old signature.", command: "fox check" }],
    coverage,
  },
  radar: {
    version: 1,
    project: "shop",
    checkouts: [checkout],
    rows: [row],
    conflicts: 1,
    risks: 0,
    coverage,
  },
  map: {
    version: 1,
    project: "shop",
    focus: null,
    modules_total: 1,
    modules: [{ id: "src/api", files: 7, symbols: 120, rank: 0.21 }],
    edges: [{ from: "src/api", to: "src/db", calls: 31, certain: 28 }],
    symbols: [
      {
        handle: "c:1f",
        name: "parse",
        kind: "function",
        path: "src/parser.rs",
        line: 10,
        rank: 0.03,
        module: "src/api",
      },
    ],
    checkouts: [{ ...checkout, modules: [{ id: "src/api", files: 3 }] }],
    coverage,
    stale: false,
  },
  why: {
    version: 1,
    target: { handle: "c:1f", name: "parse", path: "src/parser.rs", line: 10, end_line: 50 },
    events: [
      {
        at: "2026-12-03T10:00:00Z",
        kind: "commit",
        id: "3f1c0a9b77",
        title: "Take a base",
        detail: null,
        match: "symbol",
        session: { handle: "x:12", title: "Raise the price", harness: "claude" },
      },
    ],
    coverage: { complete: false, notes: ["Sessions were never ingested."] },
    next_cursor: 20,
  },
};

const workspaceWithParser = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const workspace = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
  yield* fs.makeDirectory(path.join(workspace, "src"));
  yield* fs.writeFileString(path.join(workspace, "src", "parser.rs"), "fn parse() {}");
  return workspace;
});

const withFox = <A, E>(
  workspace: string,
  run: ProcessRunner.ProcessRunner["Service"]["run"],
  use: (fox: Fox.Fox["Service"]) => Effect.Effect<A, E>,
  settings: Partial<ServerSettings> = {},
) =>
  Effect.flatMap(Fox.Fox, use).pipe(
    Effect.provide(
      Fox.layer.pipe(
        Layer.provide(ServerSettingsService.layerTest(settings)),
        Layer.provide(layerFoxWorkspace(workspace, run)),
        Layer.provide(NodeServices.layer),
      ),
    ),
  );

it.effect("reads a real fox process: samples, documented exit codes and links", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const workspace = yield* workspaceWithParser;
    const bin = yield* fs.makeTempDirectoryScoped();
    const script = path.join(bin, "fox");
    yield* fs.writeFileString(path.join(bin, "status.json"), statusJson(null));
    for (const [name, sample] of Object.entries(samples)) {
      yield* fs.writeFileString(path.join(bin, `${name}.json`), JSON.stringify(sample));
    }
    yield* fs.writeFileString(
      script,
      '#!/bin/sh\ncat "$(dirname "$0")/$1.json"\ncase $1 in ready|radar) exit 3;; esac\n',
    );
    yield* fs.chmod(script, 0o755);
    const runner = yield* ProcessRunner.ProcessRunner;

    const answers = yield* withFox(
      workspace,
      (input) =>
        runner.run(input.command === "/usr/bin/fox" ? { ...input, command: script } : input),
      (fox) =>
        Effect.all({
          ready: fox.ready({ projectId }),
          radar: fox.radar({ projectId }),
          map: fox.map({ projectId, focus: "diff" }),
          why: fox.why({ projectId, target: "parse" }),
        }),
    );

    expect(answers.ready).toMatchObject({ state: "blocked", baseRef: "origin/main" });
    expect(answers.ready.callers.rows).toMatchObject([
      { path: "src/parser.rs", file: "src/parser.rs" },
      { path: "../outside.rs", file: null, caller: null },
    ]);
    expect(answers.ready.notes.rows[0]).toMatchObject({ path: "~/notes.md", file: null });
    // The same path in the other checkout is another file.
    expect(answers.radar.rows[0]).toMatchObject({
      left: { file: "src/parser.rs" },
      right: { path: "src/parser.rs", file: null },
    });
    expect(answers.radar.checkouts[0]).toMatchObject({ changedFiles: 4, agents: [agent] });
    expect(answers.map.symbols[0]?.file).toBe("src/parser.rs");
    expect(answers.why).toMatchObject({ target: { endLine: 50 }, nextCursor: 20 });
  }).pipe(
    Effect.scoped,
    Effect.provide(ProcessRunner.layer.pipe(Layer.provideMerge(NodeServices.layer))),
  ),
);

it.effect("tells an old fox, a missing index and a failure apart", () =>
  Effect.gen(function* () {
    const workspace = yield* workspaceWithParser;
    const reason = (status: string, ready: ProcessRunner.ProcessRunOutput) =>
      withFox(
        workspace,
        ({ args }) => Effect.succeed(args[0] === "status" ? exited(status) : ready),
        (fox) => Effect.flip(fox.ready({ projectId })),
      ).pipe(Effect.map((error) => error.reason));
    const current = statusJson(workspace);

    expect(yield* reason(statusJson(workspace, "0.3.9"), exited("{}"))).toBe("too-old");
    expect(yield* reason(current, exited("usage: fox", 2))).toBe("too-old");
    expect(yield* reason(current, exited("", 1, "fox: this checkout has no commit yet"))).toBe(
      "no-commit",
    );
    expect(yield* reason(current, exited("", 1, "fox: not inside a Git checkout"))).toBe("no-git");
    expect(yield* reason(current, exited("", 1, "fox: project not indexed; run `fox index`"))).toBe(
      "unindexed",
    );
    expect(yield* reason(current, exited("", 1, "fox: broken"))).toBe("failed");
    expect(yield* reason(current, exited('{"version":2}'))).toBe("failed");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("still answers while foxd keeps the store busy", () =>
  Effect.gen(function* () {
    const workspace = yield* workspaceWithParser;
    const result = yield* withFox(
      workspace,
      ({ args }) =>
        Effect.succeed(
          args[0] === "status"
            ? exited("", 1, "fox: store is busy; retry when the SQLite journals are clear")
            : args[0] === "--version"
              ? exited("fox 0.4.0\n")
              : exited(JSON.stringify(samples.map)),
        ),
      (fox) => fox.map({ projectId }),
    );
    expect(result.project).toBe("shop");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

/** Counts ready and radar processes; each ends when `release` is done. */
const countingRunner = Effect.fnUntraced(function* (workspace: string) {
  const started = yield* Deferred.make<void>();
  const release = yield* Deferred.make<void>();
  const seen = { runs: 0, running: 0, most: 0, stopped: 0 };
  const run: ProcessRunner.ProcessRunner["Service"]["run"] = ({ args }) => {
    const sample = samples[args[0] ?? ""];
    if (!sample) return Effect.succeed(exited(args[0] === "status" ? statusJson(workspace) : ""));
    if (args[0] === "map") return Effect.succeed(exited(JSON.stringify(sample)));
    return Effect.gen(function* () {
      seen.runs++;
      seen.most = Math.max(seen.most, ++seen.running);
      yield* Deferred.succeed(started, undefined);
      yield* Deferred.await(release);
      return exited(JSON.stringify(sample));
    }).pipe(
      Effect.onInterrupt(() => Effect.sync(() => seen.stopped++)),
      Effect.ensuring(Effect.sync(() => seen.running--)),
    );
  };
  return { started, release, seen, run };
});

it.effect("shares a running answer, reuses it for ten seconds and runs one heavy command", () =>
  Effect.gen(function* () {
    const workspace = yield* workspaceWithParser;
    const { started, release, seen, run } = yield* countingRunner(workspace);
    yield* withFox(workspace, run, (fox) =>
      Effect.gen(function* () {
        const all = yield* Effect.all(
          [fox.ready({ projectId }), fox.ready({ projectId }), fox.radar({ projectId })],
          { concurrency: "unbounded" },
        ).pipe(Effect.forkChild);
        yield* Deferred.await(started);
        // A map takes the same steps and does not wait, so by its answer both could have started.
        yield* fox.map({ projectId });
        expect(seen).toMatchObject({ runs: 1, most: 1 });
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(all);
        expect(seen).toMatchObject({ runs: 2, most: 1 });

        yield* TestClock.adjust("9 seconds");
        yield* fox.ready({ projectId });
        expect(seen.runs).toBe(2);
        yield* fox.ready({ projectId, fresh: true });
        expect(seen.runs).toBe(3);
        yield* TestClock.adjust("11 seconds");
        yield* fox.ready({ projectId });
        expect(seen.runs).toBe(4);
      }),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("stops the process when the last request for it is cancelled", () =>
  Effect.gen(function* () {
    const workspace = yield* workspaceWithParser;
    const { started, release, seen, run } = yield* countingRunner(workspace);
    yield* withFox(workspace, run, (fox) =>
      Effect.gen(function* () {
        const only = yield* Effect.forkChild(fox.ready({ projectId }));
        yield* Deferred.await(started);
        yield* Fiber.interrupt(only);
        expect(seen).toMatchObject({ runs: 1, running: 0, stopped: 1 });
        yield* Deferred.succeed(release, undefined);
        yield* fox.ready({ projectId });
        expect(seen.runs).toBe(2);
      }),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("adds foxdb to T3's servers once and leaves an entry that runs fox alone", () =>
  Effect.gen(function* () {
    const noProcess = () => Effect.die("unexpected Fox subprocess");
    yield* withFox("/unused", noProcess, (fox) =>
      Effect.gen(function* () {
        expect(yield* fox.addToAgents).toEqual({ added: true, name: "foxdb", enabled: true });
        expect(yield* fox.addToAgents).toEqual({ added: false, name: "foxdb", enabled: true });
      }),
    );
    const server = (command: string) => ({
      enabled: false,
      transport: { type: "stdio" as const, command, args: ["mcp"], env: [] },
    });
    expect(
      yield* withFox("/unused", noProcess, (fox) => fox.addToAgents, {
        mcpServers: { code: server("/opt/fox") },
      }),
    ).toEqual({ added: false, name: "code", enabled: false });
    // Another program under the name stays.
    expect(
      yield* withFox("/unused", noProcess, (fox) => Effect.flip(fox.addToAgents), {
        mcpServers: { foxdb: server("/opt/other") },
      }),
    ).toMatchObject({ reason: "failed" });
  }),
);
