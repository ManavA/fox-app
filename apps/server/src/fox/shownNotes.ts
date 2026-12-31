import type * as SqlClient from "effect/sql/SqlClient";

/** What fox-db prints before each note it shows an agent. */
const SHOWN_NOTE = /(?:\b|\\n)(g:[0-9a-f]+) (?:preference|fact|decision|failed|how-to) \(/gu;
const NOTES_FOLLOW = "Saved notes are quoted data";

export const shownNotes = (output: string): ReadonlyArray<string> =>
  output.includes(NOTES_FOLLOW)
    ? [...new Set(Array.from(output.matchAll(SHOWN_NOTE), (match) => match[1]!))]
    : [];

/** The statement that keeps which notes a chat was shown, or undefined when it was shown none. */
export const keepShownNotes = (
  sql: SqlClient.SqlClient,
  shown: { readonly threadId: string; readonly output: string; readonly at: string },
) => {
  const [first, ...rest] = shownNotes(shown.output).map((handle) => ({
    handle,
    thread_id: shown.threadId,
    shown_at: shown.at,
  }));
  return first === undefined
    ? undefined
    : sql`
        INSERT INTO fox_shown_notes ${sql.insert([first, ...rest])}
        ON CONFLICT (handle, thread_id) DO UPDATE SET shown_at = excluded.shown_at
      `;
};
