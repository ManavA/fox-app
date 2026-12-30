// oxlint-disable-next-line effecttsgo/node-builtin-import -- This standalone build script stages pnpm's physical package tree.
import * as NodeFS from "node:fs";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Bundle paths are resolved on the host before staging.
import * as NodePath from "node:path";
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
        const part = NodePath.basename(path);
        return (
          part !== "node_modules" &&
          !part.endsWith(".map") &&
          !/(?:linux|win32|android|freebsd|darwin-x64|darwin_x64)(?:[-_]|$)/.test(part)
        );
      },
    });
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
for (const name of ["@napi-rs/keyring", "@clerk/electron-passkeys"]) {
  linkDependency(name, NodePath.join(repo, "apps/desktop"), NodePath.join(modules, name), false);
}
if (!NodeFS.existsSync(NodePath.join(server, "dist/client/index.html")))
  throw new Error("Build the production web client first");
NodeFS.cpSync(NodePath.join(server, "dist"), NodePath.join(stage, "server"), {
  recursive: true,
  filter: (path) => !path.endsWith(".map"),
});
