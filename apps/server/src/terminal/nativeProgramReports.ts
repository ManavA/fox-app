// oxlint-disable-next-line effecttsgo/node-builtin-import -- Verifies a bounded PTY control sequence synchronously.
import * as NodeCrypto from "node:crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { nativeProgramResumeArgs, type NativeTerminalAgent } from "@t3tools/contracts/terminal";

const decode = (value: string) => {
  if (!/^[a-z0-9+/]+={0,2}$/iu.test(value)) return "";
  return Buffer.from(value, "base64").toString("utf8");
};

export function readNativeProgramReport(
  agent: NativeTerminalAgent,
  token: string,
  cwd: string,
  body: string,
): { readonly time: number; readonly id: string | null } | undefined {
  const match =
    /^(pid=[1-9]\d{0,9}:time=(\d{1,16})(?::clear=1|:argv=([^:]+)(?::cwd=([^:]+))?)):mac=([a-f0-9]{64})$/u.exec(
      body,
    );
  if (match === null || body.length > 2048) return;
  const [, payload, time, command, directory, mac] = match;
  const expected = NodeCrypto.createHash("sha256").update(`${payload}:${token}`).digest();
  if (!NodeCrypto.timingSafeEqual(expected, Buffer.from(mac!, "hex"))) return;
  const timestamp = Number(time);
  if (command === undefined) return { time: timestamp, id: null };
  if (directory !== undefined && decode(directory) !== cwd) return;

  const [program, ...args] = command.split(",").map(decode);
  if (agent === "opencode" && (program === "opencode" || program === "opencode-native")) {
    if (args[0] !== "--session" || !args[1] || args[2] !== "--standalone" || args.length !== 3)
      return;
    return nativeProgramResumeArgs(agent, args[1]) === null
      ? undefined
      : { time: timestamp, id: args[1] };
  }
  if (agent === "deepseek" && (program === "dsh" || program === "deepseek")) {
    const id = args[3];
    if (
      !id ||
      args.length !== 4 ||
      args[0] !== "--profile" ||
      args[1] !== "tui" ||
      args[2] !== "--resume" ||
      nativeProgramResumeArgs(agent, id) === null
    )
      return;
    return { time: timestamp, id };
  }
  return undefined;
}

const decodeCodexSessionMeta = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.Literal("session_meta"),
      payload: Schema.Struct({
        id: Schema.String,
        cwd: Schema.String,
        timestamp: Schema.optionalKey(Schema.String),
      }),
    }),
  ),
);
const readCodexRollouts = Effect.fn("terminal.readCodexRollouts")(function* (
  files: readonly string[],
  cwd: string,
  knownId: string | null,
  accepts: (session: { readonly id: string; readonly startedAt: number }) => boolean = () => true,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const rollouts = new Map<string, { id: string; file: string; startedAt: number }>();
  let unreadable = false;
  for (const file of new Set(files)) {
    const match = /^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-([a-f0-9-]{36})\.jsonl$/u.exec(
      path.basename(file),
    );
    if (!match) continue;
    const id = match[1]!;
    if (knownId !== null && knownId !== id) continue;
    const record = yield* Effect.scoped(
      Effect.gen(function* () {
        if ((yield* fs.stat(file)).type !== "File") return undefined;
        const handle = yield* fs.open(file, { flag: "r" });
        return Option.getOrUndefined(yield* handle.readAlloc(1024 * 1024));
      }),
    ).pipe(Effect.orElseSucceed(() => undefined));
    if (!record) {
      unreadable = true;
      continue;
    }
    const line = new TextDecoder().decode(record).split("\n", 1)[0]!;
    const meta = decodeCodexSessionMeta(line);
    if (Option.isNone(meta) || meta.value.payload.id !== id) continue;
    const rollout = { id, file, startedAt: Date.parse(meta.value.payload.timestamp ?? "") };
    if (!accepts(rollout)) continue;
    const reportedCwd = path.resolve(meta.value.payload.cwd);
    if (reportedCwd === cwd) {
      rollouts.set(id, rollout);
      continue;
    }
    const canonical = yield* fs.realPath(reportedCwd).pipe(Effect.option);
    const canonicalCwd = yield* fs.realPath(cwd).pipe(Effect.option);
    if (
      Option.isSome(canonical) &&
      Option.isSome(canonicalCwd) &&
      canonical.value === canonicalCwd.value
    ) {
      rollouts.set(id, rollout);
    }
  }
  return { rollouts: [...rollouts.values()], unreadable };
});
/** The one conversation of this folder among these files, unless there are several. */
export const readCodexRolloutSession = Effect.fn("terminal.readCodexRolloutSession")(function* (
  files: readonly string[],
  cwd: string,
  knownId: string | null,
) {
  const { rollouts } = yield* readCodexRollouts(files, cwd, knownId);
  return rollouts.length === 1 ? rollouts[0]! : null;
});
const DAY_MS = 86_400_000;
const CLAUDE_START_BYTES = 1024 * 1024;

