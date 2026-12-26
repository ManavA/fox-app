import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import {
  exited,
  layerFoxWorkspace,
  projectId,
  statusJson,
} from "../project/FoxWorkspace.testkit.ts";
import * as FoxRead from "./FoxRead.ts";

const workspace = process.cwd();
const entry = (handle: string, kind: string, body: string | null = null) => ({
  handle,
  kind,
  at: "2026-12-24T22:00:00Z",
  author: "claude",
  title: "Ready",
  body,
  topic: "release",
  claimed_by: "lead",
  parent: "h:ae",
});
const page = (entries: ReadonlyArray<object>, next: number | null = null) =>
  JSON.stringify({ version: 1, entries, next_cursor: next });

const readWith = (
  answer: (args: ReadonlyArray<string>) => string,
  input: Omit<Parameters<FoxRead.FoxRead["Service"]["read"]>[0], "projectId">,
) =>
  Effect.flatMap(FoxRead.FoxRead, (fox) => fox.read({ projectId, ...input })).pipe(
    Effect.provide(
      FoxRead.layer.pipe(
        Layer.provide(
          layerFoxWorkspace(workspace, ({ args }) =>
            Effect.succeed(exited(args[0] === "status" ? statusJson(workspace) : answer(args))),
          ),
        ),
      ),
    ),
  );

it.effect("pages past entries that are not on the board and keeps a query from being a flag", () =>
  Effect.gen(function* () {
    const commands: Array<ReadonlyArray<string>> = [];
    const result = yield* readWith(
      (args) => {
        commands.push(args);
        return args.includes("8")
          ? page([entry("h:a1", "report")])
          : page([entry("h:af", "fact")], 8);
      },
      { view: "board", cursor: 6, query: "--since me" },
    );
    const args = (cursor: string) => [
      "mem",
      "read",
      "--json",
      "--cursor",
      cursor,
      "--budget",
      "1000",
      "%--since me",
    ];
    assert.deepEqual(commands, [args("6"), args("8")]);
    assert.deepEqual(result, {
      entries: [
        {
          handle: "h:a1",
          kind: "report",
          at: "2026-12-24T22:00:00Z",
          author: "claude",
          title: "Ready",
          body: null,
          topic: "release",
          claimedBy: "lead",
          parent: "h:ae",
        },
      ],
      nextCursor: null,
    });
  }),
);

it.effect("reads a handle's text only when the project's own list names it", () =>
  Effect.gen(function* () {
    const answer = (args: ReadonlyArray<string>) =>
      args[2] === "h:1a"
        ? page([entry("h:1a", "packet", "The whole text")])
        : args[2] === "--json"
          ? page([entry("h:1a", "packet"), entry("h:1ab", "packet")])
          : assert.fail("read a handle of another project");
    const own = yield* readWith(answer, { view: "memory", reference: "h:1a" });
    assert.deepEqual(
      own.entries.map(({ handle, body }) => [handle, body]),
      [["h:1a", "The whole text"]],
    );
    const other = yield* readWith(answer, { view: "memory", reference: "h:2" });
    assert.deepEqual(other, { entries: [], nextCursor: null });
  }),
);
