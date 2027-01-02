// oxlint-disable effecttsgo/node-builtin-import -- the test starts the agent script as a plain process
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";

const SCRIPT = NodeURL.fileURLToPath(new URL("./acp-replay-agent.ts", import.meta.url));
const ping = { kind: "request", method: "ping", params: { text: "right" } };
const TRANSCRIPT = {
  scenario: "respawn",
  entries: [
    { type: "expect_outbound", frame: ping },
    { type: "emit_inbound", frame: { kind: "response", method: "ping", result: {} } },
  ],
};

const SECOND_PROCESS = {
  scenario: "two processes",
  entries: [
    ...TRANSCRIPT.entries,
    { type: "runtime_exit", status: "success" },
    ...TRANSCRIPT.entries,
  ],
};
const request = (id: number, method: string, params: unknown) => ({
  jsonrpc: "2.0",
  id,
  method,
  params,
});

let folder: string;
beforeEach(() => {
  folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "acp-replay-agent-"));
});
afterEach(() => NodeFS.rmSync(folder, { recursive: true }));

function runAgent(text: string, transcript: unknown = TRANSCRIPT, ...later: Array<unknown>) {
  const statusPath = NodePath.join(folder, "status.json");
  const result = NodeChildProcess.spawnSync(
    process.execPath,
    ["--experimental-strip-types", SCRIPT],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        T3_ACP_REPLAY_TRANSCRIPT: Buffer.from(JSON.stringify(transcript)).toString("base64"),
        T3_ACP_REPLAY_STATUS_PATH: statusPath,
      },
      input: [request(1, "ping", { text }), ...later]
        .map((message) => `${JSON.stringify(message)}\n`)
        .join(""),
    },
  );
  return { ...result, state: JSON.parse(NodeFS.readFileSync(statusPath, "utf8")) };
}

describe("acp-replay-agent", () => {
  it("replays a matching exchange", () => {
    const run = runAgent("right");
    expect(run.status).toBe(0);
    expect(run.state).toEqual({ scenario: "respawn", cursor: 2, total: 2 });
  });

  it("keeps a mismatch when a new process gets the right messages", () => {
    const wrong = runAgent("wrong");
    expect(wrong.status).toBe(1);
    expect(wrong.state.failure).toMatchObject({ cursor: 0, actual: { params: { text: "wrong" } } });

    const retry = runAgent("right");
    expect(retry.status).toBe(1);
    expect(retry.stdout).toBe("");
    expect(retry.stderr).toContain("wrong");
    expect(retry.state).toEqual(wrong.state);
  });

  it("answers a close after its recorded exit, and leaves the next process its place", () => {
    const close = request(2, "session/close", { sessionId: "first" });
    const first = runAgent("right", SECOND_PROCESS, close);
    expect(first.status).toBe(0);
    expect(first.stdout).toContain('{"jsonrpc":"2.0","id":2,"result":{}}');
    expect(first.state).toEqual({ scenario: "two processes", cursor: 3, total: 5 });
    expect(runAgent("right", SECOND_PROCESS).state.cursor).toBe(5);
  });

  it("refuses any other message after its recorded exit", () => {
    const late = runAgent("right", SECOND_PROCESS, request(2, "ping", { text: "right" }));
    expect(late.status).toBe(1);
    expect(late.state.failure).toMatchObject({ cursor: 3, actual: { method: "ping" } });
  });
});
