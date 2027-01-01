// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch -- a program of its own, started without the server
import * as NodeChildProcess from "node:child_process";

import { editFile, readFile, say, type Step } from "./exampleSteps.ts";
import { COPIED_PRICES_FILE, followPrices, PRICES_FILE, SHOP_FILE } from "./samplePlanFiles.ts";

/** A server with tools, as the Agent Client Protocol names it. */
export interface ToolServer {
  readonly type?: string;
  readonly name: string;
  readonly url?: string;
  readonly headers?: ReadonlyArray<{ readonly name: string; readonly value: string }>;
}

const SUBMIT = "t3_submit_output";

async function callTool(server: ToolServer, name: string, input: unknown): Promise<void> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    ...Object.fromEntries((server.headers ?? []).map((header) => [header.name, header.value])),
  };
  const post = async (message: object) => {
    const response = await fetch(server.url!, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", ...message }),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`${response.status} ${text}`);
    const session = response.headers.get("mcp-session-id");
    if (session !== null) headers["mcp-session-id"] = session;
    return text;
  };
  await post({
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "fox-example", version: "1" },
    },
  });
  headers["mcp-protocol-version"] = "2025-06-18";
  await post({ method: "notifications/initialized" });
  const answer = await post({
    id: 2,
    method: "tools/call",
    params: { name, arguments: input },
  });
  if (/"isError":\s*true|"error":\s*\{/u.test(answer)) throw new Error(answer);
}

const CHANGED = /`git -C ("(?:[^"\\]|\\.)*") diff ([0-9a-f]{40}) ([0-9a-f]{40})`/u;

/** Carries the change of the prices into the shop, or nothing when the message is no plan. */
export function playPlan(
  { cwd, tools }: { readonly cwd: string; readonly tools: ReadonlyArray<ToolServer> },
  message: string,
): AsyncGenerator<Step> | null {
  const changed = CHANGED.exec(message);
  const server = tools.find(({ url }) => url !== undefined);
  if (changed === null || server === undefined) return null;
  const library = JSON.parse(changed[1]!) as string;
  const git = (folder: string, ...args: ReadonlyArray<string>) =>
    NodeChildProcess.execFileSync("git", ["-C", folder, ...args], { encoding: "utf8" });
  return (async function* () {
    const prices = git(library, "show", `${changed[3]}:${PRICES_FILE}`);
    yield say("Example, a recorded run. I read what changed in the prices.\n\n");
    yield* readFile(PRICES_FILE, prices);
    yield* editFile(cwd, COPIED_PRICES_FILE, () => prices);
    yield* editFile(cwd, SHOP_FILE, followPrices);
    const isChanged = git(cwd, "status", "--porcelain").trim() !== "";
    if (isChanged) {
      git(
        cwd,
        "-c",
        "user.name=Fox",
        "-c",
        "user.email=fox@localhost",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "--quiet",
        "--no-verify",
        "--all",
        "--message",
        "Follow the prices",
      );
    }
    await callTool(server, SUBMIT, {
      json: JSON.stringify({
        outcome: isChanged ? "done" : "nothing-to-do",
        commit: isChanged ? git(cwd, "rev-parse", "HEAD").trim() : null,
        summary: isChanged
          ? "The shop has the new prices and gives each price its currency. This run was recorded."
          : "The shop has these prices already. This run was recorded.",
      }),
    });
    yield say(
      isChanged
        ? "The shop has the new prices file and gives each price its currency.\n\nThis is an example: the text was recorded and no agent worked on it. The commit in this copy is real, and Fox runs the check itself."
        : "The shop has these prices already, so there is nothing to change.\n\nThis is an example: the text was recorded.",
    );
  })();
}
