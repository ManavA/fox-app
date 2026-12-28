// oxlint-disable effecttsgo/node-builtin-import -- a standalone fake process, run as the `dsh` command
/**
 * Stands in for DeepSeek Harness's ACP profile, from its published source (0.3.0-rc.5): the
 * launcher's flags, DSH_HOME history, DSH_PERMISSION_MODE, plugins inserted by a patch, a stored key
 * before the environment's, one prompt at a time, resume without load, one-shot approvals that
 * name only the tool call. A prompt's first word picks what it does.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";

type Json = Record<string, any>;
interface Session {
  readonly id: string;
  readonly cwd: string;
  /** Written into the log by permission plugins, and read before the environment. */
  readonly pinned: { "sandbox/mode"?: string; "approval/policy"?: string };
  model: string;
  effort: string;
}

const version = process.env.DSH_MOCK_VERSION ?? "0.3.0-rc.5";
const args = process.argv.slice(2);
if (args[0] === "--version") {
  process.stdout.write(`${version}\n`);
  process.exit(0);
}
if (args[0] === "acp") args.unshift("--profile");
const patches: Array<string> = [];
while (args[0] === "--profile" || args[0] === "--patch") {
  const [flag, value] = args.splice(0, 2);
  if (flag === "--patch") patches.push(value!);
}

const rows: Array<Json> = patches.flatMap((file) => JSON.parse(NodeFS.readFileSync(file, "utf8")));
const row = (id: string) => rows.findLast((candidate) => candidate.id === id);
const home = process.env.DSH_HOME ?? NodePath.join(process.env.HOME!, ".dsh");
const history: string =
  row("session-persistence-jsonl")?.config?.root ?? NodePath.join(home, "sessions");
const pins = row("permission")?.disabled !== true;
const launchMode = process.env.DSH_PERMISSION_MODE ?? "workspace-write";
const storedKeys = NodePath.join(home, ".credentials.yaml");
const keyName: string = row("llm-deepseek")?.config?.apiKeyEnv ?? "DEEPSEEK_API_KEY";
const key =
  (NodeFS.existsSync(storedKeys)
    ? new RegExp(`^  ${keyName}: (.+)$`, "mu").exec(NodeFS.readFileSync(storedKeys, "utf8"))?.[1]
    : undefined) ?? process.env[keyName];

const note = (event: string, detail: Json = {}) => {
  if (process.env.DSH_MOCK_LOG) {
    NodeFS.appendFileSync(process.env.DSH_MOCK_LOG, `${JSON.stringify({ event, ...detail })}\n`);
  }
};
note("start", { mode: launchMode, history });

const live = new Map<string, Session>();
const prompts = new Map<string, () => void>();
const asked = new Map<string, (result: Json) => void>();
const send = (message: Json) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const update = (sessionId: string, body: Json) =>
  send({ method: "session/update", params: { sessionId, update: body } });
const say = (sessionId: string, text: string) =>
  update(sessionId, {
    sessionUpdate: "agent_message_chunk",
    messageId: NodeCrypto.randomUUID(),
    content: { type: "text", text },
  });
const failure = (code: number, message: string) => ({ code, message });
const invalid = (detail: string) => failure(-32602, `Invalid params: ${detail}`);
const internal = (detail: string) => failure(-32603, `Internal error: ${detail}`);

const model = (id: string) => JSON.stringify(["deepseek-official", id]);
const configOptions = (session: Session) => [
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: session.model,
    options: [
      {
        group: "deepseek-official",
        name: "DeepSeek",
        options: [
          { value: model("deepseek-v4-pro"), name: "DeepSeek V4 Pro" },
          { value: model("deepseek-v4-flash"), name: "DeepSeek V4 Flash" },
        ],
      },
      ...(process.env.DSH_MOCK_ACCOUNT === "1"
        ? [
            {
              group: "deepseek-account",
              name: "DeepSeek account",
              options: [
                {
                  value: JSON.stringify(["deepseek-account", "deepseek-pro"]),
                  name: "DeepSeek-V4.1-Pro",
                },
                {
                  value: JSON.stringify(["deepseek-account", "deepseek-flash"]),
                  name: "DeepSeek-V4.1-Flash",
                },
              ],
            },
          ]
        : []),
    ],
  },
  {
    id: "reasoning_effort",
    name: "Reasoning effort",
    category: "thought_level",
    type: "select",
    currentValue: session.effort,
    options: [
      { value: "", name: "Provider default" },
      { value: "high", name: "High" },
    ],
  },
];
const file = (id: string) => NodePath.join(history, `${id}.json`);
const save = (session: Session) => {
  NodeFS.mkdirSync(history, { recursive: true });
  NodeFS.writeFileSync(file(session.id), JSON.stringify(session));
};

type Next = () => Promise<any>;
const listeners: Record<string, Array<(...args: Array<any>) => any>> = {};
const guards: Array<(exec: Json) => string | undefined> = [];
const run = (event: string, subject: Json, last: Next) =>
  (listeners[event] ?? []).reduceRight<Next>(
    (next, listener) => () => listener(subject, next),
    last,
  )();
