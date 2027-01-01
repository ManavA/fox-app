// oxlint-disable effecttsgo/node-builtin-import -- a program of its own, started without the server
import * as NodeChildProcess from "node:child_process";
import * as NodeReadline from "node:readline";

import { editFile, readFile, say, type Step } from "./exampleSteps.ts";
import { COPIED_PRICES_FILE, followPrices, PRICES_FILE, SHOP_FILE } from "./samplePlanFiles.ts";

/** A server with tools, as the Agent Client Protocol names it. */
export interface ToolServer {
  readonly name: string;
  readonly command?: string;
  readonly args?: ReadonlyArray<string>;
  readonly env?: ReadonlyArray<{ readonly name: string; readonly value: string }>;
}

const FOX_TOOLS = "t3-code";
const SUBMIT = "t3_submit_output";

interface Answer {
  readonly id?: number;
  readonly error?: unknown;
  readonly result?: { readonly isError?: boolean };
}

/** Starts the tool server, calls one tool and ends it. */
async function callTool(server: ToolServer, name: string, input: unknown): Promise<void> {
  const child = NodeChildProcess.spawn(server.command!, server.args ?? [], {
    env: {
      ...process.env,
      ...Object.fromEntries((server.env ?? []).map((entry) => [entry.name, entry.value])),
    },
    stdio: ["pipe", "pipe", "ignore"],
  });
  const send = (message: object) =>
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  try {
    send({
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "fox-example", version: "1" },
      },
    });
    for await (const line of NodeReadline.createInterface({ input: child.stdout })) {
      const answer = JSON.parse(line) as Answer;
      if (answer.id === 1) {
        send({ method: "notifications/initialized" });
        send({ id: 2, method: "tools/call", params: { name, arguments: input } });
      }
      if (answer.id !== 2) continue;
      if (answer.error !== undefined || answer.result?.isError === true) throw new Error(line);
      return;
    }
    throw new Error("The tools of Fox ended early.");
  } finally {
    child.kill();
  }
}

/** The command for the change, or for the whole library when its history is new. */
const CHANGED = /`git -C ("(?:[^"\\]|\\.)*") (?:diff [0-9a-f]{40} |show )([0-9a-f]{40})\b/u;

/** Carries the change of the prices into the shop, or nothing when the message is no plan. */
export function playPlan(
  { cwd, tools }: { readonly cwd: string; readonly tools: ReadonlyArray<ToolServer> },
  message: string,
): AsyncGenerator<Step> | null {
  const changed = CHANGED.exec(message);
  const server = tools.find((tool) => tool.name === FOX_TOOLS && tool.command !== undefined);
  if (changed === null || server === undefined) return null;
  const library = JSON.parse(changed[1]!) as string;
  const git = (folder: string, ...args: ReadonlyArray<string>) =>
    NodeChildProcess.execFileSync("git", ["-C", folder, ...args], { encoding: "utf8" });
  return (async function* () {
    const prices = git(library, "show", `${changed[2]}:${PRICES_FILE}`);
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