/** The conversations that Codex began in this folder since `from`. */
export const findCodexSessions = Effect.fn("terminal.findCodexSessions")(function* (input: {
  readonly home: string;
  readonly cwd: string;
  readonly from: number;
  readonly until: number;
  readonly taken: ReadonlySet<string>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const files: string[] = [];
  // Codex files a conversation under its local start day.
  for (let day = input.from - DAY_MS; day <= input.until + DAY_MS; day += DAY_MS) {
    const [year, month, date] = DateTime.formatIso(DateTime.makeUnsafe(day))
      .slice(0, 10)
      .split("-");
    const folder = path.join(input.home, "sessions", year!, month!, date!);
    const names = yield* fs.readDirectory(folder).pipe(
      Effect.catchTags({
        PlatformError: (error) =>
          error.reason._tag === "NotFound" ? Effect.succeed([]) : Effect.fail(error),
      }),
    );
    files.push(...names.map((name) => path.join(folder, name)));
  }
  return yield* readCodexRollouts(
    files,
    input.cwd,
    null,
    ({ id, startedAt }) =>
      startedAt >= input.from && startedAt <= input.until && !input.taken.has(id),
  );
});

/** Whether Claude Code keeps a conversation with this id. It cannot resume one without a message. */
export const hasClaudeConversation = Effect.fn("terminal.hasClaudeConversation")(function* (
  configDirectory: string,
  id: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const projects = path.join(configDirectory, "projects");
  if (!(yield* fs.exists(projects))) return false;
  for (const project of yield* fs.readDirectory(projects)) {
    const file = path.join(projects, project, `${id}.jsonl`);
    if (!(yield* fs.exists(file))) continue;
    const start = yield* Effect.scoped(
      fs
        .open(file, { flag: "r" })
        .pipe(Effect.flatMap((handle) => handle.readAlloc(CLAUDE_START_BYTES))),
    );
    if (Option.isNone(start)) continue;
    if (start.value.length >= CLAUDE_START_BYTES) return true;
    if (/"type":\s*"user"/u.test(new TextDecoder().decode(start.value))) return true;
  }
  return false;
});

const decodeCodexPrompt = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.Literal("event_msg"),
      payload: Schema.Struct({ type: Schema.Literal("user_message"), message: Schema.String }),
    }),
  ),
);

export const readCodexTaskTitle = Effect.fn("terminal.readCodexTaskTitle")(function* (
  file: string,
  previousSize: bigint | undefined,
) {
  const fs = yield* FileSystem.FileSystem;
  const { size } = yield* fs.stat(file);
  if (size === previousSize) return null;
  const overlap = 64n * 1024n;
  const limit = 1024n * 1024n;
  const recent = size > limit ? size - limit : 0n;
  const changed =
    previousSize !== undefined && previousSize < size && previousSize > overlap
      ? previousSize - overlap
      : 0n;
  const offset = recent > changed ? recent : changed;
  const bytes = yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* fs.open(file, { flag: "r" });
      if (offset > 0) yield* handle.seek(offset, "start");
      return Option.getOrUndefined(yield* handle.readAlloc(Number(size - offset)));
    }),
  );
  const lines = bytes === undefined ? [] : new TextDecoder().decode(bytes).split("\n");
  if (offset > 0) lines.shift();
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index]!;
    if (!line.includes('"user_message"')) continue;
    const parsed = decodeCodexPrompt(line);
    if (Option.isSome(parsed)) {
      const title = parsed.value.payload.message.replace(/\s+/gu, " ").trim();
      if (title) return { size, title };
    }
  }
  return { size, title: null };
});

export const dshSessionReporter = `import { renameSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

export const name = "fox-native-session";
export const inject = ["sessions"];

export function apply(ctx, { report, cwd }) {
  let first;
  let multiple = false;
  const root = (session) => !(session.header.delegationDepth > 0);
  const track = (session) => {
    if (!root(session) || multiple) return;
    first ??= session.id;
    if (session.id !== first) {
      multiple = true;
      rmSync(report, { force: true });
    }
  };
  ctx.on("session/created", track);
  ctx.on("session/event", (session, event) => {
    track(session);
    if (multiple || event.type !== "user/message" || !root(session) ||
        resolve(session.header.cwd ?? ".") !== cwd ||
        !/^[a-z0-9][a-z0-9_-]{0,127}$/i.test(session.id)) return;
    writeFileSync(report + ".next", session.id, { mode: 0o600 });
    renameSync(report + ".next", report);
  });
}
`;

export function openCodeSessionReporter(report: string, cwd: string): string {
  return `import { renameSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

export default {
  id: "fox-native-session",
  tui: async (api) => {
    const path = ${JSON.stringify(report)};
    const cwd = ${JSON.stringify(cwd)};
    let previous;
    const reportRoute = () => {
      const route = api.route.current;
      const id = route.name === "session" ? route.params?.sessionID : undefined;
      const session = typeof id === "string" ? api.state.session.get(id) : undefined;
      const active = typeof id === "string" && /^ses_[a-z0-9_-]{1,124}$/i.test(id) &&
        session?.directory && resolve(session.directory) === cwd
        ? id : null;
      if (active === previous) return;
      previous = active;
      try {
        if (active === null) {
          rmSync(path, { force: true });
        } else {
          writeFileSync(path + ".next", active, { mode: 0o600 });
          renameSync(path + ".next", path);
        }
      } catch {}
    };
    api.renderer.addPostProcessFn(reportRoute);
    api.lifecycle.onDispose(() => api.renderer.removePostProcessFn(reportRoute));
    reportRoute();
  },
};
`;
}