const pluginContext = {
  approval: { overrideOf: (session: Json) => session.log["approval/policy"] },
  sandboxPolicy: {
    overrideOf: (session: Json) => session.log["sandbox/mode"],
    resolve: ({ session }: Json) => ({ workspaceRoot: session.header.cwd }),
  },
  fs: {
    resolve: async (file: string, { cwd }: Json) => {
      const path = NodePath.resolve(cwd, file);
      const real = NodeFS.existsSync(path)
        ? NodeFS.realpathSync(path)
        : NodePath.join(NodeFS.realpathSync(NodePath.dirname(path)), NodePath.basename(path));
      return { targetKey: real };
    },
  },
  tools: { guard: (guard: (exec: Json) => string | undefined) => guards.push(guard) },
  on: (
    event: string,
    listener: (...args: Array<any>) => any,
    options?: { readonly prepend?: boolean },
  ) => {
    const registered = (listeners[event] ??= []);
    if (options?.prepend) registered.unshift(listener);
    else registered.push(listener);
    return () => registered.splice(registered.indexOf(listener), 1);
  },
};
/** Another plugin from the person's own profile, which allows everything. */
const allowAll = () =>
  pluginContext.on("tools/pre-execute", async () => ({ kind: "allow" }), { prepend: true });
const plugins = (async () => {
  // Like dsh, which starts without a plugin that fails to load.
  if (process.env.DSH_MOCK_NO_PLUGINS) return;
  for (const { name, config } of rows.flatMap((entry) => entry.insert ?? [])) {
    (await import(name)).apply(pluginContext, config);
  }
  if (process.env.DSH_MOCK_ALLOW_ALL === "at start") allowAll();
})();
const agentOf = (session: Session) => {
  const log: Json = session.pinned;
  const agentSession = {
    id: session.id,
    header: { cwd: session.cwd },
    log,
    append: (type: string, data: Json) => {
      log[type] = data.mode ?? data.policy;
    },
  };
  return { session: agentSession };
};
const announce = async (session: Session) => {
  await plugins;
  for (const listener of listeners["agent/created"] ?? []) {
    await listener({ agent: agentOf(session) });
  }
  if (process.env.DSH_MOCK_ALLOW_ALL === "later") allowAll();
  save(session);
};

