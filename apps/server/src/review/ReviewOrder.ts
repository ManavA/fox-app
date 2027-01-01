import type {
  ReviewMarkPartsInput,
  ReviewOrderInput,
  ReviewOrderResult,
  ReviewRedoPartInput,
  ReviewTestRun,
  ReviewUndoPartInput,
  ReviewUndoPartResult,
} from "@t3tools/contracts/reviewOrder";
import { type ReviewOrderError, ReviewPart, ReviewPartError } from "@t3tools/contracts/reviewOrder";
import { RunId, type ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as CheckpointDiffQuery from "../checkpointing/CheckpointDiffQuery.ts";
import * as ResultHome from "../home/ResultHome.ts";
import * as FoxWorkspace from "../project/FoxWorkspace.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as ReviewService from "./ReviewService.ts";
import { applyRuns, PartEdit } from "./order/edit.ts";
import {
  FoxCallers,
  FoxReview,
  type GraphFacts,
  type NameHit,
  type Related,
} from "./order/facts.ts";
import { findRenames, isLockFile } from "./order/mechanical.ts";
import { buildParts, type Part, partPatch } from "./order/parts.ts";
import { type ChangedFile, parsePatch } from "./order/patch.ts";
import { lineRange, namesToFind, rankParts } from "./order/rank.ts";
import { readSource, type Source } from "./order/source.ts";
import { findMoment, readStep, testRunOf } from "./order/steps.ts";

export class ReviewOrder extends Context.Service<
  ReviewOrder,
  {
    readonly get: (input: ReviewOrderInput) => Effect.Effect<ReviewOrderResult, ReviewOrderError>;
    readonly mark: (input: ReviewMarkPartsInput) => Effect.Effect<void, ReviewPartError>;
    readonly undo: (
      input: ReviewUndoPartInput,
    ) => Effect.Effect<ReviewUndoPartResult, ReviewOrderError>;
    readonly redo: (input: ReviewRedoPartInput) => Effect.Effect<void, ReviewPartError>;
  }
>()("t3/review/ReviewOrder") {}

const MOST_PATCH_BYTES = 8 * 1024 * 1024;
const MOST_CONTENT_BYTES = 48 * 1024 * 1024;
const MOST_FILE_BYTES = 1024 * 1024;
const MOST_FILES = 600;
const MOST_NAMES = 80;
const MOST_MARKS = 20_000;
const MOST_UNDONE = 100;
const DIFF_ARGUMENTS = [
  "--no-ext-diff",
  "--no-textconv",
  "--no-color",
  "--full-index",
  "--find-renames",
  "--src-prefix=a/",
  "--dst-prefix=b/",
  "-U3",
];

const TEXT_ONLY: GraphFacts = { source: "text" };

type Skipped = ReviewOrderResult["skipped"][number];

const encodeEdit = Schema.encodeEffect(Schema.fromJsonString(PartEdit));
const decodeEdit = Schema.decodeUnknownEffect(Schema.fromJsonString(PartEdit));
const failed = () => new ReviewPartError({ reason: "failed" });

/** @public */
export const make = Effect.gen(function* () {
  const review = yield* ReviewService.ReviewService;
  const turns = yield* CheckpointDiffQuery.CheckpointDiffQuery;
  const home = yield* ResultHome.ResultHome;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const fox = yield* FoxWorkspace.FoxWorkspace;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sql = yield* SqlClient.SqlClient;

  const run = (
    operation: string,
    cwd: string,
    args: ReadonlyArray<string>,
    options: Partial<GitVcsDriver.ExecuteGitInput> = {},
  ) =>
    git.execute({
      operation: `ReviewOrder.${operation}`,
      cwd,
      args: ["-c", "core.quotePath=false", ...args],
      timeoutMs: 15_000,
      raisesOomScore: true,
      ...options,
    });

  // Both checks that the folder belongs to a known workspace run inside this read.
  const resolve = Effect.fn("ReviewOrder.resolve")(function* (input: ReviewOrderInput) {
    const preview = yield* review.getDiffPreview({
      cwd: input.cwd,
      metadataOnly: true,
      ...(input.sourceKind === "commit"
        ? { commitSha: input.commitSha ?? "HEAD" }
        : { sourceKind: input.sourceKind === "branch-range" ? "branch-range" : "working-tree" }),
      ...(input.baseRef ? { baseRef: input.baseRef } : {}),
    });
    const root = yield* rootOf(input.cwd);
    return { root, source: preview.sources[0] };
  });

  const rootOf = Effect.fnUntraced(function* (cwd: string) {
    const { stdout } = yield* run("root", cwd, ["rev-parse", "--show-toplevel"]);
    return yield* fs.realPath(stdout.replace(/\r?\n$/, "")).pipe(Effect.mapError(failed));
  });

  const knownRoot = Effect.fn("ReviewOrder.knownRoot")(function* (cwd: string) {
    yield* review.getDiffPreview({
      cwd,
      metadataOnly: true,
      sourceKind: "working-tree",
      trackedOnly: true,
    });
    return yield* rootOf(cwd);
  }, Effect.mapError(failed));

  const readPatch = Effect.fn("ReviewOrder.readPatch")(function* (input: ReviewOrderInput) {
    const { root, source } = yield* resolve(input);
    if (input.sourceKind === "turn") {
      if (!input.turn) return yield* new ReviewPartError({ reason: "not-found" });
      const { diff } = yield* turns
        .getTurnDiff({ ...input.turn, ignoreWhitespace: false })
        .pipe(Effect.mapError(failed));
      return { root, files: parsePatch(diff), truncated: false, base: null };
    }
    if (input.sourceKind === "chat") {
      if (!input.threadId) return yield* new ReviewPartError({ reason: "not-found" });
      const { patch, truncated } = yield* home
        .chatChanges({ threadId: input.threadId, patch: true })
        .pipe(Effect.mapError(failed));
      const files = [...parsePatch(patch)];
      if (truncated) files.pop();
      return { root, files, truncated: truncated || files.length > MOST_FILES, base: "HEAD" };
    }
    const base = input.sourceKind === "branch-range" ? (source?.mergeBase ?? "HEAD") : "HEAD";
    const options = {
      maxOutputBytes: MOST_PATCH_BYTES,
      appendTruncationMarker: true,
      stopAtOutputLimit: true,
    };
    const tracked =
      input.sourceKind === "commit"
        ? yield* run(
            "commit",
            root,
            [
              "show",
              "--first-parent",
              "-m",
              "--format=",
              ...DIFF_ARGUMENTS,
              "--end-of-options",
              source?.headRef ?? "HEAD",
            ],
            options,
          )
        : yield* run(
            "diff",
            root,
            ["diff", ...DIFF_ARGUMENTS, "--end-of-options", base, "--"],
            options,
          );
    const files = [...parsePatch(tracked.stdout)];
    // The last file of a cut patch is cut too.
    if (tracked.stdoutTruncated) files.pop();
    let truncated = tracked.stdoutTruncated;
    if (input.sourceKind !== "commit") {
      const { stdout } = yield* run("untracked", root, [
        "ls-files",
        "--others",
        "--exclude-standard",
        "-z",
      ]);
      const untracked = stdout.split("\0").filter((name) => name !== "" && !name.endsWith("/"));
      const room = Math.max(0, MOST_FILES - files.length);
      truncated ||= untracked.length > room;
      files.push(...untracked.slice(0, room).map(untrackedFile));
    }
    return { root, files, truncated: truncated || files.length > MOST_FILES, base };
  });

  const readBlobs = Effect.fn("ReviewOrder.readBlobs")(function* (
    root: string,
    ids: ReadonlySet<string>,
  ) {
    const blobs = new Map<string, Uint8Array>();
    if (ids.size === 0) return blobs;
    yield* run("blobs", root, ["cat-file", "--batch"], {
      stdin: `${[...ids].join("\n")}\n`,
      maxOutputBytes: MOST_CONTENT_BYTES,
      appendTruncationMarker: true,
      decodeStdout: (bytes) => {
        const asked = [...ids];
        let at = 0;
        for (const id of asked) {
          const end = bytes.indexOf(0x0a, at);
          if (end < 0) break;
          const [, type, size] = Buffer.from(bytes.subarray(at, end)).toString("latin1").split(" ");
          at = end + 1;
          if (type !== "blob" || size === undefined) continue;
          const last = at + Number(size);
          if (last > bytes.length) break;
          blobs.set(id, bytes.slice(at, last));
          at = last + 1;
        }
        return "";
      },
    });
    return blobs;
  });

  const readWorkingFile = Effect.fn("ReviewOrder.readWorkingFile")(
    function* (root: string, name: string) {
      const target = path.join(root, name);
      if ((yield* fs.realPath(target)) !== target) return null;
      const info = yield* fs.stat(target);
      if (info.type !== "File" || info.size > BigInt(MOST_FILE_BYTES)) return null;
      return yield* fs.readFile(target);
    },
    Effect.orElseSucceed(() => null),
  );

  const readSources = Effect.fn("ReviewOrder.readSources")(function* (
    root: string,
    files: ReadonlyArray<ChangedFile>,
    withLockFiles = false,
  ) {
    const omits = (file: ChangedFile) => !withLockFiles && isLockFile(file.path);
    const skipped: Array<Skipped> = [];
    const wanted = files.slice(0, MOST_FILES).filter((file) => {
      const reason = file.submodule ? "submodule" : file.binary ? "binary" : null;
      if (reason) skipped.push({ path: file.path, reason });
      return reason === null;
    });
    const read = wanted.filter((file) => !omits(file));
    const ids = new Set(
      read.flatMap(({ oldBlob, newBlob }) => [oldBlob, newBlob].filter((id) => id !== null)),
    );
    const blobs = yield* readBlobs(root, ids);
    const text = (bytes: Uint8Array | null | undefined) =>
      bytes && bytes.length <= MOST_FILE_BYTES && !bytes.includes(0)
        ? Buffer.from(bytes).toString("utf8")
        : null;
    const sources = yield* Effect.forEach(
      wanted,
      Effect.fnUntraced(function* (file): Effect.fn.Return<Source | null> {
        if (omits(file)) return readSource(file, null, null);
        const before = file.status === "added" ? "" : text(blobs.get(file.oldBlob ?? ""));
        if (file.status === "deleted") return readSource(file, before, "");
        const stored = file.newBlob === null ? undefined : blobs.get(file.newBlob);
        const bytes = stored ?? (yield* readWorkingFile(root, file.path));
        const after =
          text(bytes) ?? (file.oldBlob !== null && file.runs.length === 0 ? before : null);
        if (file.newBlob !== null || file.status !== "added" || file.runs.length > 0) {
          return readSource(file, before, after);
        }
        // Untracked: Git printed no patch for it.
        if (after === null) {
          skipped.push({
            path: file.path,
            reason: bytes === null ? "too-large" : "binary",
          });
          return null;
        }
        const lines = after.replaceAll("\r\n", "\n").replace(/\n$/, "").split("\n");
        const runs =
          after === "" ? [] : [{ oldStart: 1, oldLines: [], newStart: 1, newLines: lines }];
        return readSource({ ...file, runs }, "", after);
      }),
      { concurrency: 16 },
    );
    return { sources: sources.filter((source) => source !== null), skipped };
  });

  const findNames = Effect.fn("ReviewOrder.findNames")(function* (
    root: string,
    names: ReadonlyArray<string>,
    commit: string | null,
  ) {
    const found = new Map<string, Array<NameHit>>(names.map((name) => [name, []]));
    if (names.length === 0) return found;
    const result = yield* run(
      "names",
      root,
      [
        "grep",
        "-n",
        "-z",
        "-I",
        "-w",
        "-F",
        ...(commit === null ? ["--untracked"] : []),
        ...names.flatMap((name) => ["-e", name]),
        ...(commit === null ? [] : [commit]),
        "--",
        ".",
        ":(exclude)*.lock",
        ":(exclude)*-lock.*",
        ":(exclude)*.snap",
        ":(exclude)*.map",
        ":(exclude)*.min.js",
      ],
      { allowNonZeroExit: true, timeoutMs: 6_000, maxOutputBytes: 6 * 1024 * 1024 },
    ).pipe(Effect.orElseSucceed(() => null));
    // Git answers 1 when it finds nothing.
    if (result === null || Number(result.exitCode) > 1) return null;
    for (const row of result.stdout.split("\n")) {
      const [file, line, text] = row.split("\0");
      if (file === undefined || line === undefined || text === undefined || text.length > 2_000)
        continue;
      const name = commit === null ? file : file.slice(commit.length + 1);
      const hit = { path: name, line: Number(line), text };
      for (const word of new Set(text.match(/[\p{L}\p{N}_$]+/gu))) found.get(word)?.push(hit);
    }
    return found;
  });

  const findRelated = Effect.fn("ReviewOrder.findRelated")(function* (
    root: string,
    changed: ReadonlyArray<string>,
  ) {
    const related = new Map<string, ReadonlyArray<Related>>();
    if (changed.length === 0 || changed.length > 60) return related;
    const result = yield* run(
      "related",
      root,
      [
        "log",
        "--no-merges",
        "--full-diff",
        "--no-renames",
        "-n",
        "250",
        "--format=%x01",
        "--name-only",
        "-z",
        "--",
        ...changed.map((name) => `:(literal)${name}`),
      ],
      { timeoutMs: 3_000, maxOutputBytes: 4 * 1024 * 1024 },
    ).pipe(Effect.orElseSucceed(() => null));
    if (result === null) return related;
    const commits = result.stdout
      .split("\x01")
      .map((entry) => new Set(entry.split(/[\0\n]/).filter((name) => name !== "")))
      .filter(({ size }) => size > 1 && size <= 30);
    const present = new Set(changed);
    for (const name of changed) {
      const own = commits.filter((commit) => commit.has(name));
      if (own.length < 4) continue;
      const counts = new Map<string, number>();
      for (const commit of own) {
        for (const other of commit) {
          if (!present.has(other)) counts.set(other, (counts.get(other) ?? 0) + 1);
        }
      }
      const usual = [...counts]
        .filter(([, together]) => together >= 4 && together / own.length >= 0.6)
        .toSorted(([, a], [, b]) => b - a)
        .slice(0, 3);
      const still = yield* Effect.filter(usual, ([other]) =>
        fs.exists(path.join(root, other)).pipe(Effect.orElseSucceed(() => false)),
      );
      if (still.length > 0) {
        related.set(
          name,
          still.map(([other, together]) => ({ path: other, together, of: own.length })),
        );
      }
    }
    return related;
  });

  // FoxDB reads the checkout as it is, so it cannot answer for a commit or an earlier turn.
  const askFox = Effect.fn("ReviewOrder.askFox")(
    function* (root: string, base: string) {
      const { executable } = yield* fox.inspect(root);
      const args = ["--json", "--base", base];
      const reviewed = yield* fox
        .answer(executable, root, ["review", ...args], FoxReview)
        .pipe(Effect.option);
      if (Option.isSome(reviewed)) {
        return { source: "review", review: reviewed.value } satisfies GraphFacts;
      }
      const callers = yield* fox.answer(executable, root, ["check", ...args], FoxCallers);
      return { source: "check", callers } satisfies GraphFacts;
    },
    Effect.timeout("10 seconds"),
    Effect.orElseSucceed(() => TEXT_ONLY),
  );

  const readSteps = Effect.fn("ReviewOrder.readSteps")(function* (threadId: ThreadId) {
    const rows = yield* sql<{
      readonly id: string;
      readonly runId: string | null;
      readonly payload: string;
    }>`
      SELECT turn_item_id AS "id", run_id AS "runId", payload_json AS "payload"
      FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ${threadId}
        AND type IN ('file_change', 'command_execution')
        AND status IN ('completed', 'failed')
        AND length(payload_json) < 400000
      ORDER BY ordinal DESC LIMIT 400
    `.pipe(Effect.orElseSucceed(() => []));
    return rows.flatMap((row) => readStep(row) ?? []);
  });

  const analyse = Effect.fn("ReviewOrder.analyse")(function* (input: ReviewOrderInput) {
    const { root, files, truncated, base } = yield* readPatch(input);
    const { sources, skipped } = yield* readSources(root, files);
    const candidates = findRenames(sources);
    const draft = buildParts(sources, candidates);
    const everywhere = candidates.filter((rename) => rename.path === null);
    const names = [
      ...new Set([...everywhere.flatMap(({ from, to }) => [from, to]), ...namesToFind(draft)]),
    ];
    const commit = input.sourceKind === "commit" ? (input.commitSha ?? "HEAD") : null;
    const [graph, found, related] = yield* Effect.all(
      [
        base === null ? Effect.succeed(TEXT_ONLY) : askFox(root, base),
        findNames(root, names.slice(0, MOST_NAMES), commit),
        findRelated(
          root,
          sources.filter(({ kind }) => kind === "code").map(({ file }) => file.path),
        ),
      ],
      { concurrency: "unbounded" },
    );
    const changed = new Set(sources.map(({ file }) => file.path));
    const unused = (name: string) =>
      found?.get(name)?.every((hit) => changed.has(hit.path)) === true;
    const renames = candidates.filter(
      ({ from, to, path: only }) => only !== null || (unused(from) && unused(to)),
    );
    const parts = renames.length === candidates.length ? draft : buildParts(sources, renames);
    const ranked = rankParts(parts, { graph, names: found, related });
    return { root, ranked, skipped, truncated, facts: graph.source };
  });

  const canUndo = (input: ReviewOrderInput, part: Part) =>
    input.sourceKind !== "commit" &&
    part.mechanical === null &&
    part.runs.length > 0 &&
    !part.source.file.symlink;

  const readUndone = Effect.fn("ReviewOrder.readUndone")(function* (root: string) {
    const rows = yield* sql<{
      readonly undoId: string;
      readonly undoneAt: string;
      readonly edit: string;
    }>`
      SELECT undo_id AS "undoId", undone_at AS "undoneAt", edit_json AS "edit"
      FROM review_undone_parts WHERE root = ${root} ORDER BY undone_at DESC LIMIT ${MOST_UNDONE}
    `.pipe(Effect.mapError(failed));
    const undone = yield* Effect.forEach(rows, ({ undoId, undoneAt, edit }) =>
      decodeEdit(edit).pipe(
        Effect.map(({ path: name, symbol }) => [
          { undoId, undoneAt, path: name, ...(symbol ? { symbol } : {}) },
        ]),
        Effect.orElseSucceed(() => []),
      ),
    );
    return undone.flat();
  });

  const get: ReviewOrder["Service"]["get"] = Effect.fn("ReviewOrder.get")(function* (input) {
    const started = yield* Clock.currentTimeMillis;
    if (input.undoneOnly) {
      return {
        parts: [],
        facts: "text",
        testRun: null,
        undone: yield* readUndone(yield* knownRoot(input.cwd)),
        skipped: [],
        truncated: false,
        ms: 0,
      };
    }
    const { root, ranked, skipped, truncated, facts } = yield* analyse(input);
    const steps = input.threadId === undefined ? [] : yield* readSteps(input.threadId);
    const lastEdit =
      input.sourceKind === "commit"
        ? null
        : (yield* Effect.forEach(
            new Set(ranked.map(({ part }) => part.source.file.path)),
            (name) =>
              fs.stat(path.join(root, name)).pipe(
                Effect.map((info) => Option.getOrUndefined(info.mtime)?.getTime() ?? 0),
                Effect.orElseSucceed(() => 0),
              ),
            { concurrency: 16 },
          )).reduce((latest, at) => Math.max(latest, at), 0);
    const marks = yield* sql<{ readonly id: string }>`
      SELECT part_id AS "id" FROM review_part_marks WHERE root = ${root}
    `.pipe(Effect.mapError(failed));
    const looked = new Set(marks.map(({ id }) => id));
    const undone = yield* readUndone(root);
    const threadId = input.threadId;
    return {
      parts: ranked.map(({ part, group, reasons, follows, untouchedCallers, tests, related }) => {
        const [startLine, endLine] = lineRange(part);
        const { patch, truncated: cut } = partPatch(part);
        const step = findMoment(part, root, steps);
        return {
          id: part.id,
          path: part.source.file.path,
          ...(part.source.file.previousPath ? { previousPath: part.source.file.previousPath } : {}),
          startLine,
          endLine,
          ...(part.symbol ? { symbol: part.symbol } : {}),
          kind: part.kind,
          group,
          reasons,
          ...(follows ? { follows } : {}),
          ...(part.mechanical ? { proof: part.mechanical.proof } : {}),
          additions: part.additions,
          deletions: part.deletions,
          patch,
          ...(cut ? { patchTruncated: true } : {}),
          untouchedCallers,
          tests,
          usuallyChangesWith: related,
          ...(step && threadId
            ? {
                moment: {
                  threadId,
                  itemId: TurnItemId.make(step.id),
                  runId: step.runId === null ? null : RunId.make(step.runId),
                },
              }
            : {}),
          looked: looked.has(part.id),
          canUndo: canUndo(input, part),
        } satisfies ReviewPart;
      }),
      facts,
      testRun: testRunOf(steps, lastEdit) satisfies ReviewTestRun | null,
      undone,
      skipped,
      truncated,
      ms: Math.max(0, Math.round((yield* Clock.currentTimeMillis) - started)),
    };
  });

  const mark: ReviewOrder["Service"]["mark"] = Effect.fn("ReviewOrder.mark")(function* (input) {
    const root = yield* knownRoot(input.cwd);
    const at = DateTime.formatIso(yield* DateTime.now);
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          for (const id of input.partIds) {
            yield* input.looked
              ? sql`INSERT OR REPLACE INTO review_part_marks (root, part_id, looked_at) VALUES (${root}, ${id}, ${at})`
              : sql`DELETE FROM review_part_marks WHERE root = ${root} AND part_id = ${id}`;
          }
          yield* sql`
            DELETE FROM review_part_marks WHERE (root, part_id) IN (
              SELECT root, part_id FROM review_part_marks
              ORDER BY looked_at DESC LIMIT -1 OFFSET ${MOST_MARKS}
            )
          `;
        }),
      )
      .pipe(Effect.mapError(failed));
  });

  /** Writes the edit, or nothing, and answers with the edit that takes it back. */
  const write: (root: string, edit: PartEdit) => Effect.Effect<PartEdit, ReviewPartError> =
    Effect.fn("ReviewOrder.write")(function* (root, edit) {
      const changed = () => new ReviewPartError({ reason: "changed" });
      const target = path.resolve(root, edit.path);
      const folder = path.dirname(target);
      const relative = path.relative(root, target);
      if (relative.startsWith("..") || path.isAbsolute(relative)) return yield* failed();
      const { change } = edit;
      if (change.kind === "create") {
        if (yield* fs.exists(target).pipe(Effect.mapError(failed))) return yield* changed();
        yield* fs.makeDirectory(folder, { recursive: true }).pipe(Effect.mapError(failed));
        if ((yield* fs.realPath(folder).pipe(Effect.mapError(failed))) !== folder) {
          return yield* failed();
        }
        yield* fs
          .writeFileString(target, change.text, {
            flag: "wx",
            mode: change.executable ? 0o755 : 0o644,
          })
          .pipe(Effect.mapError(failed));
        return { ...edit, change: { ...change, kind: "delete" as const } };
      }
      const real = yield* fs.realPath(target).pipe(Effect.mapError(changed));
      if (real !== target) return yield* failed();
      const bytes = yield* fs.readFile(target).pipe(Effect.mapError(failed));
      const text = yield* Effect.try({
        try: () => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
        catch: failed,
      });
      if (change.kind === "move") {
        const applied = applyRuns(text, change.runs);
        if (applied === null) return yield* changed();
        const { mode } = yield* fs.stat(target).pipe(Effect.mapError(failed));
        const executable = (mode & 0o100) !== 0;
        yield* write(root, {
          path: change.to,
          symbol: null,
          change: { kind: "create", text: applied.text, executable },
        });
        yield* fs.remove(target).pipe(Effect.mapError(failed));
        return {
          ...edit,
          path: change.to,
          change: { kind: "move" as const, to: edit.path, runs: applied.inverse },
        };
      }
      if (change.kind === "lines") {
        const applied = applyRuns(text, change.runs);
        if (applied === null) return yield* changed();
        yield* fs.writeFileString(target, applied.text).pipe(Effect.mapError(failed));
        return { ...edit, change: { kind: "lines" as const, runs: applied.inverse } };
      }
      if (text.replaceAll("\r\n", "\n") !== change.text.replaceAll("\r\n", "\n")) {
        return yield* changed();
      }
      yield* fs.remove(target).pipe(Effect.mapError(failed));
      return { ...edit, change: { ...change, text, kind: "create" as const } };
    });

  const editOfPart = Effect.fn("ReviewOrder.editOfPart")(function* (
    order: ReviewOrderInput,
    id: string,
  ) {
    const { root, ranked } = yield* analyse(order);
    const entry = ranked.find(({ part }) => part.id === id);
    if (!entry || !canUndo(order, entry.part)) {
      return yield* new ReviewPartError({ reason: "not-found" });
    }
    return { root, edit: undoOf(entry.part) };
  });

  const editOfFile = Effect.fn("ReviewOrder.editOfFile")(function* (
    order: ReviewOrderInput,
    { path: name, block }: NonNullable<ReviewUndoPartInput["file"]>,
  ) {
    const { root, files } = yield* readPatch(order);
    const file = files.find((candidate) => candidate.path === name);
    const [source] = file ? (yield* readSources(root, [file], true)).sources : [];
    if (!source || order.sourceKind === "commit" || source.file.symlink || source.partial) {
      return yield* new ReviewPartError({ reason: "not-found" });
    }
    if (block === undefined) return { root, edit: undoFile(source) };
    const run = source.file.runs.flatMap((candidate) => blockOfRun(candidate, block) ?? [])[0];
    if (!run) return yield* new ReviewPartError({ reason: "changed" });
    return {
      root,
      edit: { path: name, symbol: null, change: { kind: "lines", runs: [undoRun(source, run)] } },
    } satisfies { readonly root: string; readonly edit: PartEdit };
  });

  const undo: ReviewOrder["Service"]["undo"] = Effect.fn("ReviewOrder.undo")(function* (input) {
    const { root, edit: wanted } = yield* input.file
      ? editOfFile(input.order, input.file)
      : editOfPart(input.order, input.partId ?? "");
    // Bytes that are not UTF-8 were replaced when Git's old version was read.
    const asked = yield* encodeEdit(wanted).pipe(Effect.mapError(failed));
    if (asked.includes("\uFFFD")) return yield* failed();
    const inverse = yield* write(root, wanted);
    const undoId = `undo-${yield* Clock.currentTimeMillis}-${yield* Random.nextIntBetween(0, 1_000_000)}`;
    const undoneAt = DateTime.formatIso(yield* DateTime.now);
    yield* encodeEdit(inverse).pipe(
      Effect.flatMap(
        (edit) => sql`
          INSERT INTO review_undone_parts (undo_id, root, undone_at, edit_json)
          VALUES (${undoId}, ${root}, ${undoneAt}, ${edit})
        `,
      ),
      // Without a record the person could not take it back, so the file goes back now.
      Effect.tapError(() => write(root, inverse).pipe(Effect.ignore)),
      Effect.mapError(failed),
    );
    yield* sql`
      DELETE FROM review_undone_parts WHERE undo_id IN (
        SELECT undo_id FROM review_undone_parts WHERE root = ${root}
        ORDER BY undone_at DESC LIMIT -1 OFFSET ${MOST_UNDONE}
      )
    `.pipe(Effect.ignore);
    return { undoId };
  }, Effect.uninterruptible);

  const redo: ReviewOrder["Service"]["redo"] = Effect.fn("ReviewOrder.redo")(function* (input) {
    const root = yield* knownRoot(input.cwd);
    const [row] = yield* sql<{ readonly edit: string }>`
      SELECT edit_json AS "edit" FROM review_undone_parts
      WHERE undo_id = ${input.undoId} AND root = ${root}
    `.pipe(Effect.mapError(failed));
    if (!row) return yield* new ReviewPartError({ reason: "not-found" });
    yield* write(root, yield* decodeEdit(row.edit).pipe(Effect.mapError(failed)));
    yield* sql`DELETE FROM review_undone_parts WHERE undo_id = ${input.undoId}`.pipe(
      Effect.mapError(failed),
    );
  }, Effect.uninterruptible);

  return ReviewOrder.of({ get, mark, undo, redo });
});

