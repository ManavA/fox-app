import { expect, it } from "vite-plus/test";

import { claudeTerminalArgs } from "./claudeTerminalArgs.ts";

const base = {
  nativeThreadId: "11111111-1111-4111-8111-111111111111",
  launchArgs: "",
  permissionMode: "default" as const,
  model: "claude-sonnet-4-6",
  directories: [],
};
const modeOf = (args: ReadonlyArray<string>) => args[args.lastIndexOf("--permission-mode") + 1];

it("resumes the conversation with the thread's model and permission level", () => {
  expect(claudeTerminalArgs({ ...base, effort: "high", directories: ["/tmp/a b; rm"] })).toEqual([
    "--resume",
    base.nativeThreadId,
    "--model",
    "claude-sonnet-4-6",
    "--effort",
    "high",
    "--add-dir=/tmp/a b; rm",
    "--permission-mode",
    "default",
  ]);
});

it.each([
  "--dangerously-skip-permissions",
  "--allow-dangerously-skip-permissions",
  "--permission-mode bypassPermissions",
  "--permission-mode=bypassPermissions",
])("never skips permissions through %s outside Full access", (launchArgs) => {
  const args = claudeTerminalArgs({ ...base, launchArgs });
  expect(modeOf(args)).toBe("default");
  expect(args.filter((arg) => /skip-permissions|bypass/.test(arg))).toEqual([]);
});

it("keeps Full access and a stricter mode from the launch arguments", () => {
  expect(modeOf(claudeTerminalArgs({ ...base, permissionMode: "bypassPermissions" }))).toBe(
    "bypassPermissions",
  );
  expect(
    modeOf(
      claudeTerminalArgs({
        ...base,
        permissionMode: "bypassPermissions",
        launchArgs: "--permission-mode plan",
      }),
    ),
  ).toBe("plan");
});

it("passes the profile's other launch arguments but not ones that pick another session", () => {
  const args = claudeTerminalArgs({
    ...base,
    launchArgs:
      "--resume other --continue --fork-session --print --add-dir /x --add-dir /y --settings '{\"a\":1}' --chrome",
  });
  expect(args.filter((arg) => arg === "--resume")).toHaveLength(1);
  expect(args.join(" ")).not.toMatch(/other|--continue|--fork-session|--print/);
  expect(args).toEqual(
    expect.arrayContaining(["--add-dir=/x", "--add-dir=/y", '--settings={"a":1}', "--chrome"]),
  );
});
