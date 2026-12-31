import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Net from "@t3tools/shared/Net";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as CheckoutCloner from "../vcs/CheckoutCloner.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { localPage } from "./pages.ts";

const START_TIMEOUT = "90 seconds";
const LINK_TIMEOUT = "60 seconds";
const MAX_COPIED_FOLDERS = 60;
/** Ignored by Git, yet a start command needs them. Caches stay behind, so the two servers share none. */
const NEEDED_FOLDER = /(?:^|\/)(?:node_modules|\.venv|venv|vendor)\/$/u;
const NEEDED_FILE = /(?:^|\/)\.env(?:\.[^/]*)?$/u;
const CACHE_FOLDERS = [".vite", ".vite-temp", ".cache"];
const PRINTED_ADDRESS =
  /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::\d+)?[^\s"'\u001b]*/gu;

export class PageServerError extends Schema.TaggedError<PageServerError>()("PageServerError", {
  reason: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return this.reason;
  }
}

const failed = (reason: string) => (cause: unknown) => new PageServerError({ reason, cause });

/** The files of a commit in a folder of their own. The repository and its worktrees stay as they are. */
export const checkoutCommit = Effect.fn("PageServer.checkoutCommit")(
  function* (input: { readonly cwd: string; readonly commit: string; readonly parent: string }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const git = yield* GitVcsDriver.GitVcsDriver;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const clone = yield* CheckoutCloner.CheckoutCloner;
    const platform = yield* HostProcess.Platform;
    yield* fs.makeDirectory(input.parent, { recursive: true });
    const folder = yield* fs.makeTempDirectoryScoped({
      directory: input.parent,
      prefix: "before-",
    });
    const files = path.join(folder, "files");
    yield* fs.makeDirectory(files);
    const env = { GIT_INDEX_FILE: path.join(folder, "index"), GIT_OPTIONAL_LOCKS: "0" };
    const run = (args: ReadonlyArray<string>, options?: { readonly timeoutMs?: number }) =>
      git.execute({
        operation: "pageChanges.checkout",
        cwd: input.cwd,
        args,
        env,
        timeoutMs: options?.timeoutMs ?? 10_000,
        raisesOomScore: true,
      });
    const root = (yield* run(["rev-parse", "--show-toplevel"])).stdout.trim();
    yield* run(["read-tree", input.commit]);
    yield* run(["-C", root, "checkout-index", "--all", `--prefix=${files}${path.sep}`], {
      timeoutMs: 60_000,
    });
    const ignored = (yield* git.execute({
      operation: "pageChanges.ignored",
      cwd: root,
      args: ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"],
      env: { GIT_OPTIONAL_LOCKS: "0" },
      timeoutMs: 10_000,
      maxOutputBytes: 4 * 1024 * 1024,
    })).stdout
      .split("\0")
      .filter((entry) => entry !== "");
    for (const file of ignored.filter((entry) => NEEDED_FILE.test(entry)).slice(0, 20)) {
      const target = path.join(files, file);
      if (yield* fs.exists(path.dirname(target))) yield* fs.symlink(path.join(root, file), target);
    }
    const folders = ignored
      .filter((entry) => NEEDED_FOLDER.test(entry))
      .slice(0, MAX_COPIED_FOLDERS);
    yield* Effect.forEach(
      folders,
      (entry) =>
        Effect.gen(function* () {
          const source = path.join(root, entry.slice(0, -1));
          const target = path.join(files, entry.slice(0, -1));
          if (!(yield* fs.exists(path.dirname(target)))) return;
          if (clone !== undefined) {
            yield* clone(source, target);
          } else if (platform === "win32") {
            yield* fs.copy(source, target);
          } else {
            // Hard links keep the links between shared packages inside the copy.
            const code = yield* spawner.exitCode(
              ChildProcess.make("cp", ["-a", "-l", source, target], { stdin: "ignore" }),
            );
            if (code !== 0)
              return yield* new PageServerError({ reason: "Packages could not be copied" });
          }
          yield* Effect.forEach(CACHE_FOLDERS, (name) =>
            fs.remove(path.join(target, name), { recursive: true, force: true }),
          );
        }),
      { discard: true, concurrency: 4 },
    ).pipe(Effect.timeout(LINK_TIMEOUT));
    const inside = path.relative(root, input.cwd);
    return inside === "" || inside.startsWith("..") ? files : path.join(files, inside);
  },
  Effect.catchIf(
    (error) => error._tag !== "PageServerError",
    failed("The earlier version could not be prepared"),
  ),
);

/** Runs the project's own start command and answers with the address it opened. Ends with the scope. */
export const startProject = Effect.fn("PageServer.startProject")(function* (input: {
  readonly cwd: string;
  readonly command: string;
  readonly previewUrl: string;
}) {
  const net = yield* Net.NetService;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const wanted = localPage(input.previewUrl);
  const port = yield* net
    .reserveLoopbackPort()
    .pipe(Effect.mapError(failed("No free port for the earlier version")));
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(environment)) {
    if (value === undefined || /^(?:T3CODE_|VITE_|ELECTRON_)/iu.test(name)) continue;
    env[name] = value;
  }
  Object.assign(env, { PORT: String(port), BROWSER: "none", FORCE_COLOR: "0" });
  const listening = (candidate: number) =>
    net.isPortAvailableOnLoopback(candidate).pipe(Effect.map((free) => !free));
  // A command that finds its port taken may print the address of the server that has it.
  const busyBefore = new Map<number, boolean>();
  const usual = Number(wanted?.port || 0);
  if (usual > 0) busyBefore.set(usual, yield* listening(usual));

  const child = yield* spawner
    .spawn(
      ChildProcess.make(input.command, [], {
        cwd: input.cwd,
        env,
        extendEnv: false,
        shell: platform === "win32" ? true : "/bin/sh",
        stdin: "ignore",
        forceKillAfter: "3 seconds",
      }),
    )
    .pipe(Effect.mapError(failed("The start command did not run")));
  let printed: string | null = null;
  let tail = "";
  yield* child.all.pipe(
    Stream.decodeText(),
    Stream.runForEach((text) =>
      Effect.sync(() => {
        tail = (tail + text).slice(-4_000);
        for (const [address] of tail.matchAll(PRINTED_ADDRESS)) {
          const url = localPage(
            address.replace("0.0.0.0", "localhost").replace("[::]", "localhost"),
          );
          if (url !== null && busyBefore.get(Number(url.port || 80)) !== true) printed = url.origin;
        }
      }),
    ),
    Effect.ignore,
    Effect.forkScoped,
  );
  const opened = Effect.gen(function* () {
    for (;;) {
      if (yield* listening(port)) return `http://localhost:${port}`;
      if (printed !== null && (yield* listening(Number(new URL(printed).port || 80))))
        return printed;
      yield* Effect.sleep("200 millis");
    }
  });
  const startedAt = yield* Clock.currentTimeMillis;
  const origin = yield* Effect.raceFirst(
    opened,
    child.exitCode.pipe(
      Effect.mapError(failed("The start command stopped")),
      Effect.flatMap((code) =>
        Effect.fail(new PageServerError({ reason: `The start command stopped with code ${code}` })),
      ),
    ),
  ).pipe(
    Effect.timeoutOrElse({
      duration: START_TIMEOUT,
      orElse: () =>
        Effect.fail(
          new PageServerError({ reason: "The start command opened no page in 90 seconds" }),
        ),
    }),
  );
  return { origin, startMs: (yield* Clock.currentTimeMillis) - startedAt };
});
