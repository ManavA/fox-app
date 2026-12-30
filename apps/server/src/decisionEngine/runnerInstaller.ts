// oxlint-disable effecttsgo/node-builtin-import -- The installer verifies an archive and checks the installed native executable.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { x as extract } from "tar";
import assets from "./runnerCatalog.json" with { type: "json" };

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);
const redirectHosts = new Set([
  "github.com",
  "release-assets.githubusercontent.com",
  "objects.githubusercontent.com",
]);
const validPath = (path: string) =>
  path
    .replace(/\/$/, "")
    .split("/")
    .every((part) => /^[a-zA-Z0-9_.+-]+$/.test(part) && part !== "." && part !== "..");

export type LocalModelRunnerBackend = "cuda";

interface RunnerArchive {
  name: string;
  bytes: number;
  sha256: string;
  url: string;
}

interface RunnerRelease {
  tag: string;
  archives: ReadonlyArray<RunnerArchive>;
  libraryDirectory?: string;
}

function releaseFor(
  platform: NodeJS.Platform,
  arch: NodeJS.Architecture,
  backend?: LocalModelRunnerBackend,
): RunnerRelease | undefined {
  if (platform === "darwin" && arch === "arm64") return assets["darwin-arm64"];
  if (platform === "linux" && arch === "x64") {
    return backend === "cuda" ? assets["linux-x64-cuda"] : assets["linux-x64"];
  }
  return undefined;
}

export function localModelRunnerDownloadBytes(
  platform: NodeJS.Platform,
  arch: NodeJS.Architecture,
  backend?: LocalModelRunnerBackend,
) {
  return (
    releaseFor(platform, arch, backend)?.archives.reduce(
      (sum, archive) => sum + archive.bytes,
      0,
    ) ?? 0
  );
}

async function runnerLibraryPath(directory: string, release: RunnerRelease) {
  if (!release.libraryDirectory) return undefined;
  const path = NodePath.join(directory, release.libraryDirectory);
  if (!(await NodeFSP.lstat(path)).isDirectory() || (await NodeFSP.realpath(path)) !== path) {
    throw new Error("The local model runner library directory is invalid.");
  }
  return path;
}

