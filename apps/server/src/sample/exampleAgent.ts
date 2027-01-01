// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- a program of its own, started without the server
import * as NodeCrypto from "node:crypto";
import * as NodeReadline from "node:readline";

import { type ExampleRun, type ExampleWords, PLAN_RUN } from "@t3tools/contracts/sampleProject";

import { playPlan, type ToolServer } from "./examplePlanRun.ts";
import { editFile, readFile, say, type Step } from "./exampleSteps.ts";
import { SAMPLE_FILES, TOTALS_ERROR, TOTALS_FILE, TOTALS_FIX } from "./sampleFiles.ts";

interface Message {
  readonly id?: string | number | null;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
}

const RUNS: ReadonlyArray<{ readonly modelId: ExampleRun; readonly name: string }> = [
  { modelId: "fix", name: "Example (fix a test)" },
  { modelId: "note", name: "Example (use a note)" },
  { modelId: PLAN_RUN, name: "Example (carry a change on)" },
];

const fixTotals = (cwd: string): ReadonlyArray<Step> => {
  const steps = editFile(cwd, TOTALS_FILE, (text) => text.replace(TOTALS_ERROR, TOTALS_FIX));
  return steps.length > 0 ? steps : [say("The error is not in the file any more.\n\n")];
};

function* playFix(cwd: string): Generator<Step> {
  yield say("Example, a recorded run. I read the test first.\n\n");
  yield* readFile("test/totals.test.js", SAMPLE_FILES["test/totals.test.js"]!);
  yield* readFile(TOTALS_FILE, SAMPLE_FILES[TOTALS_FILE]!);
  yield say("The open amount also counts invoices that are paid. I leave those out.\n\n");
  yield* fixTotals(cwd);
  yield say(
    "`openAmount` in `src/totals.js` now adds up only unpaid invoices, $2150 and no longer $2950.\n\nThis is an example: the text was recorded, no agent worked on it, and no test was run. The change in the file is real, so you can look at it and undo it.",
  );
}

function* playNote(): Generator<Step> {
  yield say(
    "Example, a recorded answer: on the first Monday of each month.\n\nAn agent of your own finds this in the note that you saved. This example does not read your notes.",
  );
}

const textOf = (prompt: unknown) =>
  (prompt as ReadonlyArray<{ readonly text?: string }>).map(({ text }) => text ?? "").join("\n");

const wordsOf = ({ update }: Step): ReadonlyArray<string> | null => {
  const content = update.content as { readonly text?: string } | undefined;
  return update.sessionUpdate === "agent_message_chunk"
    ? (content?.text?.match(/\S+\s*|\s+/g) ?? null)
    : null;
};

/** Speaks the Agent Client Protocol on stdin and stdout, and plays what was recorded. */
export function runExampleAgent(words: ExampleWords | null): void {
  const sessions = new Map<
    string,
    { cwd: string; run: ExampleRun; tools: ReadonlyArray<ToolServer>; stop: AbortController }
  >();
  const send = (message: Record<string, unknown>) =>
    process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const wait = (ms: number, signal: AbortSignal) =>
    new Promise<void>((resolve) => {
      if (signal.aborted) return resolve();
      const timer = setTimeout(resolve, ms);
      signal.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
    });

  const play = async (sessionId: string, message: string) => {
    const session = sessions.get(sessionId);
    if (!session) throw new Error(`Unknown session ${sessionId}`);
    session.stop = new AbortController();
    const { signal } = session.stop;
    const update = (value: Record<string, unknown>) =>
      send({ method: "session/update", params: { sessionId, update: value } });
    const other = words?.other ?? "This example plays only what was recorded.";
    const steps =
      session.run === PLAN_RUN
        ? (playPlan(session, message) ?? [say(other)])
        : words !== null && !message.includes(words[session.run])
          ? [say(other)]
          : session.run === "fix"
            ? playFix(session.cwd)
            : playNote();
    for await (const step of steps) {
      await wait(step.afterMs, signal);
      if (signal.aborted) return { stopReason: "cancelled" };
      const words = wordsOf(step);
      if (words === null) update(step.update);
      for (const text of words ?? []) {
        update({ ...step.update, content: { type: "text", text } });
        await wait(25, signal);
        if (signal.aborted) return { stopReason: "cancelled" };
      }
    }
    return { stopReason: "end_turn" };
  };

  const answer = async ({ method, params = {} }: Message): Promise<unknown> => {
    const session = sessions.get(String(params.sessionId));
    switch (method) {
      case "initialize":
        return {
          protocolVersion: 1,
          agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } },
          authMethods: [],
          agentInfo: { name: "fox-example", version: "1" },
        };
      case "session/new":
      case "session/load": {
        const sessionId =
          method === "session/new" ? NodeCrypto.randomUUID() : String(params.sessionId);
        const run = session?.run ?? "fix";
        sessions.set(sessionId, {
          cwd: String(params.cwd),
          run,
          tools: (params.mcpServers as ReadonlyArray<ToolServer> | undefined) ?? [],
          stop: new AbortController(),
        });
        const models = { currentModelId: run, availableModels: RUNS };
        return method === "session/new" ? { sessionId, models } : { models };
      }
      case "session/set_model": {
        const run = RUNS.find(({ modelId }) => modelId === params.modelId);
        if (session && run) session.run = run.modelId;
        return {};
      }
      case "session/prompt":
        return play(String(params.sessionId), textOf(params.prompt));
      case "authenticate":
      case "session/set_mode":
        return {};
      default:
        throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
    }
  };

  NodeReadline.createInterface({ input: process.stdin, crlfDelay: Infinity }).on("line", (line) => {
    if (line.trim() === "") return;
    const message = JSON.parse(line) as Message;
    if (message.method === "session/cancel") {
      sessions.get(String(message.params?.sessionId))?.stop.abort();
    }
    if (message.id == null || message.method === undefined) return;
    const { id } = message;
    answer(message).then(
      (result) => send({ id, result }),
      (error: Error & { code?: number }) =>
        send({ id, error: { code: error.code ?? -32603, message: error.message } }),
    );
  });
}
