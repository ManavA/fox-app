// A loopback computer with sample chats. Every copy uses the same project, chat, request and terminal names.
// It closes when the test closes stdin.
import * as NodeHttp from "node:http";
import * as NodeModule from "node:module";
import * as NodeFS from "node:fs";

const store = new URL("../../../../node_modules/.pnpm/", import.meta.url);
const ws = NodeFS.readdirSync(store).find((part) => part.startsWith("ws@8."));
const { WebSocketServer } = NodeModule.createRequire(import.meta.url)(
  new URL(ws + "/node_modules/ws/index.js", store).pathname,
);

const [environment, label, count = "3", fixedPort = "0"] = process.argv.slice(2);
const model = { instanceId: "codex", model: "gpt-5.6-sol", options: [] };
const now = Date.now();
const time = (minutes) => new Date(now - minutes * 60000).toISOString();
const projects = ["trail-map", "field-notes"].map((title, index) => ({
  id: `project-${index + 1}`,
  title,
  workspaceRoot: `/sample/${title}`,
  createdAt: time(9000),
  updatedAt: time(9000),
  defaultModelSelection: model,
  scripts: [],
}));
const titles = ["Plan the river route", "Check the hut list", "Name the summit photos"];
const thread = (index) => ({
  id: `chat-${index + 1}`,
  projectId: `project-${(index % 2) + 1}`,
  title: titles[index] ?? `Route note ${index + 1}`,
  status: "idle",
  createdAt: time(5000 + index),
  updatedAt: time(index * 3),
  lineage: {},
  modelSelection: model,
  lastVisitedAt: time(0),
  latestRunId: `run-${index + 1}`,
  latestRunCompletedAt: time(index * 3),
  latestUserMessageAt: time(index * 3),
  latestUserAuthoredMessageAt: time(index * 3),
  activeOrderKey: null,
});
const threads = new Map(
  Array.from({ length: Number(count) }, (_, index) => thread(index)).map((row) => [row.id, row]),
);
const request = {
  id: "request-1",
  summary: "Run the route check",
  createdAt: time(1),
  kind: "command",
};
threads.get("chat-2").pendingRuntimeRequest = request;
const messages = new Map();
const rows = (id) => {
  if (!messages.has(id))
    messages.set(id, [
      {
        id: "message-1",
        role: "user",
        text: `Hello from ${label}`,
        streaming: false,
        createdAt: time(5),
      },
      {
        id: "message-2",
        role: "assistant",
        text: `This is ${label}.`,
        streaming: false,
        createdAt: time(4),
      },
    ]);
  return messages.get(id);
};
const items = (id) =>
  id === "chat-2" && threads.get(id).pendingRuntimeRequest
    ? [
        {
          id: "approval-1",
          type: "approval_request",
          requestId: "request-1",
          status: "waiting",
          requestKind: "command",
          prompt: "Run the route check",
          startedAt: time(1),
        },
      ]
    : [];