async function runnerRoot(dataDir: string, create = false) {
  const root = NodePath.join(await NodeFSP.realpath(dataDir), "model-runners");
  if (create) {
    await NodeFSP.mkdir(root, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
  }
  const stat = await NodeFSP.lstat(root).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (
    stat &&
    (!stat.isDirectory() ||
      (stat.mode & 0o022) !== 0 ||
      (process.getuid && stat.uid !== process.getuid()))
  ) {
    throw new Error("Local model runner storage contains an unexpected directory.");
  }
  return root;
}

export async function installedLocalModelRunner(
  dataDir: string,
  platform = HostProcess.Platform.defaultValue(),
  arch = HostProcess.Architecture.defaultValue(),
  backend?: LocalModelRunnerBackend,
) {
  const release = releaseFor(platform, arch, backend);
  const archive = release?.archives[0];
  if (!release || !archive) return null;
  try {
    const directory = NodePath.join(await runnerRoot(dataDir), archive.name);
    if (!(await NodeFSP.lstat(directory)).isDirectory()) return null;
    const marker = NodePath.join(directory, "executable");
    await using file = await NodeFSP.open(
      marker,
      NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW,
    );
    if ((await file.stat()).size > 512) return null;
    const relative = (await file.readFile("utf8")).trim();
    if (!validPath(relative) || NodePath.basename(relative) !== "llama-server") return null;
    const program = NodePath.join(directory, relative);
    if (!(await NodeFSP.lstat(program)).isFile()) return null;
    if ((await NodeFSP.realpath(program)) !== program) return null;
    await NodeFSP.access(program, NodeFS.constants.X_OK);
    return { program, libraryPath: await runnerLibraryPath(directory, release) };
  } catch {
    return null;
  }
}

async function fetchRelease(url: URL, request: typeof fetch, signal: AbortSignal) {
  for (let i = 0; i < 6; i++) {
    if (
      url.protocol !== "https:" ||
      url.port ||
      url.username ||
      url.password ||
      !redirectHosts.has(url.hostname)
    ) {
      throw new Error("The local model runner download host is not allowed.");
    }
    const response = await request(url, {
      signal,
      redirect: "manual",
      headers: { "Accept-Encoding": "identity" },
    });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    await response.body?.cancel();
    const location = response.headers.get("location");
    if (!location) throw new Error("The local model runner download has an invalid redirect.");
    url = new URL(location, url);
  }
  throw new Error("The local model runner download exceeded the redirect limit.");
}

export async function extractRunnerArchive(
  archive: string,
  directory: string,
  expectExecutable = true,
) {
  const root = await NodeFSP.realpath(directory);
  const links: Array<{ path: string; target: string }> = [];
  let invalid = false;
  let executable = "";
  let extractedBytes = 0;
  await extract({
    file: archive,
    cwd: root,
    strict: true,
    filter: (rawPath, entry) => {
      const path = rawPath.startsWith("./") ? rawPath.slice(2) : rawPath;
      if (path === "" && "type" in entry && entry.type === "Directory") return false;
      if (!validPath(path) || !("type" in entry)) {
        invalid = true;
        return false;
      }
      const regular = entry.type === "File" || entry.type === "OldFile";
      if (entry.type === "SymbolicLink") {
        const target = entry.linkpath;
        if (!target || !validPath(target) || NodePath.basename(target) !== target) {
          invalid = true;
        } else {
          links.push({ path, target });
        }
        return false;
      }
      if (!regular && entry.type !== "Directory") {
        invalid = true;
        return false;
      }
      extractedBytes += entry.size ?? 0;
      if (extractedBytes > 2 * 1024 ** 3) {
        invalid = true;
        return false;
      }
      if (regular && NodePath.basename(path) === "llama-server") {
        if (executable) invalid = true;
        executable = path;
      }
      return !invalid;
    },
  });
  if (invalid || Boolean(executable) !== expectExecutable)
    throw new Error("The local model runner archive has an unexpected layout.");
  for (const link of links) {
    const path = NodePath.join(root, link.path);
    const parent = NodePath.dirname(path);
    if ((await NodeFSP.realpath(parent)) !== parent) {
      throw new Error("The local model runner archive has an unexpected layout.");
    }
    await NodeFSP.symlink(link.target, path);
  }
  if (!executable) return "";
  const program = NodePath.join(root, executable);
  if (!(await NodeFSP.lstat(program)).isFile() || (await NodeFSP.realpath(program)) !== program) {
    throw new Error("The local model runner executable is invalid.");
  }
  return executable;
}

const license = `MIT License

Copyright (c) 2023 The ggml authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
`;

export async function installLocalModelRunner(
  dataDir: string,
  signal: AbortSignal,
  request: typeof fetch = fetch,
  platform = HostProcess.Platform.defaultValue(),
  arch = HostProcess.Architecture.defaultValue(),
  backend?: LocalModelRunnerBackend,
) {
  const release = releaseFor(platform, arch, backend);
  if (!release || (await installedLocalModelRunner(dataDir, platform, arch, backend))) return;
  await installRunnerRelease(dataDir, release, platform, signal, request);
}

export async function installRunnerRelease(
  dataDir: string,
  release: RunnerRelease,
  platform: NodeJS.Platform,
  signal: AbortSignal,
  request: typeof fetch,
) {
  const [main, ...dependencies] = release.archives;
  if (!main) throw new Error("The local model runner release has no executable archive.");
  const root = await runnerRoot(dataDir, true);
  const staging = await NodeFSP.mkdtemp(NodePath.join(root, ".install-"));
  try {
    for (const asset of release.archives) {
      signal.throwIfAborted();
      await downloadArchive(asset, staging, signal, request);
    }
    const payload = NodePath.join(staging, "payload");
    await NodeFSP.mkdir(payload, { mode: 0o700 });
    const executable = await extractRunnerArchive(NodePath.join(staging, main.name), payload);
    for (const asset of dependencies) {
      signal.throwIfAborted();
      await extractRunnerArchive(NodePath.join(staging, asset.name), payload, false);
    }
    const libraryPath = await runnerLibraryPath(payload, release);
    const program = NodePath.join(payload, executable);
    if (platform === "darwin") {
      await execFile("/usr/sbin/spctl", ["--assess", "--type", "execute", program], {
        signal,
        timeout: 10_000,
      }).catch(() => {
        signal.throwIfAborted();
        throw new Error(
          "macOS did not approve the downloaded runner. Select an approved runner in Advanced settings.",
        );
      });
    }
    const { stdout, stderr } = await execFile(program, ["--version"], {
      signal,
      timeout: 10_000,
      env: { PATH: process.env.PATH, ...(libraryPath ? { LD_LIBRARY_PATH: libraryPath } : {}) },
    });
    if (!new RegExp(`\\b${release.tag.slice(1)}\\b`).test(`${stdout}\n${stderr}`)) {
      throw new Error("The local model runner reported an unexpected version.");
    }
    await NodeFSP.writeFile(
      NodePath.join(NodePath.dirname(program), "LICENSE.llama.cpp"),
      license,
      { flag: "wx", mode: 0o600 },
    );
    await NodeFSP.writeFile(NodePath.join(payload, "executable"), executable, {
      flag: "wx",
      mode: 0o600,
    });
    signal.throwIfAborted();
    await NodeFSP.rename(payload, NodePath.join(root, main.name));
  } finally {
    await NodeFSP.rm(staging, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function downloadArchive(
  asset: RunnerArchive,
  staging: string,
  signal: AbortSignal,
  request: typeof fetch,
) {
  const archive = NodePath.join(staging, asset.name);
  const response = await fetchRelease(new URL(asset.url), request, signal);
  try {
    if (!response.ok || !response.body) {
      throw new Error(`The local model runner download returned HTTP ${response.status}.`);
    }
    await using output = await NodeFSP.open(archive, "wx", 0o600);
    const hash = NodeCrypto.createHash("sha256");
    const reader = response.body.getReader();
    let received = 0;
    try {
      for (;;) {
        signal.throwIfAborted();
        const { done, value } = await reader.read();
        if (done) break;
        received += value.byteLength;
        if (received > asset.bytes)
          throw new Error("The local model runner download is larger than expected.");
        hash.update(value);
        await output.writeFile(value);
      }
    } finally {
      reader.releaseLock();
    }
    if (received !== asset.bytes || hash.digest("hex") !== asset.sha256) {
      throw new Error("SHA-256 verification failed for the local model runner.");
    }
  } finally {
    await response.body?.cancel().catch(() => undefined);
  }
}
