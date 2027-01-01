// oxlint-disable effecttsgo/node-builtin-import -- builds real Git repositories synchronously
import * as NodeChildProcess from "node:child_process";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ReviewOrder from "./ReviewOrder.ts";
import { layerReviewOrder } from "./ReviewOrder.testkit.ts";

const TOTAL = `export function roundTotal(value: number) {
  if (value < 0) return 0;
  return Math.round(value);
}
`;

const scenario = Effect.fnUntraced(function* (
  files: Readonly<Record<string, string>>,
  options: Partial<Parameters<typeof layerReviewOrder>[0]> = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "review-order-" }));
  const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "review-order-base-" });
  const git = (...args: ReadonlyArray<string>) =>
    NodeChildProcess.execFileSync(
      "git",
      ["-c", "user.name=a", "-c", "user.email=a@example.com", ...args],
      { cwd: root, encoding: "utf8" },
    );
  const write = Effect.fnUntraced(function* (name: string, text: string) {
    yield* fs.makeDirectory(`${root}/${name}`.replace(/\/[^/]*$/, ""), { recursive: true });
    yield* fs.writeFileString(`${root}/${name}`, text);
  });
  const read = (name: string) => fs.readFileString(`${root}/${name}`);
  git("init", "-q", "-b", "main");
  for (const [name, text] of Object.entries(files)) yield* write(name, text);
  git("add", ".");
  git("commit", "-qm", "start");
  return {
    root,
    fs,
    git,
    write,
    read,
    layer: layerReviewOrder({ workspaceRoot: root, baseDir, ...options }),
  };
});

const FILES = {
  "src/total.ts": TOTAL,
  "src/invoice.ts":
    'import { roundTotal } from "./total";\nexport const due = () => roundTotal(3);\n',
  "test/total.test.ts":
    'import { roundTotal } from "../src/total";\nit("rounds", () => roundTotal(1));\n',
};

