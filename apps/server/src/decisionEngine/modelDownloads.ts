// oxlint-disable effecttsgo/node-builtin-import -- The download adapter hashes streamed bytes and opens files with O_NOFOLLOW.
import type {
  LocalModel,
  LocalModelDownloadStatus,
  LocalModelFile,
  LocalModelFileRole,
} from "@t3tools/contracts/localModels";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { getLocalModel } from "./catalog.ts";
import { findLocalModelProgram } from "./modelRunner.ts";
import { installLocalModelRunner, type LocalModelRunnerBackend } from "./runnerInstaller.ts";

const downloadHosts = new Set([
  "huggingface.co",
  "cdn-lfs.huggingface.co",
  "cdn-lfs-us-1.huggingface.co",
  "cdn-lfs-eu-1.huggingface.co",
  "cdn-lfs.hf.co",
  "cdn-lfs-us-1.hf.co",
  "cdn-lfs-eu-1.hf.co",
  "cas-bridge.xethub.hf.co",
  "transfer.xethub.hf.co",
]);

interface DownloadJob {
  controller: AbortController;
  done: Promise<void>;
}

interface LocalModelDownloadsOptions {
  dataDir: string;
  getModel?: (modelId: string) => LocalModel;
  fetch?: typeof fetch;
  ensureRunner?: (
    signal: AbortSignal,
    configured?: string | null,
    backend?: LocalModelRunnerBackend,
  ) => Promise<void>;
}

export interface LocalModelLease {
  files: ReadonlyArray<{ role: LocalModelFileRole; path: string; fd?: number }>;
  release(): void;
}

async function optionalFile(path: string) {
  const file = await NodeFSP.lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (file && (!file.isFile() || file.nlink !== 1))
    throw new Error("Local model storage contains an unexpected file type.");
  return file;
}

export class LocalModelDownloads {
  readonly #dataDir: string;
  readonly #getModel: (modelId: string) => LocalModel;
  readonly #fetch: typeof fetch;
  readonly #ensureRunner: LocalModelDownloadsOptions["ensureRunner"];
  readonly #jobs = new Map<string, DownloadJob>();
  readonly #errors = new Map<string, string>();
  readonly #leases = new Map<string, number>();
  readonly #checks = new Map<string, number>();
  readonly #removing = new Set<string>();
  #closed = false;

  constructor(options: LocalModelDownloadsOptions) {
    this.#dataDir = options.dataDir;
    this.#getModel = options.getModel ?? getLocalModel;
    this.#fetch = options.fetch ?? fetch;
    this.#ensureRunner = options.ensureRunner;
  }

