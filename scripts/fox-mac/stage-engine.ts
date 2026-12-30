// oxlint-disable-next-line effecttsgo/node-builtin-import -- This standalone build script stages pnpm's physical package tree.
import * as NodeFS from "node:fs";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Bundle paths are resolved on the host before staging.
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import { selectCliRuntimeExternalDependencies } from "../lib/cli-external-packages.ts";

const repo = NodePath.resolve(import.meta.dirname, "../..");
const stage = NodePath.resolve(
  process.argv[2] ??
    (() => {
      throw new Error("Missing engine stage");
    })(),
);
const server = NodePath.join(repo, "apps/server");
const manifest = (directory: string) =>
  JSON.parse(NodeFS.readFileSync(NodePath.join(directory, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
    os?: string[];
    cpu?: string[];
  };

const modules = NodePath.join(stage, "node_modules");
const installed = NodePath.join(repo, "node_modules/.pnpm");
const copied = new Map<string, string>();

function resolveInstalled(from: string, name: string): string | undefined {
  for (let dir = from; dir.startsWith(repo + NodePath.sep); dir = NodePath.dirname(dir)) {
    const candidate =
      NodePath.basename(dir) === "node_modules"
        ? NodePath.join(dir, name)
        : NodePath.join(dir, "node_modules", name);
    if (NodeFS.existsSync(NodePath.join(candidate, "package.json")))
      return NodeFS.realpathSync(candidate);
  }
  return undefined;
}

const documentation = /^(?:licen[sc]e|copying|copyright|notice|third[-_ ]party)/i;
const development = /^(?:__tests__|test|tests|typings|docs?|man|\.github|\.vscode)$/i;
const foreign = /^(?:linux|win32|android|freebsd|openbsd|sunos)(?:[-_]|$)|^darwin[-_]x64$|^x64$/;

function runtimeFile(path: string): boolean {
  const part = NodePath.basename(path);
  return (
    documentation.test(part) ||
    (!development.test(part) &&
      !foreign.test(part) &&
      !/^(?:readme|changelog|history)(?:\.|$)/i.test(part) &&
      !/\.(?:exe|dll|pdb|lib|map|d\.[cm]?ts|test\.[cm]?[jt]s|spec\.[cm]?[jt]s)$/.test(part))
  );
}

function preserveNotices(source: string, destination: string, excludeModules = true) {
  for (const entry of NodeFS.readdirSync(source, { withFileTypes: true })) {
    if (excludeModules && entry.name === "node_modules") continue;
    const from = NodePath.join(source, entry.name);
    const to = NodePath.join(destination, entry.name);
    if (entry.isDirectory()) {
      preserveNotices(from, to, excludeModules);
    } else if (entry.isFile() && documentation.test(entry.name) && !NodeFS.existsSync(to)) {
      NodeFS.mkdirSync(destination, { recursive: true });
      NodeFS.copyFileSync(from, to);
    }
  }
}

const npm = process.argv[3];
if (npm !== undefined) {
  const destination = NodePath.join(stage, "lib/node_modules/npm");
  NodeFS.cpSync(npm, destination, { recursive: true, verbatimSymlinks: true, filter: runtimeFile });
  preserveNotices(npm, destination, false);
}

function linkDependency(name: string, from: string, target: string, optional: boolean) {
  const source = resolveInstalled(from, name);
  if (source === undefined) {
    if (optional) return;
    throw new Error(`Missing installed runtime dependency ${name} in ${from}`);
  }
  const metadata = manifest(source);
  if (metadata.os && !metadata.os.includes("darwin")) return;
  if (metadata.cpu && !metadata.cpu.includes("arm64")) return;
  if (!source.startsWith(installed + NodePath.sep)) {
    throw new Error(`Expected a locked package in the workspace store: ${name}`);
  }
  let destination = copied.get(source);
  if (destination === undefined) {
    destination = NodePath.join(modules, ".pnpm", NodePath.relative(installed, source));
    copied.set(source, destination);
    NodeFS.cpSync(source, destination, {
      recursive: true,
      verbatimSymlinks: true,
      filter: (path) => {
        const relative = NodePath.relative(source, path);
        if (NodePath.basename(path) === "node_modules" || !runtimeFile(path)) return false;
        if (name === "@cursor/sdk" && relative === "dist/bundled") return false;
        if (name === "zod" && relative === "src") return false;
        if (
          name === "node-pty" &&
          ["src", "scripts", "binding.gyp", "third_party"].includes(relative)
        )
          return false;
        return true;
      },
    });
    preserveNotices(source, destination);
    const parentModules = NodePath.dirname(
      source.includes(`${NodePath.sep}node_modules${NodePath.sep}@`)
        ? NodePath.dirname(destination)
        : destination,
    );
    for (const [dependency, optional] of [
      ...Object.keys(metadata.dependencies ?? {}).map((name) => [name, false] as const),
      ...Object.keys(metadata.optionalDependencies ?? {}).map((name) => [name, true] as const),
      ...Object.keys(metadata.peerDependencies ?? {}).map((name) => [name, true] as const),
    ]) {
      linkDependency(dependency, source, NodePath.join(parentModules, dependency), optional);
    }
  }
  if (target !== destination && !NodeFS.existsSync(target)) {
    NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true });
    NodeFS.symlinkSync(NodePath.relative(NodePath.dirname(target), destination), target, "dir");
  }
}

const required = selectCliRuntimeExternalDependencies(manifest(server).dependencies ?? {});
for (const name of Object.keys(required))
  linkDependency(name, server, NodePath.join(modules, name), false);
// npm expands ONNX’s install-name alias into a second copy of the same Mach-O.
const onnx = NodePath.join(modules, "onnxruntime-node/bin/napi-v6/darwin/arm64");
if (NodeFS.existsSync(onnx)) {
  const entries = NodeFS.readdirSync(onnx);
  const alias = NodePath.join(onnx, "libonnxruntime.1.dylib");
  const versioned = entries.find((name) => /^libonnxruntime\.1\.\d+\.\d+\.dylib$/.test(name));
  if (
    versioned !== undefined &&
    NodeFS.existsSync(alias) &&
    !NodeFS.lstatSync(alias).isSymbolicLink()
  ) {
    const library = NodePath.join(onnx, versioned);
    if (NodeFS.readFileSync(alias).equals(NodeFS.readFileSync(library))) {
      NodeFS.unlinkSync(alias);
      NodeFS.symlinkSync(versioned, alias);
    }
  }
}

if (!NodeFS.existsSync(NodePath.join(server, "dist/client/index.html")))
  throw new Error("Build the production web client first");
NodeFS.cpSync(NodePath.join(server, "dist"), NodePath.join(stage, "server"), {
  recursive: true,
  filter: runtimeFile,
});

// Office tools in the server open these three engines by filename.
const diskEngines = /^(?:docx_edit|pptx_wasm|xlsx_wasm)_bg-/;
const assets = NodePath.join(stage, "server/client/assets");
for (const file of NodeFS.readdirSync(assets, { withFileTypes: true })) {
  if (!file.isFile() || diskEngines.test(file.name) || !/\.(?:m?js|css|wasm)$/.test(file.name))
    continue;
  const source = NodePath.join(assets, file.name);
  const content = NodeFS.readFileSync(source);
  if (content.byteLength < 4096) continue;
  const compressed = NodeZlib.gzipSync(content, { level: 9 });
  if (compressed.byteLength + 4096 >= content.byteLength) continue;
  NodeFS.writeFileSync(source + ".fox-gzip", compressed);
  NodeFS.unlinkSync(source);
}
