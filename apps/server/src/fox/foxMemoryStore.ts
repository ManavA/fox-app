import * as NodeSqlite from "node:sqlite";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import type { FoxEntry, FoxReadInput, FoxReadResult } from "@t3tools/contracts/fox";

const PAGE_SIZE = 25;

export function readFoxMemory(
  storePath: string,
  root: string,
  input: FoxReadInput,
  gitDir?: string,
  commonDir?: string,
): FoxReadResult {
  using db = new NodeSqlite.DatabaseSync(storePath, { readOnly: true });
  // A linked checkout can have its own index. Otherwise FoxDB uses the common Git directory.
  const project =
    (gitDir !== undefined && commonDir !== undefined
      ? db
          .prepare(`
        SELECT id FROM project WHERE git_common_dir IN (?, ?)
        ORDER BY git_common_dir = ? DESC LIMIT 1
      `)
          .get(gitDir, commonDir, gitDir)
      : undefined) ?? db.prepare("SELECT id FROM project WHERE root = ?").get(root);
  if (typeof project?.id !== "number") return { entries: [], nextCursor: null };
  const scope = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'claude_import_scope'")
    .get();
  const rows = db
    .prepare(`
    SELECT n.id, n.name, n.source, n.updated_at, n.meta
    FROM node n
    WHERE n.kind = 'memory' AND json_valid(n.meta)
      AND (
        (n.source = 'note' AND (
          n.project_id = ?
          OR (json_extract(n.meta, '$.scope') = 'global'
            AND n.project_id IN (SELECT id FROM project WHERE name = '~global'))
        ) AND (json_extract(n.meta, '$.durable') IS NOT 1
          OR json_type(n.meta, '$.person') IN ('true', 'false')))
        ${
          scope
            ? `OR (n.source = 'import' AND EXISTS (
          SELECT 1 FROM claude_import_scope
          WHERE project_id = ? AND tag = json_extract(n.meta, '$.claude_project')
        ))`
            : ""
        }
      )
      AND NOT EXISTS (
        SELECT 1 FROM meta WHERE k IN ('memory:show:0', 'memory:show:' || ?) AND v = 0
      )
    ORDER BY n.updated_at DESC, n.id DESC
  `)
    .iterate(...(scope ? [project.id, project.id, project.id] : [project.id, project.id]));

  const terms = input.query?.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
  const entries: FoxEntry[] = [];
  const cursor = input.reference === undefined ? (input.cursor ?? 0) : 0;
  let skipped = 0;
  for (const row of rows) {
    if (typeof row.id !== "number" || typeof row.meta !== "string") continue;
    const handle = `g:${row.id.toString(16)}`;
    if (input.reference !== undefined && input.reference !== handle) continue;
    const note: { text?: unknown; kind?: unknown; confirmed_at?: unknown; ts?: unknown } =
      JSON.parse(row.meta);
    if (typeof note.text !== "string") continue;
    const name = typeof row.name === "string" ? row.name : "";
    const searchable = `${name}\n${note.text}`.toLowerCase();
    if (!terms.every((term) => searchable.includes(term))) continue;
    if (skipped < cursor) {
      skipped++;
      continue;
    }
    if (entries.length === PAGE_SIZE) return { entries, nextCursor: cursor + PAGE_SIZE };
    const time = note.confirmed_at ?? note.ts ?? row.updated_at;
    const at =
      typeof time === "number"
        ? Option.map(DateTime.make(time * 1000), DateTime.formatIso)
        : Option.none();
    entries.push({
      handle,
      kind: typeof note.kind === "string" ? note.kind : row.source === "import" ? "import" : "fact",
      at: Option.getOrNull(at),
      author: null,
      title: name || note.text.split("\n", 1)[0] || "",
      body: note.text,
      topic: null,
      claimedBy: null,
      parent: null,
    });
    if (input.reference !== undefined) break;
  }
  return { entries, nextCursor: null };
}
