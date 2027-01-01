// Gives agents fox-db and Fox skills for one session at a time. Their own configuration is only
// read, and it wins: nobody gets either of them twice.
import type { ResolvedMcpServer } from "@t3tools/contracts/agentTools";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { NativeTerminalAgent } from "@t3tools/contracts/terminal";
import type { FoxAgent } from "@t3tools/contracts/fox";
import type { ProviderInstanceConfig } from "@t3tools/contracts/providerInstance";
import {
  resolveProviderInstanceEnabled,
  type ServerSettings,
  type ServerSettingsError,
} from "@t3tools/contracts/settings";
import type { FoxSkillFolders } from "@t3tools/provider-core/server/mcpSession";
import { dshInstanceConfig, isDshConfig } from "@t3tools/shared/dsh";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { findDisconnectedFolder } from "@t3tools/shared/disconnectedFolder";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as AgentMcpServers from "../mcp/AgentMcpServers.ts";
import { foxdbFromSettings } from "../mcp/foxdbFromSettings.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as Foxdb from "../project/Foxdb.ts";
import * as FoxdbInstall from "../project/FoxdbInstall.ts";
import {
  type NativeFox,
  readNativeFox,
  takesSkillFolders,
  usesOwnServer,
} from "../provider/nativeFox.ts";
import { deriveProviderInstanceConfigMap } from "../provider/ProviderInstanceRegistryHydration.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import { savedSkillFolders } from "../savedSkills/savedSkillFiles.ts";
import { describeSkills } from "./foxNotes.ts";
import { writeFoxSkills } from "./foxSkills.ts";
import { keepShownNotes } from "./shownNotes.ts";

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
  readonly disabledSkills?: ReadonlyArray<string> | undefined;
  readonly skillInstruction?: string | undefined;
}

export class FoxAgents extends Context.Service<
  FoxAgents,
  {
    readonly forNativeSession: (
      agent: NativeTerminalAgent,
      cwd: string,
      environment: NodeJS.ProcessEnv,
      selectedInstanceId?: ProviderInstanceId,
    ) => Effect.Effect<{
      readonly command?: string;
      readonly skills?: FoxSkillFolders;
      readonly disabledSkills?: ReadonlyArray<string>;
      readonly skillInstruction?: string;
    }>;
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
    /** The skills of a session as text, for an agent that does not load skill folders itself. */
    readonly skillList: (input: {
      readonly instanceId: ProviderInstanceId;
      readonly folders: ReadonlyArray<string>;
      readonly hidden: ReadonlyArray<string>;
      /** False when this session ignores folders, though its kind of agent takes them. */
      readonly takesFolders: boolean;
    }) => Effect.Effect<string | undefined>;
    /** Asks fox-db again, then says what each agent that is on gets. */
    readonly list: Effect.Effect<ReadonlyArray<FoxAgent>, ServerSettingsError>;
  }
>()("t3/fox/FoxAgents") {}

const FOX_FIRST_INSTRUCTION =
  "Use Fox skills for specs, plans, builds, tests, debugging, design, research, reviews, verification, commits, pull requests, handoffs, retrospectives, and delegation. Use other packs for the rest. AGENTS.md, CLAUDE.md, and explicit requests take precedence.";
const NOTHING: FoxForSession = { server: undefined, skills: undefined, savedSkills: [] };
/** Its own tool list says how to save a note, not that a person who asks for it means this one. */
const REMEMBER_INSTRUCTION =
  "When the person asks you to remember something for later, save it with fox_memory op=note: one short sentence in text, scope=project, or scope=all when it holds for every project.";
const RETRY_AFTER_MS = 60_000;
const ASK_AGAIN_AFTER_MS = 5 * 60_000;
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
        : // Codex has the smallest limit for the project's note, so it suits any other agent.
          "codex";

