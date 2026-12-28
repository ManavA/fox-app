import { describe, expect, it } from "vite-plus/test";
import { chatAttentionReason, terminalAttention } from "./attention.logic";

describe("attention reasons", () => {
  it("counts approvals, questions and sign-in, and excludes settled states", () => {
    expect(
      (["approval", "input", "action", "ready", "limited", "offline"] as const).map(
        chatAttentionReason,
      ),
    ).toEqual(["permission", "question", "question", null, null, null]);
  });

  it("keeps native Codex and Claude waiting even when a tab is closed", () => {
    for (const terminalId of [
      "native-codex-00000000-0000-4000-8000-000000000001",
      "native-claude-00000000-0000-4000-8000-000000000002",
    ]) {
      const terminal = {
        terminalId,
        status: "running",
        programStatus: { state: "blocked", kind: "permission" },
      } as const;
      expect(terminalAttention(terminal, 0)?.reason).toBe("permission");
      expect(
        terminalAttention({ ...terminal, programStatus: { state: "blocked", kind: "auth" } }, 0)
          ?.reason,
      ).toBe("auth");
      expect(terminalAttention({ ...terminal, status: "exited" }, 0)).toBeNull();
    }
  });

  it("keeps a failure through reload until it is seen, then returns to zero", () => {
    const terminal = {
      terminalId: "native-codex-00000000-0000-4000-8000-000000000001",
      status: "running",
      finishedCommand: { exitCode: 1, finishedAt: 50 },
    } as const;
    expect(chatAttentionReason("failed")).toBe("failed");
    expect(terminalAttention(terminal, 0)).toEqual({ reason: "failed", failedAt: 50 });
    expect(terminalAttention(terminal, 50)).toBeNull();
    expect(
      terminalAttention({ ...terminal, finishedCommand: { exitCode: 0, finishedAt: 50 } }, 0),
    ).toBeNull();
  });
});
