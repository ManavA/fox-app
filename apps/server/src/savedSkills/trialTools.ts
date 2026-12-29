import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveCommandPath } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as ProcessRunner from "../processRunner.ts";
import { examGit } from "./improvementExam.ts";
import type { TrialDependency, TrialTools } from "./improvementSandbox.ts";
import type { TestRunner } from "./trialChecks.ts";

const lockfiles = [
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
];
const codexTargets: Record<string, string> = {
  "linux-x64": "x86_64-unknown-linux-musl",
  "linux-arm64": "aarch64-unknown-linux-musl",
  "darwin-x64": "x86_64-apple-darwin",
  "darwin-arm64": "aarch64-apple-darwin",
};
const newestFirst = (a: string, b: string) => b.localeCompare(a, "en", { numeric: true });

/** Finds the real Node.js and Codex behind version managers, and a project's packages. */
export const makeTrialTools = Effect.fn("SkillImprovement.trialTools")(function* (
  platform: "linux" | "darwin",
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.ProcessRunner;
  const home = yield* HostProcess.HomeDirectory;
  const env = yield* HostProcess.Environment;
  const arch = yield* HostProcess.Architecture;

  const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();

  const exists = (file: string) => fs.exists(file).pipe(Effect.orElseSucceed(() => false));
  const realPath = (file: string) =>
    fs.realPath(file).pipe(Effect.orElseSucceed((): string | undefined => undefined));
  const firstExisting = Effect.fnUntraced(function* (files: readonly string[]) {
    for (const file of files) if (yield* exists(file)) return file;
    return undefined;
  });

  /** PATH, then the places where version managers keep a default, for a start without a shell. */
  const searchPath = Effect.gen(function* () {
    const nvm = path.join(env.NVM_DIR ?? path.join(home, ".nvm"), "versions", "node");
    const versions = yield* fs.readDirectory(nvm).pipe(Effect.orElseSucceed((): string[] => []));
    const data = env.XDG_DATA_HOME ?? path.join(home, ".local", "share");
    return [
      env.PATH ?? "",
      path.join(env.VOLTA_HOME ?? path.join(home, ".volta"), "bin"),
      path.join(env.MISE_DATA_DIR ?? path.join(data, "mise"), "shims"),
      ...[
        env.FNM_DIR,
        path.join(data, "fnm"),
        path.join(home, "Library", "Application Support", "fnm"),
      ].flatMap((directory) =>
        directory ? [path.join(directory, "aliases", "default", "bin")] : [],
      ),
      ...versions.toSorted(newestFirst).map((version) => path.join(nvm, version, "bin")),
      platform === "darwin" ? "/opt/homebrew/bin" : "/home/linuxbrew/.linuxbrew/bin",
      "/usr/local/bin",
    ]
      .filter(Boolean)
      .join(":");
  });

  const ask = Effect.fnUntraced(function* (command: string, args: readonly string[], cwd = home) {
    const result = yield* runner
      .run({
        command,
        args,
        cwd,
        env: { ...env, HOME: home, PATH: yield* searchPath, RUSTUP_AUTO_INSTALL: "0" },
        timeout: "10 seconds",
        maxOutputBytes: 4_096,
      })
      .pipe(Effect.option);
    if (result._tag === "None" || result.value.code !== 0) return;
    const file = result.value.stdout.trim();
    return path.isAbsolute(file) && !file.includes("\n") ? yield* realPath(file) : undefined;
  });
  const locate = Effect.fnUntraced(function* (command: string) {
    return yield* resolveCommandPath(command, { env: { ...env, PATH: yield* searchPath } }).pipe(
      Effect.orElseSucceed((): string | undefined => undefined),
    );
  });

  const inSystem = (file: string) =>
    file.startsWith("/usr/") || (platform === "darwin" && file.startsWith("/opt/homebrew/"));

  const findNode = Effect.fn("SkillImprovement.findNode")(function* () {
    // A shim runs the version it chose, so Node itself says where it is.
    const command = yield* locate("node");
    const node = command && (yield* ask(command, ["-p", "process.execPath"]));
    if (!node) return;
    const bin = path.dirname(node);
    const prefix = path.dirname(bin);
    if (inSystem(node)) {
      return {
        path: platform === "darwin" ? [bin] : [],
        read: platform === "darwin" && node.startsWith("/opt/homebrew/") ? ["/opt/homebrew"] : [],
        links: [],
      } satisfies TrialTools;
    }
    const brew = node.split("/Cellar/")[0]!;
    if (brew !== node) {
      // Homebrew's Node loads libraries from the other packages.
      const read = ["Cellar", "opt", "lib", "bin"].map((name) => path.join(brew, name));
      return {
        path: [bin, path.join(brew, "bin")],
        read: yield* Effect.filter(read, exists),
        links: [],
      } satisfies TrialTools;
    }
    const npm = path.join(prefix, "lib", "node_modules", "npm");
    const hasNpm = yield* exists(path.join(npm, "bin", "npm-cli.js"));
    return {
      path: [bin],
      read: hasNpm ? [node, npm] : [node],
      links: hasNpm
        ? [
            {
              path: path.join(bin, "npm"),
              target: "../lib/node_modules/npm/bin/npm-cli.js",
            },
          ]
        : [],
    } satisfies TrialTools;
  });

  const findCodex = Effect.fn("SkillImprovement.findCodex")(function* () {
    const command = yield* locate("codex");
    let file = command && (yield* realPath(command));
    if (!command || !file) return;
    const manager = path.basename(file);
    if (manager === "volta-shim") {
      const volta = path.join(path.dirname(command), "volta");
      file = yield* ask((yield* exists(volta)) ? volta : "volta", ["which", "codex"]);
    } else if (manager === "mise") {
      file = yield* ask(file, ["which", "codex"]);
    }
    if (!file) return;
    if (path.basename(file) === "codex.js") {
      // The npm package only starts the program of its platform package.
      const target = codexTargets[`${platform}-${arch}`];
      if (!target) return;
      const root = path.dirname(path.dirname(file));
      const name = `codex-${platform}-${arch}`;
      const vendor = yield* firstExisting(
        [
          path.join(root, "node_modules", "@openai", name, "vendor", target),
          path.join(path.dirname(root), name, "vendor", target),
          path.join(root, "vendor", target),
        ].map((directory) => path.join(directory, "bin", "codex")),
      );
      file = vendor && (yield* realPath(vendor));
      if (!file) return;
    }
    const folder = path.dirname(path.dirname(file));
    const packaged = yield* exists(path.join(folder, "codex-package.json"));
    return { command: file, read: [packaged ? folder : file].filter((item) => !inSystem(item)) };
  });

  const cached = <A extends { readonly read: readonly string[] }, R>(
    find: Effect.Effect<A | undefined, never, R>,
  ) => {
    let found: A | undefined;
    return Effect.gen(function* () {
      if (!found || !(yield* Effect.forEach(found.read, exists)).every(Boolean)) {
        found = yield* find;
      }
      return found;
    });
  };

  const sameLockfile = Effect.fnUntraced(function* (root: string, checkout: string) {
    const read = (file: string) => fs.readFileString(file).pipe(Effect.orElseSucceed(() => ""));
    let found = false;
    for (const name of lockfiles) {
      const recorded = yield* read(path.join(checkout, name));
      if (recorded !== (yield* read(path.join(root, name)))) return false;
      found ||= recorded !== "";
    }
    return found;
  });

  /**
   * Gives a checkout the project's installed packages. `undefined` means that they do not belong to
   * this commit, so a check there would prove nothing.
   */
  const dependencies = Effect.fn("SkillImprovement.dependencies")(
    function* (root: string, checkout: string, proved = false) {
      // Checks that passed with these packages have already shown that they fit.
      if (!proved && !(yield* exists(path.join(root, "node_modules")))) return [];
      if (!proved && !(yield* sameLockfile(root, checkout))) return;
      const manifests = yield* examGit(runner, platform, checkout, [
        "ls-files",
        "-z",
        "--",
        "package.json",
        ":(glob)**/package.json",
      ]);
      if (manifests === undefined) return;
      const found: TrialDependency[] = [];
      for (const manifest of new Set(manifests.split("\0").filter(Boolean))) {
        const folder = path.join(path.dirname(manifest), "node_modules");
        const source = yield* realPath(path.join(root, folder));
        if (!source || path.basename(source) !== "node_modules") continue;
        const parent = path.join(checkout, path.dirname(manifest));
        // A tracked link could point the copy outside the checkout.
        if ((yield* realPath(parent)) !== parent) {
          if (proved) continue;
          return;
        }
        const target = path.join(checkout, folder);
        if (platform === "darwin") {
          // The clone shares its blocks with the project, but a write in it stays there.
          yield* fs.remove(target, { recursive: true, force: true });
          const copied = yield* runner.run({
            command: "/bin/cp",
            args: ["-c", "-R", source, target],
            cwd: checkout,
            timeout: "2 minutes",
            maxOutputBytes: 4_096,
          });
          if (copied.code !== 0) return;
        } else {
          yield* fs.makeDirectory(target, { recursive: true });
        }
        const caches = yield* Effect.filter([".cache", ".vite", ".vite-temp"], (name) =>
          exists(path.join(source, name)),
        );
        found.push({ source, folder, caches });
      }
      return found;
    },
    Effect.orElseSucceed((): TrialDependency[] | undefined => undefined),
  );

  /** What a check needs besides the checkout. Build results go to `cache`, never to the project. */
  const toolchain = Effect.fn("SkillImprovement.toolchain")(function* (
    kind: TestRunner,
    root: string,
    dir: string,
    cache: string,
  ) {
    const outside = (folders: readonly (string | undefined)[]) =>
      Effect.filter(
        folders.filter((folder) => folder !== undefined && !inSystem(folder)) as string[],
        exists,
      );
    switch (kind) {
      case "vitest":
      case "jest":
      case "node": {
        const node = yield* cachedNode;
        return node && ({ ...node, env: { NO_COLOR: "1" } } satisfies TrialTools);
      }
      case "cargo": {
        const command = yield* locate("rustc");
        const sysroot = command && (yield* ask(command, ["--print", "sysroot"], root));
        if (!sysroot) return;
        const cargo = env.CARGO_HOME ?? path.join(home, ".cargo");
        return {
          path: [path.join(sysroot, "bin")],
          read: yield* outside([sysroot, path.join(cargo, "registry"), path.join(cargo, "git")]),
          links: [],
          writable: [cache],
          env: {
            CARGO_HOME: cargo,
            CARGO_NET_OFFLINE: "true",
            CARGO_TARGET_DIR: path.join(cache, "cargo"),
            CARGO_PROFILE_DEV_DEBUG: "0",
            CARGO_PROFILE_TEST_DEBUG: "0",
            CARGO_TERM_COLOR: "never",
          },
        } satisfies TrialTools;
      }
      case "go": {
        const command = yield* locate("go");
        const goroot = command && (yield* ask(command, ["env", "GOROOT"], root));
        if (!goroot) return;
        const modules = yield* ask(command, ["env", "GOMODCACHE"], root);
        return {
          path: [path.join(goroot, "bin")],
          read: yield* outside([goroot, modules]),
          links: [],
          writable: [cache],
          env: {
            ...(modules ? { GOMODCACHE: modules } : {}),
            GOCACHE: path.join(cache, "go"),
            GOPROXY: "off",
            GOTOOLCHAIN: "local",
          },
        } satisfies TrialTools;
      }
      case "pytest": {
        const venv = yield* firstExisting(
          [dir, ""].flatMap((folder) =>
            [".venv", "venv"].map((name) => path.join(root, folder, name, "pyvenv.cfg")),
          ),
        );
        const shared = {
          links: [],
          // A project installed for editing points at its own folder, which a trial cannot see.
          env: { PYTHONPATH: "src:.", PYTHONDONTWRITEBYTECODE: "1", NO_COLOR: "1" },
        };
        if (venv) {
          const settings = yield* fs.readFileString(venv).pipe(Effect.orElseSucceed(() => ""));
          const base = /^home\s*=\s*(.+)$/mu.exec(settings)?.[1]?.trim();
          const python = base && (yield* realPath(path.join(base, "python3")));
          const folder = path.dirname(venv);
          return {
            ...shared,
            path: [path.join(folder, "bin")],
            read: yield* outside([
              folder,
              base && path.dirname(base),
              python ? path.dirname(path.dirname(python)) : undefined,
            ]),
          } satisfies TrialTools;
        }
        const command = yield* locate("python3");
        const prefix =
          command && (yield* ask(command, ["-I", "-c", "import sys;print(sys.prefix)"]));
        return (
          prefix &&
          ({
            ...shared,
            path: [path.join(prefix, "bin")],
            read: yield* outside([prefix]),
          } satisfies TrialTools)
        );
      }
      case "swift": {
        const command = yield* locate("swift");
        const swift = command && (yield* realPath(command));
        if (!swift) return;
        return {
          path: [path.dirname(swift)],
          read: yield* outside([path.dirname(path.dirname(swift))]),
          links: [],
          writable: [cache],
          env: { SWIFTPM_BUILD_DIR: path.join(cache, "swift") },
        } satisfies TrialTools;
      }
    }
  });
  const cachedNode = cached(findNode()).pipe(Effect.provideContext(services));

  return {
    toolchain: (...input: Parameters<typeof toolchain>) =>
      toolchain(...input).pipe(Effect.provideContext(services)),
    node: cachedNode,
    codex: cached(findCodex()).pipe(Effect.provideContext(services)),
    dependencies,
  };
});
