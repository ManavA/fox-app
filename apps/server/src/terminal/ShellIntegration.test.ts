import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as NodePtyAdapter from "./NodePtyAdapter.ts";
import { withShellIntegration, writeShellIntegration } from "./ShellIntegration.ts";

const layer = NodePtyAdapter.layer.pipe(Layer.provideMerge(NodeServices.layer));

/** Starts a real shell in an empty home and returns what it printed up to the last prompt. */
const runShell = Effect.fn("runShell")(function* (input: {
  readonly shell: string;
  readonly args?: string[];
  readonly startup: Readonly<Record<string, string>>;
  readonly env?: Record<string, string>;
  readonly lines: ReadonlyArray<string>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "shell-integration-" });
  for (const [name, text] of Object.entries(input.startup)) {
    yield* fs.makeDirectory(`${home}/${name}`.replace(/\/[^/]*$/, ""), { recursive: true });
    yield* fs.writeFileString(`${home}/${name}`, text);
  }
  const directory = `${home}/integration`;
  yield* writeShellIntegration(directory);
  const base = { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: home, TERM: "xterm-256color" };
  const env = { ...base, ...input.env };
  const candidate = withShellIntegration(
    { shell: input.shell, ...(input.args ? { args: input.args } : {}) },
    directory,
    env,
  );
  const adapter = yield* PtyAdapter.PtyAdapter;
  const pty = yield* adapter.spawn({
    shell: candidate.shell,
    args: candidate.args ?? [],
    cwd: home,
    cols: 200,
    rows: 24,
    env: { ...env, ...candidate.env },
  });
  let output = "";
  let settled = () => {};
  pty.onData((data) => {
    output += data;
    settled();
  });
  yield* Effect.addFinalizer(() => Effect.sync(() => pty.kill("SIGKILL")));
  const prompts = () => output.split("READY> ").length - 1;
  for (const [index, line] of [...input.lines, null].entries()) {
    yield* Effect.promise(async () => {
      while (prompts() <= index) await new Promise<void>((resolve) => (settled = resolve));
    });
    // The typed line must not contain the prompt text.
    if (line !== null) pty.write(`${line}\r`);
  }
  return output;
});

const ends = (output: string) =>
  [...output.matchAll(/\x1b\]133;D;(\d+)\x07/g)].map((match) => Number(match[1]));

const commands = (output: string) =>
  [...output.matchAll(/\x1b\]133;C(?:;cmdline_url=([^\x07]*))?\x07/g)].map((match) =>
    decodeURIComponent(match[1] ?? ""),
  );

