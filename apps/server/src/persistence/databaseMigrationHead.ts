import * as NodeSqlite from "node:sqlite";

import { BUILD_MIGRATION_HEAD } from "./Migrations.ts";
import { recordedMigrations } from "./recordedMigrations.ts";

/** Highest migration the database holds once this build's startup migrations have run. A newer
 * build may have recorded more than this build knows. Undefined when the database is unreadable. */
export function databaseMigrationHead(databasePath: string): number | undefined {
  const recorded = recordedMigrations(databasePath);
  return recorded === null || "message" in recorded
    ? undefined
    : Math.max(BUILD_MIGRATION_HEAD, ...recorded.map(({ id }) => id));
}

/** Bytes in pages SQLite uses, without the freelist. Undefined when the database cannot be read. */
export function databaseLiveBytes(databasePath: string): number | undefined {
  try {
    const db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
    try {
      const row = db
        .prepare(
          "SELECT (page_count - freelist_count) * page_size AS bytes FROM pragma_page_count, pragma_freelist_count, pragma_page_size",
        )
        .get();
      return row === undefined ? undefined : Number(row.bytes);
    } finally {
      db.close();
    }
  } catch {
    return undefined;
  }
}
