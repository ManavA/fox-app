// oxlint-disable effecttsgo/node-builtin-import -- The scenario stages a local ACP executable.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { expect } from "e2e";

import { T3_HOME } from "../e2e.config.ts";
import { makeState, runPromise, test, WEB } from "./t3.ts";

/** Appends a line per step, the fault at step 5; a later prompt answers with the file it finds. */
const ACP = `
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const sessionId = "steps-scenario-" + process.pid;
let cwd = process.cwd();
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
const update = (update) => send({ method: "session/update", params: { sessionId, update } });
const rest = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  if (method === "initialize") {
    send({ id, result: { protocolVersion: 1, agentInfo: { name: "steps-agent", version: "1.0.0" }, agentCapabilities: {}, authMethods: [] } });
  } else if (method === "session/new") {
    cwd = params.cwd;
    send({ id, result: { sessionId } });
  } else if (method === "session/prompt") {
    const text = params.prompt.map((part) => part.text ?? "").join("");
    if (text.includes("Go on without the fault")) {
      const found = readFileSync(cwd + "/work.txt", "utf8").trim().split("\\n").join(" ");
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Found here: " + found } });
    } else {
      for (let step = 1; step <= 8; step += 1) {
        const toolCallId = "step-" + step;
        const command = "write part " + step;
        update({ sessionUpdate: "tool_call", toolCallId, title: command, kind: "execute", status: "in_progress", rawInput: { command } });
        appendFileSync(cwd + "/work.txt", step === 5 ? "fault\\n" : "part" + step + "\\n");
        update({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
        await rest(1500);
      }
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "All parts written." } });
    }
    send({ id, result: { stopReason: "end_turn" } });
  } else {
    send({ id, error: { code: -32601, message: "Method not found" } });
  }
}
`;

test(
  "The step that broke it is found, and a new chat goes on from the step before",
  WEB,
  async ({ t3, app, screen }) => {
    const project = await t3.project("demo", { "work.txt": "" });
    const script = NodePath.join(project, ".git", "steps-acp.mjs");
    const settingsPath = NodePath.join(T3_HOME, "userdata/settings.json");
    const originalSettings = await NodeFSP.readFile(settingsPath, "utf8");
    const settings = JSON.parse(originalSettings);
    await NodeFSP.writeFile(script, ACP);
    settings.providerInstances["steps-agent"] = {
      driver: "acpRegistry",
      displayName: "Steps Agent",
      enabled: true,
      config: { source: "local", commandPath: process.execPath, commandArgs: [script] },
    };
    const status = () =>
      NodeChildProcess.execFileSync("git", ["status", "--porcelain", "--branch"], {
        cwd: project,
        encoding: "utf8",
      });
    try {
      await NodeFSP.writeFile(settingsPath, JSON.stringify(settings));
      const { cli } = makeState(T3_HOME);
      // The watcher reloads settings asynchronously. Retry only before a thread was created.
      let threadId: string | undefined;
      for (let attempt = 0; attempt < 8 && threadId === undefined; attempt++) {
        const started = await runPromise(
          cli(
            [
              "thread",
              "start",
              project,
              "Write the parts.",
              "--title",
              "Write the parts",
              "--provider",
              "steps-agent",
              "--model",
              "default",
              "--wait",
              "--json",
            ],
            [0, 1],
          ),
        );
        if (!started.stdout.includes("threadId")) continue;
        threadId = (JSON.parse(started.stdout) as { threadId: string }).threadId;
      }
      if (threadId === undefined) throw new Error("Could not start the turn.");
      const before = status();

      await t3.open({ threadId });
      await screen.getByText("All parts written.").first().waitFor({ timeout: 240_000 });
      await screen.getByText("All parts written.").first().hover();
      await screen.getByRole("button", "Go through the steps").first().click();
      await screen.getByText("Step 8 of 8").waitFor({ timeout: 15_000 });
      await app.screenshot("step-bar");

      await screen.getByRole("button", "Find the step that broke it").click();
      const command = screen.getByRole("textbox", "Command that fails when it is broken");
      await command.fill("! grep -q fault work.txt");
      await command.press("Enter");
      await expect(screen.getByText(/^First fails at Step 5/)).toBeVisible({ timeout: 60_000 });
      await app.screenshot("found");
      expect(status()).toBe(before);

      await screen.getByRole("button", "Go to step 5").click();
      await screen.getByText("Step 5 of 8").waitFor();
      await screen.getByRole("slider", "Step").press("ArrowLeft");
      await screen.getByText("Step 4 of 8").waitFor();
      await screen.getByRole("button", "Changes at this step").click();
      await screen.getByRole("button", "Since the turn began").waitFor({ timeout: 15_000 });
      await app.screenshot("changes");

      await screen.getByRole("button", "Start again from here").click();
      const words = screen.getByRole("textbox", "What to do differently");
      await words.fill("Go on without the fault");
      await app.screenshot("start-again");
      await words.press("ControlOrMeta+Enter");
      await expect(screen.getByText("Found here: part1 part2 part3 part4").first()).toBeVisible({
        timeout: 60_000,
      });
      await app.screenshot("new-chat");
      expect(status()).toBe(before);
    } finally {
      await NodeFSP.writeFile(settingsPath, originalSettings);
    }
  },
);
