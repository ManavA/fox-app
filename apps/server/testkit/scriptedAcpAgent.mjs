#!/usr/bin/env node
// Logs each prompt and the tool servers of its newest session.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";

const command = process.argv[2];
if (command !== "acp") {
  const output = { "--version": "2.32.0", whoami: "{}", chat: '{"models":[]}' }[command];
  if (output === undefined) process.exit(1);
  process.stdout.write(`${output}\n`);
  process.exit(0);
}

const logFile = NodePath.join(import.meta.dirname, "prompts");
const releaseFile = NodePath.join(import.meta.dirname, "release");
// Holds the process id of a server that must die as the next prompt arrives.
const killFile = NodePath.join(import.meta.dirname, "kill");
const send = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
let sessions = 0;
let cancelWork = () => {};

NodeReadline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === "session/cancel") cancelWork();
  if (id === undefined || method === undefined) return;
  const reply = (result) => send({ id, result });
  if (params?.mcpServers?.length > 0)
    NodeFS.writeFileSync(`${logFile}.servers`, JSON.stringify(params.mcpServers));
  if (method === "initialize") {
    reply({
      protocolVersion: 1,
      agentInfo: { name: "scripted", version: "1.0.0" },
      agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } },
      authMethods: [],
    });
  } else if (method === "session/new") {
    reply({ sessionId: `${process.pid}-${++sessions}` });
  } else if (method === "session/load") {
    reply({});
  } else if (method === "session/prompt") {
    const text = params.prompt.map((block) => block.text ?? "").join("");
    const { sessionId } = params;
    NodeFS.appendFileSync(logFile, `${JSON.stringify(text)}\n`);
    if (NodeFS.existsSync(killFile)) {
      process.kill(Number(NodeFS.readFileSync(killFile, "utf8")), "SIGKILL");
      NodeFS.rmSync(killFile);
      return;
    }
    const finish = () => {
      send({
        method: "session/update",
        params: {
          sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "Done." },
          },
        },
      });
      reply({ stopReason: "end_turn" });
    };
    if (text.includes("[work]")) {
      const timer = setInterval(() => {
        if (!NodeFS.existsSync(releaseFile)) return;
        clearInterval(timer);
        finish();
      }, 50);
      cancelWork = () => {
        clearInterval(timer);
        cancelWork = () => {};
        reply({ stopReason: "cancelled" });
      };
    } else if (text.includes("[approve]")) {
      send({
        id: "question",
        method: "session/request_permission",
        params: {
          sessionId,
          toolCall: { toolCallId: "deploy", title: "Deploy", kind: "execute", status: "pending" },
          options: [
            { optionId: "yes", name: "Allow", kind: "allow_once" },
            { optionId: "no", name: "Deny", kind: "reject_once" },
          ],
        },
      });
    } else if (text.includes("[ask]")) {
      send({
        id: "question",
        method: "elicitation/create",
        params: {
          sessionId,
          mode: "form",
          message: "Which color?",
          requestedSchema: {
            type: "object",
            properties: { color: { type: "string", title: "Color", enum: ["Red", "Blue"] } },
            required: ["color"],
          },
        },
      });
    } else finish();
  } else reply({});
});
