import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ProviderInstanceEnvironment } from "@t3tools/contracts/providerInstance";
import type { AcpSpawnInput } from "@t3tools/provider-acp/server/AcpSessionRuntime";
import {
  acpPermissionDisposition,
  type AcpPermissionDisposition,
} from "@t3tools/provider-acp/server/clientPolicy";
import type { AcpToolCallState } from "@t3tools/provider-acp/server/runtimeModel";
import type { ProviderAdapterRuntimePolicy } from "@t3tools/provider-core/server/ProviderAdapter";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import {
  parseCliVersionResult,
  spawnAndCollect,
} from "@t3tools/provider-core/server/snapshotProbe";
import {
  DSH_INSTALL_COMMAND,
  DSH_KEY_VARIABLE,
  DSH_LABEL,
  DSH_MIN_VERSION,
  DSH_NODE_REQUIREMENT,
  dshAcpProfileEnd,
  isDshConfig,
} from "@t3tools/shared/dsh";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";
import type * as EffectAcpSchema from "effect-acp/compat";
import * as EffectAcpErrors from "effect-acp/errors";

import type { AcpRegistrySettings } from "../settings.ts";
import { DSH_PERMISSIONS_PLUGIN } from "./dshPermissionsPlugin.ts";

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const isAcpRequestError = Schema.is(EffectAcpErrors.AcpRequestError);
const SETTINGS_PATH = `Settings → Providers → ${DSH_LABEL}`;

/** Carries a key entered in Fox, because dsh uses its own stored key before DEEPSEEK_API_KEY. */
const FOX_KEY_VARIABLE = "FOX_DEEPSEEK_API_KEY";

/** Marks a key from the provider's own settings, so that it wins over the one dsh has stored. */
export function withDshInstanceKey(
  settings: AcpRegistrySettings,
  instanceEnvironment: ProviderInstanceEnvironment | undefined,
  environment: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const key = environment[DSH_KEY_VARIABLE];
  return isDshConfig(settings) &&
    key?.trim() &&
    instanceEnvironment?.some(({ name }) => name.toUpperCase() === DSH_KEY_VARIABLE)
    ? { ...environment, [FOX_KEY_VARIABLE]: key }
    : environment;
}

/** dsh's file sandbox until Fox's plugin has loaded. */
const LAUNCH_SANDBOX: Readonly<Record<RuntimeMode, string>> = {
  "approval-required": "read-only",
  "auto-accept-edits": "workspace-write",
  auto: "workspace-write",
  "full-access": "danger-full-access",
};

/**
 * What a dsh launch needs on top of its settings; other agents' launches are returned as they are.
 * The files live as long as the scope. Run `confirm` once a session is open: dsh starts even when
 * a plugin fails to load, and would then run commands unasked.
 */
