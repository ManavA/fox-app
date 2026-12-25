import { assert, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import { FoxCommandError, makeRead } from "./FoxRead.ts";

const projectId = ProjectId.make("project");
const workspaceRoot = "/workspace/project";
const getShell = () => Effect.succeedSome({ workspaceRoot });

it.effect("falls back to project-scoped memory and preserves the CLI cursor when filtering", () =>
  Effect.gen(function* () {
    const commands: Array<ReadonlyArray<string>> = [];
    const read = makeRead(getShell, (cwd, args) => {
      assert.equal(cwd, workspaceRoot);
      commands.push(args);
      if (args[0] === "board") return Effect.fail(new FoxCommandError({ reason: "unsupported" }));
      if (args.includes("8")) {
        return Effect.succeed("h:a1 packet 2026-11-15 -  A clipped packet title\n");
      }
      if (args.includes("%--since me")) {
        return Effect.succeed(
          "h:ae fact 2026-11-16 -  A memory entry\n+4 more (answer cut) · cursor=8\n",
        );
      }
      return Effect.succeed(
        "h:af report 2026-11-16 sol #release  Ready  [claimed by lead]\n" +
          "h:ae fact 2026-11-16 -  Memory only\n" +
          "+4 more (answer cut) · cursor=8\n",
      );
    });
    const page = yield* read({ projectId, view: "board", cursor: 6, query: "--since me" });
    assert.deepEqual(commands, [
      ["board", "read", "--json", "--cursor", "6", "--budget", "1000"],
      ["mem", "read", "--json", "--cursor", "6", "--budget", "1000"],
      ["mem", "read", "--json", "--cursor", "6", "--budget", "1000", "%--since me"],
      ["mem", "read", "--json", "--cursor", "8", "--budget", "1000", "%--since me"],
    ]);
    assert.equal(page.entries[0]?.id, "h:a1");
    assert.isNull(page.nextCursor);
    const board = yield* read({ projectId, view: "board", cursor: 6, kind: "report" });
    assert.deepEqual(board.entries, [
      {
        id: "h:af",
        kind: "report",
        date: "2026-11-16",
        author: "sol",
        title: "Ready",
        topic: "release",
        claimedBy: "lead",
        parentId: null,
      },
    ]);
  }),
);

it.effect("resolves a reference on the scoped feed without a CLI handle lookup", () =>
  Effect.gen(function* () {
    const read = makeRead(getShell, (_cwd, args) => {
      assert.deepEqual(args, ["mem", "read", "--json", "--cursor", "0", "--budget", "1000"]);
      return Effect.succeed(
        "h:1a packet 2026-11-15 -  A packet\nh:1ab packet 2026-11-16 -  Another packet\n",
      );
    });
    const page = yield* read({ projectId, view: "memory", reference: "h:1a" });
    assert.deepEqual(
      page.entries.map((entry) => entry.id),
      ["h:1a"],
    );
  }),
);

it.effect("preserves lineage from structured board output", () =>
  Effect.gen(function* () {
    const entry = {
      id: "h:af",
      kind: "report",
      date: null,
      author: null,
      title: "Ready",
      topic: null,
      claimedBy: null,
      parentId: "h:ae",
    };
    const page = { entries: [entry], nextCursor: null };
    const read = makeRead(getShell, () => Effect.succeed(JSON.stringify(page)));
    assert.deepEqual(yield* read({ projectId, view: "board" }), page);
  }),
);

it.effect("returns a typed error for unavailable hosts and invalid CLI output", () =>
  Effect.gen(function* () {
    for (const [output, reason] of [
      [Effect.fail(new FoxCommandError({ reason: "unavailable" })), "unavailable"],
      [Effect.fail(new FoxCommandError({ reason: "unindexed" })), "unindexed"],
      [Effect.succeed("unexpected output"), "failed"],
    ] as const) {
      const error = yield* Effect.flip(
        makeRead(getShell, () => output)({ projectId, view: "memory" }),
      );
      assert.equal(error.reason, reason);
    }
    const read = makeRead(
      () => Effect.succeedNone,
      () => {
        throw new Error("Command must never run for a missing project");
      },
    );
    assert.equal(
      (yield* Effect.flip(read({ projectId, view: "board" }))).reason,
      "project-not-found",
    );
  }),
);
