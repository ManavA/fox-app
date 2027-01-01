// A loopback fixture that sends the sign-in states of the real providers. It closes with stdin.
import * as NodeHttp from "node:http";
import * as NodeModule from "node:module";
import * as NodeFS from "node:fs";

const store = new URL("../../../../node_modules/.pnpm/", import.meta.url);
const ws = NodeFS.readdirSync(store).find((part) => part.startsWith("ws@8."));
const { WebSocketServer } = NodeModule.createRequire(import.meta.url)(
  new URL(ws + "/node_modules/ws/index.js", store).pathname,
);

const google =
  "https://accounts.google.com/o/oauth2/auth?response_type=code&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=login-state";
const http = NodeHttp.createServer((request, response) => {
  const body = {
    "/.well-known/t3/environment": {
      environmentId: "sign-in-fixture",
      label: "Fixture",
      serverVersion: "fixture",
      orchestrationProtocolVersion: 2,
    },
    "/api/auth/session": { authenticated: true },
    "/api/auth/websocket-ticket/rpc": { ticket: "fixture" },
  }[request.url];
  response.writeHead(body ? 200 : 404, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body ?? {}));
});
const sockets = new WebSocketServer({ server: http });
const calls = [];
// The state that outlives a lost connection.
let kept;
sockets.on("connection", (connection) => {
  const subscribers = new Map();
  let flow = 0;
  let failCancel = false;
  let failLogout = false;
  let stopping = false;
  let method;
  let failSettings = false;
  let slowRefresh = false;
  const empty = {
    instanceId: "antigravity",
    phase: "idle",
    flowId: null,
    authorizationUrl: null,
    expiresAt: null,
    message: null,
    interaction: null,
  };
  const idle = (instanceId) => ({
    ...empty,
    instanceId,
    ...(instanceId === "codex" && {
      methods: [
        { id: "chatgpt", name: "ChatGPT account" },
        { id: "apiKey", name: "API key" },
      ],
    }),
  });
  let state = kept ?? empty;
  kept = undefined;
  const running = () => ["starting", "waiting", "verifying"].includes(state.phase);
  const send = (message) => connection.send(JSON.stringify(message));
  const publish = (next) => {
    state = { ...state, ...next };
    for (const [requestId, instanceId] of subscribers)
      if (instanceId === state.instanceId) send({ _tag: "Chunk", requestId, values: [state] });
  };
  const exit = (id, value) =>
    send({ _tag: "Exit", requestId: id, exit: { _tag: "Success", value } });
  const refuse = (id, detail) =>
    send({
      _tag: "Exit",
      requestId: id,
      exit: {
        _tag: "Failure",
        cause: [
          {
            _tag: "Fail",
            error: {
              _tag: "ProviderSetupError",
              instanceId: "antigravity",
              operation: "respond",
              detail,
            },
          },
        ],
      },
    });
  const waiting = () =>
    publish({
      phase: "waiting",
      authorizationUrl: google,
      message: "Open the Google sign-in link, then paste the code from the Antigravity page here.",
      interaction: {
        type: "credentials",
        id: state.flowId,
        fields: [{ name: "code", label: "Code from the Antigravity page", secret: false }],
      },
    });

  // Codex offers two ways. The way "stuck" cannot be cancelled.
  const codex = (id, tag, payload) => {
    switch (tag) {
      case "provider.auth.start":
        if (stopping) return false;
        flow += 1;
        method = payload.methodId;
        if (state.instanceId !== "codex") state = idle("codex");
        publish({ phase: "starting", flowId: `flow-${flow}`, interaction: null });
        publish({
          phase: "waiting",
          authorizationUrl: method === "apiKey" ? null : "https://auth.openai.com/oauth/authorize",
          interaction:
            method === "apiKey"
              ? {
                  type: "credentials",
                  id: "apiKey",
                  fields: [{ name: "apiKey", label: "OpenAI API key", secret: true }],
                }
              : {
                  type: "browser",
                  id: "browser",
                  url: "https://auth.openai.com/oauth/authorize",
                  requiresConsent: false,
                  acceptsCallback: false,
                },
        });
        exit(id, state);
        return true;
      case "provider.auth.cancel":
        if (method !== "stuck") return false;
        refuse(id, "Provider sign-in is changing.");
        return true;
      default:
        return false;
    }
  };
  const instances = {
    codex: { driver: "codex", config: { binaryPath: "~/bin/codex" } },
    deepseek: {
      driver: "claudeAgent",
      config: { vendor: "deepseek", vendorModels: [{ slug: "chat-b", name: "B" }] },
    },
    kiro: {
      driver: "kiro",
      environment: [
        { name: "OTHER", value: "1" },
        { name: "KIRO_API_KEY", value: "", sensitive: true },
      ],
    },
  };

  connection.on("message", (data) => {
    const { _tag, id, requestId, tag, payload } = JSON.parse(data);
    if (_tag === "Ping") return send({ _tag: "Pong" });
    if (_tag === "Interrupt") return subscribers.delete(requestId);
    if (_tag !== "Request") return;
    if (tag === "fixture.calls") return exit(id, calls);
    if (tag === "fixture.finish") {
      publish(
        payload.phase === "failed"
          ? {
              phase: "failed",
              message: "Antigravity could not finish Google sign-in. Start sign-in again.",
            }
          : { phase: payload.phase, message: null, interaction: null },
      );
      return exit(id, {});
    }
    if (tag === "fixture.elsewhere") {
      state = { ...idle(payload.instanceId), phase: "waiting", otherFlowId: "flow-old" };
      publish({});
      return exit(id, {});
    }
    if (tag === "fixture.failLogout") {
      failLogout = true;
      return exit(id, {});
    }
    if (tag === "fixture.failCancel") {
      failCancel = true;
      return exit(id, {});
    }
    if (tag === "fixture.slowRefresh") {
      slowRefresh = true;
      return exit(id, {});
    }
    if (tag === "fixture.failSettings") {
      failSettings = true;
      return exit(id, {});
    }
    if (tag === "fixture.config") {
      instances[payload.id].config = payload.config;
      return exit(id, {});
    }
    calls.push({ tag, payload });
    if (failCancel && /cancel/i.test(tag)) {
      failCancel = false;
      return refuse(id, "Not now.");
    }
    if (payload?.instanceId === "codex" && codex(id, tag, payload)) return;
    switch (tag) {
      case "provider.auth.subscribe":
        subscribers.set(id, payload.instanceId);
        if (state.instanceId !== payload.instanceId) {
          if (running())
            return send({ _tag: "Chunk", requestId: id, values: [idle(payload.instanceId)] });
          state = idle(payload.instanceId);
        }
        return publish({});
      case "provider.auth.start": {
        if (stopping) return refuse(id, "Antigravity setup is already in progress.");
        flow += 1;
        const starting = {
          ...idle(payload.instanceId),
          phase: "starting",
          flowId: `flow-${flow}`,
          message: "Starting Google sign-in.",
        };
        publish(starting);
        // The page can be known before the answer to the start arrives.
        waiting();
        waiting();
        return setTimeout(() => exit(id, starting), 50);
      }
      case "provider.auth.respond": {
        const code = payload.response.values.code;
        // Some agents take an answer and stay in the same question while they check it.
        if (code === "slow") return exit(id, state);
        if (code === "lost") kept = state;
        if (code === "drop" || code === "lost")
          return setTimeout(() => connection.terminate(), 100);
        if (code === "late no")
          return setTimeout(
            () => refuse(id, "Paste the code from the Antigravity page, or that page's full URL."),
            200,
          );
        if (code === "two words")
          return refuse(id, "Paste the code from the Antigravity page, or that page's full URL.");
        publish({
          phase: "verifying",
          authorizationUrl: null,
          interaction: null,
          message: "Waiting for Google to finish sign-in.",
        });
        exit(id, state);
        if (code === "hold") return;
        return publish(
          code === "right"
            ? { phase: "succeeded", message: "Signed in with Google." }
            : {
                phase: "failed",
                message: "Antigravity could not finish Google sign-in. Start sign-in again.",
              },
        );
      }
      case "provider.auth.cancel":
        publish({
          phase: "cancelled",
          otherFlowId: undefined,
          authorizationUrl: null,
          interaction: null,
          message: "Google sign-in was cancelled.",
        });
        stopping = true;
        return setTimeout(() => {
          stopping = false;
          exit(id, state);
        }, 200);
      case "server.refreshProviders":
        if (!slowRefresh) return exit(id, {});
        slowRefresh = false;
        return setTimeout(() => exit(id, {}), 900);
      case "sourceControl.signInStart":
        return exit(id, {
          userCode: "ABCD-EFGH",
          verificationUri: "https://github.com/login/device",
          expiresAt: Date.now() + 600_000,
        });
      case "sourceControl.signInWait":
        return;
      case "provider.auth.logout":
        if (failLogout) return refuse(id, "The agent refused sign-out.");
        if (payload.instanceId === "slow") return setTimeout(() => exit(id, state), 33_000);
        publish({
          phase: "idle",
          message:
            "Signed out locally. Remote revocation could not be confirmed. Disconnect the app in ChatGPT Settings.",
        });
        return exit(id, state);
      case "server.getSettings":
        if (failSettings) {
          failSettings = false;
          return refuse(id, "Settings are not ready.");
        }
        return exit(id, { providerInstances: instances });
      case "server.updateSettings": {
        const { instanceId, instance } = payload.providerInstanceMutation;
        instances[instanceId] = instance;
        return exit(id, {});
      }
      case "server.checkModelVendor":
        return exit(id, { status: "ok", models: [{ slug: "chat-b", name: "B" }] });
      default:
        return exit(id, {});
    }
  });
});
http.listen(0, "127.0.0.1", () => console.log(http.address().port));
process.stdin.resume();
process.stdin.on("end", () => process.exit(0));