describe("ReviewOrder", () => {
  it.effect("ranks the working tree, names tests, and opens only changed parts again", () =>
    Effect.gen(function* () {
      const { root, write, layer } = yield* scenario(FILES);
      yield* write("src/total.ts", TOTAL.replace("value < 0", "value <= 0"));
      yield* write("src/new.ts", "export const added = () => 1;\n");
      yield* Effect.gen(function* () {
        const order = yield* ReviewOrder.ReviewOrder;
        const input = { cwd: root, sourceKind: "working-tree" as const };
        const first = yield* order.get(input);
        assert.deepStrictEqual(
          first.parts.map(({ path, group }) => `${group} ${path}`),
          ["first src/total.ts", "other src/new.ts"],
        );
        const [part] = first.parts;
        assert.strictEqual(part!.symbol, "roundTotal");
        assert.strictEqual(part!.reasons[0]!.kind, "comparison");
        assert.deepStrictEqual(
          part!.tests.map(({ path }) => path),
          ["test/total.test.ts"],
        );
        assert.strictEqual(first.facts, "text");

        yield* order.mark({ cwd: root, partIds: first.parts.map(({ id }) => id), looked: true });
        yield* write("src/new.ts", "export const added = () => 2;\n");
        const second = yield* order.get(input);
        assert.deepStrictEqual(
          second.parts.map(({ path, looked }) => `${path} ${looked}`),
          ["src/total.ts true", "src/new.ts false"],
        );
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("undoes one part, keeps the others, and takes the undo back", () =>
    Effect.gen(function* () {
      const gap = "\n// line\n".repeat(20);
      const { root, write, read, fs, layer } = yield* scenario({
        "src/a.ts": `${TOTAL}${gap}export const wait = () => 5;\n`,
        "gone.txt": "keep\n",
      });
      const changed = `${TOTAL.replace("value < 0", "value > 0")}${gap}export const wait = () => 50;\n`;
      yield* write("src/a.ts", changed);
      yield* write("fresh.ts", "export const fresh = 1;\n");
      yield* fs.remove(`${root}/gone.txt`);
      yield* Effect.gen(function* () {
        const order = yield* ReviewOrder.ReviewOrder;
        const input = { cwd: root, sourceKind: "working-tree" as const };
        const { parts } = yield* order.get(input);
        const undo = (path: string, symbol?: string) =>
          order.undo({
            order: input,
            partId: parts.find((part) => part.path === path && (!symbol || part.symbol === symbol))!
              .id,
          });
        yield* undo("src/a.ts", "roundTotal");
        assert.strictEqual(
          yield* read("src/a.ts"),
          `${TOTAL}${gap}export const wait = () => 50;\n`,
        );
        yield* undo("fresh.ts");
        yield* undo("gone.txt");
        assert.strictEqual(yield* fs.exists(`${root}/fresh.ts`), false);
        assert.strictEqual(yield* read("gone.txt"), "keep\n");
        // Lines above moved the place meanwhile.
        yield* write("src/a.ts", `// top\n${yield* read("src/a.ts")}`);
        for (const { undoId } of (yield* order.get(input)).undone)
          yield* order.redo({ cwd: root, undoId });
        assert.strictEqual(yield* read("src/a.ts"), `// top\n${changed}`);
        assert.strictEqual(yield* read("fresh.ts"), "export const fresh = 1;\n");
        assert.strictEqual(yield* fs.exists(`${root}/gone.txt`), false);
        assert.deepStrictEqual((yield* order.get(input)).undone, []);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps a byte order mark and writes nothing to a file that is not UTF-8", () =>
    Effect.gen(function* () {
      const { root, git, write, fs, layer } = yield* scenario({
        "mark.txt": "\uFEFFone\ntwo\n",
        "latin.txt": "",
        "gone.txt": "",
      });
      const latin = (text: string) => Uint8Array.from(Buffer.from(text, "latin1"));
      yield* fs.writeFile(`${root}/latin.txt`, latin("caf\u00e9\none\n"));
      yield* fs.writeFile(`${root}/gone.txt`, latin("caf\u00e9\n"));
      git("commit", "-qam", "latin");
      const now = latin("caf\u00e9\ntwo\n");
      yield* fs.writeFile(`${root}/latin.txt`, now);
      yield* fs.remove(`${root}/gone.txt`);
      yield* write("mark.txt", "\uFEFF1\ntwo\n");
      yield* Effect.gen(function* () {
        const order = yield* ReviewOrder.ReviewOrder;
        const input = { cwd: root, sourceKind: "working-tree" as const };
        const undo = (path: string) => order.undo({ order: input, file: { path } });
        const bytes = (name: string) =>
          fs
            .readFile(`${root}/${name}`)
            .pipe(Effect.map((all) => Buffer.from(all).toString("hex")));
        const { undoId } = yield* undo("mark.txt");
        assert.strictEqual(
          yield* bytes("mark.txt"),
          Buffer.from("\uFEFFone\ntwo\n").toString("hex"),
        );
        yield* order.redo({ cwd: root, undoId });
        assert.strictEqual(yield* bytes("mark.txt"), Buffer.from("\uFEFF1\ntwo\n").toString("hex"));
        assert.strictEqual((yield* undo("latin.txt").pipe(Effect.flip))._tag, "ReviewPartError");
        assert.strictEqual(yield* bytes("latin.txt"), Buffer.from(now).toString("hex"));
        assert.strictEqual((yield* undo("gone.txt").pipe(Effect.flip))._tag, "ReviewPartError");
        assert.strictEqual(yield* fs.exists(`${root}/gone.txt`), false);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("writes nothing when the text of an undone part changed", () =>
    Effect.gen(function* () {
      const { root, write, read, layer } = yield* scenario(FILES);
      yield* write("src/total.ts", TOTAL.replace("< 0", "> 0"));
      yield* Effect.gen(function* () {
        const order = yield* ReviewOrder.ReviewOrder;
        const input = { cwd: root, sourceKind: "working-tree" as const };
        const [part] = (yield* order.get(input)).parts;
        yield* order.undo({ order: input, partId: part!.id });
        yield* write("src/total.ts", TOTAL.replace("< 0", "< 1"));
        const [entry] = (yield* order.get(input)).undone;
        const error = yield* order.redo({ cwd: root, undoId: entry!.undoId }).pipe(Effect.flip);
        assert.strictEqual(error.reason, "changed");
        assert.strictEqual(yield* read("src/total.ts"), TOTAL.replace("< 0", "< 1"));
        const stale = yield* order.undo({ order: input, partId: part!.id }).pipe(Effect.flip);
        assert.strictEqual(stale._tag, "ReviewPartError");
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "undoes one block, a file and a rename, and lists them without reading the change",
    () =>
      Effect.gen(function* () {
        const gap = "\n// line\n".repeat(20);
        const { root, git, write, read, fs, layer } = yield* scenario({
          "src/a.ts": `${TOTAL}${gap}export const wait = () => 5;\n`,
          "src/old.ts": `${TOTAL}${gap}`,
        });
        const changed = `${TOTAL.replace("value < 0", "value > 0")}${gap}export const wait = () => 50;\n`;
        yield* write("src/a.ts", changed);
        git("mv", "src/old.ts", "src/named.ts");
        yield* write("src/named.ts", `${TOTAL.replace("< 0", "< 1")}${gap}`);
        yield* Effect.gen(function* () {
          const order = yield* ReviewOrder.ReviewOrder;
          const input = { cwd: root, sourceKind: "working-tree" as const };
          const block = {
            newStart: 2,
            removed: ["  if (value < 0) return 0;"],
            added: ["  if (value > 0) return 0;"],
          };
          const stale = yield* order
            .undo({ order: input, file: { path: "src/a.ts", block: { ...block, added: ["x"] } } })
            .pipe(Effect.flip);
          assert.strictEqual(stale._tag === "ReviewPartError" && stale.reason, "changed");
          const { undoId } = yield* order.undo({ order: input, file: { path: "src/a.ts", block } });
          assert.strictEqual(
            yield* read("src/a.ts"),
            `${TOTAL}${gap}export const wait = () => 50;\n`,
          );
          yield* order.redo({ cwd: root, undoId });
          assert.strictEqual(yield* read("src/a.ts"), changed);

          yield* order.undo({ order: input, file: { path: "src/a.ts" } });
          assert.strictEqual(
            yield* read("src/a.ts"),
            `${TOTAL}${gap}export const wait = () => 5;\n`,
          );
          const renamed = yield* order.undo({ order: input, file: { path: "src/named.ts" } });
          assert.strictEqual(yield* read("src/old.ts"), `${TOTAL}${gap}`);
          assert.strictEqual(yield* fs.exists(`${root}/src/named.ts`), false);

          const { parts, undone } = yield* order.get({ ...input, undoneOnly: true });
          assert.deepStrictEqual(parts, []);
          assert.deepStrictEqual(undone.map(({ path }) => path).toSorted(), [
            "src/a.ts",
            "src/old.ts",
          ]);
          yield* order.redo({ cwd: root, undoId: renamed.undoId });
          assert.strictEqual(yield* read("src/named.ts"), `${TOTAL.replace("< 0", "< 1")}${gap}`);
          assert.strictEqual(yield* fs.exists(`${root}/src/old.ts`), false);
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("undoes a block of a view that hides whitespace, next to a line with new spacing", () =>
    Effect.gen(function* () {
      const { root, write, read, layer } = yield* scenario({
        "src/a.ts": "open();\nsend(1);\nclose();\nend();\n",
      });
      yield* write("src/a.ts", "  open();\nsend(2);\n  close();\nend();\n");
      yield* Effect.gen(function* () {
        const order = yield* ReviewOrder.ReviewOrder;
        const input = { cwd: root, sourceKind: "working-tree" as const };
        const block = { newStart: 2, removed: ["send(1);"], added: ["send(2);"] };
        const wrong = yield* order
          .undo({ order: input, file: { path: "src/a.ts", block: { ...block, newStart: 3 } } })
          .pipe(Effect.flip);
        assert.strictEqual(wrong._tag === "ReviewPartError" && wrong.reason, "changed");
        const { undoId } = yield* order.undo({ order: input, file: { path: "src/a.ts", block } });
        assert.strictEqual(yield* read("src/a.ts"), "  open();\nsend(1);\n  close();\nend();\n");
        yield* order.redo({ cwd: root, undoId });
        assert.strictEqual(yield* read("src/a.ts"), "  open();\nsend(2);\n  close();\nend();\n");
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("folds an exported rename only when no other file has either name", () =>
    Effect.gen(function* () {
      const renamed = {
        "src/total.ts": TOTAL.replace("roundTotal", "roundSum"),
        "src/invoice.ts": FILES["src/invoice.ts"].replaceAll("roundTotal", "roundSum"),
        "test/total.test.ts": FILES["test/total.test.ts"].replaceAll("roundTotal", "roundSum"),
      };
      for (const [extra, folded] of [
        ["export const other = 1;\n", true],
        ["roundTotal(1);\n", false],
        ["export const roundSum = 1;\n", false],
      ] as const) {
        const { root, write, layer } = yield* scenario({ ...FILES, "src/extra.ts": extra });
        for (const [name, text] of Object.entries(renamed)) yield* write(name, text);
        const { parts } = yield* Effect.flatMap(ReviewOrder.ReviewOrder, (order) =>
          order.get({ cwd: root, sourceKind: "working-tree" }),
        ).pipe(Effect.provide(layer));
        assert.strictEqual(
          parts.every(({ group }) => group === "mechanical"),
          folded,
          extra,
        );
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("reads callers, tests and companions from FoxDB when it answers", () =>
    Effect.gen(function* () {
      const answer = {
        version: 1,
        parts: [
          {
            path: "src/total.ts",
            startLine: 2,
            endLine: 3,
            symbol: "Totals.roundTotal",
            kind: "behaviour",
            callerCount: 7,
            untouchedCallers: [{ path: "src/invoice.ts", line: 2, certain: true }],
            tests: [{ path: "test/total.test.ts", line: 2, name: "rounds", distance: 1 }],
            usuallyChangesWith: [{ path: "src/invoice.sql", together: 9, of: 10 }],
            reasons: ["untouched-caller"],
          },
        ],
        skipped: [],
        limits: { truncated: false, ms: 1 },
      };
      const { root, write, layer } = yield* scenario(FILES, {
        fox: {
          inspect: () => Effect.succeed({ executable: "fox", root: "/" }),
          answer: (_executable, _cwd, _args, schema) =>
            Schema.decodeUnknownEffect(schema)(answer as unknown).pipe(Effect.orDie),
        },
      });
      yield* write("src/total.ts", TOTAL.replace("Math.round", "Math.floor"));
      const result = yield* Effect.flatMap(ReviewOrder.ReviewOrder, (order) =>
        order.get({ cwd: root, sourceKind: "working-tree" }),
      ).pipe(Effect.provide(layer));
      const [part] = result.parts;
      assert.strictEqual(result.facts, "review");
      assert.deepStrictEqual(part!.untouchedCallers, [
        { path: "src/invoice.ts", line: 2, certain: true },
      ]);
      assert.strictEqual(part!.tests[0]!.name, "rounds");
      assert.deepStrictEqual(part!.usuallyChangesWith, [
        { path: "src/invoice.sql", together: 9, of: 10 },
      ]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("finds the step that wrote a part and says whether tests ran after it", () =>
    Effect.gen(function* () {
      const { root, write, layer } = yield* scenario(FILES);
      yield* write("src/total.ts", TOTAL.replace("< 0", "> 0"));
      const threadId = ThreadId.make("chat");
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const order = yield* ReviewOrder.ReviewOrder;
        const later = "2999-01-01T00:00:00.000Z";
        const step = (ordinal: number, type: string, payload: object) => sql`
          INSERT INTO orchestration_v2_projection_turn_items
            (turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json)
          VALUES (${`item-${ordinal}`}, ${threadId}, 'run', ${ordinal}, ${type}, 'completed', ${later},
            ${JSON.stringify({ type, updatedAt: later, ...payload })})
        `;
        yield* step(1, "file_change", {
          fileName: `${root}/src/total.ts`,
          newStr: "  if (value > 0) return 0;",
        });
        yield* step(2, "file_change", { fileName: "src/total.ts", newStr: "// something else" });
        const get = order.get({ cwd: root, sourceKind: "working-tree", threadId });
        assert.strictEqual((yield* get).parts[0]!.moment?.itemId, "item-1");
        assert.strictEqual((yield* get).testRun, null);

        const run = (ordinal: number, input: string, at: string) =>
          step(ordinal, "command_execution", {
            input,
            startedAt: at,
            completedAt: at,
            exitCode: 0,
          });
        yield* run(3, "npm test", "2020-01-01T00:00:00.000Z");
        assert.deepInclude((yield* get).testRun, { result: "passed", afterLastEdit: false });
        yield* run(4, "npm test | tail -5", later);
        assert.deepInclude((yield* get).testRun, { result: "unknown", afterLastEdit: true });
        yield* run(5, "npm test", later);
        assert.deepInclude((yield* get).testRun, { result: "passed", afterLastEdit: true });
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("reads a branch, a commit and a turn", () =>
    Effect.gen(function* () {
      const { root, git, write, layer } = yield* scenario(FILES);
      git("checkout", "-qb", "work");
      yield* write("src/total.ts", TOTAL.replace("< 0", "> 0"));
      git("commit", "-qam", "change");
      yield* Effect.gen(function* () {
        const order = yield* ReviewOrder.ReviewOrder;
        const paths = Effect.fnUntraced(function* (
          input: Omit<Parameters<typeof order.get>[0], "cwd">,
        ) {
          return (yield* order.get({ cwd: root, ...input })).parts.map(
            ({ path, canUndo }) => `${path} ${canUndo}`,
          );
        });
        assert.deepStrictEqual(yield* paths({ sourceKind: "branch-range", baseRef: "main" }), [
          "src/total.ts true",
        ]);
        assert.deepStrictEqual(
          yield* paths({ sourceKind: "commit", commitSha: git("rev-parse", "HEAD").trim() }),
          ["src/total.ts false"],
        );
        assert.deepStrictEqual(yield* paths({ sourceKind: "working-tree" }), []);
      }).pipe(Effect.provide(layer));
      const turnDiff = git("diff", "main", "work");
      const turn = layerReviewOrder({ workspaceRoot: root, baseDir: root, turnDiff });
      const { parts } = yield* Effect.flatMap(ReviewOrder.ReviewOrder, (order) =>
        order.get({
          cwd: root,
          sourceKind: "turn",
          turn: { threadId: ThreadId.make("chat"), fromTurnCount: 0, toTurnCount: 1 },
        }),
      ).pipe(Effect.provide(turn));
      assert.deepStrictEqual(
        parts.map(({ group }) => group),
        ["first"],
      );
      // Another chat's file lies in the folder too.
      yield* write("src/other.ts", "export const other = 1;\n");
      const chat = layerReviewOrder({ workspaceRoot: root, baseDir: root, chatDiff: turnDiff });
      yield* Effect.gen(function* () {
        const order = yield* ReviewOrder.ReviewOrder;
        const input = {
          cwd: root,
          sourceKind: "chat" as const,
          threadId: ThreadId.make("chat"),
        };
        const [part, ...others] = (yield* order.get(input)).parts;
        assert.deepInclude(part, { path: "src/total.ts", canUndo: true });
        assert.lengthOf(others, 0);
        yield* order.undo({ order: input, partId: part!.id });
        assert.strictEqual(git("diff", "main", "--", "src/total.ts"), "");
      }).pipe(Effect.provide(chat));
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
