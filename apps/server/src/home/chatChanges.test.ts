import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { ownFiles, type TurnPeer } from "./chatChanges.ts";

const peer = (over: Partial<TurnPeer> = {}): TurnPeer => ({
  threadId: ThreadId.make("other"),
  title: "Other",
  edits: new Set(),
  commands: false,
  changed: null,
  outside: new Set(),
  ...over,
});
const own = (over: Partial<Parameters<typeof ownFiles>[0]>) =>
  Object.fromEntries(
    [
      ...ownFiles({
        changed: ["a.ts"],
        edits: new Set(),
        commands: false,
        peers: [],
        ...over,
      }),
    ].map(([file, chats]) => [file, chats.map(({ title }) => title)]),
  );

describe("whose change it is", () => {
  it("gives a chat alone in the folder all that its turn changed", () => {
    expect(own({ commands: true })).toEqual({ "a.ts": [] });
  });
  it("leaves another chat's edit out of a chat that only read", () => {
    expect(own({ peers: [peer({ edits: new Set(["a.ts"]) })] })).toEqual({});
    expect(own({ peers: [peer({ commands: true })] })).toEqual({});
  });
  it("shows a file both edited in both", () => {
    expect(own({ edits: new Set(["a.ts"]), peers: [peer({ edits: new Set(["a.ts"]) })] })).toEqual({
      "a.ts": ["Other"],
    });
  });
  it("says so when a command of either could have changed the file", () => {
    expect(own({ commands: true, peers: [peer({ commands: true })] })).toEqual({
      "a.ts": ["Other"],
    });
  });
  it("uses the time before the other chat began", () => {
    expect(
      own({
        commands: true,
        peers: [peer({ edits: new Set(["a.ts"]), outside: new Set(["a.ts"]) })],
      }),
    ).toEqual({ "a.ts": ["Other"] });
  });
  it("ignores a chat whose own snapshots do not hold the file", () => {
    expect(
      own({ commands: true, peers: [peer({ commands: true, changed: new Set(["b.ts"]) })] }),
    ).toEqual({ "a.ts": [] });
  });
});
