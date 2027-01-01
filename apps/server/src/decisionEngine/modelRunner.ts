// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch, effecttsgo/global-timers -- The runner owns the native child handle, loopback health request, and idle timer.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { localModelSupervisorArguments } from "./modelSupervisor.ts";
import type { FoxChooseInput } from "@t3tools/contracts/fox";
import type {
  DecisionRequest,
  DecisionStatus,
  LocalModelStartProblem,
} from "@t3tools/contracts/decisionEngine";
import { askSystemOne, askSystemOneNames } from "./systemOne.ts";
import { installedLocalModelRunner, type LocalModelRunnerBackend } from "./runnerInstaller.ts";
import type { LocalModelLease } from "./modelDownloads.ts";

export class IdleModel {
  #busy = 0;
  #last: number;
  readonly #stop: () => void;
  readonly #limit: number;
  readonly #now: () => number;
  constructor(stop: () => void, limit: number, now: () => number) {
    this.#stop = stop;
    this.#limit = limit;
    this.#now = now;
    this.#last = now();
  }

  begin() {
    this.#busy++;
    return () => {
      this.#busy--;
      this.#last = this.#now();
    };
  }

  check() {
    if (this.#busy === 0 && this.#now() - this.#last >= this.#limit) this.#stop();
  }
}

export async function findLocalModelProgram(
  configured: string | null,
  dataDir?: string,
  backend?: LocalModelRunnerBackend,
  platform = HostProcess.Platform.defaultValue(),
  executable = process.execPath,
) {
  const name = "llama-server";
  const executableDirectory = NodePath.dirname(executable);
  const custom = configured && NodePath.isAbsolute(configured) ? [configured] : [];
  const installed =
    dataDir && platform !== "darwin"
      ? await installedLocalModelRunner(dataDir, platform, undefined, backend)
      : null;
  const locations =
    platform === "darwin"
      ? [...custom, ...macBundleRunnerPaths(executableDirectory)]
      : [
          ...(backend === "cuda"
            ? []
            : [
                NodePath.join(executableDirectory, name),
                NodePath.join(executableDirectory, "resources", "bin", name),
                NodePath.join(executableDirectory, "..", "Resources", "bin", name),
              ]),
          ...custom,
          ...(installed ? [installed.program] : []),
          ...(backend === "cuda"
            ? []
            : (process.env.PATH ?? "")
                .split(NodePath.delimiter)
                .filter(NodePath.isAbsolute)
                .map((path) => NodePath.join(path, name))),
        ];
  for (const location of locations) {
    try {
      if (!(await NodeFSP.stat(location)).isFile()) continue;
      await NodeFSP.access(location, NodeFS.constants.X_OK);
      const program = await NodeFSP.realpath(location);
      return {
        program,
        libraryPath: program === installed?.program ? installed.libraryPath : undefined,
      };
    } catch {
      // Continue to the next candidate.
    }
  }
  return null;
}

function macBundleRunnerPaths(executableDirectory: string) {
  const inContents = (...parts: string[]) =>
    executableDirectory.endsWith(NodePath.join(NodePath.sep, "Contents", ...parts));
  if (inContents("MacOS")) {
    return [
      NodePath.join(executableDirectory, "..", "Resources", "decision-runner", "llama-server"),
    ];
  }
  if (inContents("Resources", "engine", "bin")) {
    return [NodePath.join(executableDirectory, "..", "..", "decision-runner", "llama-server")];
  }
  return [];
}

let cachedProgram: { path: string; stamp: string; identity: string } | undefined;

function executableStamp(stat: NodeFS.BigIntStats) {
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
}

async function programIdentity(path: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  await using file = await NodeFSP.open(
    path,
    NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW,
  );
  const stamp = executableStamp(await file.stat({ bigint: true }));
  if (cachedProgram?.path === path && cachedProgram.stamp === stamp) return cachedProgram.identity;
  const hash = NodeCrypto.createHash("sha256");
  for await (const block of file.createReadStream({ start: 0, autoClose: false, signal })) {
    hash.update(block);
  }
  signal?.throwIfAborted();
  const current = await NodeFSP.lstat(path, { bigint: true });
  if (stamp !== executableStamp(current)) {
    throw new Error("The local model runner changed while it was being checked.");
  }
  const identity = hash.digest("hex");
  cachedProgram = { path, stamp, identity };
  return identity;
}

export async function resolveLocalModelProgramIdentity(
  configured: string | null,
  dataDir?: string,
  backend?: LocalModelRunnerBackend,
) {
  const runner = await findLocalModelProgram(configured, dataDir, backend);
  return runner ? programIdentity(runner.program) : undefined;
}

interface TextPrompt {
  system: string;
  prompt: string;
  maxTokens: number;
}

async function requestText(endpoint: URL, key: string, input: TextPrompt, signal: AbortSignal) {
  const response = await fetch(new URL("/v1/chat/completions", endpoint), {
    method: "POST",
    redirect: "error",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: "local",
      messages: [
        { role: "system", content: input.system },
        { role: "user", content: input.prompt },
      ],
      max_tokens: input.maxTokens,
      stream: false,
      chat_template_kwargs: { enable_thinking: false },
    }),
    signal,
  });
  if (!response.ok) throw new Error(`The local text model returned HTTP ${response.status}.`);
  const result = (await response.json()) as {
    choices?: Array<{ message?: { content?: unknown } }>;
  };
  const text = result.choices?.[0]?.message?.content;
  if (typeof text !== "string" || !text.trim())
    throw new Error("The local text model returned no text.");
  return text.trim();
}