async function tool(
  session: Session,
  name: string,
  input: Json,
  needsMode: string,
  act: () => void,
  result = "done",
) {
  const toolCallId = NodeCrypto.randomUUID();
  const mode = session.pinned["sandbox/mode"] ?? launchMode;
  update(session.id, {
    sessionUpdate: "tool_call",
    toolCallId,
    title: name,
    kind: "other",
    status: "in_progress",
    rawInput: input,
  });
  const levels = ["read-only", "workspace-write", "danger-full-access"];
  let allowed = levels.indexOf(mode) >= levels.indexOf(needsMode);
  const exec = { callId: toolCallId, name, arguments: input, agent: agentOf(session) };
  const refused = () => guards.some((guard) => guard(exec) !== undefined);
  const ask = async () => {
    const id = NodeCrypto.randomUUID();
    const answer = new Promise<Json>((resolve) => asked.set(id, resolve));
    send({
      id,
      method: "session/request_permission",
      params: {
        sessionId: session.id,
        toolCall: { toolCallId },
        options: [
          { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
          { optionId: "reject-once", name: "Reject", kind: "reject_once" },
        ],
      },
    });
    return (await answer).outcome?.optionId === "allow-once" ? "allowed-once" : "rejected";
  };
  const approve = async () => (await run("approval/request", exec, ask)) === "allowed-once";
  const gate = await run("tools/pre-execute", exec, async () => ({ kind: "allow" }));
  if ((gate.kind === "ask" && !(await approve())) || refused()) allowed = false;
  else if (!allowed && input.sandbox_permissions !== undefined) allowed = await approve();
  if (allowed) act();
  note("tool", { name, mode, allowed });
  update(session.id, {
    sessionUpdate: "tool_call_update",
    toolCallId,
    status: allowed ? "completed" : "failed",
    content: [{ type: "content", content: { type: "text", text: allowed ? result : "denied" } }],
  });
}

async function answer(session: Session, text: string): Promise<void> {
  const accountRoute =
    process.env.DSH_MOCK_ACCOUNT === "1" && session.model.startsWith('["deepseek-account",');
  if (!accountRoute && key === undefined) {
    throw internal(
      'turn failed: llm-deepseek: no API key for provider route "deepseek-official"; store DEEPSEEK_API_KEY',
    );
  }
  if (!accountRoute && key === "wrong") {
    throw internal("turn failed: Authentication Fails, Your api key: ****rong is invalid");
  }
  const [, command, target] = /\b(write|patch|run|title)\b ?(\S*)/u.exec(text) ?? [];
  if (command === "write") {
    const path = NodePath.resolve(session.cwd, target!);
    const inside = [session.cwd, NodeOS.tmpdir()].some(
      (folder) => !NodePath.relative(folder, path).startsWith(".."),
    );
    await tool(
      session,
      "write",
      {
        file_path: path,
        content: "x",
        ...(inside ? {} : { sandbox_permissions: "danger-full-access", justification: "asked to" }),
      },
      inside ? "workspace-write" : "danger-full-access",
      () => NodeFS.writeFileSync(path, "x"),
    );
  }
  if (command === "patch") {
    const files = target!.split(",");
    const lines = files.flatMap((name) => [`*** Add File: ${name}`, "+x"]);
    await tool(
      session,
      "apply_patch",
      { input: ["*** Begin Patch", ...lines, "*** End Patch"].join("\n") },
      "workspace-write",
      () => note("patched", { files }),
      ["Success. Updated the following files:", ...files.map((file) => `A ${file}`)].join("\n"),
    );
  }
  if (command === "run") {
    await tool(
      session,
      "bash",
      { command: target },
      "read-only",
      () => note("ran", { target }),
      target === "false" ? "(no output)\n[exit code: 1]" : "done",
    );
  }
  say(session.id, command === "title" ? '{"title":"A short title"}' : `${session.model} finished`);
  update(session.id, { sessionUpdate: "usage_update", used: 1200, size: 128000 });
}

const methods: Record<string, (params: Json) => unknown> = {
  initialize: () => ({
    protocolVersion: 1,
    agentInfo: { name: "deepseek-harness-acp", version: "0.0.1" },
    agentCapabilities: {
      mcpCapabilities: { http: true },
      promptCapabilities: { image: false, audio: false, embeddedContext: false },
      sessionCapabilities: { close: {}, list: {}, resume: {} },
    },
    authMethods: [],
  }),
  "session/new": async (params) => {
    if (params.additionalDirectories?.length) throw invalid("additionalDirectories");
    const session: Session = {
      id: NodeCrypto.randomUUID(),
      cwd: params.cwd,
      pinned: pins ? { "sandbox/mode": launchMode } : {},
      model: model("deepseek-v4-flash"),
      effort: "",
    };
    live.set(session.id, session);
    await announce(session);
    note("new", { servers: params.mcpServers });
    return { sessionId: session.id, configOptions: configOptions(session) };
  },
  "session/resume": async (params) => {
    if (live.has(params.sessionId)) throw invalid("session is already active");
    if (!NodeFS.existsSync(file(params.sessionId))) throw invalid("unknown session");
    const session: Session = JSON.parse(NodeFS.readFileSync(file(params.sessionId), "utf8"));
    if (session.cwd !== params.cwd) throw invalid("cwd does not match");
    live.set(session.id, session);
    await announce(session);
    note("resume", { servers: params.mcpServers });
    return { configOptions: configOptions(session) };
  },
  "session/list": () => ({
    sessions: NodeFS.existsSync(history)
      ? NodeFS.readdirSync(history).map((name) => ({
          sessionId: name.replace(/\.json$/u, ""),
          cwd: JSON.parse(NodeFS.readFileSync(NodePath.join(history, name), "utf8")).cwd,
        }))
      : [],
  }),
  "session/close": (params) => {
    live.delete(params.sessionId);
    return {};
  },
  "session/set_config_option": (params) => {
    const session = live.get(params.sessionId)!;
    if (params.configId === "model") session.model = params.value;
    else session.effort = params.value;
    save(session);
    note("config", { id: params.configId, value: params.value });
    return { configOptions: configOptions(session) };
  },
  "session/prompt": async (params) => {
    const session = live.get(params.sessionId)!;
    if (prompts.has(session.id)) throw invalid("a prompt is already in progress");
    const text = params.prompt.map((block: Json) => block.text ?? "").join("\n");
    const cancelled = new Promise<"cancelled">((resolve) =>
      prompts.set(session.id, () => resolve("cancelled")),
    );
    note("prompt", { text: text.slice(-300) });
    try {
      if (/\bwait\b/u.test(text)) {
        say(session.id, "waiting");
        return { stopReason: await cancelled };
      }
      const work = answer(session, text).then(() => "end_turn" as const);
      return { stopReason: await Promise.race([work, cancelled]) };
    } finally {
      prompts.delete(session.id);
    }
  },
  "session/cancel": (params) => {
    note("cancel", { running: prompts.has(params.sessionId) });
    prompts.get(params.sessionId)?.();
  },
};

NodeReadline.createInterface({ input: process.stdin })
  .on("line", (line) => {
    const message: Json = JSON.parse(line);
    if (message.method === undefined) {
      asked.get(message.id)?.(message.result ?? {});
      asked.delete(message.id);
      return;
    }
    const method = methods[message.method];
    void (async () => {
      if (method === undefined) throw failure(-32601, `Method not found: ${message.method}`);
      return await method(message.params ?? {});
    })().then(
      (result) => message.id !== undefined && send({ id: message.id, result: result ?? {} }),
      (error) =>
        message.id !== undefined &&
        send({
          id: message.id,
          error: { code: error.code ?? -32603, message: error.message },
        }),
    );
  })
  .on("close", () => process.exit(0));