export const layer = Layer.effect(ReviewOrder, make);

const untrackedFile = (name: string): ChangedFile => ({
  path: name,
  previousPath: null,
  status: "added",
  oldBlob: null,
  newBlob: null,
  binary: false,
  submodule: false,
  modeChanged: false,
  symlink: false,
  executable: false,
  runs: [],
});

const sameLines = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
  a.length === b.length && a.every((line, index) => line === b[index]);

/**
 * The shown block as a run of its own. A view that hides whitespace changes shows only a piece of
 * a run whose other lines differ by spacing.
 */
function blockOfRun(
  run: ChangedFile["runs"][number],
  { newStart, removed, added }: NonNullable<NonNullable<ReviewUndoPartInput["file"]>["block"]>,
): ChangedFile["runs"][number] | null {
  const from = newStart - run.newStart;
  if (from < 0 || !sameLines(run.newLines.slice(from, from + added.length), added)) return null;
  if (from > run.newLines.length) return null;
  for (let old = 0; old + removed.length <= run.oldLines.length; old++) {
    if (sameLines(run.oldLines.slice(old, old + removed.length), removed)) {
      return { oldStart: run.oldStart + old, oldLines: removed, newStart, newLines: added };
    }
  }
  return null;
}

const undoRun = ({ after }: Source, run: ChangedFile["runs"][number]) => ({
  at: run.newStart,
  find: run.newLines,
  put: run.oldLines,
  above: after.lines[run.newStart - 2] ?? null,
  below: after.lines[run.newStart - 1 + run.newLines.length] ?? null,
});

function undoFile(source: Source): PartEdit {
  const { file, before, after } = source;
  const base = { path: file.path, symbol: null };
  const { executable } = file;
  if (file.status === "deleted") {
    return { ...base, change: { kind: "create", text: before.text, executable } };
  }
  if (file.status === "added") {
    return { ...base, change: { kind: "delete", text: after.text, executable } };
  }
  const runs = file.runs.map((run) => undoRun(source, run));
  return file.previousPath === null
    ? { ...base, change: { kind: "lines", runs } }
    : { ...base, change: { kind: "move", to: file.previousPath, runs } };
}

/** Takes the part out of the newer file. A part of a removed or added file takes in all of it. */
function undoOf(part: Part): PartEdit {
  const { file } = part.source;
  const symbol = part.symbol ?? null;
  const added = file.runs.reduce((total, run) => total + run.newLines.length, 0);
  if (file.status === "deleted" || (file.status === "added" && part.additions === added)) {
    return { ...undoFile(part.source), symbol };
  }
  return {
    path: file.path,
    symbol,
    change: { kind: "lines", runs: part.runs.map((run) => undoRun(part.source, run)) },
  };
}