  async #modelDirectory(model: LocalModel, create = false, parentOnly = false) {
    const root = await NodeFSP.realpath(this.#dataDir);
    let directory = root;
    const handles: Array<Awaited<ReturnType<typeof NodeFSP.open>>> = [];
    const dispose = async () => {
      for (const handle of handles.reverse()) await handle.close();
    };
    try {
      const names = ["models", model.id, model.revision];
      for (const [index, name] of names.entries()) {
        if (name === "." || name === ".." || !/^[a-zA-Z0-9_.-]+$/.test(name)) {
          throw new Error("Invalid local model storage path.");
        }
        const next = NodePath.join(directory, name);
        if (create) {
          await NodeFSP.mkdir(next, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== "EEXIST") throw error;
          });
        }
        const opened = await NodeFSP.open(
          next,
          NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_DIRECTORY,
        ).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return undefined;
          if (error.code === "ELOOP" || error.code === "ENOTDIR") {
            throw new Error("Local model storage contains an unexpected directory type.");
          }
          throw error;
        });
        if (!opened) {
          directory = NodePath.join(next, ...names.slice(index + 1));
          break;
        }
        handles.push(opened);
        const stat = await opened.stat();
        if ((stat.mode & 0o022) !== 0 || (process.getuid && stat.uid !== process.getuid())) {
          throw new Error("Local model storage directory has unsafe permissions.");
        }
        directory =
          HostProcess.Platform.defaultValue() === "linux" &&
          !(parentOnly && index === names.length - 1)
            ? `/proc/self/fd/${opened.fd}`
            : next;
      }
      return { directory, [Symbol.asyncDispose]: dispose };
    } catch (error) {
      await dispose();
      throw error;
    }
  }

  async status(modelId: string): Promise<LocalModelDownloadStatus> {
    const model = this.#getModel(modelId);
    await using location = await this.#modelDirectory(model);
    const { directory } = location;
    const sizes = await Promise.all(
      model.files.map(async (file) => {
        const path = NodePath.join(directory, file.name);
        const installed = await optionalFile(path);
        if (installed?.size === file.bytes) return { installed: true, bytes: file.bytes };
        const partial = await optionalFile(`${path}.part`);
        return { installed: false, bytes: Math.min(partial?.size ?? 0, file.bytes) };
      }),
    );
    const downloadedBytes = sizes.reduce((sum, file) => sum + file.bytes, 0);
    const totalBytes = model.files.reduce((sum, file) => sum + file.bytes, 0);
    const error = this.#errors.get(modelId) ?? null;
    let state: LocalModelDownloadStatus["state"] = "not-installed";
    if (this.#checks.has(modelId)) state = "checking";
    else if (this.#jobs.has(modelId)) state = "downloading";
    else if (error) state = "failed";
    else if (sizes.every((file) => file.installed)) state = "installed";
    else if (downloadedBytes > 0) state = "paused";
    return { modelId, state, downloadedBytes, totalBytes, error, inUse: this.#leases.has(modelId) };
  }

  async start(
    modelId: string,
    programPath?: string | null,
    backend?: LocalModelRunnerBackend,
  ): Promise<LocalModelDownloadStatus> {
    const model = this.#getModel(modelId);
    if (!model.ready) throw new Error(model.unavailableReason ?? "This model has no Fox consumer.");
    if (this.#closed) throw new Error("Local model downloads are shutting down.");
    if (this.#removing.has(modelId)) throw new Error("The local model is being removed.");
    if (this.#jobs.size > 0 && !this.#jobs.has(modelId)) {
      throw new Error("Fox is already downloading another model.");
    }
    if (!this.#jobs.has(modelId) && !this.#leases.has(modelId)) {
      const controller = new AbortController();
      this.#errors.delete(modelId);
      const done = Promise.resolve()
        .then(() => this.#ensureRunner?.(controller.signal, programPath, backend))
        .then(() => this.#download(model, controller.signal))
        .catch((error: unknown) => {
          if (!controller.signal.aborted) {
            this.#errors.set(
              modelId,
              (error as NodeJS.ErrnoException)?.code === "ENOSPC"
                ? "Free up space on the model storage volume, then resume or remove this download."
                : error instanceof Error
                  ? error.message
                  : "Local model download failed.",
            );
          }
        })
        .finally(() => this.#jobs.delete(modelId));
      this.#jobs.set(modelId, { controller, done });
    }
    return this.status(modelId);
  }

  async waitForIdle(modelId: string): Promise<LocalModelDownloadStatus> {
    await this.#jobs.get(modelId)?.done;
    return this.status(modelId);
  }

  async cancel(modelId: string): Promise<LocalModelDownloadStatus> {
    this.#getModel(modelId);
    this.#jobs.get(modelId)?.controller.abort();
    return this.waitForIdle(modelId);
  }

  async shutdown(): Promise<void> {
    this.#closed = true;
    const jobs = [...this.#jobs.values()];
    for (const job of jobs) job.controller.abort();
    await Promise.all(jobs.map((job) => job.done));
  }

  async remove(modelId: string): Promise<LocalModelDownloadStatus> {
    const model = this.#getModel(modelId);
    if (this.#leases.has(modelId)) throw new Error("The local model is in use.");
    if (this.#jobs.has(modelId)) throw new Error("Cancel the download before removing the model.");
    if (this.#removing.has(modelId)) throw new Error("The local model is already being removed.");
    this.#removing.add(modelId);
    try {
      await using location = await this.#modelDirectory(model, false, true);
      const { directory } = location;
      await NodeFSP.rm(directory, { force: true, recursive: true });
      this.#errors.delete(modelId);
    } finally {
      this.#removing.delete(modelId);
    }
    return this.status(modelId);
  }

  #beginCheck(modelId: string) {
    this.#checks.set(modelId, (this.#checks.get(modelId) ?? 0) + 1);
    return () => {
      const count = (this.#checks.get(modelId) ?? 1) - 1;
      if (count === 0) this.#checks.delete(modelId);
      else this.#checks.set(modelId, count);
    };
  }

  async acquire(modelId: string, signal?: AbortSignal): Promise<LocalModelLease> {
    const model = this.#getModel(modelId);
    if (!model.ready) throw new Error(model.unavailableReason ?? "This model has no Fox consumer.");
    if (this.#jobs.has(modelId) || this.#removing.has(modelId)) {
      throw new Error("The local model is not installed.");
    }

    this.#leases.set(modelId, (this.#leases.get(modelId) ?? 0) + 1);
    const handles: Array<Awaited<ReturnType<typeof NodeFSP.open>>> = [];
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      for (const handle of handles) void handle.close().catch(() => undefined);
      const remaining = (this.#leases.get(modelId) ?? 1) - 1;
      if (remaining === 0) this.#leases.delete(modelId);
      else this.#leases.set(modelId, remaining);
    };

    const endCheck = this.#beginCheck(modelId);
    try {
      await using location = await this.#modelDirectory(model);
      const { directory } = location;
      const files = [];
      for (const file of model.files) {
        signal?.throwIfAborted();
        const path = NodePath.join(directory, file.name);
        if (!(await optionalFile(path))) throw new Error("The local model is not installed.");
        const snapshot = await NodeFSP.mkdtemp(NodePath.join(directory, ".lease-"));
        const copy = NodePath.join(snapshot, "weights");
        try {
          await using input = await NodeFSP.open(
            path,
            NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW,
          );
          const cloned = await NodeFSP.copyFile(
            path,
            copy,
            NodeFS.constants.COPYFILE_FICLONE_FORCE | NodeFS.constants.COPYFILE_EXCL,
          ).then(
            () => true,
            (error: NodeJS.ErrnoException) => {
              if (
                ["ENOSYS", "ENOTSUP", "EOPNOTSUPP", "EXDEV", "EINVAL"].includes(error.code ?? "")
              ) {
                return false;
              }
              throw error;
            },
          );
          await using output = cloned ? undefined : await NodeFSP.open(copy, "wx", 0o600);
          const handle = await NodeFSP.open(
            copy,
            NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW,
          );
          handles.push(handle);
          if (output) {
            const [writer, reader] = await Promise.all([output.stat(), handle.stat()]);
            if (writer.dev !== reader.dev || writer.ino !== reader.ino) {
              throw new Error("Local model storage changed while opening the verified copy.");
            }
          }
          await NodeFSP.unlink(copy);
          const hash = NodeCrypto.createHash("sha256");
          const stream = (cloned ? handle : input).createReadStream({
            start: 0,
            autoClose: false,
            signal,
          });
          let copied = 0;
          for await (const chunk of stream) {
            copied += chunk.length;
            if (copied > file.bytes) break;
            hash.update(chunk);
            if (output) await output.writeFile(chunk);
          }
          signal?.throwIfAborted();
          if (copied !== file.bytes || hash.digest("hex") !== file.sha256) {
            const [opened, current] = await Promise.all([input.stat(), optionalFile(path)]);
            if (opened.dev === current?.dev && opened.ino === current.ino) {
              await NodeFSP.rm(path, { force: true });
            }
            const error = `SHA-256 verification failed for ${file.name}.`;
            this.#errors.set(modelId, error);
            throw new Error(error);
          }
          files.push({ path: `/dev/fd/${handle.fd}`, fd: handle.fd, role: file.role });
        } finally {
          await NodeFSP.rm(snapshot, { force: true, recursive: true });
        }
      }
      return { files, release };
    } catch (error) {
      release();
      throw error;
    } finally {
      endCheck();
    }
  }

  async #verify(
    modelId: string,
    path: string,
    file: LocalModelFile,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const before = await optionalFile(path);
    if (!before || before.size !== file.bytes) return false;
    const stamp = (stat: typeof before) =>
      `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    const fingerprint = stamp(before);
    const endCheck = this.#beginCheck(modelId);
    try {
      const hash = NodeCrypto.createHash("sha256");
      await using input = await NodeFSP.open(
        path,
        NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW,
      );
      if (stamp(await input.stat()) !== fingerprint) return false;
      const stream = input.createReadStream({ start: 0, autoClose: false, signal });
      for await (const chunk of stream) {
        hash.update(chunk);
      }
      const after = await optionalFile(path);
      signal?.throwIfAborted();
      return !!after && stamp(after) === fingerprint && hash.digest("hex") === file.sha256;
    } finally {
      endCheck();
    }
  }

  async #download(model: LocalModel, signal: AbortSignal): Promise<void> {
    await using location = await this.#modelDirectory(model, true);
    const { directory } = location;
    for (const file of model.files) {
      signal.throwIfAborted();
      const path = NodePath.join(directory, file.name);
      if (await this.#verify(model.id, path, file, signal)) continue;
      await NodeFSP.rm(path, { force: true });
      const partial = `${path}.part`;
      let offset = (await optionalFile(partial))?.size ?? 0;
      if (offset > file.bytes) {
        await NodeFSP.rm(partial, { force: true });
        offset = 0;
      }
      if (offset < file.bytes) {
        await this.#transfer(model, file, partial, offset, signal);
      }
      signal.throwIfAborted();
      if ((await optionalFile(partial))?.size !== file.bytes) {
        throw new Error(`Download ended before receiving all bytes for ${file.name}.`);
      }
      if (!(await this.#verify(model.id, partial, file, signal))) {
        await NodeFSP.rm(partial, { force: true });
        throw new Error(`SHA-256 verification failed for ${file.name}.`);
      }
      signal.throwIfAborted();
      await NodeFSP.rename(partial, path);
    }
  }

  async #response(url: URL, headers: Headers, signal: AbortSignal): Promise<Response> {
    for (let redirects = 0; redirects < 6; redirects++) {
      if (
        url.protocol !== "https:" ||
        url.port ||
        url.username ||
        url.password ||
        !downloadHosts.has(url.hostname)
      ) {
        throw new Error("The model download host is not allowed.");
      }
      const response = await this.#fetch(url, { headers, redirect: "manual", signal }).catch(
        (cause: unknown) => {
          if (signal.aborted || !(cause instanceof TypeError)) throw cause;
          throw new Error("Check your internet connection, then try again.", { cause });
        },
      );
      if (![301, 302, 303, 307, 308].includes(response.status)) return response;
      await response.body?.cancel();
      const location = response.headers.get("location");
      if (!location) throw new Error("The model download redirect has no location.");
      url = new URL(location, url);
    }
    throw new Error("The model download exceeded the redirect limit.");
  }

  async #transfer(
    model: LocalModel,
    file: LocalModelFile,
    partial: string,
    offset: number,
    signal: AbortSignal,
  ): Promise<void> {
    const headers = new Headers({ "Accept-Encoding": "identity" });
    if (offset > 0) headers.set("Range", `bytes=${offset}-`);
    const url = new URL(
      `${model.source}/resolve/${model.revision}/${encodeURIComponent(file.name)}`,
    );
    const response = await this.#response(url, headers, signal);
    try {
      if (response.status === 206) {
        if (
          response.headers.get("content-range") !==
          `bytes ${offset}-${file.bytes - 1}/${file.bytes}`
        ) {
          throw new Error("The model server sent an unexpected byte range.");
        }
      } else if (response.status === 200) {
        offset = 0;
      } else {
        throw new Error(`The model server returned HTTP ${response.status}.`);
      }
      if (!response.body) throw new Error("The model server sent an empty response.");

      const flags =
        NodeFS.constants.O_WRONLY |
        NodeFS.constants.O_CREAT |
        NodeFS.constants.O_NOFOLLOW |
        (offset > 0 ? NodeFS.constants.O_APPEND : 0);
      await using output = await NodeFSP.open(partial, flags, 0o600);
      const status = await output.stat();
      if (!status.isFile() || status.nlink !== 1 || (offset > 0 && status.size !== offset)) {
        throw new Error("Local model storage changed during download.");
      }
      if (offset === 0) await output.truncate();
      const reader = response.body.getReader();
      try {
        for (;;) {
          signal.throwIfAborted();
          const { value, done } = await reader.read();
          if (done) break;
          signal.throwIfAborted();
          if (offset + value.byteLength > file.bytes) {
            throw new Error(`The model server sent too many bytes for ${file.name}.`);
          }
          await output.writeFile(value);
          offset += value.byteLength;
        }
      } finally {
        reader.releaseLock();
      }
    } finally {
      await response.body?.cancel().catch(() => undefined);
    }
  }
}

export function createLocalModelDownloads(
  dataDir: string,
  platform = HostProcess.Platform.defaultValue(),
  arch = HostProcess.Architecture.defaultValue(),
) {
  return new LocalModelDownloads({
    dataDir,
    ensureRunner: async (signal, configured, backend) => {
      if (
        platform !== "darwin" &&
        !(await findLocalModelProgram(configured ?? null, dataDir, backend))
      ) {
        await installLocalModelRunner(dataDir, signal, fetch, platform, arch, backend);
      }
    },
  });
}
