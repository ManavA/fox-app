import * as HostProcess from "@t3tools/shared/HostProcess";
import { expect, test, vi } from "vite-plus/test";
import { findLocalModelProgram, IdleModel } from "./modelRunner.ts";

test("macOS finds the runner in both app bundles and supports an Advanced override", async ({
  onTestFinished,
}) => {
  const [{ mkdir, mkdtemp, realpath, rm, writeFile }, { tmpdir }, { join }] = await Promise.all([
    import("node:fs/promises"),
    import("node:os"),
    import("node:path"),
  ]);
  const directory = await realpath(await mkdtemp(join(tmpdir(), "fox-runner-")));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const contents = join(directory, "Fox.app", "Contents");
  const resources = join(contents, "Resources");
  const bundled = join(resources, "decision-runner", "llama-server");
  const configured = join(directory, "custom-runner");
  const electron = join(contents, "MacOS", "Fox");
  const swift = join(resources, "engine", "bin", "node");
  const find = (executable: string, override: string | null = null) =>
    findLocalModelProgram(override, directory, undefined, "darwin", executable);
  const oldInstall = join(directory, "model-runners", "llama-b13842-bin-macos-arm64.tar.gz");
  await mkdir(oldInstall, { recursive: true });
  await writeFile(join(oldInstall, "executable"), "llama-server");
  await writeFile(join(oldInstall, "llama-server"), "", { mode: 0o755 });
  await writeFile(configured, "", { mode: 0o755 });
  expect(await find(electron)).toBeNull();
  expect(await find(electron, configured)).toEqual({ program: configured, libraryPath: undefined });
  await mkdir(join(resources, "decision-runner"), { recursive: true });
  await writeFile(bundled, "", { mode: 0o755 });
  for (const executable of [electron, swift]) {
    expect(await find(executable)).toEqual({ program: bundled, libraryPath: undefined });
  }
  expect(await find(electron, configured)).toEqual({ program: configured, libraryPath: undefined });
  expect(await find(join(directory, "bin", "node"))).toBeNull();
});

test("an idle model stops and a busy model stays alive", () => {
  const clock = { at: 0 };
  let stops = 0;
  const idle = new IdleModel(
    () => {
      stops++;
    },
    600_000,
    () => clock.at,
  );
  const done = idle.begin();
  clock.at = 700_000;
  idle.check();
  expect(stops).toBe(0);
  done();
  clock.at += 599_999;
  idle.check();
  expect(stops).toBe(0);
  clock.at++;
  idle.check();
  expect(stops).toBe(1);
});

