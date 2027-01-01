import { unquoteGitPatchPath } from "@t3tools/shared/gitPatchPath";

/** Lines that changed together. Line numbers start at one; an empty side names the line before it. */
export interface ChangedRun {
  readonly oldStart: number;
  readonly oldLines: ReadonlyArray<string>;
  readonly newStart: number;
  readonly newLines: ReadonlyArray<string>;
}

export interface ChangedFile {
  readonly path: string;
  readonly previousPath: string | null;
  readonly status: "added" | "deleted" | "changed";
  readonly oldBlob: string | null;
  readonly newBlob: string | null;
  readonly binary: boolean;
  readonly submodule: boolean;
  readonly modeChanged: boolean;
  readonly symlink: boolean;
  readonly executable: boolean;
  readonly runs: ReadonlyArray<ChangedRun>;
}

const headerPath = (token: string) => {
  const path = unquoteGitPatchPath(token.replace(/\t$/, ""));
  return path === "/dev/null" ? null : path.replace(/^[a-z]\//, "");
};

/** Reads what `git diff` prints. */
export function parsePatch(patch: string): ReadonlyArray<ChangedFile> {
  const lines = patch.replaceAll("\r\n", "\n").split("\n");
  const files: Array<ChangedFile> = [];
  let at = 0;
  while (at < lines.length) {
    if (!lines[at]!.startsWith("diff --git ")) {
      at++;
      continue;
    }
    const heading = lines[at]!;
    at++;
    let oldPath: string | null | undefined;
    let newPath: string | null | undefined;
    let status: ChangedFile["status"] = "changed";
    let oldBlob: string | null = null;
    let newBlob: string | null = null;
    let binary = false;
    let submodule = false;
    let modeChanged = false;
    let symlink = false;
    let executable = false;
    const runs: Array<ChangedRun> = [];
    for (; at < lines.length && !lines[at]!.startsWith("diff --git ");) {
      const line = lines[at]!;
      if (line.startsWith("@@ ")) {
        const [, oldText, oldCount, newText, newCount] =
          /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line) ?? [];
        let oldLeft = Number(oldCount ?? 1);
        let newLeft = Number(newCount ?? 1);
        let oldLine = Number(oldText) + (oldLeft === 0 ? 1 : 0);
        let newLine = Number(newText) + (newLeft === 0 ? 1 : 0);
        let run: {
          oldStart: number;
          oldLines: string[];
          newStart: number;
          newLines: string[];
        } | null = null;
        at++;
        while (at < lines.length && (oldLeft > 0 || newLeft > 0)) {
          const row = lines[at]!;
          if (row.startsWith("\\")) {
            at++;
            continue;
          }
          const mark = row[0] ?? " ";
          if (mark === " ") {
            if (run) runs.push(run);
            run = null;
            oldLine++;
            newLine++;
            oldLeft--;
            newLeft--;
          } else {
            run ??= { oldStart: oldLine, oldLines: [], newStart: newLine, newLines: [] };
            if (mark === "-") {
              run.oldLines.push(row.slice(1));
              oldLine++;
              oldLeft--;
            } else if (mark === "+") {
              run.newLines.push(row.slice(1));
              newLine++;
              newLeft--;
            } else break;
          }
          at++;
        }
        if (run) runs.push(run);
        continue;
      }
      if (line.startsWith("--- ")) oldPath = headerPath(line.slice(4));
      else if (line.startsWith("+++ ")) newPath = headerPath(line.slice(4));
      else if (line.startsWith("rename from ")) oldPath = unquoteGitPatchPath(line.slice(12));
      else if (line.startsWith("rename to ")) newPath = unquoteGitPatchPath(line.slice(10));
      else if (line.startsWith("copy from ")) oldPath = undefined;
      else if (line.startsWith("copy to ")) newPath = unquoteGitPatchPath(line.slice(8));
      else if (line.startsWith("new file mode ")) status = "added";
      else if (line.startsWith("deleted file mode ")) status = "deleted";
      else if (line.startsWith("new mode ")) modeChanged = true;
      else if (line.startsWith("Binary files ") || line.startsWith("GIT binary patch"))
        binary = true;
      else if (line.startsWith("index ")) {
        const [, before, after] = /^index ([\da-f]+)\.\.([\da-f]+)/.exec(line) ?? [];
        oldBlob = before === undefined || /^0+$/.test(before) ? null : before;
        newBlob = after === undefined || /^0+$/.test(after) ? null : after;
      }
      if (/ 160000$/.test(line)) submodule = true;
      if (/ 120000$/.test(line)) symlink = true;
      if (/ 100755$/.test(line)) executable = true;
      at++;
    }
    const named = headingPath(heading);
    const path = newPath ?? (status === "deleted" ? oldPath : undefined) ?? named;
    if (!path) continue;
    files.push({
      path,
      previousPath: oldPath && oldPath !== path ? oldPath : null,
      status,
      oldBlob,
      newBlob,
      binary,
      submodule,
      modeChanged,
      symlink,
      executable,
      runs,
    });
  }
  return files;
}

/** Only an entry without content lines needs this: both names are the same there. */
function headingPath(heading: string): string | null {
  const names = heading.slice("diff --git ".length);
  if (names.startsWith('"')) return headerPath(/^"(?:[^"\\]|\\.)*"/.exec(names)?.[0] ?? "");
  const half = names.slice(0, (names.length - 1) / 2);
  return headerPath(half);
}
