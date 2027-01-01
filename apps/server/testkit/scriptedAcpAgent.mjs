// Logs every prompt it gets, and the tool servers of its newest session. "[work]" runs until the release file exists, "[approve]" and "[ask]" wait for the person.
import * as NodeFS from "node:fs";
import * as NodeReadline from "node:readline";

const [logFile, releaseFile] = process.argv.slice(2);
const send = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
let sessions = 0;

NodeReadline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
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
  } else if (method === "session/prompt") {
    const text = params.prompt.map((block) => block.text ?? "").join("");
    const { sessionId } = params;
    NodeFS.appendFileSync(logFile, `${JSON.stringify(text)}\n`);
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