export const prepareDshLaunch = Effect.fn("dshAcp.prepareLaunch")(function* (
  settings: AcpRegistrySettings,
  spawn: AcpSpawnInput,
  options: {
    readonly runtimeMode: RuntimeMode;
    /** The chat's folder holds files that dsh's sandbox can't leave out. */
    readonly onlyReads?: boolean;
    /** Keeps the session out of the person's own dsh history, which dsh can't delete from. */
    readonly temporaryHistory: boolean;
    /** The folders the chat may edit files in without asking. */
    readonly workspace: ReadonlyArray<string>;
    /** Outside the temporary folders, where dsh's sandbox lets any chat change files. */
    readonly launchDir: string;
    /** Skills for this session on top of the ones dsh finds itself. */
    readonly skillFolders?: ReadonlyArray<string>;
  },
) {
  if (!isDshConfig(settings)) return { spawn, confirm: Effect.void };
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(options.launchDir, { recursive: true });
  const directory = yield* fs.makeTempDirectoryScoped({
    directory: options.launchDir,
    prefix: "dsh-",
  });
  const patchPath = path.join(directory, "fox.json");
  const pluginPath = path.join(directory, "fox-permissions.mjs");
  const ready = path.join(directory, "ready");
  yield* fs.writeFileString(pluginPath, DSH_PERMISSIONS_PLUGIN);
  yield* fs.writeFileString(
    patchPath,
    yield* encodeJson([
      // This plugin writes the first mode into the session, so a later change would be ignored.
      { id: "permission", disabled: true },
      {
        insert: [
          {
            id: "fox-permissions",
            name: pluginPath,
            config: {
              mode: options.runtimeMode,
              onlyReads: options.onlyReads === true,
              ready,
              workspace: options.workspace,
            },
          },
          ...(!options.skillFolders?.length
            ? []
            : [
                {
                  id: "fox-skills",
                  name: "@deepseek-ai/dsh-skill-filesystem",
                  config: {
                    providerName: "fox",
                    includeDefaultRoots: false,
                    customSkillDirs: options.skillFolders,
                    watch: false,
                  },
                },
              ]),
        ],
      },
      ...(spawn.env?.[FOX_KEY_VARIABLE] === undefined
        ? []
        : ["llm-deepseek", "web-search-deepseek"].map((id) => ({
            id,
            config: { apiKeyEnv: FOX_KEY_VARIABLE },
          }))),
      ...(options.temporaryHistory
        ? [
            { id: "session-persistence-jsonl", config: { root: path.join(directory, "sessions") } },
            { id: "session-projection-cache", disabled: true },
          ]
        : []),
    ]),
  );
  // On Windows the script path comes first, so the profile is found in the launch's own arguments.
  const profileEnd =
    spawn.args.length - settings.commandArgs.length + dshAcpProfileEnd(settings.commandArgs);
  return {
    spawn: {
      ...spawn,
      args: [
        ...spawn.args.slice(0, profileEnd),
        "--patch",
        patchPath,
        ...spawn.args.slice(profileEnd),
      ],
      env: {
        ...spawn.env,
        DSH_PERMISSION_MODE: options.onlyReads ? "read-only" : LAUNCH_SANDBOX[options.runtimeMode],
      },
    },
    confirm: fs.exists(ready).pipe(
      Effect.orElseSucceed(() => false),
      Effect.flatMap((loaded) =>
        loaded
          ? Effect.void
          : Effect.fail(EffectAcpErrors.AcpRequestError.internalError(PLUGIN_NOT_LOADED)),
      ),
    ),
  };
});

const PLUGIN_NOT_LOADED = `Fox can't control what this ${DSH_LABEL} version may do, so it didn't start the chat. Update dsh with: ${DSH_INSTALL_COMMAND}`;

/** dsh asks only about what it won't do alone, so the person answers in every mode but Full access. */
export function dshPermissionDisposition(
  policy: ProviderAdapterRuntimePolicy,
  request: EffectAcpSchema.RequestPermissionRequest,
): AcpPermissionDisposition {
  const shared = acpPermissionDisposition(policy, request);
  return policy.runtimeMode === "full-access" || shared === "deny" ? shared : "ask";
}

const TOOL_KINDS: Readonly<Record<string, EffectAcpSchema.ToolKind>> = {
  read: "read",
  read_image: "read",
  glob: "search",
  grep: "search",
  write: "edit",
  edit: "edit",
  apply_patch: "edit",
  bash: "execute",
  pwsh: "execute",
  web_fetch: "fetch",
  web_search: "fetch",
};

/** dsh reports every tool as `other`, which hides what an approval is about. */
export function normalizeDshSessionUpdate(
  notification: EffectAcpSchema.SessionNotification,
): EffectAcpSchema.SessionNotification {
  const { update } = notification;
  if (update.sessionUpdate !== "tool_call" || update.kind !== "other") return notification;
  const kind = Object.hasOwn(TOOL_KINDS, update.title) ? TOOL_KINDS[update.title] : undefined;
  return kind === undefined ? notification : { ...notification, update: { ...update, kind } };
}

export const DSH_NO_KEY_MESSAGE = `${DSH_LABEL} has no DeepSeek key. Run dsh web to sign in and choose a DeepSeek account model, or enter an API key in ${SETTINGS_PATH}.`;

