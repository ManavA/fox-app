import { RunId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";
import { deriveTurnProofs, recordedCheckKind } from "./turnProof.ts";

const runId = RunId.make("one");
const diff = {
  runId,
  status: "ready" as const,
  files: [{ path: "src/view.tsx", kind: "modified", additions: 4, deletions: 2 }],
  assistantMessageId: null,
  completedAt: "2026-12-27T12:03:00Z",
};

describe("turn proof", () => {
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
      result: "failed",
      totals: { files: 1, additions: 4, deletions: 2 },
      visual: true,
      checks: [
        { kind: "tests", exitCode: 0 },
        { kind: "types", exitCode: 2 },
      ],
    });
  });

  it("reports no checks without a recorded exit and omits unchanged turns", () => {
    expect(deriveTurnProofs([diff], []).get(runId)?.result).toBe("none");
    expect(deriveTurnProofs([{ ...diff, files: [] }], []).size).toBe(0);
  });

  it("does not claim no checks ran when a turn's recorded work was omitted", () => {
    expect(deriveTurnProofs([diff], [], { partialRuns: new Set([runId]) }).get(runId)?.result).toBe(
      "incomplete",
    );
  });

  it("recognizes check commands without counting arguments, scripts read from disk or echoed claims", () => {
    expect(recordedCheckKind("/bin/bash -lc 'cd app && npm run typecheck'")).toBe("types");
    expect(recordedCheckKind("echo 'npm test'")).toBeNull();
    expect(recordedCheckKind("rg test package.json")).toBeNull();
    expect(recordedCheckKind("npm test || true")).toBeNull();
    expect(recordedCheckKind("cat test && npm test")).toBeNull();
    expect(recordedCheckKind("vitest list")).toBeNull();
    expect(recordedCheckKind("jest --listTests")).toBeNull();
    expect(recordedCheckKind("pytest --collect-only")).toBeNull();
    expect(recordedCheckKind("playwright install")).toBeNull();
    expect(recordedCheckKind("tsc --showConfig")).toBeNull();
    expect(recordedCheckKind("npm test -- --help")).toBeNull();
    expect(recordedCheckKind("npx playwright test")).toBe("tests");
    expect(recordedCheckKind("cargo clippy")).toBe("lint");
  });
});