async function loopbackPort() {
  const server = NodeNet.createServer();
  return await new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close((error) => {
        if (error || !address || typeof address === "string") reject(error ?? new Error("No port"));
        else resolve(address.port);
      });
    });
  });
}

interface ModelStart {
  readonly id: string;
  readonly programPath: string | null;
  readonly memoryBytes: number;
  readonly freeMemory: () => Promise<number>;
  readonly dataDir?: string;
  readonly mode?: "text" | "decision";
  readonly deviceArgs?: ReadonlyArray<string>;
  readonly deviceEnv?: NodeJS.ProcessEnv;
  readonly runnerBackend?: LocalModelRunnerBackend;
  readonly acquire: (signal: AbortSignal) => Promise<LocalModelLease>;
}

export class LocalModelRunner {
  state: DecisionStatus["runner"] = "stopped";
  /** What the last start ran into. */
  startProblem: LocalModelStartProblem | undefined;
  #starting: Promise<boolean> | undefined;
  #stopping: Promise<void> | undefined;
  #disposed = false;
  #controller: AbortController | undefined;
  #child: NodeChildProcess.ChildProcess | undefined;
  #closed: Promise<void> | undefined;
  #id: string | undefined;
  #programIdentity: string | undefined;
  #endpoint: URL | undefined;
  #key = "";
  #idle = new IdleModel(
    () => {
      void this.stop();
    },
    600_000,
    performance.now.bind(performance),
  );
  #timer = setInterval(() => {
    if (this.state === "running") this.#idle.check();
  }, 5_000).unref();

  ready(id: string) {
    return this.#id === id && this.state === "running";
  }

  identity(id: string) {
    return this.ready(id) ? this.#programIdentity : undefined;
  }

  start(input: ModelStart): Promise<boolean> {
    if (this.#disposed || this.#stopping) return Promise.resolve(false);
    if (this.ready(input.id)) return Promise.resolve(true);
    if (this.#starting) return this.#id === input.id ? this.#starting : Promise.resolve(false);
    if (this.#child) return Promise.resolve(false);
    const controller = new AbortController();
    this.#controller = controller;
    this.#id = input.id;
    this.state = "starting";
    this.startProblem = undefined;
    this.#starting = this.#start(input, controller.signal).finally(() => {
      if (this.state === "failed") this.startProblem = { reason: "failed" };
      this.#starting = undefined;
    });
    return this.#starting;
  }

  async #start(input: ModelStart, signal: AbortSignal): Promise<boolean> {
    let release: (() => void) | undefined;
    let keyDir: string | undefined;
    try {
      const runner = await findLocalModelProgram(
        input.programPath,
        input.dataDir,
        input.runnerBackend,
      );
      if (!runner) {
        this.state = "missing";
        return false;
      }
      const { program, libraryPath } = runner;
      this.#programIdentity = await programIdentity(program, signal);
      const lease = await input.acquire(signal);
      release = lease.release;
      const fds: number[] = [];
      const files = lease.files.map((file) => ({
        role: file.role,
        path: file.fd === undefined ? file.path : `/dev/fd/${fds.push(file.fd) + 3}`,
      }));
      const model = files.find((file) => file.role === "weights");
      const projector = files.find((file) => file.role === "projector");
      if (!model) throw new Error("Missing weights");
      const port = await loopbackPort();
      const key = NodeCrypto.randomBytes(32).toString("hex");
      keyDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "fox-model-key-"));
      const keyPath = NodePath.join(keyDir, "key");
      await NodeFSP.writeFile(keyPath, `${key}\n`, { mode: 0o600, flag: "wx" });
      const endpoint = new URL(`http://127.0.0.1:${port}`);
      const availableMemory = await input.freeMemory();
      if (!Number.isFinite(availableMemory) || availableMemory < input.memoryBytes) {
        this.state = "low-memory";
        this.startProblem = {
          reason: "low-memory",
          neededBytes: input.memoryBytes,
          freeBytes: Number.isFinite(availableMemory)
            ? Math.max(0, Math.floor(availableMemory))
            : 0,
        };
        return false;
      }
      signal.throwIfAborted();
      const child = NodeChildProcess.spawn(
        process.execPath,
        [
          ...localModelSupervisorArguments(HostProcess.IsExecutable.defaultValue()),
          String(fds.length),
          keyDir,
          program,
          "--host",
          "127.0.0.1",
          "--port",
          String(port),
          "--model",
          model.path,
          "--alias",
          "local",
          "--parallel",
          "1",
          "--ctx-size",
          "4096",
          "--threads",
          "2",
          "--api-key-file",
          keyPath,
          ...(input.deviceArgs ?? ["--n-gpu-layers", "999"]),
          ...(projector ? ["--mmproj", projector.path] : []),
        ],
        {
          detached: true,
          stdio: ["pipe", "ignore", "ignore", "ignore", ...fds],
          env: {
            PATH: process.env.PATH,
            ELECTRON_RUN_AS_NODE: "1",
            ...input.deviceEnv,
            ...(libraryPath ? { LD_LIBRARY_PATH: libraryPath } : {}),
          },
          windowsHide: true,
        },
      );
      child.stdin?.on("error", () => undefined);
      this.#child = child;
      const closeLease = release;
      release = undefined;
      this.#closed = new Promise((resolve) => {
        child.once("error", () => {
          this.state = "failed";
        });
        child.once("close", () => {
          closeLease();
          this.#child = undefined;
          this.#endpoint = undefined;
          this.#key = "";
          this.state = signal.aborted ? "stopped" : "failed";
          resolve();
        });
      });
      const startLimit = AbortSignal.any([signal, AbortSignal.timeout(90_000)]);
      while (this.#child === child) {
        startLimit.throwIfAborted();
        const health = await fetch(new URL("/health", endpoint), {
          signal: AbortSignal.any([startLimit, AbortSignal.timeout(750)]),
          redirect: "error",
          headers: { Authorization: `Bearer ${key}` },
        }).catch(() => undefined);
        await health?.body?.cancel();
        if (health?.ok && this.#child === child) {
          const route = input.mode === "text" ? "/v1/chat/completions" : "/v1/systemone";
          const unauthenticated = await fetch(new URL(route, endpoint), {
            method: "POST",
            redirect: "error",
            headers: { "Content-Type": "application/json" },
            body: "{}",
            signal: AbortSignal.any([startLimit, AbortSignal.timeout(750)]),
          });
          await unauthenticated.body?.cancel();
          if (unauthenticated.status !== 401 && unauthenticated.status !== 403) break;
          if (input.mode === "text") {
            await requestText(
              endpoint,
              key,
              { system: "Reply with one word.", prompt: "Say ready.", maxTokens: 16 },
              startLimit,
            );
          } else if (
            !(await askSystemOne(
              endpoint,
              key,
              {
                kind: "worker-question",
                state: { text: "Ask the owner." },
                options: ["question", "report"],
                fallback: "report",
              },
              startLimit,
            ))
          ) {
            break;
          }
          startLimit.throwIfAborted();
          if (this.#child !== child) break;
          this.#endpoint = endpoint;
          this.#key = key;
          this.state = "running";
          this.#idle.begin()();
          return true;
        }
        await NodeTimersPromises.setTimeout(200, undefined, { signal: startLimit });
      }
      await this.#terminate();
    } catch {
      await this.#terminate();
      this.state = signal.aborted ? "stopped" : "failed";
    } finally {
      release?.();
      if (keyDir) await NodeFSP.rm(keyDir, { force: true, recursive: true }).catch(() => undefined);
    }
    return false;
  }

  async ask(id: string, request: DecisionRequest, signal: AbortSignal) {
    if (!this.ready(id) || !this.#endpoint || !this.#controller) return undefined;
    const finished = this.#idle.begin();
    try {
      return await askSystemOne(
        this.#endpoint,
        this.#key,
        request,
        AbortSignal.any([signal, this.#controller.signal]),
      );
    } finally {
      finished();
    }
  }

  async chooseName(id: string, input: FoxChooseInput, signal: AbortSignal) {
    if (!this.ready(id) || !this.#endpoint || !this.#controller) return undefined;
    const finished = this.#idle.begin();
    try {
      return await askSystemOneNames(
        this.#endpoint,
        this.#key,
        input,
        AbortSignal.any([signal, this.#controller.signal]),
      );
    } finally {
      finished();
    }
  }

  async chat(id: string, input: TextPrompt, signal: AbortSignal) {
    if (!this.ready(id) || !this.#endpoint || !this.#controller) {
      throw new Error("The local text model is unavailable.");
    }
    const finished = this.#idle.begin();
    try {
      return await requestText(
        this.#endpoint,
        this.#key,
        input,
        AbortSignal.any([signal, this.#controller.signal]),
      );
    } finally {
      finished();
    }
  }

  async #terminate() {
    const child = this.#child;
    const closed = this.#closed;
    if (!child || !closed) return;
    child.stdin?.end();
    await closed;
  }

  stop() {
    if (this.#stopping) return this.#stopping;
    this.#controller?.abort();
    this.#stopping = this.#terminate()
      .then(() => this.#starting)
      .then(() => {
        this.state = "stopped";
      })
      .finally(() => {
        this.#stopping = undefined;
      });
    return this.#stopping;
  }

  async dispose() {
    this.#disposed = true;
    clearInterval(this.#timer);
    await this.stop();
  }
}