test("a cold start after the idle deadline authenticates and releases its lease when stopped", async ({
  onTestFinished,
}) => {
  const [
    { mkdir, mkdtemp, open, rm, unlink, writeFile },
    { tmpdir },
    { join },
    { LocalModelRunner },
  ] = await Promise.all([
    import("node:fs/promises"),
    import("node:os"),
    import("node:path"),
    import("./modelRunner.ts"),
  ]);
  const directory = await mkdtemp(join(tmpdir(), "fox-runner-"));
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
  const runner = new LocalModelRunner();
  onTestFinished(async () => {
    await runner.dispose();
    vi.useRealTimers();
    await rm(directory, { recursive: true, force: true });
  });
  const executableDir = "llama-b13842";
  const libraryDir = "cudart-llama-b13842-bin-ubuntu-cuda-13.5-x64";
  const releaseDir = join(
    directory,
    "model-runners",
    "llama-b13842-bin-ubuntu-cuda-13.5-x64.tar.gz",
  );
  const libraryPath = join(releaseDir, libraryDir);
  await mkdir(join(releaseDir, executableDir), { recursive: true });
  await mkdir(libraryPath);
  await writeFile(join(releaseDir, "executable"), `${executableDir}/llama-server`);
  const fake = join(releaseDir, executableDir, "llama-server");
  await writeFile(
    fake,
    `#!${process.execPath}
const { createServer } = require("node:http");
const arg = (name) => process.argv[process.argv.indexOf(name) + 1];
const fs = require("node:fs");
const keyPath = arg("--api-key-file");
const key = fs.readFileSync(keyPath, "utf8").trim();
if (fs.statSync(keyPath).mode & 0o077) process.exit(1);
if (process.env.CUDA_DEVICE_ORDER !== "PCI_BUS_ID" ||
    process.env.CUDA_VISIBLE_DEVICES !== "GPU-selected" ||
    process.env.LD_LIBRARY_PATH !== ${JSON.stringify(libraryPath)} ||
    arg("--device") !== "CUDA0") process.exit(1);
if (fs.readFileSync(arg("--model"), "utf8") !== "verified weights") process.exit(1);
createServer(async (request, response) => {
  if (request.headers.authorization !== "Bearer " + key ||
      !key || process.env.LLAMA_API_KEY || arg("--host") !== "127.0.0.1") {
    response.writeHead(401).end();
  } else if (request.url === "/health") {
    response.end("ready");
  } else if (request.url === "/v1/chat/completions") {
    let input = "";
    for await (const chunk of request) input += chunk;
    const body = JSON.parse(input);
    if (body.model !== "local" || arg("--alias") !== "local") return response.writeHead(400).end();
    response.end(JSON.stringify({ choices: [{ message: { content: body.messages[1].content } }] }));
  } else if (request.url === "/v1/systemone") {
    let input = "";
    for await (const chunk of request) input += chunk;
    const body = JSON.parse(input);
    if (body.state.text !== "Ask the owner.") return response.writeHead(400).end();
    response.end(JSON.stringify({ answers: { decision: {
      choice: "question", confidence: 0.95, probabilities: { question: 0.95, report: 0.05 },
    } } }));
  } else response.writeHead(404).end();
}).listen(Number(arg("--port")), arg("--host"));
`,
    { mode: 0o700 },
  );
  const weights = join(directory, "fake.gguf");
  await writeFile(weights, "verified weights");
  await using pinned = await open(weights, "r");
  await unlink(weights);
  let leases = 0;
  vi.advanceTimersByTime(595_000);
  const managed =
    HostProcess.Platform.defaultValue() === "linux" &&
    HostProcess.Architecture.defaultValue() === "x64";
  const launch = {
    id: "fake",
    programPath: managed ? null : fake,
    dataDir: directory,
    runnerBackend: "cuda" as const,
    deviceArgs: ["--n-gpu-layers", "999", "--device", "CUDA0"],
    deviceEnv: {
      CUDA_DEVICE_ORDER: "PCI_BUS_ID",
      CUDA_VISIBLE_DEVICES: "GPU-selected",
      ...(managed ? {} : { LD_LIBRARY_PATH: libraryPath }),
    },
    memoryBytes: 1,
    freeMemory: async () => {
      expect(leases).toBe(1);
      return 2;
    },
    acquire: async (signal: AbortSignal) => {
      vi.advanceTimersByTime(15_000);
      signal.throwIfAborted();
      leases++;
      return {
        files: [{ role: "weights" as const, path: weights, fd: pinned.fd }],
        release: () => {
          leases--;
        },
      };
    },
  };
  const parentEnv = { ...process.env };
  const starting = runner.start(launch);
  expect(await starting).toBe(true);
  expect(process.env).toEqual(parentEnv);
  expect(
    await runner.ask(
      "fake",
      {
        kind: "worker-question",
        state: { text: "Ask the owner." },
        options: ["question", "report"],
        fallback: "report",
      },
      AbortSignal.timeout(1500),
    ),
  ).toEqual({ choice: "question", confidence: 0.95 });
  expect(leases).toBe(1);
  expect(await runner.start({ ...launch, id: "text", mode: "text" })).toBe(false);
  await runner.stop();
  expect(leases).toBe(0);
  expect(runner.state).toBe("stopped");
  expect(await runner.start({ ...launch, id: "text", mode: "text" })).toBe(true);
  expect(
    await runner.chat(
      "text",
      { system: "Title", prompt: "Fix login", maxTokens: 8 },
      AbortSignal.timeout(1_500),
    ),
  ).toBe("Fix login");
  expect(leases).toBe(1);
  await runner.stop();
  expect(leases).toBe(0);
});

test("a healthy server with auth middleware cannot start without authenticated inference", async ({
  onTestFinished,
}) => {
  const [{ mkdtemp, rm, writeFile }, { tmpdir }, { join }, { LocalModelRunner }] =
    await Promise.all([
      import("node:fs/promises"),
      import("node:os"),
      import("node:path"),
      import("./modelRunner.ts"),
    ]);
  const directory = await mkdtemp(join(tmpdir(), "fox-runner-missing-route-"));
  const runner = new LocalModelRunner();
  onTestFinished(async () => {
    await runner.dispose();
    await rm(directory, { recursive: true, force: true });
  });
  const fake = join(directory, "fake-llama");
  await writeFile(
    fake,
    `#!${process.execPath}
const { createServer } = require("node:http");
const arg = (name) => process.argv[process.argv.indexOf(name) + 1];
createServer((request, response) => {
  if (!request.headers.authorization) return response.writeHead(401).end();
  if (request.url === "/health") return response.end("ready");
  response.writeHead(404).end();
}).listen(Number(arg("--port")), arg("--host"));
`,
    { mode: 0o700 },
  );
  expect(
    await runner.start({
      id: "fake",
      programPath: fake,
      memoryBytes: 1,
      freeMemory: async () => 2,
      acquire: async () => ({
        files: [{ role: "weights", path: fake }],
        release: () => {},
      }),
    }),
  ).toBe(false);
  expect(runner.startProblem).toEqual({ reason: "failed" });
  expect(
    await runner.start({
      id: "fake",
      programPath: fake,
      memoryBytes: 3,
      freeMemory: async () => 2,
      acquire: async () => ({
        files: [{ role: "weights", path: fake }],
        release: () => {},
      }),
    }),
  ).toBe(false);
  expect(runner.startProblem).toEqual({ reason: "low-memory", neededBytes: 3, freeBytes: 2 });
});

