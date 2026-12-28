import { expect, it } from "@effect/vitest";
import { trialCommand } from "./improvementSandbox.ts";

const cwd = '/tmp/trial with "quotes"';
const home = "/Users/account";
const temp = "/private/tmp/learning-home";

it("uses Seatbelt for the macOS judge with a private environment", () => {
  const launch = trialCommand("darwin", { kind: "judge", cwd, home, temp, writable: true }, [
    "node",
    "--test",
    "--test-reporter=tap",
    "--",
    "release.test.mjs",
  ]);
  expect(launch.command).toBe("/usr/bin/sandbox-exec");
  expect(launch.args.slice(2)).toEqual([
    "/usr/bin/env",
    "-i",
    "PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
    `HOME=${temp}`,
    `TMPDIR=${temp}`,
    "CI=1",
    "npm_config_offline=true",
    "node",
    "--test",
    "--test-reporter=tap",
    "--",
    "release.test.mjs",
  ]);
  const profile = launch.args[1];
  expect(profile).toContain("(deny default)");
  expect(profile).toContain("(deny network*)");
  expect(profile).toContain(
    `(allow file-write* (subpath ${JSON.stringify(cwd)}) (subpath "${temp}"))`,
  );
  expect(profile).toContain(`(deny file-read* (require-all (subpath "${home}")`);
  expect(profile).not.toContain("auth.json");
  expect(
    trialCommand("darwin", { kind: "judge", cwd, home, temp, writable: false }, ["node"]).args[1],
  ).toContain(`(allow file-write* (subpath "${temp}"))`);
});

it("starts macOS Codex without a second sandbox and uses a temporary home", () => {
  const args = ["codex", "-a", "never", "exec"];
  const launch = trialCommand(
    "darwin",
    {
      kind: "agent",
      cwd,
      home,
      temp,
      writable: true,
      auth: `${home}/.codex/auth.json`,
      path: "/opt/bin",
    },
    args,
  );
  expect(launch).toEqual({
    command: "/usr/bin/env",
    args: ["-i", "PATH=/opt/bin", `HOME=${temp}`, `TMPDIR=${temp}`, `CODEX_HOME=${temp}`, ...args],
  });
});
