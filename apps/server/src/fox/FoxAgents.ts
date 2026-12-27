// Gives agents fox-db and Fox skills for one session at a time. Their own configuration is only
// read, and it wins: nobody gets either of them twice.
import type { ResolvedMcpServer } from "@t3tools/contracts/agentTools";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { FoxAgent } from "@t3tools/contracts/fox";
import type {
  ProviderInstanceConfig,
  ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import {
  resolveProviderInstanceEnabled,
  type ServerSettings,
  type ServerSettingsError,
} from "@t3tools/contracts/settings";
import type { FoxSkillFolders } from "@t3tools/provider-core/server/mcpSession";
import { isDshConfig } from "@t3tools/shared/dsh";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import * as AgentMcpServers from "../mcp/AgentMcpServers.ts";
import { foxdbFromSettings } from "../mcp/foxdbFromSettings.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as Foxdb from "../project/Foxdb.ts";
import { type NativeFox, readNativeFox, takesFoxSkills } from "../provider/nativeFox.ts";
import { deriveProviderInstanceConfigMap } from "../provider/ProviderInstanceRegistryHydration.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import { savedSkillFolders } from "../savedSkills/savedSkillFiles.ts";
import { writeFoxSkills } from "./foxSkills.ts";

export interface FoxAgentSession {
  readonly instanceId: ProviderInstanceId;
  readonly projectId: ProjectId | null;
  readonly cwd: string | null;
}

export interface FoxForSession {
  readonly server: ResolvedMcpServer | undefined;
  readonly skills: FoxSkillFolders | undefined;
  /** Skills the person saved, which no switch for Fox's own skills turns off. */
  readonly savedSkills: ReadonlyArray<string>;
}

export class FoxAgents extends Context.Service<
  FoxAgents,
  {
    /** What Fox adds to a session. Never fails: without an answer from fox-db, it is left out. */
    readonly forSession: (input: FoxAgentSession) => Effect.Effect<FoxForSession>;
    /** What fox-db knows about a prompt, for a turn of an agent that got the server from Fox. */
    readonly context: (
      input: FoxAgentSession & {
        readonly threadId: string;
        readonly prompt: string;
        /** Adds the note about the project that fox-db gives at the start of a session. */
        readonly first: boolean;
      },
    ) => Effect.Effect<string | undefined>;
    /** Asks fox-db again, then says what each agent that is on gets. */
    readonly list: Effect.Effect<ReadonlyArray<FoxAgent>, ServerSettingsError>;
  }
>()("t3/fox/FoxAgents") {}

const NOTHING: FoxForSession = { server: undefined, skills: undefined, savedSkills: [] };
const RETRY_AFTER_MS = 60_000;
const PROMPT_MAX_CHARS = 8_000;

const ASK_FOR_TOOLS = [
  {
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "fox", version: "1" },
    },
  },
  { method: "notifications/initialized" },
  { id: 2, method: "tools/list" },
]
  .map((message) => `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`)
  .join("");

const decodeNote = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ hookSpecificOutput: Schema.Struct({ additionalContext: Schema.String }) }),
  ),
);
const encodeHookInput = Schema.encodeSync(
  Schema.fromJsonString(
    Schema.Struct({ session_id: Schema.String, cwd: Schema.String, source: Schema.String }),
  ),
);

const harnessOf = ({ driver, config }: ProviderInstanceConfig) =>
  driver === "claudeAgent"
    ? "claude"
    : driver === "codex"
      ? "codex"
      : isDshConfig(config)
        ? "dsh"
        : undefined;

