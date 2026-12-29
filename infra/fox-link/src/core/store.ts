/** A synchronous SQLite database: a Durable Object's own, or `node:sqlite` on a normal server. */
export interface Store {
  readonly run: <Row = Record<string, unknown>>(
    sql: string,
    ...values: ReadonlyArray<string | number | null>
  ) => ReadonlyArray<Row>;
}
