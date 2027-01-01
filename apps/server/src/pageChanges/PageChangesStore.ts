import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PageChangesRun } from "@t3tools/contracts/pageChanges";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { createAttachmentId } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";

const MAX_RUNS_PER_THREAD = 20;
export const MAX_STORED_BYTES = 200 * 1024 * 1024;

const RunJson = Schema.fromJsonString(PageChangesRun);
const decodeRun = Schema.decodeUnknownOption(RunJson);
const encodeRun = Schema.encodeSync(RunJson);

const pictureIds = (run: PageChangesRun) =>
  run.views.flatMap((view) =>
    [view.before, view.after].flatMap((picture) => picture?.attachmentId ?? []),
  );

interface Row {
  readonly runId: string;
  readonly result: string;
}

/** Results and their pictures. The oldest go first once a chat or this computer holds too many. */
export const makePageChangesStore = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { attachmentsDir } = yield* ServerConfig.ServerConfig;
  const pictureFile = (id: string) => path.join(attachmentsDir, `${id}.png`);

  const removeRows = (rows: ReadonlyArray<Row>) =>
    Effect.forEach(
      rows,
      (row) =>
        Effect.gen(function* () {
          yield* sql`DELETE FROM page_changes WHERE run_id = ${row.runId}`;
          const run = Option.getOrUndefined(decodeRun(row.result));
          if (run === undefined) return;
          yield* Effect.forEach(
            pictureIds(run),
            (id) => fs.remove(pictureFile(id), { force: true }),
            {
              discard: true,
            },
          );
        }),
      { discard: true },
    );

  const savePicture = Effect.fn("PageChanges.savePicture")(function* (
    threadId: ThreadId,
    png: Buffer,
  ) {
    const attachmentId = createAttachmentId(threadId, "png");
    if (attachmentId === null) return null;
    yield* fs.writeFile(pictureFile(attachmentId), png);
    return attachmentId;
  });

  const list = Effect.fn("PageChanges.list")(function* (threadId: ThreadId) {
    const rows = yield* sql<Row>`
      SELECT run_id AS "runId", result_json AS "result" FROM page_changes
      WHERE thread_id = ${threadId} ORDER BY created_at DESC LIMIT ${MAX_RUNS_PER_THREAD}
    `;
    return rows.flatMap((row) => Option.toArray(decodeRun(row.result)));
  });

  const save = Effect.fn("PageChanges.save")(function* (run: PageChangesRun) {
    const previous = yield* sql<Row>`
      SELECT run_id AS "runId", result_json AS "result" FROM page_changes WHERE run_id = ${run.runId}
    `;
    yield* removeRows(previous);
    yield* sql`
      INSERT INTO page_changes (run_id, thread_id, created_at, size_bytes, result_json)
      VALUES (${run.runId}, ${run.threadId}, ${run.comparedAt}, ${run.sizeBytes}, ${encodeRun(run)})
    `;
    const old = yield* sql<Row>`
      SELECT run_id AS "runId", result_json AS "result" FROM (
        SELECT run_id, result_json,
          ROW_NUMBER() OVER (PARTITION BY thread_id ORDER BY created_at DESC) AS place,
          SUM(size_bytes) OVER (ORDER BY created_at DESC, run_id) AS total
        FROM page_changes
      ) WHERE (place > ${MAX_RUNS_PER_THREAD} OR total > ${MAX_STORED_BYTES}) AND run_id <> ${run.runId}
    `;
    yield* removeRows(old);
  });

  const removeThread = Effect.fn("PageChanges.removeThread")(function* (threadId: ThreadId) {
    yield* removeRows(
      yield* sql<Row>`
        SELECT run_id AS "runId", result_json AS "result" FROM page_changes WHERE thread_id = ${threadId}
      `,
    );
  });

  const isAllowed = Effect.fn("PageChanges.isAllowed")(function* (
    projectId: ProjectId,
    command: string,
  ) {
    const rows = yield* sql`
      SELECT 1 FROM page_start_permissions WHERE project_id = ${projectId} AND command = ${command}
    `;
    return rows.length > 0;
  });

  const allow = Effect.fn("PageChanges.allow")(function* (projectId: ProjectId, command: string) {
    yield* sql`
      INSERT INTO page_start_permissions (project_id, command) VALUES (${projectId}, ${command})
      ON CONFLICT (project_id) DO UPDATE SET command = excluded.command
    `;
  });

  const picturePath = (id: string) => pictureFile(id);
  const discard = (ids: ReadonlyArray<string>) =>
    Effect.forEach(ids, (id) => fs.remove(pictureFile(id), { force: true }), { discard: true });

  return { savePicture, picturePath, discard, list, save, removeThread, isAllowed, allow } as const;
});

export type PageChangesStore = Effect.Success<typeof makePageChangesStore>;
