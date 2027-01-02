// An eval script, not server code: it reads files directly.
// oxlint-disable effecttsgo/node-builtin-import
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

/** Goes into `settings`, so that grades of older cases or graders are not taken for new ones. */
export const hashFiles = (files: ReadonlyArray<string>) =>
  files
    .reduce(
      (hash, file) => hash.update(NodeFS.readFileSync(file)).update("\0"),
      NodeCrypto.createHash("sha256"),
    )
    .digest("hex")
    .slice(0, 12);

/** Keeps each answer as it comes. A run started again in the same directory pays only for the rest. */
export const openAnswers = <Row extends object>(options: {
  readonly directory: string;
  readonly settings: Readonly<Record<string, unknown>>;
  readonly keyOf: (row: Row) => string;
}) => {
  const file = NodePath.join(options.directory, "answers.jsonl");
  const settings = JSON.stringify(options.settings);
  const waiting = new Map<string, Array<Row>>();
  let kept = 0;
  NodeFS.mkdirSync(options.directory, { recursive: true });
  const [known, ...lines] = NodeFS.existsSync(file)
    ? NodeFS.readFileSync(file, "utf8").split("\n")
    : [];
  if (known === undefined || known === "") {
    NodeFS.writeFileSync(file, `${settings}\n`);
  } else if (known !== settings) {
    throw new Error(
      `${file} holds answers of another run, or of older cases or graders. Use another directory.`,
    );
  } else {
    // Only a line with its end was written whole.
    for (const line of lines.slice(0, -1)) {
      let row: Row;
      try {
        row = JSON.parse(line) as Row;
      } catch {
        continue;
      }
      if ("error" in row) continue;
      const key = options.keyOf(row);
      waiting.set(key, [...(waiting.get(key) ?? []), row]);
      kept += 1;
    }
    if (lines.at(-1) !== "") NodeFS.appendFileSync(file, "\n");
  }
  return {
    kept,
    take: (key: string) => waiting.get(key)?.shift(),
    add: (row: Row) => NodeFS.appendFileSync(file, `${JSON.stringify(row)}\n`),
  };
};
