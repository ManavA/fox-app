// oxlint-disable effecttsgo/node-builtin-import -- The fixtures write untrusted archives into an isolated directory.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { Header } from "tar";
import { expect, test } from "vite-plus/test";
import assets from "./runnerCatalog.json" with { type: "json" };
import { extractRunnerArchive } from "./runnerInstaller.ts";

test("runner releases pin the platform archive, exact size, tag, and SHA-256", () => {
  expect(Object.keys(assets).sort()).toEqual(["darwin-arm64", "linux-x64"]);
  for (const asset of Object.values(assets)) {
    expect(asset.tag).toMatch(/^b[0-9]+$/);
    expect(asset.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(asset.bytes).toBeGreaterThan(0);
    expect(asset.url).toBe(
      `https://github.com/ggml-org/llama.cpp/releases/download/${asset.tag}/${asset.name}`,
    );
  }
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
      tarEntry("build/libllama.so.0", "File", "library"),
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
