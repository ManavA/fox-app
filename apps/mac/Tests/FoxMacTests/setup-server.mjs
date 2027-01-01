// A loopback fixture. It sends only synthetic responses and closes when the test closes stdin.
import * as NodeHttp from "node:http";
import * as NodeModule from "node:module";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

const store = new URL("../../../../node_modules/.pnpm/", import.meta.url);
const ws = NodeFS.readdirSync(store).find((part) => part.startsWith("ws@8."));
const { WebSocketServer } = NodeModule.createRequire(import.meta.url)(
  new URL(ws + "/node_modules/ws/index.js", store).pathname,
);

const descriptor = {
  environmentId: "setup-fixture",
  label: "Fixture",
  serverVersion: "fixture",
  orchestrationProtocolVersion: 2,
};
const http = NodeHttp.createServer((request, response) => {
  const body = {
    "/.well-known/t3/environment": descriptor,
    "/api/auth/session": { authenticated: true },
    "/api/auth/websocket-ticket/rpc": { ticket: "fixture" },
  }[request.url];
  response.writeHead(body ? 200 : 404, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body ?? {}));
});
const sockets = new WebSocketServer({ server: http });
sockets.on("connection", (connection) => {
  let authenticated = false;
  let github = false;
  let enabled = false;
  let credentialsSubmitted = false;
  let terminal;
  let typed = false;
  let catalog;
  let auth;
  const method = { id: "apiKey", name: "API key" };
  const agent = () => ({
    instanceId: "codex",
    driver: "codex",
    version: "fixture",
    enabled,
    installed: true,
    auth: { status: authenticated ? "authenticated" : "unauthenticated" },
    setup: { canAuthenticate: true },
  });
  const send = (message) => connection.send(JSON.stringify(message));
  const chunk = (id, value) => {
    if (id !== undefined) send({ _tag: "Chunk", requestId: id, values: [value] });
  };
  const exit = (id, value) =>
    send({ _tag: "Exit", requestId: id, exit: { _tag: "Success", value } });

  connection.on("message", (data) => {
    const { _tag, id, tag, payload } = JSON.parse(data);
    if (_tag === "Ping") return send({ _tag: "Pong" });
    if (_tag !== "Request") return;
    switch (tag) {
      case "subscribeServerConfig":
        catalog = id;
        return chunk(id, { type: "snapshot", config: { providers: [agent()] } });
      case "server.getSettings":
        return exit(id, {
          providerInstances: {
            codex: { driver: "codex", enabled, config: { fixture: "preserved" } },
          },
        });
      case "server.updateSettings":
        enabled =
          payload.providerInstanceMutation.instance.enabled &&
          payload.providerInstanceMutation.instance.config.fixture === "preserved";
        if (!enabled) return connection.close();
        return exit(id, {});
      case "provider.auth.subscribe":
        auth = id;
        return chunk(id, { phase: "idle", methods: [method] });
      case "provider.auth.start":
        if (payload.methodId !== "apiKey" || !enabled) return connection.close();
        return exit(id, {
          phase: "waiting",
          flowId: "example-flow",
          methods: [method],
          interaction: {
            type: "credentials",
            id: "example-input",
            fields: [{ name: "apiKey", label: "API key", secret: true }],
          },
        });
      case "provider.auth.respond":
        if (
          credentialsSubmitted ||
          payload.flowId !== "example-flow" ||
          payload.interactionId !== "example-input" ||
          payload.response.type !== "credentials" ||
          payload.response.values.apiKey !== "fixture-only"
        )
          return connection.close();
        credentialsSubmitted = true;
        authenticated = true;
        chunk(auth, { phase: "succeeded", flowId: "example-flow" });
        return exit(id, {});
      case "server.refreshProviders":
        chunk(catalog, { type: "providerStatuses", payload: { providers: [agent()] } });
        return exit(id, {});
      case "terminal.open":
        if (
          payload.threadId !== "onboarding-agent-setup" ||
          payload.providerInstanceId !== "codex" ||
          payload.cols !== 80
        )
          return connection.close();
        terminal = payload.terminalId;
        return exit(id, {});
      case "terminal.write":
        if (
          payload.terminalId !== terminal ||
          payload.data !==
            "curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh\r"
        )
          return connection.close();
        typed =
          NodeChildProcess.execFileSync("/usr/bin/printf", ["%s", "fixture executed"], {
            encoding: "utf8",
          }) === "fixture executed";
        return exit(id, {});
      case "terminal.close":
        if (payload.terminalId !== terminal || !typed || !payload.deleteHistory)
          return connection.close();
        return exit(id, {});
      case "server.discoverSourceControl":
        return exit(id, {
          sourceControlProviders: [
            {
              kind: "github",
              status: "available",
              version: { _tag: "None" },
              appSignIn: true,
              auth: { status: github ? "authenticated" : "unauthenticated" },
            },
          ],
        });
      case "sourceControl.signInStart":
        return exit(id, {
          userCode: "SAMPLE",
          verificationUri: "https://example.test",
          expiresAt: 0,
        });
      case "superAgent.turnOn":
        // A person who reads the whole question.
        setTimeout(() => exit(id, { on: true, availability: "ready" }), 32_000);
        return;
      case "sourceControl.signInWait":
        github = payload.provider === "github" && payload.host === "github.com";
        return exit(id, {});
      default:
        return connection.close();
    }
  });
});

http.listen(0, "127.0.0.1", () => console.log(http.address().port));
process.stdin.resume();
process.stdin.on("end", () => {
  for (const connection of sockets.clients) connection.terminate();
  http.close();
});
