// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- a plain Node server plays OpenCode.
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import * as NodePath from "node:path";

import { expect } from "e2e";

import { T3_HOME } from "../e2e.config.ts";
import { test, WEB } from "./t3.ts";

const ROOT = "ses_answer";
const MODEL = { providerID: "opencode", modelID: "free" };
const ANSWER = "The file has three lines and no errors.";
const TOKENS = { input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } };

/** OpenCode 1.19.5 on its first start: it answers at once, but opens the chat and lists its models late. */
function fakeOpenCode() {
  const streams = new Set<NodeHttp.ServerResponse>();
  const chat = Promise.withResolvers<void>();
  const models = Promise.withResolvers<void>();
  let answered = false;
  let sequence = 0;
  const emit = (type: string, properties: Record<string, unknown>) => {
    const event = { id: `evt_${++sequence}`, type, properties: { sessionID: ROOT, ...properties } };
    for (const stream of streams) stream.write(`data: ${JSON.stringify(event)}\n\n`);
  };
  const session = {
    id: ROOT,
    slug: ROOT,
    version: "1.19.5",
    projectID: "global",
    directory: "/tmp",
    title: "Answer",
    time: { created: 1, updated: 1 },
  };
  const play = (parentID: string) => {
    const start = Date.now();
    emit("message.updated", {
      info: {
        id: parentID,
        sessionID: ROOT,
        role: "user",
        time: { created: start },
        agent: "build",
        model: MODEL,
      },
    });
    emit("session.status", { status: { type: "busy" } });
    const info = {
      id: "msg_answer",
      parentID,
      sessionID: ROOT,
      role: "assistant",
      mode: "build",
      agent: "build",
      path: { cwd: "/tmp", root: "/" },
      cost: 0,
      tokens: TOKENS,
      ...MODEL,
    };
    emit("message.updated", { info: { ...info, time: { created: start } } });
    const part = { messageID: info.id, sessionID: ROOT };
    emit("message.part.updated", {
      part: { ...part, id: "prt_answer", type: "text", text: ANSWER, time: { start, end: start } },
    });
    emit("message.part.updated", {
      part: {
        ...part,
        id: "prt_step",
        type: "step-finish",
        reason: "stop",
        cost: 0,
        tokens: TOKENS,
      },
    });
    answered = true;
    emit("message.updated", {
      info: { ...info, time: { created: start, completed: start }, finish: "stop" },
    });
    emit("session.status", { status: { type: "idle" } });
    emit("session.idle", {});
  };
  const answers: Record<string, unknown> = {
    "/global/health": { healthy: true, version: "1.19.5" },
    "/provider": {
      all: [
        {
          id: MODEL.providerID,
          name: "OpenCode Zen",
          models: {
            free: {
              id: "free",
              name: "DeepSeek V4.1 Flash 1214 Free",
              release_date: "2026-01-01",
              cost: { input: 0, output: 0 },
            },
          },
        },
      ],
      default: { [MODEL.providerID]: MODEL.modelID },
      connected: [MODEL.providerID],
    },
    "/agent": [{ name: "build", mode: "primary" }],
    "/command": [],
    "/skill": [],
    "/session/status": {},
    "/session": session,
    [`/session/${ROOT}`]: session,
    [`/session/${ROOT}/children`]: [],
  };
  const server = NodeHttp.createServer(async (request, response) => {
    const path = new URL(request.url ?? "/", "http://opencode").pathname;
    let body = "";
    for await (const chunk of request) body += chunk;
    if (path === "/event") {
      response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      response.write(`data: ${JSON.stringify({ type: "server.connected", properties: {} })}\n\n`);
      streams.add(response);
      request.on("close", () => streams.delete(response));
      return;
    }
    if (path === "/api/info") {
      response.writeHead(200, { "content-type": "text/html" });
      return response.end("<!doctype html>");
    }
    if (path === `/session/${ROOT}/prompt_async`) {
      response.writeHead(204).end();
      return play(JSON.parse(body).messageID);
    }
    if (path === "/session") await chat.promise;
    if (path === "/provider" && answered) await models.promise;
    const answer = answers[path];
    response.writeHead(answer === undefined ? 404 : 200, { "content-type": "application/json" });
    response.end(JSON.stringify(answer ?? {}));
  });
  return { server, chat, models };
}

test(
  "The first OpenCode chat says that it starts, ends with its answer, and its model is marked free",
  WEB,
  async ({ t3, app, screen }) => {
    const opencode = fakeOpenCode();
    await new Promise<void>((resolve) => opencode.server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = opencode.server.address() as NodeNet.AddressInfo;
      const settingsPath = NodePath.join(T3_HOME, "userdata/settings.json");
      const settings = JSON.parse(await NodeFSP.readFile(settingsPath, "utf8"));
      settings.providerInstances.opencode = {
        driver: "opencode",
        enabled: true,
        config: { serverUrl: `http://127.0.0.1:${port}` },
      };
      settings.defaultModelSelection = { instanceId: "opencode", model: "opencode/free" };
      await NodeFSP.writeFile(settingsPath, JSON.stringify(settings));

      await t3.project("demo");
      await t3.open();
      await screen.getByRole("button", "New chat", { exact: true }).tap({ timeout: 90_000 });
      await expect(screen.getByText("DeepSeek V4.1 Flash 1214 Free").first()).toBeVisible({
        timeout: 60_000,
      });
      await screen.getByRole("textbox").fill("Check the file");
      await screen.getByRole("button", "Submit message").tap();
      const starting = screen.getByText("Starting OpenCode").first();
      await expect(starting).toBeVisible();
      await expect(screen.getByText(/Working for [4-9]s/).first()).toBeVisible({ timeout: 30_000 });
      await expect(starting).toBeVisible();
      await app.screenshot("starting");

      opencode.chat.resolve();
      await expect(screen.getByText(ANSWER).first()).toBeVisible({ timeout: 30_000 });
      await expect(screen.getByText(/Working for/)).toHaveCount(0, { timeout: 8_000 });
      await app.screenshot("answer");

      await screen
        .getByRole("button", /DeepSeek V4.1 Flash/)
        .first()
        .tap();
      const option = screen.getByRole("option", /DeepSeek V4.1 Flash 1214/);
      await expect(option.getByText("Free", { exact: true })).toHaveCount(1);
      await app.screenshot("free-model");
      await app.open("/settings/providers");
      await expect(screen.getByText("Ready, free models").first()).toBeVisible({ timeout: 30_000 });
      await app.screenshot("provider");
    } finally {
      opencode.chat.resolve();
      opencode.models.resolve();
      opencode.server.closeAllConnections();
      opencode.server.close();
    }
  },
);