/** The adapters that hand a turn's `appContext` to their agent. */
const takesContext = ({ driver }: ProviderInstanceConfig) =>
  ["claudeAgent", "codex", "opencode", "acpRegistry"].includes(driver);

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.ProcessRunner;
  const serverSettings = yield* ServerSettingsService.ServerSettingsService;
  const agentServers = yield* AgentMcpServers.AgentMcpServers;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const env = yield* HostProcess.Environment;
  const home = yield* HostProcess.HomeDirectory;
  const platform = yield* HostProcess.Platform;
  const findExecutable = yield* Foxdb.makeExecutableFinder;
  const scope = yield* Scope.Scope;
  const files = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const hostLayer = Layer.mergeAll(
    Layer.succeed(HostProcess.Environment, env),
    Layer.succeed(HostProcess.HomeDirectory, home),
    Layer.succeed(HostProcess.Platform, platform),
  );

  const skillFolders = yield* Effect.cached(
    writeFoxSkills(path.join(stateDir, "fox-skills")).pipe(
      Effect.provide(files),
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not write Fox skills for the agents.", cause).pipe(
          Effect.as(undefined),
        ),
      ),
    ),
  );

  const fox = findExecutable("fox");
  const answers = Effect.fn("FoxAgents.answers")(function* (command: string) {
    const result = yield* runner
      .run({
        command,
        args: ["mcp"],
        cwd: stateDir,
        env,
        stdin: ASK_FOR_TOOLS,
        timeout: "5 seconds",
        maxOutputBytes: 262_144,
      })
      .pipe(Effect.orElseSucceed(() => undefined));
    const works = result?.code === 0 && result.stdout.includes('"fox_find"');
    if (!works) {
      yield* Effect.logWarning("fox-db does not answer, so agents run without it.", {
        code: result?.code,
        stderr: result?.stderr.slice(0, 500),
      });
    }
    return works;
  });
  let checked:
    | { readonly command: string; readonly works: boolean; readonly at: number }
    | undefined;
  const checking = yield* Semaphore.make(1);
  const check = (again: boolean) =>
    checking.withPermits(1)(
      Effect.gen(function* () {
        const command = yield* fox;
        if (command === undefined) return { command, state: "missing" as const };
        const now = yield* Clock.currentTimeMillis;
        const fresh =
          checked?.command === command && (checked.works || now - checked.at < RETRY_AFTER_MS);
        if (again || !fresh) checked = { command, works: yield* answers(command), at: now };
        return { command, state: checked?.works ? ("fox" as const) : ("broken" as const) };
      }),
    );

  const decide = Effect.fnUntraced(function* (
    settings: ServerSettings,
    { instanceId, projectId, cwd }: FoxAgentSession,
    instance: ProviderInstanceConfig,
    again: boolean,
  ) {
    const native: NativeFox = yield* agentServers.list.pipe(
      Effect.flatMap(({ servers }) => readNativeFox({ instance, cwd, agentServers: servers })),
      Effect.provide(files),
      Effect.provide(hostLayer),
    );
    const configured = foxdbFromSettings(settings, projectId);
    const switchedOff = native.foxdbDisabled || settings.disabledAgentMcpServers.includes("foxdb");
    const found =
      native.foxdb && !switchedOff
        ? { command: undefined, state: "own" as const }
        : configured === "settings"
          ? { command: undefined, state: configured }
          : configured === "off" || switchedOff
            ? { command: undefined, state: "off" as const }
            : yield* check(again);

    const choice = settings.foxSkillsByAgent[instanceId];
    const skills = !takesFoxSkills(instance)
      ? "unsupported"
      : native.foxDev
        ? "own"
        : !settings.claudeFoxDevEnabled || choice === false
          ? "off"
          : choice === true
            ? "fox"
            : native.foxDevDisabled
              ? "off"
              : native.skillPack !== undefined
                ? "other-pack"
                : "fox";
    return {
      command: found.command,
      agent: {
        instanceId,
        foxdb: found.state,
        skills,
        ...(native.skillPack === undefined ? {} : { skillPack: native.skillPack }),
      } satisfies FoxAgent,
    };
  });

  const instanceOf = (settings: ServerSettings, instanceId: ProviderInstanceId) =>
    deriveProviderInstanceConfigMap(settings)[instanceId];

  const indexed = new Set<string>();
  const indexing = yield* Semaphore.make(1);
  /** `fox mcp` would index on its first call too, but then the agent waits for it. */
  const indexInBackground = Effect.fn("FoxAgents.index")(function* (command: string, cwd: string) {
    const root = yield* fs.realPath(cwd).pipe(Effect.orElseSucceed(() => cwd));
    const holdsHome = !path.relative(root, home).startsWith("..");
    if (indexed.has(root) || holdsHome) return;
    indexed.add(root);
    // Outside a repository nothing says which files belong to the project.
    if (!(yield* fs.exists(path.join(root, ".git")).pipe(Effect.orElseSucceed(() => false))))
      return;
    // Without the notes that Claude keeps for itself: other agents, and their companies, could read them.
    const args = ["index", root, "--quiet", "--no-global"];
    const result = yield* indexing.withPermits(1)(
      runner
        .run({
          ...(platform === "win32"
            ? { command, args }
            : { command: "nice", args: ["-n", "10", command, ...args] }),
          cwd: root,
          env: { ...env, RAYON_NUM_THREADS: "4" },
          timeout: "10 minutes",
          maxOutputBytes: 16_384,
          outputMode: "truncate",
        })
        .pipe(Effect.orElseSucceed(() => undefined)),
    );
    if (result?.code !== 0) {
      indexed.delete(root);
      yield* Effect.logWarning("Could not index a project for fox-db.", { code: result?.code });
    }
  });

  const forSession: FoxAgents["Service"]["forSession"] = Effect.fn("FoxAgents.forSession")(
    function* (input) {
      const settings = yield* serverSettings.getSettings;
      const instance = instanceOf(settings, input.instanceId);
      if (instance === undefined) return NOTHING;
      const { command, agent } = yield* decide(settings, input, instance, false);
      if (agent.foxdb === "fox" && command !== undefined && input.cwd !== null) {
        yield* indexInBackground(command, input.cwd).pipe(Effect.forkIn(scope));
      }
      return {
        server:
          agent.foxdb === "fox" && command !== undefined
            ? {
                name: "foxdb",
                fromFox: true,
                transport: { type: "stdio" as const, command, args: ["mcp"], env: [] },
              }
            : undefined,
        skills: agent.skills === "fox" ? yield* skillFolders : undefined,
        savedSkills: yield* savedSkillFolders(stateDir, input.projectId).pipe(
          Effect.provide(files),
        ),
      };
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not work out what Fox adds to a session.", cause).pipe(
        Effect.as(NOTHING),
      ),
    ),
  );

  const context: FoxAgents["Service"]["context"] = Effect.fn("FoxAgents.context")(
    function* (input) {
      const { cwd } = input;
      const instance = instanceOf(yield* serverSettings.getSettings, input.instanceId);
      const command = yield* fox;
      if (cwd === null || command === undefined || !instance || !takesContext(instance)) {
        return undefined;
      }
      const ask = (args: ReadonlyArray<string>, stdin?: string) =>
        runner
          .run({
            command,
            args,
            cwd,
            env,
            ...(stdin === undefined ? {} : { stdin }),
            timeout: "1500 millis",
            maxOutputBytes: 16_384,
          })
          .pipe(
            Effect.map((result) => (result.code === 0 ? result.stdout.trim() : "")),
            Effect.orElseSucceed(() => ""),
          );
      const harness = harnessOf(instance);
      const prompt = input.prompt.trim().slice(0, PROMPT_MAX_CHARS);
      const [note, found] = yield* Effect.all(
        [
          input.first && harness !== undefined
            ? ask(
                ["hook", "session-start", "--harness", harness],
                encodeHookInput({ session_id: input.threadId, cwd, source: "startup" }),
              ).pipe(
                Effect.map((output) =>
                  Option.match(decodeNote(output), {
                    onNone: () => "",
                    onSome: ({ hookSpecificOutput }) => hookSpecificOutput.additionalContext.trim(),
                  }),
                ),
              )
            : Effect.succeed(""),
          // A leading dash or slash is a flag or a command, not a question.
          prompt === "" || /^[-/]/u.test(prompt)
            ? Effect.succeed("")
            : ask(["context", prompt, "--budget", "400"]),
        ],
        { concurrency: "unbounded" },
      );
      return [note, found].filter(Boolean).join("\n\n") || undefined;
    },
    Effect.catchCause(() => Effect.undefined),
  );

  const list = Effect.gen(function* () {
    const settings = yield* serverSettings.getSettings;
    yield* check(true);
    const agents = yield* Effect.forEach(
      Object.entries(deriveProviderInstanceConfigMap(settings)).filter(([, instance]) =>
        resolveProviderInstanceEnabled(instance),
      ),
      ([id, instance]) =>
        decide(
          settings,
          { instanceId: id as ProviderInstanceId, projectId: null, cwd: null },
          instance,
          false,
        ).pipe(
          Effect.map(({ agent }) => [agent]),
          // Settings that cannot be read already show as an error on the provider itself.
          Effect.orElseSucceed(() => []),
        ),
      { concurrency: 4 },
    );
    return agents.flat();
  });

  return FoxAgents.of({ forSession, context, list });
});

export const layer = Layer.effect(FoxAgents, make);
