import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import { RunId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import { deriveRecordedTurnProofs, deriveTurnProofs, recordedCheckKind } from "./turnProof.ts";

const runId = RunId.make("one");
const diff = {
  runId,
  status: "ready" as const,
  files: [{ path: "src/view.tsx", kind: "modified", additions: 4, deletions: 2 }],
  assistantMessageId: null,
  completedAt: "2026-12-27T12:03:00Z",
};

describe("turn proof", () => {
  const at = (minute: string) => DateTime.makeUnsafe(`2026-12-27T12:${minute}:00Z`);
  const checkout = "/project";
  const summary = { ...diff, checkout };
  const recorded = (
    patch: Partial<
      Extract<OrchestrationV2ProjectedTurnItem["item"], { type: "command_execution" }>
    > = {},
  ): OrchestrationV2ProjectedTurnItem =>
    ({
      visibility: "local",
      item: {
        type: "command_execution",
        id: "command",
        runId,
        input: "vp test",
        cwd: checkout,
        exitCode: 0,
        startedAt: at("01"),
        completedAt: at("02"),
        ...patch,
      },
    }) as OrchestrationV2ProjectedTurnItem;
  const change = (minute: string) =>
    ({
      visibility: "local",
      item: {
        type: "file_change",
        runId,
        status: "completed",
        fileName: "src/view.tsx",
        completedAt: at(minute),
      },
    }) as OrchestrationV2ProjectedTurnItem;

  const edit = {
    visibility: "local",
    item: {
      type: "file_change",
      runId,
      status: "completed",
      fileName: "src/view.tsx",
      additions: 4,
      deletions: 2,
      completedAt: DateTime.makeUnsafe("2026-12-27T11:59:00Z"),
    },
  } as OrchestrationV2ProjectedTurnItem;
  const proofWithEdit = (
    summaries: Parameters<typeof deriveRecordedTurnProofs>[0],
    items: Parameters<typeof deriveRecordedTurnProofs>[1],
  ) => deriveRecordedTurnProofs(summaries, [edit, ...items]);

  it("omits changes reported after the turn checkpoint", () => {
    expect(deriveRecordedTurnProofs([summary], [change("04")]).has(runId)).toBe(false);
  });

  it("counts the files that Changes counts, those of a command included", () => {
    const mixed = {
      ...summary,
      files: [
        { ...summary.files[0]!, additions: 19 },
        { path: "other.js", kind: "modified", additions: 10, deletions: 0 },
      ],
    };
    expect(deriveRecordedTurnProofs([mixed], [edit]).get(runId)).toMatchObject({
      totals: { files: 2, additions: 29, deletions: 2 },
      files: [{ path: "src/view.tsx" }, { path: "other.js" }],
    });
    expect(deriveRecordedTurnProofs([mixed], []).has(runId)).toBe(false);
  });

  it.each([
    "vp test",
    "npm test",
    "node --test",
    "node --experimental-strip-types --test",
    "bun test",
    "pytest",
    "cargo test",
    "swift test",
    "tsc --noEmit",
  ])("verifies %s from the checkout after the last edit", (input) => {
    expect(proofWithEdit([summary], [change("00"), recorded({ input })]).get(runId)?.result).toBe(
      "passed",
    );
  });

  it("uses the exit code and does not certify a command that started before the last edit", () => {
    const command = recorded({ exitCode: 2 });
    expect(proofWithEdit([summary], [change("00"), command]).get(runId)?.result).toBe("failed");
    expect(proofWithEdit([summary], [command, change("02")]).get(runId)?.result).toBe(
      "beforeChange",
    );
  });

  it.each([
    { cwd: "/project-other" },
    { cwd: "/project/../other" },
    { cwd: undefined },
    { input: "/bin/bash -lc 'cd ../other && npm test'" },
    { input: "npm --prefix ../other test" },
    { input: "make test -C.." },
    { input: "cargo test --manifest-path ../other/Cargo.toml" },
    { input: "swift test --package-path=../other" },
    { input: "pytest ../other" },
    { input: "tsc --noEmit -p ../other" },
    { input: "npm test | cat" },
    { input: "npm test || true" },
    { input: "npm test --if-present" },
  ])("does not verify an ambiguous command %j", (patch) => {
    expect(proofWithEdit([summary], [recorded(patch)]).get(runId)?.result).toBe("incomplete");
  });

  it.each([
    "touch src/view.tsx",
    "python edit.py",
    "npm run generate",
    "tsc",
    'vitest "-u"',
    "echo changed > /tmp/../project/slug.js",
    "echo changed > /./project/slug.js",
    "cd /./project && echo changed > slug.js",
  ])("invalidates passing checks before a later shell command: %s", (input) => {
    const after = recorded({
      id: TurnItemId.make("later"),
      input,
      startedAt: at("02"),
      completedAt: at("03"),
    });
    expect(proofWithEdit([summary], [recorded(), after]).get(runId)?.result).toBe("beforeChange");
  });

  it.each([
    "git status --short",
    "ls",
    "cat package.json",
    "git status && pwd",
    "/bin/sh -lc 'cd /project && git status --short'",
  ])("preserves passing tests after %s", (input) => {
    const after = recorded({
      id: TurnItemId.make("inspect"),
      input,
      startedAt: at("02"),
      completedAt: at("03"),
    });
    expect(proofWithEdit([summary], [recorded(), after]).get(runId)?.result).toBe("passed");
  });

  it("keeps a passing retest after a failed create-and-test call and empty proof commands", () => {
    const commands = [
      recorded({
        id: TurnItemId.make("red"),
        input: "cat > slug.test.js <<'EOF'\nassert(false);\nEOF\nnode --test slug.test.js",
        exitCode: 1,
        startedAt: at("00"),
        completedAt: at("01"),
      }),
      recorded({
        id: TurnItemId.make("edit"),
        input: "cat > slug.js <<'EOF'\nexport const slug = 'ok';\nEOF",
        startedAt: at("01"),
        completedAt: at("02"),
      }),
      recorded({
        id: TurnItemId.make("green"),
        input: "node --test slug.test.js && git diff --check",
        startedAt: at("03"),
        completedAt: at("04"),
      }),
      recorded({
        id: TurnItemId.make("ready"),
        input: "fox ready",
        exitCode: 5,
        startedAt: at("04"),
        completedAt: at("05"),
      }),
      recorded({
        id: TurnItemId.make("empty"),
        input: "fox tests diff --run",
        exitCode: 5,
        startedAt: at("05"),
        completedAt: at("06"),
      }),
    ];
    const lateChange = {
      ...change("02"),
      item: { ...change("02").item, type: "file_change", fileName: "slug.js", startedAt: at("01") },
    } as OrchestrationV2ProjectedTurnItem;
    const proof = proofWithEdit(
      [{ ...summary, completedAt: "2026-12-27T12:06:00Z" }],
      [...commands, lateChange],
    ).get(runId);
    expect(proof?.result).toBe("passed");
    expect(proof?.checks.find((check) => check.id === "red")?.kind).toBe("tests");
  });

  it.each([
    "wc -c < slug.js",
    "git status > /tmp/status.txt",
    "cat < slug.js >/dev/null",
    "printf ok > '/tmp/out'",
  ])("keeps late-reported checks after %s", (input) => {
    const check = recorded({
      input: "node --test slug.test.js",
      startedAt: at("02"),
      completedAt: at("04"),
    });
    const inspect = recorded({
      id: TurnItemId.make("inspect"),
      input,
      startedAt: at("03"),
      completedAt: at("05"),
    });
    expect(proofWithEdit([summary], [check, inspect]).get(runId)?.result).toBe("passed");
    expect(
      proofWithEdit(
        [summary],
        [
          check,
          {
            ...inspect,
            item: { ...inspect.item, input: "cat slug.js > copy.js" },
          } as OrchestrationV2ProjectedTurnItem,
        ],
      ).get(runId)?.result,
    ).toBe("beforeChange");
  });

  it("verifies a guarded heredoc followed by a passing test and rejects a subsequent same-file edit", () => {
    const check = recorded({
      input: "cat > slug.js <<'EOF' && node --test slug.test.js\nexport const slug = 'ok';\nEOF",
    });
    expect(proofWithEdit([summary], [check]).get(runId)?.result).toBe("passed");
    const laterEdit = {
      ...change("04"),
      item: { ...change("04").item, type: "file_change", fileName: "slug.js", startedAt: at("03") },
    } as OrchestrationV2ProjectedTurnItem;
    expect(proofWithEdit([summary], [check, laterEdit]).get(runId)?.result).toBe("beforeChange");
  });

  it("keeps a failing test separate from passing lint and type checks", () => {
    const checks = [
      recorded({ exitCode: 1 }),
      recorded({
        id: TurnItemId.make("lint"),
        input: "npm run lint",
        startedAt: at("02"),
        completedAt: at("03"),
      }),
      recorded({
        id: TurnItemId.make("types"),
        input: "tsc --noEmit",
        startedAt: at("02"),
        completedAt: at("03"),
      }),
    ];
    expect(proofWithEdit([summary], checks).get(runId)).toMatchObject({
      result: "failed",
      checks: [
        { kind: "tests", result: "failed" },
        { kind: "lint", result: "passed" },
        { kind: "types", result: "passed" },
      ],
    });
  });

  it("keeps an unreported test result visible after passing lint", () => {
    const lint = recorded({
      id: TurnItemId.make("lint"),
      input: "npm run lint",
      startedAt: at("02"),
      completedAt: at("03"),
    });
    expect(
      proofWithEdit([summary], [recorded({ exitCode: undefined }), lint]).get(runId),
    ).toMatchObject({
      result: "incomplete",
      checks: [{ kind: "lint", result: "passed" }],
    });
  });

  it("does not count a test before a heredoc write inside one shell invocation", () => {
    const command = recorded({
      input: "npm test\ncat > slug.js <<'EOF'\nexport const slug = 'new' && 'slug';\nEOF\nnpm test",
      exitCode: 1,
    });
    expect(proofWithEdit([summary], [command]).get(runId)?.result).toBe("beforeChange");
  });

  it("does not verify a checkout while a later shell edit is still running", () => {
    const writer = recorded({
      id: TurnItemId.make("writer"),
      input: "python edit.py",
      startedAt: at("02"),
      completedAt: at("04"),
    });
    expect(proofWithEdit([summary], [recorded(), writer]).get(runId)?.result).toBe("beforeChange");
  });

  it.each(["touch src/view.tsx", "ls", "cargo test --no-run"])(
    "reports no checks for %s",
    (input) => {
      expect(proofWithEdit([summary], [recorded({ input })]).get(runId)?.result).toBe("none");
    },
  );

  it.each([
    ["npm test && git diff --check", 0, "passed"],
    ["npm test && git diff --check", 1, "incomplete"],
    ["cat x; npm test", 0, "incomplete"],
    ["npm test | cat", 0, "incomplete"],
    ["npm test && touch x", 0, "incomplete"],
  ] as const)("uses only certain compound outcomes for %s (%i)", (input, exitCode, result) => {
    expect(proofWithEdit([summary], [recorded({ input, exitCode })]).get(runId)?.result).toBe(
      result,
    );
  });

  it("keeps valid evidence after a read-only command", () => {
    const after = recorded({
      id: TurnItemId.make("later"),
      input: "git diff --check",
      startedAt: at("02"),
      completedAt: at("03"),
    });
    expect(proofWithEdit([summary], [recorded(), after]).get(runId)?.result).toBe("passed");
  });

  it("shows a script exit code without calling it a check", () => {
    const proof = proofWithEdit([summary], [recorded({ input: "node test.ts" })]).get(runId);
    expect(proof).toMatchObject({
      result: "incomplete",
      checks: [{ kind: null, command: "node test.ts", exitCode: 0, result: "incomplete" }],
    });
  });

  it("does not verify changes another agent made in the same checkout after the check began", () => {
    const shared = { ...summary, sharedCheckoutChangedAt: "2026-12-27T12:02:00Z" };
    expect(proofWithEdit([shared], [recorded()]).has(runId)).toBe(false);
  });

  it("uses checkpoint edits and recorded exit codes for the same turn", () => {
    const proofs = deriveTurnProofs(
      [diff],
      [
        { id: "tests", runId, command: "npx vp test run view.test.ts", exitCode: 0 },
        { id: "types", runId, command: "npx vp check", exitCode: 2 },
        { id: "lint", runId, command: "npm run lint" },
        {
          id: "build",
          runId,
          command: "npm run build",
          exitCode: 0,
          completedAt: "2026-12-27T12:04:00Z",
        },
        { id: "other", runId: RunId.make("other"), command: "npm test", exitCode: 1 },
      ],
    );
    expect(proofs.get(runId)).toMatchObject({
      result: "incomplete",
      totals: { files: 1, additions: 4, deletions: 2 },
      visual: true,
      checks: [
        { kind: "tests", exitCode: 0 },
        { kind: "types", exitCode: 2 },
      ],
    });
  });

  it.each(["/bin/bash -lc 'cd ../sibling && npm test'", "npm test"])(
    "does not verify the edited checkout from a command alone: %s",
    (command) => {
      const proof = deriveTurnProofs(
        [diff],
        [
          {
            id: "tests",
            runId,
            command,
            exitCode: 0,
            completedAt: "2026-12-27T12:01:00Z",
          },
        ],
      ).get(runId);
      expect(proof?.result).toBe("incomplete");
      expect(proof?.checks).toMatchObject([{ command, exitCode: 0 }]);
    },
  );

  it("distinguishes an unknown exit from no command and omits unchanged turns", () => {
    expect(proofWithEdit([summary], [recorded({ exitCode: undefined })]).get(runId)?.result).toBe(
      "incomplete",
    );
    expect(deriveTurnProofs([diff], []).get(runId)?.result).toBe("none");
    expect(deriveTurnProofs([{ ...diff, files: [] }], []).size).toBe(0);
  });

  it("does not count a successful optional npm invocation as a test run", () => {
    expect(
      deriveTurnProofs(
        [diff],
        [
          {
            id: "optional",
            runId,
            command: "npm run test --if-present",
            exitCode: 0,
          },
        ],
      ).get(runId),
    ).toMatchObject({ result: "incomplete", checks: [{ kind: null, exitCode: 0 }] });
  });

  it("does not claim no checks ran when a turn's recorded work was omitted", () => {
    expect(deriveTurnProofs([diff], [], { partialRuns: new Set([runId]) }).get(runId)?.result).toBe(
      "incomplete",
    );
  });

  it("reuses a settled proof through unrelated streaming activity and updates it for new evidence", () => {
    const settled = proofWithEdit([summary], []).get(runId);
    const streaming = {
      visibility: "local",
      item: { type: "assistant_message", runId: RunId.make("active"), streaming: true },
    } as OrchestrationV2ProjectedTurnItem;
    expect(proofWithEdit([summary], [streaming]).get(runId)).toBe(settled);
    const folded = {
      visibility: "local",
      item: {
        type: "assistant_message",
        runId,
        deferredWork: { cursor: "fold", itemCount: 1, lastOrdinal: 1 },
      },
    } as OrchestrationV2ProjectedTurnItem;
    expect(proofWithEdit([summary], [streaming, folded]).get(runId)?.result).toBe("incomplete");
  });

  it("recognizes check commands without counting arguments, scripts read from disk or echoed claims", () => {
    expect(recordedCheckKind("/bin/bash -lc 'cd app && npm run typecheck'")).toBe("types");
    expect(recordedCheckKind("echo 'npm test'")).toBeNull();
    expect(recordedCheckKind("rg test package.json")).toBeNull();
    expect(recordedCheckKind("node script.mjs --test")).toBeNull();
    expect(recordedCheckKind("node -- --test")).toBeNull();
    expect(recordedCheckKind("npm test || true")).toBeNull();
    expect(recordedCheckKind("cat test && npm test")).toBe("tests");
    expect(recordedCheckKind("cargo test --no-run")).toBeNull();
    expect(recordedCheckKind("vitest list")).toBeNull();
    expect(recordedCheckKind("jest --listTests")).toBeNull();
    expect(recordedCheckKind("pytest --collectonly")).toBeNull();
    expect(recordedCheckKind("make test -n")).toBeNull();
    expect(recordedCheckKind("make test --just-print")).toBeNull();
    expect(recordedCheckKind("swift check")).toBeNull();
    expect(recordedCheckKind("pytest --collect-only")).toBeNull();
    expect(recordedCheckKind("playwright install")).toBeNull();
    expect(recordedCheckKind("tsc --showConfig")).toBeNull();
    expect(recordedCheckKind("npm test -- --help")).toBeNull();
    expect(recordedCheckKind("npx playwright test")).toBe("tests");
    expect(recordedCheckKind("cargo clippy")).toBe("lint");
  });
});

it("recognizes Node's test summary from an npm script", () => {
  const command = {
    id: "node-test",
    runId,
    command: "npm --silent test",
    cwd: "/project",
    startedAt: "2026-12-27T12:01:00Z",
    completedAt: "2026-12-27T12:02:00Z",
    output: "TAP version 13\n# tests 2\n# pass 2\n# fail 0",
  };
  const summary = { ...diff, checkout: "/project" };
  expect(deriveTurnProofs([summary], [{ ...command, exitCode: 0 }]).get(runId)?.result).toBe(
    "passed",
  );
  expect(deriveTurnProofs([summary], [{ ...command, exitCode: 1 }]).get(runId)?.result).toBe(
    "failed",
  );
  const mixed = {
    ...command,
    output: "# tests 1\n# pass 0\n# fail 1\n" + command.output,
    exitCode: 0,
  };
  expect(deriveTurnProofs([summary], [mixed]).get(runId)?.result).toBe("failed");
});
