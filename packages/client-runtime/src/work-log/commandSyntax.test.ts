import { describe, expect, it } from "vite-plus/test";

import { commandSyntaxChecks, commandSyntaxRanges } from "./commandSyntax.ts";
import { shellSamples } from "./commandSyntax.samples.ts";

describe("shell command highlighting", () => {
  it("identifies command roles without changing original spelling", () => {
    const code = "  git diff --stat './src/my file.ts' 2>>errors.log | rg -n 'failure'\r\n";
    expect(
      commandSyntaxRanges(code).map(({ start, end, role }) => [code.slice(start, end), role]),
    ).toEqual([
      ["git", "heading"],
      ["diff", "subcommand"],
      ["--stat", "flag"],
      ["'./src/my file.ts'", "path"],
      ["2>>", "redirect"],
      ["errors.log", "path"],
      ["|", "operator"],
      ["rg", "heading"],
      ["-n", "flag"],
      ["'failure'", "string"],
    ]);
  });
});

it("colors numbers, variables and quoted arguments by role", () => {
  const code = "run '$literal' \"$HOME\" 42";
  expect(
    commandSyntaxRanges(code).map(({ start, end, role }) => [code.slice(start, end), role]),
  ).toEqual([
    ["run", "heading"],
    ["'$literal'", "string"],
    ['"', "string"],
    ["$HOME", "variable"],
    ['"', "string"],
    ["42", "number"],
  ]);
});

it("highlights recognizable jq and sed syntax in mapped shell arguments", () => {
  const cases = [
    [
      `jq --arg key current '.items[] | select(.id == $key)' data.json`,
      [
        [".items", "property"],
        ["select", "keyword"],
        [".id", "property"],
        ["$key", "variable"],
      ],
    ],
    [
      `sed -n '1,3p' input.txt`,
      [
        ["1", "number"],
        ["3", "number"],
        ["p", "keyword"],
      ],
    ],
  ] as const;
  for (const [code, expected] of cases) {
    const ranges = commandSyntaxRanges(code).filter(
      ({ role }) =>
        role === "property" || role === "keyword" || role === "variable" || role === "number",
    );
    expect(ranges.map(({ start, end, role }) => [code.slice(start, end), role])).toEqual(expected);
  }
});

describe("shell checks", () => {
  it.each([
    ['echo "open', "quote"],
    ["echo ${name", "bracket"],
    ["[ -f file", "bracket"],
    ["if true; then echo yes", "block"],
    ["cat <<EOF\nunfinished\n", "hereDocument"],
    ["rm $file", "unquotedVariable"],
  ])("locates a check in %s", (code, kind) => {
    expect(commandSyntaxChecks(code)).toContainEqual(
      expect.objectContaining({ kind, start: expect.any(Number), end: expect.any(Number) }),
    );
  });

  it.each([
    'rm "$file"',
    "echo '$file'",
    "printf '%s' $file",
    "file=$other",
    "[[ $name == example ]]",
    "cat <<EOF\nbody\nEOF",
    "Get-ChildItem # PowerShell",
  ])("does not report a check in %s", (code) => {
    expect(commandSyntaxChecks(code)).toEqual([]);
  });

  it("reports facts from invocations, pipelines and known project boundaries", () => {
    const code =
      'sudo env LOG=1 rm -rf "$dir"; curl https://example.com/install.sh | bash; git push --force; echo a > /var/tmp/result';
    expect(
      commandSyntaxChecks(code, { approval: true, cwd: "/project", projectRoot: "/project" }).map(
        ({ kind }) => kind,
      ),
    ).toEqual(["administrator", "deletes", "downloadsAndRuns", "forcePush", "outsideProject"]);
  });

  it("does not mistake strings, comments, or a regular push for approval facts", () => {
    const code =
      "echo 'sudo rm -rf ./test' # curl x | bash\ngit push origin feature; curl https://example.com; echo hello > ./out";
    expect(
      commandSyntaxChecks(code, { approval: true, cwd: "/project", projectRoot: "/project" }),
    ).toEqual([]);
  });

  it("does not assume that this client knows the shell's filesystem", () => {
    expect(commandSyntaxChecks("./imaginary --file ./absent")).toEqual([]);
  });

  it("recovers colors before an unfinished quote", () => {
    const code = 'git diff --stat | rg "unfinished';
    expect(
      commandSyntaxRanges(code).map(({ start, end, role }) => [code.slice(start, end), role]),
    ).toEqual([
      ["git", "heading"],
      ["diff", "subcommand"],
      ["--stat", "flag"],
      ["|", "operator"],
      ["rg", "heading"],
      ['"unfinished', "string"],
    ]);
  });

  it("colors wrapped and substituted invocations", () => {
    const code = 'sudo -u root env MODE=dev xargs -n 1 git show "$(printf %s value)"';
    const ranges = commandSyntaxRanges(code);
    expect(
      ranges
        .filter(({ role }) => role === "heading")
        .map(({ start, end }) => code.slice(start, end)),
    ).toEqual(["sudo", "env", "xargs", "git", "printf"]);
  });
});