const FAILURES = [
  {
    pattern:
      /no (?:API key|credential) for provider route|\b(?:MISSING|INVALID)_CREDENTIAL\b|no usable (?:API )?key/iu,
    message: DSH_NO_KEY_MESSAGE,
  },
  {
    pattern: /authentication[ _](?:fails|failed|error)|invalid api key|request failed \(40[13]\)/iu,
    message: `DeepSeek didn't accept the key. Choose a DeepSeek account model after signing in with dsh web, or enter a new API key in ${SETTINGS_PATH}.`,
  },
  {
    pattern: /requires DeepSeek Harness \S+ or later/iu,
    message: `This model needs a newer dsh. Update it with: ${DSH_INSTALL_COMMAND}`,
  },
  {
    pattern: /insufficient balance|request failed \(402\)/iu,
    message:
      "Your DeepSeek account has no credit left. Add credit at https://platform.deepseek.com/top_up, then send the message again.",
  },
];

/** dsh sends every failed turn as one internal error whose text says what went wrong. */
export function dshPromptFailure(cause: unknown) {
  if (!isAcpRequestError(cause)) return undefined;
  const text = cause.errorMessage.replace(/^(?:Internal error: )?(?:turn failed: )?/u, "");
  return makeProviderFailure({
    cause,
    message: FAILURES.find(({ pattern }) => pattern.test(text))?.message ?? text,
    code: String(cause.code),
    class: "provider_error",
  });
}

export type DshVersionCheck =
  | { readonly status: "ok"; readonly version: string }
  | { readonly status: "tooOld"; readonly version: string; readonly message: string }
  | { readonly status: "notStarting"; readonly message: string };

/** Its ACP handshake always reports 0.0.1, so the version comes from the command itself. */
export const checkDshVersion = Effect.fn("dshAcp.checkVersion")(function* (
  spawn: AcpSpawnInput,
  settings: AcpRegistrySettings,
) {
  const args = [
    ...spawn.args.slice(0, spawn.args.length - settings.commandArgs.length),
    "--version",
  ];
  const version = yield* spawnAndCollect(
    spawn.command,
    ChildProcess.make(spawn.command, args, {
      ...(spawn.cwd === undefined ? {} : { cwd: spawn.cwd }),
      ...(spawn.env === undefined ? {} : { env: spawn.env }),
      stdin: "ignore",
    }),
    { maxStdoutBytes: 64 * 1024 },
  ).pipe(
    Effect.map((result) => parseCliVersionResult(result)),
    Effect.timeout("20 seconds"),
    Effect.orElseSucceed(() => null),
  );
  if (version === null) {
    return {
      status: "notStarting",
      message: `${DSH_LABEL} is installed but didn't start. It needs ${DSH_NODE_REQUIREMENT}.`,
    } satisfies DshVersionCheck;
  }
  return compareSemverVersions(version, DSH_MIN_VERSION) < 0
    ? ({
        status: "tooOld",
        version,
        message: `${DSH_LABEL} ${version} is too old for Fox, which needs ${DSH_MIN_VERSION} or newer. Install it again to update it.`,
      } satisfies DshVersionCheck)
    : ({ status: "ok", version } satisfies DshVersionCheck);
});

export const dshHasKey = Effect.fn("dshAcp.hasKey")(function* (
  environment: NodeJS.ProcessEnv,
  homeDirectory: string,
) {
  if (environment[DSH_KEY_VARIABLE]?.trim()) return true;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = environment.DSH_HOME?.trim() || path.join(homeDirectory, ".dsh");
  for (const name of [".credentials.yaml", ".env"]) {
    const info = yield* fs.stat(path.join(home, name)).pipe(Effect.orElseSucceed(() => null));
    if (info?.type === "File" && info.size > 0) return true;
  }
  return false;
});

