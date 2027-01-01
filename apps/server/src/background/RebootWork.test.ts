import { ThreadId, RunId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";
import { beginBoot } from "./RebootWork.ts";

const chat = {
  kind: "chat" as const,
  threadId: ThreadId.make("thread"),
  runId: RunId.make("run"),
  title: "Review changes",
  runtimeMode: "full-access" as const,
  interactionMode: "default" as const,
};

describe("work interrupted by a reboot", () => {
  it("offers saved work after a host reboot and keeps it through a server restart", () => {
    const saved = { bootId: "old", saved: [chat], pending: [] };
    expect(beginBoot("old", saved)).toEqual({ bootId: "old", saved: [], pending: [] });
    const rebooted = beginBoot("new", saved);
    expect(rebooted).toEqual({ bootId: "new", saved: [], pending: [chat] });
    expect(beginBoot("new", rebooted)).toEqual(rebooted);
  });

  it("retains unhandled work across another reboot and uses the most recent run", () => {
    const latest = { ...chat, runId: RunId.make("latest") };
    expect(beginBoot("new", { bootId: "old", saved: [latest], pending: [chat] })).toEqual({
      bootId: "new",
      saved: [],
      pending: [latest],
    });
  });
});
