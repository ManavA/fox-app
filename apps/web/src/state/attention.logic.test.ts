import { describe, expect, it } from "vite-plus/test";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  chatAttentionReason,
  orderAttention,
  terminalAttention,
  waitingAbove,
} from "./attention.logic";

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

describe("attention order", () => {
  it("puts the question that holds up most work first, below what only a person can allow", () => {
    const entry = (
      name: string,
      reason: "permission" | "question" | "failed",
      holdsUp: number,
    ) => ({
      item: { name, reason },
      holdsUp,
    });
    expect(
      orderAttention([
        entry("failure", "failed", 9),
        entry("small question", "question", 0),
        entry("big question", "question", 3),
        entry("permission", "permission", 0),
        entry("other small question", "question", 0),
      ]).map(({ name }) => name),
    ).toEqual(["permission", "big question", "small question", "other small question", "failure"]);
  });

  it("counts the chats above that wait, and stops at a side chat or a loop", () => {
    const thread = (
      id: string,
      parent: string | null,
      relationshipToParent: "subagent" | "fork" | null,
    ) => ({
      id: ThreadId.make(id),
      lineage: {
        rootThreadId: ThreadId.make("lead"),
        parentThreadId: parent === null ? null : ThreadId.make(parent),
        relationshipToParent,
      },
    });
    const worker = thread("worker", "helper", "subagent");
    const side = thread("side", "lead", "fork");
    const threads = new Map(
      [thread("lead", null, null), thread("helper", "lead", "subagent"), worker, side].map(
        (one) => [one.id, one] as const,
      ),
    );
    expect(waitingAbove(worker, threads)).toBe(2);
    expect(waitingAbove(side, threads)).toBe(0);
    const loop = thread("a", "b", "subagent");
    expect(
      waitingAbove(loop, new Map([thread("b", "a", "subagent"), loop].map((t) => [t.id, t]))),
    ).toBe(1);
  });
});