const permissions = [
  "orchestration:read",
  "orchestration:operate",
  "settings:write",
  "providers:manage",
  "environment:maintain",
  "terminal:read",
  "terminal:operate",
  "source-control:write",
  "filesystem:read",
  "filesystem:write",
  "access:read",
  "access:write",
];
const provider = {
  instanceId: "codex",
  driver: "codex",
  displayName: "Codex",
  enabled: true,
  installed: true,
  status: "ready",
  version: "1.0.0",
  auth: { status: "authenticated" },
  models: [{ slug: "gpt-5.6-sol", name: "GPT-5.6 Sol", isCustom: false }],
  slashCommands: [],
  skills: [],
};
const config = () => ({
  environment: { environmentId: environment, label, capabilities: {} },
  providers: [provider],
  settings: { projectSettingsOverrides: {} },
  keybindings: [],
  availableEditors: [],
});
const log = [];
const connections = new Set();
const watchers = new Set();
const deviceFixture = environment === "device-fixture";
const fixtureDevices = [
  { hostId: "local", id: "phone", platform: "ios", name: "iPhone", version: "27.3", booted: true, physical: false },
  { hostId: "local", id: "pixel", platform: "android", name: "Pixel", version: "16", booted: false, physical: false },
];
const deviceFeeds = new Set();
const pictureFolder = deviceFixture ? process.env.FOX_DEVICE_PICTURES : undefined;
const deviceFrame = pictureFolder ? NodeFS.readFileSync(pictureFolder + "/device.jpg") : null;
const deviceScreenshot = pictureFolder ? NodeFS.readFileSync(pictureFolder + "/device.png") : null;
const deviceDetail = { settings: { appearance: "light", textSize: "default" }, foregroundApp: null };
let activeDeviceStreams = 0;
let missingPhone = false;
let endNextDeviceFeed = false;
let deviceSessions = [];
let deviceRevision = 1;
const deviceState = () => ({
  hosts: [{ id: "local", kind: "local", label: "This computer", platforms: [
    { platform: "ios", available: true },
    pictureFolder ? {
      platform: "android", available: false,
      reason: "Android tools are unavailable. Install the Android command-line tools on the computer that runs the server, then refresh this list to check for emulators again.",
    } : { platform: "android", available: true },
  ] }],
  devices: fixtureDevices.filter((device) =>
    !(missingPhone && device.id === "phone") && !(pictureFolder && device.id === "pixel")),
  sessions: deviceSessions,
  hostStatuses: { local: { status: "ready" } },
  hubBasePath: "/api/device-hub",
  revision: deviceRevision,
});
function publishDevices() {
  deviceRevision++;
  for (const { chunk, id } of deviceFeeds) chunk(id, deviceState());
}
let devices = null;
const device = (id, name) => ({
  sessionId: id,
  client: { label: name, deviceType: "mobile", os: "iOS" },
  scopes: ["orchestration:operate"],
  issuedAt: "2026-12-28T09:00:00.000Z",
  lastConnectedAt: "2026-12-30T10:00:00.000Z",
  connected: true,
  current: false,
});
let revoked = false;
let quiet = false;
// What goes wrong at this address.
const trouble = new Set();
let index = "ready";
let indexing = null;
let sequence = 1;