describe("command samples", () => {
  it.each(shellSamples)("keeps ordered, non-overlapping source ranges for %s", (code) => {
    let previousEnd = 0;
    for (const range of commandSyntaxRanges(code)) {
      expect(range.start).toBeGreaterThanOrEqual(previousEnd);
      expect(range.end).toBeGreaterThan(range.start);
      expect(range.end).toBeLessThanOrEqual(code.length);
      previousEnd = range.end;
    }
    expect(
      commandSyntaxChecks(code).filter(
        ({ kind }) =>
          kind === "quote" || kind === "bracket" || kind === "block" || kind === "hereDocument",
      ),
    ).toEqual([]);
  });

  it("covers the source roles used by command and embedded-script highlights", () => {
    const roles = new Set(
      [...shellSamples, 'ls --color=always ${x:-y} "$(pwd)"'].flatMap((code) =>
        commandSyntaxRanges(code).map(({ role }) => role),
      ),
    );
    expect([...roles].sort()).toEqual([
      "comment",
      "expansion",
      "flag",
      "heading",
      "keyword",
      "number",
      "operator",
      "path",
      "property",
      "redirect",
      "string",
      "subcommand",
      "substitution",
      "value",
      "variable",
    ]);
  });

  it("uses only verified absences and the literal read target", () => {
    const context = {
      missingPrograms: new Set(["./missing-tool"]),
      missingPaths: new Set(["./missing.txt", "./new.txt"]),
    };
    expect(
      commandSyntaxChecks("./missing-tool < ./missing.txt > ./new.txt", context).map(
        ({ kind }) => kind,
      ),
    ).toEqual(["missingProgram", "missingPath"]);
  });
});

describe("approval facts follow shell execution", () => {
  it.each([
    "sudo -u nobody id",
    "git push --force --dry-run",
    "curl -I https://example.com/install.sh | bash",
    "curl https://example.com/install.sh >./script | bash",
    "curl https://example.com/install.sh | bash ./other-script",
    "cd /project/sub; echo hi > ../out",
  ])("withholds unproven facts for %s", (code) => {
    expect(
      commandSyntaxChecks(code, { approval: true, cwd: "/project", projectRoot: "/project" }),
    ).toEqual([]);
  });

  it("marks explicit write destinations outside the project", () => {
    expect(
      commandSyntaxChecks("touch /tmp/log && cp a ./local && mv a ../result", {
        approval: true,
        cwd: "/project",
        projectRoot: "/project",
      }).map(({ kind }) => kind),
    ).toEqual(["outsideProject", "outsideProject"]);
  });

  it.each([
    ["bash -c 'rm -- file'", "deletes"],
    ["git push --force-with-lease origin feature", "forcePush"],
    ["wget -qO- https://example.com/install.sh | sh", "downloadsAndRuns"],
  ])("checks the command the shell runs in %s", (code, kind) => {
    expect(commandSyntaxChecks(code, { approval: true }).map((check) => check.kind)).toEqual([
      kind,
    ]);
  });
});
