import { EnvironmentId, NodeId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";
import { stoppableWork, type RunningWorkHost } from "./runningWork.ts";

it("targets independently stoppable agents with the chat permission", () => {
  const host: RunningWorkHost = {
    id: EnvironmentId.make("computer"),
    label: "Computer",
    pending: false,
    canStopChat: true,
    canStopTerminal: false,
    work: [
      {
        kind: "subagent",
        threadId: ThreadId.make("chat"),
        subagentId: NodeId.make("stoppable"),
        title: "Review",
        since: "2026-12-30T00:00:00Z",
        canStop: true,
      },
      {
        kind: "subagent",
        threadId: ThreadId.make("chat"),
        subagentId: NodeId.make("unaddressable"),
        title: "Research",
        since: "2026-12-30T00:00:00Z",
        canStop: false,
      },
    ],
  };
  expect(stoppableWork([host])).toEqual([{ environmentId: host.id, entry: host.work?.[0] }]);
  expect(stoppableWork([{ ...host, canStopChat: false, canStopTerminal: true }])).toEqual([]);
});