/** Their adapters pass on no MCP servers but Fox's own. */
const takesNoServers = ({ driver }: ProviderInstanceConfig) => driver === "muse" || driver === "pi";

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
  const sql = yield* SqlClient.SqlClient;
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

  const install = yield* FoxdbInstall.FoxdbInstall;
  // Without the notes that Claude keeps for itself: other agents, and their companies, could read them.
  const foxEnv = () => ({ ...env, FOXDB_NO_GLOBAL: "1" });
  const fox = findExecutable("fox");
  const answers = Effect.fn("FoxAgents.answers")(function* (command: string) {
    const result = yield* runner
      .run({
        command,
        args: ["mcp"],
        cwd: stateDir,
        env: foxEnv(),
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
  let checked: { readonly works: boolean; readonly at: number } | undefined;
  const checking = yield* Semaphore.make(1);
  const ask = Effect.fnUntraced(function* (command: string) {
    const works = yield* answers(command);
    checked = { works, at: yield* Clock.currentTimeMillis };
  });
  const folderIsAway = Effect.gen(function* () {
    if (install !== undefined) {
      const { store, missingFolder } = yield* install.current;
      if (missingFolder !== undefined || store === "separate") return missingFolder !== undefined;
    }
    const store = env.FOXDB_HOME ?? path.join(home, ".foxdb");
    return (yield* findDisconnectedFolder(store).pipe(Effect.provide(files))) !== undefined;
  });
  /** Only the first call and `again` wait for fox-db. Later ones use what is known meanwhile. */
  const check = Effect.fnUntraced(function* (again: boolean) {
    if (yield* folderIsAway) return { command: undefined, state: "away" as const };
    const command = yield* fox;
    if (command === undefined) return { command, state: "missing" as const };
    const known = checked;
    if (again || known === undefined) {
      yield* checking.withPermits(1)(
        Effect.suspend(() => (again || checked === undefined ? ask(command) : Effect.void)),
      );
    } else {
      const now = yield* Clock.currentTimeMillis;
      if (now - known.at >= (known.works ? ASK_AGAIN_AFTER_MS : RETRY_AFTER_MS)) {
        checked = { ...known, at: now };
        yield* checking.withPermits(1)(ask(command)).pipe(Effect.forkIn(scope));
      }
    }
    return { command, state: checked?.works ? ("fox" as const) : ("broken" as const) };
  });

  const decide = Effect.fnUntraced(function* (
    settings: ServerSettings,
    { instanceId, projectId, cwd }: FoxAgentSession,
    instance: ProviderInstanceConfig,
    again: boolean,
    environment?: NodeJS.ProcessEnv,
  ) {
    if (usesOwnServer(instance)) {
      return {
        command: undefined,
        agent: { instanceId, foxdb: "external", skills: "external" } satisfies FoxAgent,
      };
    }
    const native: NativeFox = yield* agentServers.list.pipe(
      Effect.flatMap(({ servers }) =>
        readNativeFox({
          instance,
          cwd,
          agentServers: servers,
          ...(environment === undefined ? {} : { environment }),
        }),
      ),
      Effect.provide(files),
      Effect.provide(hostLayer),
    );
    const configured = foxdbFromSettings(settings, projectId);
    const switchedOff = native.foxdbDisabled || settings.disabledAgentMcpServers.includes("foxdb");
    const found =
      native.foxdb && !switchedOff
        ? { command: undefined, state: "own" as const }
        : configured === "off" || switchedOff
          ? { command: undefined, state: "off" as const }
          : configured === "settings"
            ? { command: undefined, state: configured }
            : yield* check(again);

    const choice = settings.foxSkillsByAgent[instanceId];
    const skillOrder = choice === true ? "both" : choice || "fox-first";
    const skills =
      native.foxDev && !native.foxDevDisabled
        ? "own"
        : !settings.claudeFoxDevEnabled || choice === false || native.foxDevDisabled
          ? "off"
          : skillOrder === "only-pack" && native.skillPacks.length > 0
            ? "other-pack"
            : (yield* skillFolders) === undefined
              ? "unsupported"
              : "fox";
    const foxFirst = skills === "fox" && skillOrder === "fox-first";
    const supportsSkillRules = ["claudeAgent", "codex", "opencode"].includes(instance.driver);
    // Claude's skillOverrides applies to loose skills. Plugin skills ignore it.
    const canHide = (pack: NativeFox["skillPacks"][number]) =>
      supportsSkillRules && !(instance.driver === "claudeAgent" && pack.plugin);
    const packs = [...new Set(native.skillPacks.map(({ name }) => name))];
    const disabledSkills = foxFirst
      ? [
          ...new Set(
            native.skillPacks
              .filter(canHide)
              .flatMap(({ skills, plugin, name }) =>
                instance.driver === "opencode" && plugin
                  ? skills.map((skill) => skill.slice(name.length + 1))
                  : skills,
              ),
          ),
        ].toSorted()
      : [];
    const skillInstruction =
      foxFirst && native.skillPacks.some((pack) => !canHide(pack))
        ? FOX_FIRST_INSTRUCTION
        : undefined;
    return {
      command: found.command,
      disabledSkills,
      skillInstruction,
      agent: {
        instanceId,
        foxdb: found.state,
        skills,
        ...(packs.length === 0
          ? {}
          : {
              skillPack: packs.join(", "),
              ...(skills === "fox" || skills === "other-pack"
                ? { skillOrder }
                : choice === false && settings.claudeFoxDevEnabled
                  ? { skillOrder: "only-pack" as const }
                  : {}),
            }),
      } satisfies FoxAgent,
    };
  });

  const instanceOf = (settings: ServerSettings, instanceId: ProviderInstanceId) =>
    deriveProviderInstanceConfigMap(settings)[instanceId];

  /** The repository around a folder. Outside one nothing says which files belong to the project. */
  const repositoryOf = Effect.fnUntraced(function* (cwd: string) {
    let folder = yield* fs.realPath(cwd).pipe(Effect.orElseSucceed(() => cwd));
    // Never one that holds the home folder.
    while (path.relative(folder, home).startsWith("..")) {
      const git = path.join(folder, ".git");
      if (yield* fs.exists(git).pipe(Effect.orElseSucceed(() => false))) return folder;
      folder = path.dirname(folder);
    }
    return undefined;
  });
  const indexAgainAt = new Map<string, number>();
  const indexing = yield* Semaphore.make(1);
  /** `fox mcp` would index on its first call too, but then the agent waits for it. */
  const indexInBackground = Effect.fn("FoxAgents.index")(function* (command: string, cwd: string) {
    const root = yield* repositoryOf(cwd);
    if (root === undefined) return;
    if ((yield* Clock.currentTimeMillis) < (indexAgainAt.get(root) ?? 0)) return;
    indexAgainAt.set(root, Infinity);
    const args = ["index", root, "--quiet", "--no-global"];
    const run = runner
      .run({
        ...(platform === "win32"
          ? { command, args }
          : { command: "nice", args: ["-n", "10", command, ...args] }),
        cwd: root,
        env: { ...foxEnv(), RAYON_NUM_THREADS: "4" },
        timeout: "10 minutes",
        timeoutBehavior: "timedOutResult",
        maxOutputBytes: 16_384,
        outputMode: "truncate",
      })
      .pipe(Effect.orElseSucceed(() => undefined));
    // One at a time, but a large project lets the next one start beside it.
    const running = yield* indexing.withPermits(1)(
      Effect.gen(function* () {
        const fiber = yield* run.pipe(Effect.forkIn(scope));
        yield* Fiber.await(fiber).pipe(Effect.timeoutOption("1 minute"));
        return fiber;
      }),
    );
    const result = yield* Fiber.join(running);
    if (result?.timedOut) {
      // It would take as long the next time.
      yield* Effect.logWarning("A project is too large to index for fox-db in the background.");
    } else if (result?.code !== 0) {
      indexAgainAt.set(root, (yield* Clock.currentTimeMillis) + ASK_AGAIN_AFTER_MS);
      yield* Effect.logWarning("Could not index a project for fox-db.", { code: result?.code });
    }
  });

  const forSession: FoxAgents["Service"]["forSession"] = Effect.fn("FoxAgents.forSession")(
    function* (input) {
      const settings = yield* serverSettings.getSettings;
      const instance = instanceOf(settings, input.instanceId);
      if (instance === undefined) return NOTHING;
      const decision = yield* decide(settings, input, instance, false);
      const { command, agent } = decision;
      if (agent.foxdb === "fox" && command !== undefined && input.cwd !== null) {
        yield* indexInBackground(command, input.cwd).pipe(Effect.forkIn(scope));
      }
      const skills = agent.skills === "fox" ? yield* skillFolders : undefined;
      return {
        ...(skills === undefined
          ? {}
          : {
              ...(decision.disabledSkills?.length
                ? { disabledSkills: decision.disabledSkills }
                : {}),
              ...(decision.skillInstruction === undefined
                ? {}
                : { skillInstruction: decision.skillInstruction }),
            }),
        server:
          agent.foxdb === "fox" && command !== undefined
            ? {
                name: "foxdb",
                fromFox: true,
                transport: {
                  type: "stdio" as const,
                  command,
                  args: ["mcp"],
                  env: [{ name: "FOXDB_NO_GLOBAL", value: "1", sensitive: false }],
                },
              }
            : undefined,
        skills,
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

  const keepShown = Effect.fn("FoxAgents.keepShown")(function* (threadId: string, output: string) {
    const at = DateTime.formatIso(yield* DateTime.now);
    const write = keepShownNotes(sql, { threadId, output, at });
    if (write !== undefined) yield* write.pipe(Effect.ignore);
  });

  const context: FoxAgents["Service"]["context"] = Effect.fn("FoxAgents.context")(
    function* (input) {
      const { cwd } = input;
      const instance = instanceOf(yield* serverSettings.getSettings, input.instanceId);
      const command = yield* fox;
      if (cwd === null || command === undefined || !instance) {
        return undefined;
      }
      const run = (
        args: ReadonlyArray<string>,
        stdin?: string,
        env: Readonly<Record<string, string>> = {},
      ) =>
        runner
          .run({
            command,
            args,
            cwd,
            env: { ...foxEnv(), ...env },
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
          // The project's note is about the tools.
          input.first && !takesNoServers(instance)
            ? run(
                ["hook", "session-start", "--harness", harness],
                encodeHookInput({ session_id: input.threadId, cwd, source: "startup" }),
                // Unnamed, fox-db takes the caller for the agent, and so all that Fox itself runs.
                { FOXDB_AGENT: input.threadId },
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
            : run(["context", prompt, "--budget", "400"]),
        ],
        { concurrency: "unbounded" },
      );
      yield* keepShown(input.threadId, `${note}\n${found}`);
      const remember = input.first && !takesNoServers(instance) ? REMEMBER_INSTRUCTION : "";
      return [note, remember, found].filter(Boolean).join("\n\n") || undefined;
    },
    Effect.catchCause(() => Effect.undefined),
  );

  const skillList: FoxAgents["Service"]["skillList"] = Effect.fn("FoxAgents.skillList")(
    function* ({ instanceId, folders, hidden, takesFolders }) {
      if (folders.length === 0) return undefined;
      const instance = instanceOf(yield* serverSettings.getSettings, instanceId);
      if (instance === undefined || (takesFolders && takesSkillFolders(instance))) return undefined;
      return yield* describeSkills(folders, hidden).pipe(Effect.provide(files));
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
          Effect.map(({ agent }) => [
            agent.foxdb === "fox" && takesNoServers(instance)
              ? { ...agent, foxdb: "hints" as const }
              : agent,
          ]),
          // Settings that cannot be read already show as an error on the provider itself.
          Effect.orElseSucceed(() => []),
        ),
      { concurrency: 4 },
    );
    return agents.flat();
  });

  const forNativeSession: FoxAgents["Service"]["forNativeSession"] = Effect.fn(
    "FoxAgents.forNativeSession",
  )(
    function* (nativeAgent, cwd, environment, selectedInstanceId) {
      const settings = yield* serverSettings.getSettings;
      if (!settings.nativeTerminalFoxTools || nativeAgent === "antigravity") return {};
      const driver =
        nativeAgent === "claude"
          ? "claudeAgent"
          : nativeAgent === "deepseek"
            ? "acpRegistry"
            : nativeAgent;
      const instanceId =
        selectedInstanceId ?? ProviderInstanceId.make(nativeAgent === "deepseek" ? "dsh" : driver);
      const selected =
        selectedInstanceId === undefined ? undefined : instanceOf(settings, selectedInstanceId);
      const { command, agent, disabledSkills, skillInstruction } = yield* decide(
        settings,
        { instanceId, projectId: null, cwd },
        {
          driver: ProviderDriverKind.make(driver),
          config: selected?.config ?? (nativeAgent === "deepseek" ? dshInstanceConfig() : {}),
        },
        false,
        environment,
      );
      const skills = agent.skills === "fox" ? yield* skillFolders : undefined;
      const bundled = agent.foxdb === "settings" ? yield* check(false) : undefined;
      const nativeCommand =
        agent.foxdb === "fox" ? command : bundled?.state === "fox" ? bundled.command : undefined;
      return {
        ...(nativeCommand === undefined ? {} : { command: nativeCommand }),
        ...(skills === undefined
          ? {}
          : {
              skills,
              ...(disabledSkills?.length ? { disabledSkills } : {}),
              ...(skillInstruction === undefined ? {} : { skillInstruction }),
            }),
      };
    },
    Effect.orElseSucceed(() => ({})),
  );

  return FoxAgents.of({ forSession, forNativeSession, context, skillList, list });
});

export const layer = Layer.effect(FoxAgents, make);
