// oxlint-disable effecttsgo/node-builtin-import -- talks to the program as an agent client does
import * as NodeChildProcess from "node:child_process";
import * as NodeReadline from "node:readline";
import * as NodeURL from "node:url";

import { expect, it } from "vite-plus/test";

const BIN = NodeURL.fileURLToPath(new URL("../bin.ts", import.meta.url));
const WORDS = { fix: "Repariere den Test", note: "Wann?", other: "Nur dieses Beispiel." };

async function ask(message: string, cwd: string) {
  const agent = NodeChildProcess.spawn(process.execPath, [
    BIN,
    "__example-agent",
    JSON.stringify(WORDS),
  ]);
  const send = (id: number, method: string, params: unknown) =>
    agent.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  let said = "";
  send(1, "session/new", { cwd });
  for await (const line of NodeReadline.createInterface({ input: agent.stdout })) {
    const { id, result, params } = JSON.parse(line);
    if (id === 1) {
      const { sessionId } = result;
      send(2, "session/set_model", { sessionId, modelId: "note" });
      send(3, "session/prompt", { sessionId, prompt: [{ type: "text", text: message }] });
    }
    said += params?.update?.content?.text ?? "";
    if (id === 3) break;
  }
  agent.kill();
  return said;
}

it("answers an own question with the honest line and plays the recording for its own", async () => {
  expect(await ask("Please run the test now", ".")).toBe(WORDS.other);
  expect(await ask("Wann?", ".")).toContain("a recorded answer");
});