export function dshModelRoute(modelId: string): "account" | "key" | undefined {
  if (/^\[\s*"deepseek-account"\s*,/u.test(modelId)) return "account";
  if (/^\[\s*"deepseek-official"\s*,/u.test(modelId)) return "key";
  return undefined;
}

export function preferredDshAccountModel<
  Model extends { readonly id: string; readonly name: string },
>(models: ReadonlyArray<Model>): Model | undefined {
  const account = models.filter(({ id }) => dshModelRoute(id) === "account");
  return (
    account.find(({ name }) => /^deepseek[- ]v4\.1[- ]flash$/iu.test(name)) ??
    account.find(({ id }) => /"deepseek-flash"\s*\]$/u.test(id)) ??
    account[0]
  );
}

export function dshHasAccount(models: ReadonlyArray<{ readonly id: string }>): boolean {
  return models.some(({ id }) => dshModelRoute(id) === "account");
}

function toolText(tool: AcpToolCallState): string {
  const { content } = tool.data;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((entry) => (typeof entry?.content?.text === "string" ? [entry.content.text] : []))
    .join("\n");
}

/** The text a patch for one file takes out and puts in, or undefined when it names several. */
function singleFilePatch(patch: string) {
  const files = [...patch.matchAll(/^\*\*\* (Add|Update) File: (.+)$/gmu)];
  if (files.length !== 1 || /^\*\*\* (?:Delete File|Move to):/mu.test(patch)) return undefined;
  const lines = patch
    .slice(files[0]!.index)
    .split(/\r?\n/u)
    .filter((line) => /^[ +-]/u.test(line));
  const side = (sign: string) =>
    lines
      .flatMap((line) => (line[0] === " " || line[0] === sign ? [line.slice(1)] : []))
      .join("\n");
  return {
    path: files[0]![2]!.trim(),
    newText: side("+"),
    ...(files[0]![1] === "Add" ? {} : { oldText: side("-") }),
  };
}

/** The change a dsh edit asked for. Its result is only a sentence saying that it worked. */
function dshEdit(tool: AcpToolCallState) {
  const { title, rawInput: input } = tool.data;
  if (typeof input !== "object" || input === null) return undefined;
  const args = input as Record<string, unknown>;
  if (title === "apply_patch") {
    return typeof args.input === "string" && toolText(tool).startsWith("Success.")
      ? singleFilePatch(args.input)
      : undefined;
  }
  if (typeof args.file_path !== "string") return undefined;
  const path = args.file_path;
  if (title === "edit" && typeof args.old_string === "string") {
    return typeof args.new_string === "string"
      ? { path, oldText: args.old_string, newText: args.new_string }
      : undefined;
  }
  // An overwritten file's old text is unknown, so only a new file has a change to show.
  return title === "write" &&
    typeof args.content === "string" &&
    /^Created file$/mu.test(toolText(tool))
    ? { path, newText: args.content }
    : undefined;
}

function dshCommandResult(tool: AcpToolCallState) {
  const text = toolText(tool);
  const marker =
    /(?:^|\r?\n)\[(?:exit code: (-?\d+)|Command finished with exit code (-?\d+))\]\s*$/u.exec(text);
  if (marker)
    return { exitCode: Number(marker[1] ?? marker[2]), output: text.slice(0, marker.index) };

  const title = tool.data.title;
  // Foreground dsh only marks nonzero exits, and reports background handoffs as completed too.
  if (
    tool.status === "completed" &&
    (title === "bash" || title === "pwsh") &&
    text.trim() &&
    !/^\[(?:still running|stopped:|timed out|command timed out|(?:shell )?killed|shell exited|sandbox:)/imu.test(
      text,
    )
  ) {
    return { exitCode: 0, output: text };
  }
}

export function normalizeDshToolCall(tool: AcpToolCallState): AcpToolCallState {
  if (
    (tool.status === "completed" || tool.status === "failed") &&
    tool.kind === "execute" &&
    tool.data.rawOutput === undefined
  ) {
    const rawOutput = dshCommandResult(tool);
    if (rawOutput === undefined) return tool;
    return {
      ...tool,
      data: { ...tool.data, rawOutput, ...(rawOutput.output === "" ? { content: [] } : {}) },
    };
  }
  if (tool.status !== "completed") return tool;
  if (tool.kind === "read" && tool.data.rawOutput === undefined) {
    const [, lines] =
      /^<path>[^\r\n]+<\/path>\n<type>file<\/type>\n<content>\n([\s\S]*)\n<\/content>$/u.exec(
        toolText(tool),
      ) ?? [];
    return lines === undefined ? tool : { ...tool, data: { ...tool.data, rawOutput: lines } };
  }
  if (
    tool.kind !== "edit" ||
    (Array.isArray(tool.data.content) && tool.data.content.some((entry) => entry?.type === "diff"))
  )
    return tool;
  const edit = dshEdit(tool);
  if (edit === undefined) return tool;
  const diff = {
    type: "diff",
    ...edit,
    ...("oldText" in edit ? { patch: { format: "snippet" } } : {}),
  };
  return {
    ...tool,
    changedPaths: tool.changedPaths ?? [edit.path],
    data: { ...tool.data, content: [diff] },
  };
}
