import * as NodeSqlite from "node:sqlite";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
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
  root = workspace,
) =>
  Effect.flatMap(FoxRead.FoxRead, (fox) => fox.read({ projectId, ...input })).pipe(
    Effect.provide(
      FoxRead.layer.pipe(
        Layer.provide(
          layerFoxWorkspace(root, ({ command, args }) =>
            Effect.succeed(
              command === "git"
                ? exited("", 128)
                : exited(args[0] === "status" ? statusJson(root) : answer(args)),
            ),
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
    const own = yield* readWith(answer, { view: "board", reference: "h:1a" });
    assert.deepEqual(
      own.entries.map(({ handle, body }) => [handle, body]),
      [["h:1a", "The whole text"]],
    );
    const other = yield* readWith(answer, { view: "board", reference: "h:2" });
    assert.deepEqual(other, { entries: [], nextCursor: null });
  }),
);

it.effect("lists and searches project notes in a legacy FoxDB store", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "fox-memory-" });
    {
      using db = new NodeSqlite.DatabaseSync(path.join(root, "fox.db"));
      db.exec(`
        CREATE TABLE project (id INTEGER PRIMARY KEY, name TEXT, root TEXT, git_common_dir TEXT);
        CREATE TABLE node (
          id INTEGER PRIMARY KEY, project_id INTEGER, kind TEXT, source TEXT,
          name TEXT, meta TEXT, updated_at INTEGER
        );
        CREATE TABLE meta (k TEXT PRIMARY KEY, v INTEGER);
      `);
      db.prepare(
        "INSERT INTO project VALUES (1, 'harbor', ?, NULL), (2, 'other', '/other', NULL)",
      ).run(root);
      db.exec(`
        INSERT INTO node VALUES
          (1, 1, 'memory', 'note', 'Berth bookings', '{"text":"Back-to-back berth bookings are allowed.","ts":10}', 10),
          (2, 1, 'memory', 'note', 'Tide height', '{"text":"Tide heights are in metres.","ts":20}', 20),
          (3, 2, 'memory', 'note', 'Other', '{"text":"Other project.","ts":30}', 30),
          (4, 2, 'memory', 'import', 'Private', '{"text":"Unrelated import."}', 40);
      `);
    }
    const board = () => page([]);
    const list = yield* readWith(board, { view: "memory" }, root);
    assert.deepEqual(
      list.entries.map(({ handle }) => handle),
      ["g:2", "g:1"],
    );
    const search = yield* readWith(
      board,
      { view: "memory", query: "berth bookings allowed" },
      root,
    );
    assert.deepEqual(
      search.entries.map(({ handle, body }) => [handle, body]),
      [["g:1", "Back-to-back berth bookings are allowed."]],
    );
    const other = yield* readWith(board, { view: "memory", reference: "g:3" }, root);
    assert.deepEqual(other.entries, []);
    {
      using db = new NodeSqlite.DatabaseSync(path.join(root, "fox.db"));
      db.exec(`
        CREATE TABLE claude_import_scope (tag TEXT, project_id INTEGER);
        INSERT INTO claude_import_scope VALUES ('harbor-notes', 1);
        INSERT INTO node VALUES
          (5, 2, 'memory', 'import', 'Project notes',
            '{"text":"The harbor office opens at eight.","claude_project":"harbor-notes"}', 50);
      `);
    }
    const withImport = yield* readWith(board, { view: "memory" }, root);
    assert.deepEqual(
      withImport.entries.map(({ handle }) => handle),
      ["g:5", "g:2", "g:1"],
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);