test("stopping during acquisition aborts verification before the memory check or spawn", async ({
  onTestFinished,
}) => {
  const { LocalModelRunner } = await import("./modelRunner.ts");
  const runner = new LocalModelRunner();
  onTestFinished(() => runner.dispose());
  const verifying = Promise.withResolvers<void>();
  const freeMemory = vi.fn(async () => 2);
  const starting = runner.start({
    id: "fake",
    programPath: process.execPath,
    memoryBytes: 1,
    freeMemory,
    acquire: async (signal) => {
      verifying.resolve();
      signal.throwIfAborted();
      await new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
      );
      throw new Error("Unreachable");
    },
  });
  await verifying.promise;
  await runner.stop();
  expect(await starting).toBe(false);
  expect(runner.state).toBe("stopped");
  expect(freeMemory).not.toHaveBeenCalled();
});

test("an abrupt Fox exit also closes a launcher descendant's socket", async ({
  onTestFinished,
}) => {
  const [{ spawn }, { mkdtemp, rm, writeFile }, { createConnection }, { tmpdir }, { join }] =
    await Promise.all([
      import("node:child_process"),
      import("node:fs/promises"),
      import("node:net"),
      import("node:os"),
      import("node:path"),
    ]);
  const directory = await mkdtemp(join(tmpdir(), "fox-model-watch-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const fake = join(directory, "launcher");
  const socketPath = join(directory, "descendant.sock");
  await writeFile(
    fake,
    `#!${process.execPath}
const { spawn } = require("node:child_process");
const { createServer } = require("node:http");
const arg = (name) => process.argv[process.argv.indexOf(name) + 1];
const descendant = spawn(process.execPath, ["-e", ${JSON.stringify(`
require("node:net").createServer((socket) => socket.write("ready"))
  .listen(${JSON.stringify(socketPath)}, () => console.log("listening"));
`)}], { stdio: ["ignore", "pipe", "ignore"] });
descendant.stdout.once("data", () => {
  createServer((request, response) => {
    if (!request.headers.authorization) return response.writeHead(401).end();
    if (request.url === "/health") return response.end("healthy");
    response.end(JSON.stringify({ answers: { decision: {
      choice: "question", probabilities: { question: 1, report: 0 },
    } } }));
  }).listen(Number(arg("--port")), arg("--host"));
});
`,
    { mode: 0o700 },
  );
  const parent = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const [moduleUrl, path] = process.argv.slice(1);
const { LocalModelRunner } = await import(moduleUrl);
const runner = new LocalModelRunner();
const ready = await runner.start({
  id: "fixture", programPath: path, memoryBytes: 1, freeMemory: async () => 2,
  acquire: async () => ({ files: [{ role: "weights", path }], release() {} }),
});
if (!ready) process.exit(1);
console.log("ready");`,
      new URL("./modelRunner.ts", import.meta.url).href,
      fake,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  const exited = new Promise<[number | null, NodeJS.Signals | null]>((resolve, reject) => {
    parent.once("exit", (code, signal) => resolve([code, signal]));
    parent.once("error", reject);
  });
  onTestFinished(async () => {
    if (parent.exitCode === null && parent.signalCode === null) parent.kill("SIGKILL");
    await exited;
  });
  let errorOutput = "";
  parent.stderr.on("data", (data: Buffer) => {
    errorOutput += data.toString();
  });
  await Promise.race([
    new Promise<Buffer>((resolve) => parent.stdout.once("data", resolve)),
    exited.then(() => {
      throw new Error(`The runner host stopped before startup. ${errorOutput}`);
    }),
  ]);
  const socket = createConnection(socketPath);
  onTestFinished(() => {
    socket.destroy();
  });
  const reply = await new Promise<Buffer>((resolve, reject) => {
    socket.once("data", resolve);
    socket.once("error", reject);
  });
  expect(reply.toString()).toBe("ready");
  const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
  parent.kill("SIGKILL");
  await closed;
  expect(await exited).toEqual([null, "SIGKILL"]);
});

test("a replacement executable invalidates the cached runner identity", async ({
  onTestFinished,
}) => {
  const [
    { mkdtemp, rename, rm, writeFile },
    { tmpdir },
    { join },
    { resolveLocalModelProgramIdentity },
  ] = await Promise.all([
    import("node:fs/promises"),
    import("node:os"),
    import("node:path"),
    import("./modelRunner.ts"),
  ]);
  const directory = await mkdtemp(join(tmpdir(), "fox-runner-identity-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "runner");
  await writeFile(path, "build one", { mode: 0o700 });
  const original = await resolveLocalModelProgramIdentity(path);
  expect(original).toMatch(/^[a-f0-9]{64}$/);
  expect(await resolveLocalModelProgramIdentity(path)).toBe(original);
  const replacement = join(directory, "candidate");
  await writeFile(replacement, "build two", { mode: 0o700 });
  await rename(replacement, path);
  expect(await resolveLocalModelProgramIdentity(path)).not.toBe(original);
});
