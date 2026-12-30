// oxlint-disable effecttsgo/node-builtin-import -- The fixtures write untrusted archives into an isolated directory.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { Header } from "tar";
import { expect, test } from "vite-plus/test";
import assets from "./runnerCatalog.json" with { type: "json" };
import {
  extractRunnerArchive,
  installLocalModelRunner,
  installRunnerRelease,
  localModelRunnerDownloadBytes,
} from "./runnerInstaller.ts";

test("runner releases pin the platform archive, exact size, tag, and SHA-256", () => {
  expect(Object.keys(assets).sort()).toEqual(["darwin-arm64", "linux-x64", "linux-x64-cuda"]);
  for (const release of Object.values(assets)) {
    expect(release.tag).toMatch(/^b[0-9]+$/);
    for (const asset of release.archives) {
      expect(asset.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(asset.bytes).toBeGreaterThan(0);
      expect(asset.url).toBe(
        `https://github.com/ggml-org/llama.cpp/releases/download/${release.tag}/${asset.name}`,
      );
    }
  }
  expect(assets["linux-x64-cuda"].archives.reduce((sum, asset) => sum + asset.bytes, 0)).toBe(
    672880591,
  );
});

test("macOS offers no runner download and never requests an archive", async (context) => {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "fox-runner-install-"));
  context.onTestFinished(() => NodeFSP.rm(directory, { recursive: true, force: true }));
  const request: typeof fetch = () => Promise.reject(new Error("Unexpected runner download"));
  expect(localModelRunnerDownloadBytes("darwin", "arm64")).toBe(0);
  await installLocalModelRunner(directory, AbortSignal.timeout(5_000), request, "darwin", "arm64");
  expect(await NodeFSP.readdir(directory)).toEqual([]);
});

function tarEntry(path: string, type: "File" | "SymbolicLink", value: string) {
  const header = new Header({
    path,
    mode: 0o755,
    type,
    linkpath: type === "SymbolicLink" ? value : "",
    size: type === "File" ? Buffer.byteLength(value) : 0,
  });
  const metadata = Buffer.alloc(512);
  header.encode(metadata);
  if (type === "SymbolicLink") return metadata;
  const body = Buffer.alloc(512);
  body.write(value);
  return Buffer.concat([metadata, body]);
}

test("the runner archive keeps libraries next to the executable", async (context) => {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "fox-runner-archive-"));
  context.onTestFinished(() => NodeFSP.rm(directory, { recursive: true, force: true }));
  const archive = NodePath.join(directory, "runner.tar");
  const payload = NodePath.join(directory, "payload");
  await NodeFSP.mkdir(payload);
  await NodeFSP.writeFile(
    archive,
    Buffer.concat([
      tarEntry("build/llama-server", "File", "runner"),
      tarEntry("build/libllama.so.0.1", "File", "library"),
      tarEntry("build/libllama.so.0", "SymbolicLink", "libllama.so.0.1"),
      tarEntry("build/libllama.so", "SymbolicLink", "libllama.so.0"),
      Buffer.alloc(1024),
    ]),
  );
  expect(await extractRunnerArchive(archive, payload)).toBe("build/llama-server");
  expect(await NodeFSP.readFile(NodePath.join(payload, "build", "libllama.so"), "utf8")).toBe(
    "library",
  );
});

test("the runner archive rejects parent traversal and escaping links", async (context) => {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "fox-runner-archive-"));
  context.onTestFinished(() => NodeFSP.rm(directory, { recursive: true, force: true }));
  const archive = NodePath.join(directory, "runner.tar");
  const payload = NodePath.join(directory, "payload");
  const outside = NodePath.join(directory, "outside");
  await NodeFSP.mkdir(payload);
  await NodeFSP.writeFile(outside, "original");
  for (const entry of [
    tarEntry("../outside", "File", "changed"),
    tarEntry("libllama.so", "SymbolicLink", "../outside"),
    tarEntry("libllama.so", "SymbolicLink", "/tmp/outside"),
  ]) {
    await NodeFSP.writeFile(
      archive,
      Buffer.concat([tarEntry("llama-server", "File", "runner"), entry, Buffer.alloc(1024)]),
    );
    await expect(extractRunnerArchive(archive, payload)).rejects.toThrow();
  }
  expect(await NodeFSP.readFile(outside, "utf8")).toBe("original");
});

test("a bad second archive leaves no runner installed and can be retried", async (context) => {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "fox-runner-install-"));
  context.onTestFinished(() => NodeFSP.rm(directory, { recursive: true, force: true }));
  const program = Buffer.concat([
    tarEntry(
      "build/llama-server",
      "File",
      '#!/bin/sh\ntest -f "$LD_LIBRARY_PATH/libcuda.so" || exit 1\necho 13842',
    ),
    Buffer.alloc(1024),
  ]);
  const libraries = Buffer.concat([
    tarEntry("cuda/libcuda.so", "File", "runtime"),
    Buffer.alloc(1024),
  ]);
  const first = "runner.tar";
  const second = "runtime.tar";
  const archive = (name: string, body: Buffer) => ({
    name,
    bytes: body.length,
    sha256: NodeCrypto.createHash("sha256").update(body).digest("hex"),
    url: `https://github.com/ggml-org/llama.cpp/releases/download/b13842/${name}`,
  });
  const release = {
    tag: "b13842",
    archives: [archive(first, program), archive(second, libraries)],
    libraryDirectory: "cuda",
  };
  const corrupted = Buffer.from(libraries);
  corrupted.writeUInt8(corrupted.readUInt8(512) ^ 1, 512);
  const requests: string[] = [];
  let runtime = corrupted;
  const request: typeof fetch = async (input) => {
    const name = new URL(String(input)).pathname.split("/").at(-1)!;
    requests.push(name);
    return new Response(new Uint8Array(name === first ? program : runtime));
  };
  const signal = AbortSignal.timeout(5_000);
  await expect(installRunnerRelease(directory, release, signal, request)).rejects.toThrow(
    "SHA-256 verification failed",
  );
  expect(requests).toEqual([first, second]);
  const root = NodePath.join(directory, "model-runners");
  expect(await NodeFSP.readdir(root)).toEqual([]);
  runtime = libraries;
  await installRunnerRelease(directory, release, signal, request);
  expect(await NodeFSP.readdir(root)).toEqual([first]);
  expect(await NodeFSP.readFile(NodePath.join(root, first, "cuda/libcuda.so"), "utf8")).toBe(
    "runtime",
  );
});