const http = NodeHttp.createServer((incoming, response) => {
  const path = incoming.url.split("?")[0];
  const reply = (status, body) => {
    response.writeHead(status, { "Content-Type": "application/json" });
    response.end(JSON.stringify(body));
  };
  if (path === "/test/log") return reply(200, log);
  if (deviceFixture && path === "/test/end-next-device-feed") {
    endNextDeviceFeed = true;
    return reply(200, {});
  }
  if (deviceFixture && path === "/test/end-device-feed") {
    deviceRevision++;
    for (const { exit, id } of deviceFeeds) exit(id, {});
    deviceFeeds.clear();
    return reply(200, {});
  }
  if (deviceFixture && path === "/test/device-streams") return reply(200, activeDeviceStreams);
  if (deviceFixture && (path === "/test/device-gone" || path === "/test/device-return")) {
    missingPhone = path.endsWith("gone");
    publishDevices();
    return reply(200, {});
  }
  if (deviceFrame && path.startsWith("/api/device-hub/")) {
    const query = new URL(incoming.url, "http://localhost").searchParams;
    if (query.get("hostId") !== "local" || query.get("wsTicket") !== "fixture") return reply(403, {});
    response.setHeader("Access-Control-Allow-Origin", "*");
    if (path.endsWith("/stream.avcc")) {
      const header = Buffer.alloc(5);
      header.writeUInt32BE(deviceFrame.length + 1);
      header[4] = 4;
      response.writeHead(200, { "Content-Type": "application/octet-stream" });
      const frame = Buffer.concat([header, deviceFrame]);
      response.write(frame);
      const timer = setInterval(() => response.write(frame), 250);
      activeDeviceStreams++;
      response.on("close", () => {
        clearInterval(timer);
        activeDeviceStreams--;
      });
      return;
    }
    if (path.endsWith("/stream.mjpeg")) {
      response.writeHead(200, { "Content-Type": "multipart/x-mixed-replace; boundary=frame" });
      const frame = Buffer.concat([
        Buffer.from("--frame\r\nContent-Type: image/jpeg\r\nContent-Length: " + deviceFrame.length + "\r\n\r\n"),
        deviceFrame,
        Buffer.from("\r\n"),
      ]);
      response.write(frame);
      const timer = setInterval(() => response.write(frame), 250);
      activeDeviceStreams++;
      response.on("close", () => {
        clearInterval(timer);
        activeDeviceStreams--;
      });
      return;
    }
    if (path.endsWith("/screenshot") && incoming.method === "POST") {
      response.writeHead(200, { "Content-Type": "image/png" });
      return response.end(deviceScreenshot);
    }
    return reply(404, {});
  }
  if (path === "/test/unindexed") {
    index = "missing";
    return reply(200, {});
  }
  if (path === "/test/indexed") {
    index = "ready";
    indexing?.();
    return reply(200, {});
  }
  if (path === "/test/drop") {
    quiet = true;
    for (const connection of connections) connection.terminate();
    return reply(200, {});
  }
  if (path.startsWith("/test/trouble/")) {
    trouble.add(path.split("/").pop());
    return reply(200, {});
  }
  if (path === "/test/return") {
    quiet = false;
    return reply(200, {});
  }
  if (path === "/test/revoke") {
    revoked = true;
    for (const connection of connections) connection.terminate();
    return reply(200, {});
  }
  if (path === "/test/devices") {
    devices = [device(`${environment}-phone`, `${label} phone`)];
    return reply(200, {});
  }
  if (quiet) return incoming.socket.destroy();
  if (path === "/.well-known/t3/environment") {
    const answer = () => reply(200, {
      environmentId: environment,
      label,
      serverVersion: "fixture",
      orchestrationProtocolVersion: 2,
      capabilities: {},
    });
    return trouble.has("slow-answer") ? setTimeout(answer, 1000) : answer();
  }
  if (revoked) return reply(401, {});
  if (path === "/api/auth/session")
    return reply(200, {
      authenticated: true,
      permissions,
      scopes: permissions,
      sessionId: "session-1",
    });
  if (path.startsWith("/api/auth/websocket-ticket")) {
    const answer = () => reply(200, { ticket: "fixture" });
    return trouble.has("slow-ticket") ? setTimeout(answer, 1500) : answer();
  }
  if (path === "/api/auth/clients/revoke") {
    let text = "";
    incoming.on("data", (part) => (text += part));
    incoming.on("end", () => {
      const payload = JSON.parse(text);
      log.push({ tag: "auth.revoke", payload });
      const revoked = devices.some((entry) => entry.sessionId === payload.sessionId);
      devices = devices.filter((entry) => entry.sessionId !== payload.sessionId);
      for (const { chunk, id } of watchers) chunk(id, { type: "clientRemoved", payload });
      reply(200, { revoked });
    });
    return;
  }
  if (path === "/oauth/token") {
    log.push({ tag: "oauth.token", payload: {} });
    if (trouble.has("used-code")) return reply(400, {});
    return reply(200, { access_token: "fixture", token_type: "DPoP", expires_in: 3600 });
  }
  return reply(404, {});
});
const sockets = new WebSocketServer({ server: http, verifyClient: () => !trouble.has("no-socket") });
const shells = new Set();
const chats = new Set();
const terminals = new Set();
const screens = new Map();
sockets.on("connection", (connection, request) => {
  if (deviceFixture && request.url.startsWith("/api/device-hub/")) {
    connection.send(Buffer.concat([
      Buffer.from([0x82]),
      Buffer.from(JSON.stringify({ width: 402, height: 874, orientation: "portrait" })),
    ]));
    connection.send(Buffer.from([0x83]));
    connection.on("message", (data) => {
      log.push({ tag: "device-input", payload: { type: data[0] } });
    });
    return;
  }
  connections.add(connection);
  const send = (message) => connection.readyState === 1 && connection.send(JSON.stringify(message));
  const chunk = (id, ...values) => send({ _tag: "Chunk", requestId: id, values });
  const exit = (id, value) =>
    send({ _tag: "Exit", requestId: id, exit: { _tag: "Success", value } });
  const mine = [];
  const watch = (set, entry) => {
    set.add(entry);
    mine.push([set, entry]);
  };
  connection.on("close", () => {
    connections.delete(connection);
    for (const [set, entry] of mine) set.delete(entry);
  });
  connection.on("message", (data) => {
    const { _tag, id, tag, payload } = JSON.parse(data);
    if (_tag === "Ping") return send({ _tag: "Pong" });
    if (_tag !== "Request") return;
    if (JSON.stringify(payload ?? {}).includes("\\u001e")) {
      log.push({ tag: "marked", payload: { tag, payload } });
      return connection.close();
    }
    if (!tag.startsWith("subscribe") && !tag.startsWith("server.get")) log.push({ tag, payload });
    if (deviceFixture) {
      switch (tag) {
        case "subscribeDeviceState":
          if (endNextDeviceFeed) {
            endNextDeviceFeed = false;
            return exit(id, {});
          }
          watch(deviceFeeds, { chunk, exit, id });
          return chunk(id, deviceState());
        case "device.list":
          return exit(id, deviceState());
        case "device.open": {
          const { threadId, hostId, deviceId, platform } = payload;
          const session = { threadId, hostId, deviceId, platform };
          deviceSessions.push(session);
          publishDevices();
          return exit(id, session);
        }
        case "device.close":
          deviceSessions = deviceSessions.filter((session) =>
            session.threadId !== payload.threadId || session.deviceId !== payload.deviceId);
          publishDevices();
          return exit(id, {});
        case "device.detail":
          return exit(id, deviceDetail);
        case "device.action":
          if (payload.type === "setAppearance") deviceDetail.settings.appearance = payload.value;
          if (payload.type === "setTextSize") deviceDetail.settings.textSize = payload.value;
          return exit(id, deviceDetail);
        case "device.shutdown":
          fixtureDevices.find((device) => device.id === payload.deviceId).booted = false;
          publishDevices();
          return exit(id, {});
      }
    }
    switch (tag) {
      case "orchestration.subscribeShell":
        watch(shells, { chunk, id });
        return chunk(id, {
          kind: "snapshot",
          snapshot: {
            snapshotSequence: sequence,
            eventLogId: "log-1",
            projects,
            threads: [...threads.values()],
          },
        });
      case "orchestration.subscribeThread":
        watch(chats, { chunk, id, chat: payload.threadId });
        return chunk(id, {
          kind: "snapshot",
          snapshotSequence: sequence,
          projection: {
            messages: rows(payload.threadId),
            turnItems: items(payload.threadId),
            runs: [],
            runtimeRequests: items(payload.threadId).length
              ? [{ id: "request-1", responseCapability: { type: "live" } }]
              : [],
          },
        });
      case "subscribeAuthAccess":
        if (devices === null) break;
        watch(watchers, { chunk, id });
        return chunk(id, {
          type: "snapshot",
          payload: { pairingLinks: [], clientSessions: devices },
        });
      case "subscribeServerConfig":
        return chunk(id, { type: "snapshot", config: config() });
      case "server.getConfig":
        return exit(id, config());
      case "server.getSettings":
        return exit(id, config().settings);
      case "subscribeTerminalMetadata":
        return chunk(id, { type: "snapshot", terminals: [] });
      case "terminal.open":
        screens.set(payload.threadId + payload.terminalId, `${label} $ `);
        return exit(id, {});
      case "terminal.attach": {
        const key = payload.threadId + payload.terminalId;
        if (!screens.has(key)) screens.set(key, `${label} $ `);
        watch(terminals, { chunk, id, key });
        return chunk(id, {
          type: "snapshot",
          snapshot: {
            history: screens.get(key),
            label: "zsh",
            sequence,
            status: "running",
            cols: payload.cols ?? 80,
            rows: payload.rows ?? 24,
          },
        });
      }
      case "terminal.write": {
        const key = payload.threadId + payload.terminalId;
        screens.set(key, (screens.get(key) ?? "") + payload.data);
        sequence += 1;
        for (const entry of terminals)
          if (entry.key === key)
            entry.chunk(entry.id, { type: "output", sequence, data: payload.data });
        return exit(id, {});
      }
      case "terminal.resize":
      case "terminal.close":
        return exit(id, {});
      case "terminal.continueThread":
        if (payload.threadId === "chat-3")
          return send({
            _tag: "Exit",
            requestId: id,
            exit: {
              _tag: "Failure",
              cause: [
                {
                  _tag: "Fail",
                  error: {
                    _tag: "ThreadTerminalUnavailableError",
                    threadId: "chat-3",
                    reason: "no-session",
                  },
                },
              ],
            },
          });
        return exit(id, {
          threadId: payload.threadId,
          terminalId: "agent-session",
          status: "running",
        });
      case "terminal.returnThread":
        return exit(id, null);
      case "orchestration.searchThreads":
        return exit(id, {
          matches: [...threads.values()]
            .filter((row) => row.title.toLowerCase().includes(payload.query.toLowerCase()))
            .slice(0, 5)
            .map((row) => ({
              threadId: row.id,
              snippet: `${row.title} on ${label}`,
              messageId: "message-1",
            })),
        });
      case "projects.searchEntries":
      case "projects.listEntries":
        return exit(id, {
          entries: [{ path: `${label.toLowerCase().replaceAll(" ", "-")}.md`, kind: "file" }],
          truncated: false,
        });
      case "orchestration.dispatchCommand": {
        sequence += 1;
        const chat = payload.threadId;
        if (payload.type === "thread.create")
          threads.set(chat, {
            ...thread(0),
            id: chat,
            projectId: payload.projectId,
            title: payload.title,
            updatedAt: new Date().toISOString(),
          });
        const row = threads.get(chat);
        if (!row && payload.type?.startsWith("thread.") && !payload.projectId)
          return exit(id, { sequence });
        if (payload.type === "message.dispatch") {
          const message = {
            id: payload.messageId,
            role: "user",
            text: payload.text,
            streaming: false,
            createdAt: new Date().toISOString(),
          };
          rows(chat).push(message);
          for (const entry of chats)
            if (entry.chat === chat)
              entry.chunk(entry.id, {
                kind: "event",
                sequence,
                event: { type: "message.updated", payload: message },
              });
        }
        if (payload.type === "runtime-request.respond" && row) delete row.pendingRuntimeRequest;
        if (payload.type === "thread.metadata.update" && row && payload.title)
          row.title = payload.title;
        if (payload.type === "thread.archive") {
          threads.delete(chat);
          for (const entry of shells)
            entry.chunk(entry.id, {
              kind: "thread.removed",
              location: "active",
              sequence,
              threadId: chat,
            });
        } else if (row) {
          for (const entry of shells)
            entry.chunk(entry.id, {
              kind: "thread.updated",
              location: "active",
              sequence,
              thread: row,
            });
        }
        return exit(id, { sequence });
      }
      case "sample.plan":
        return exit(id, { planId: "plan-9" });
      case "sample.status":
        return exit(id, { sample: null, parentPath: "/sample", hasPlan: true });
      case "sample.remove":
        return exit(id, { projectId: null, keptFolder: null, keptFolders: [`/${label}/shop`] });
      case "plan.action": {
        // The first version takes longer than an ordinary request may take. Every other one has changed.
        if (payload.version === 1)
          return setTimeout(() => exit(id, { planId: payload.planId }), 32000);
        return send({
          _tag: "Exit",
          requestId: id,
          exit: {
            _tag: "Failure",
            cause: [
              {
                _tag: "Fail",
                error: { _tag: "PlanError", code: "other-version", detail: "The plan changed." },
              },
            ],
          },
        });
      }
      case "foxdb.indexProject":
        if (index === "ready") return exit(id, null);
        indexing = () => exit(id, null);
        return;
      case "fox.read":
        if (index === "ready")
          return exit(id, {
            entries: [
              {
                title: "Keep the pinch point fixed",
                handle: "g:1",
                kind: "decision",
                author: "Sample",
                at: null,
                body: null,
              },
            ],
            nextCursor: null,
          });
        return send({
          _tag: "Exit",
          requestId: id,
          exit: {
            _tag: "Failure",
            cause: [{ _tag: "Fail", error: { _tag: "FoxError", reason: "unindexed" } }],
          },
        });
    }
    return send({
      _tag: "Exit",
      requestId: id,
      exit: {
        _tag: "Failure",
        cause: [{ _tag: "Fail", error: { message: "Not in this sample" } }],
      },
    });
  });
});
http.listen(Number(fixedPort), "127.0.0.1", () => console.log(http.address().port));
process.stdin.resume();
process.stdin.on("end", () => process.exit(0));