it.live("bash reports each command after loading the person's own .bashrc", () =>
  Effect.gen(function* () {
    const output = yield* runShell({
      shell: "/bin/bash",
      startup: {
        ".bashrc": `HISTCONTROL=ignorespace; PS1='READY> '; PROMPT_COMMAND='SEEN=$?'; WHO=mine`,
      },
      lines: ["true", "echo $WHO-é", "(exit 3)", "echo code=$SEEN", " echo hidden"],
    });
    assert.deepEqual(ends(output), [0, 0, 3, 0, 0]);
    assert.include(output, "\x07mine-é");
    assert.include(output, "\x07code=3");
    assert.deepEqual(commands(output).slice(1), ["echo $WHO-é", "(exit 3)", "echo code=$SEEN", ""]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

const directories = (output: string) =>
  [...output.matchAll(/\x1b\]7;file:\/\/([^/\x07]*)([^\x07]*)\x07/g)].map((match) => ({
    host: match[1],
    path: decodeURIComponent(match[2] ?? ""),
  }));

it.live("bash reports the folder it is in at each prompt", () =>
  Effect.gen(function* () {
    const output = yield* runShell({
      shell: "/bin/bash",
      startup: { ".bashrc": "PS1='READY> '" },
      lines: ["mkdir 'a é;b' && cd 'a é;b'"],
    });
    const [first, second] = directories(output);
    assert.deepEqual(second, { host: first?.host, path: `${first?.path}/a é;b` });
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("a login bash reads the login files and hides how it was started", () =>
  Effect.gen(function* () {
    const output = yield* runShell({
      shell: "/bin/bash",
      args: ["-l"],
      startup: { ".bash_profile": "PS1='READY> '; WHO=login", ".bashrc": "WHO=rc" },
      lines: ["echo $WHO[$FOX_BASH_LOGIN]"],
    });
    assert.include(output, "\x07login[]");
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("bash that already marks its prompt is left alone", () =>
  Effect.gen(function* () {
    const output = yield* runShell({
      shell: "/bin/bash",
      startup: { ".bashrc": String.raw`PS1='\[\e]133;A\a\]READY> '` },
      lines: ["false"],
    });
    assert.deepEqual(ends(output), []);
    assert.deepEqual(commands(output), []);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

// Works the way bash-preexec does: it installs itself at the first prompt by rewriting the first
// PROMPT_COMMAND, and its DEBUG trap fires for the first command after the prompt commands.
const PREEXEC = [
  String.raw`__bp_install_string=$'trap - DEBUG\n__bp_install'`,
  "__bp_interactive_mode() { __bp_preexec_interactive_mode=on; }",
  "__bp_debug() {",
  "  [[ $__bp_preexec_interactive_mode ]] || return",
  "  __bp_preexec_interactive_mode=",
  String.raw`  [[ $'\n'$PROMPT_COMMAND$'\n' == *$'\n'"$BASH_COMMAND"$'\n'* ]] && return`,
  "  local text=$(HISTTIMEFORMAT= builtin history 1)",
  '  preexec "${text#*[0-9]  }"',
  "}",
  "__bp_precmd_invoke_cmd() { __bp_last_ret_value=$?; precmd; }",
  "__bp_install() {",
  "  [[ $PROMPT_COMMAND == *__bp_precmd_invoke_cmd* ]] && return",
  "  trap __bp_debug DEBUG",
  '  PROMPT_COMMAND=${PROMPT_COMMAND//"$__bp_install_string"}',
  String.raw`  PROMPT_COMMAND=$'__bp_precmd_invoke_cmd\n'$PROMPT_COMMAND$'\n__bp_interactive_mode'`,
  "  __bp_precmd_invoke_cmd",
  "  __bp_interactive_mode",
  "}",
  String.raw`PROMPT_COMMAND=${"$"}{PROMPT_COMMAND:+$PROMPT_COMMAND$'\n'}$__bp_install_string`,
].join("\n");

it.live.each([
  { name: "alone", before: "" },
  { name: "after another prompt command", before: "PROMPT_COMMAND='SEEN=$?'" },
])("bash keeps bash-preexec working, $name", ({ before }) =>
  Effect.gen(function* () {
    const output = yield* runShell({
      shell: "/bin/bash",
      startup: {
        ".bashrc": `${before}\n${PREEXEC}
precmd() { :; }
preexec() { echo "[pre:$1]"; }
PS1='READY> '`,
      },
      lines: ["echo one", "sh -c 'exit 3'", "echo two"],
    });
    assert.deepEqual(
      [...output.matchAll(/\[pre:([^\]]*)\]/g)].map((match) => match[1]),
      ["echo one", "sh -c 'exit 3'", "echo two"],
    );
    assert.deepEqual(ends(output), [0, 3, 0]);
    assert.deepEqual(commands(output).slice(1), ["sh -c 'exit 3'", "echo two"]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("bash runs every element of a PROMPT_COMMAND list between the marks", () =>
  Effect.gen(function* () {
    const output = yield* runShell({
      shell: "/bin/bash",
      startup: { ".bashrc": "PROMPT_COMMAND=('SEEN=$?' 'PS1=\"READY> \"')" },
      lines: ["(exit 4)", "echo code=$SEEN"],
    });
    assert.include(output, "\x07code=4");
    assert.deepEqual(ends(output), [4, 0]);
    assert.include(output, "READY> \x1b]133;B;fox_plain_input=1\x07");
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live.each([
  "__iterm2_prompt_command",
  "__ghostty_precmd",
  "_ksi_prompt_command",
  "__vsc_prompt_cmd",
  "__wezterm_semantic_precmd",
])("bash is left alone when %s is there", (name) =>
  Effect.gen(function* () {
    const output = yield* runShell({
      shell: "/bin/bash",
      startup: { ".bashrc": `${name}() { :; }; PS1='READY> '` },
      lines: ["true"],
    });
    assert.deepEqual(commands(output), []);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("fish takes out its own data folder and keeps what startup files added", ({ skip }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const shell = "/usr/bin/fish";
    if (!(yield* fs.exists(shell))) return skip("fish is not installed");
    const run = (env: Record<string, string>) =>
      runShell({
        shell,
        args: ["-C", "function fish_prompt; echo -n 'READY> '; end; set -g fish_greeting"],
        env: { fish_features: "no-query-term", ...env },
        // The same file name as one of the person's own must not hide ours.
        startup: { ".config/fish/conf.d/fox.fish": "set -gx XDG_DATA_DIRS $XDG_DATA_DIRS:/mine" },
        lines: ["env | string match -r '^(?:XDG_DATA_DIRS|FOX_).*'"],
      }).pipe(
        Effect.map((output) => (output.match(/(?:XDG_DATA_DIRS|FOX_\w+)=\S*/g) ?? []).join(" ")),
      );
    const given = yield* run({ XDG_DATA_DIRS: "/a:/b" });
    assert.include(given, "/a:/b:/mine");
    assert.notInclude(given, "integration/");
    const defaults = yield* run({});
    assert.include(defaults, "/usr/local/share:/usr/share:/mine");
    assert.notInclude(defaults, "FOX_");
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("zsh reports each command and gets its ZDOTDIR back", ({ skip }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const shell = "/bin/zsh";
    if (!(yield* fs.exists(shell))) return skip("zsh is not installed");
    const output = yield* runShell({
      shell,
      startup: { ".zshenv": "WHO=env", ".zshrc": "PS1='READY> '; WHO+=rc" },
      lines: ["echo $WHO-${ZDOTDIR-none}", "(exit 3)"],
    });
    assert.include(output, "envrc-none");
    assert.include(output, "READY> \x1b]133;B;fox_plain_input=1\x07");
    assert.deepEqual(ends(output), [0, 3]);
    assert.deepEqual(commands(output), ["echo $WHO-${ZDOTDIR-none}", "(exit 3)"]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("zsh leaves input highlighting to an installed highlighter", ({ skip }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const shell = "/bin/zsh";
    if (!(yield* fs.exists(shell))) return skip("zsh is not installed");
    const output = yield* runShell({
      shell,
      startup: { ".zshrc": "PS1='READY> '; _zsh_highlight() { :; }" },
      lines: ["echo rendered"],
    });
    assert.include(output, "READY> \x1b]133;B\x07");
    assert.notInclude(output, "fox_plain_input=1");
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it("starts other shells as given", () => {
  const candidate = { shell: "/usr/bin/nu", args: ["-l"] };
  assert.strictEqual(withShellIntegration(candidate, "/state", {}), candidate);
});

it("hands fish the data folders it had", () => {
  assert.deepEqual(
    withShellIntegration({ shell: "fish" }, "/state", { XDG_DATA_DIRS: "/a:/b" }).env,
    { XDG_DATA_DIRS: "/state/fish:/a:/b" },
  );
  assert.deepEqual(withShellIntegration({ shell: "fish" }, "/state", {}).env, {
    XDG_DATA_DIRS: "/state/fish:/usr/local/share:/usr/share",
    FOX_DEFAULT_XDG_DATA_DIRS: "1",
  });
});
