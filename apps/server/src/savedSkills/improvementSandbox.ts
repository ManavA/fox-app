import type { ProcessRunInput } from "../processRunner.ts";

type TrialProcess =
  | {
      readonly kind: "agent";
      readonly cwd: string;
      readonly home: string;
      readonly temp: string;
      readonly auth: string;
      readonly writable: boolean;
      readonly path?: string | undefined;
    }
  | {
      readonly kind: "judge";
      readonly cwd: string;
      readonly home: string;
      readonly temp: string;
      readonly writable: boolean;
    }
  | {
      readonly kind: "git";
      readonly cwd: string;
      readonly writable?: string;
    };

const linuxPath = "/usr/bin:/bin";
const macPath = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin";
const gitEnvironment = {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_TERMINAL_PROMPT: "0",
};
const judgeEnvironment = { CI: "1", npm_config_offline: "true" };
const linuxSystem = [
  "--ro-bind",
  "/usr",
  "/usr",
  "--ro-bind",
  "/lib",
  "/lib",
  "--ro-bind-try",
  "/lib64",
  "/lib64",
  "--symlink",
  "usr/bin",
  "/bin",
];
const linuxAgentSystem = [
  ...linuxSystem,
  ...["ssl", "ca-certificates", "resolv.conf", "hosts", "nsswitch.conf", "passwd"].flatMap(
    (name) => ["--ro-bind-try", `/etc/${name}`, `/etc/${name}`],
  ),
];

const subpath = (directory: string) => `(subpath ${JSON.stringify(directory)})`;

export function trialCommand(
  platform: "linux" | "darwin",
  trial: TrialProcess,
  args: ReadonlyArray<string>,
): Pick<ProcessRunInput, "command" | "args"> {
  const { cwd } = trial;
  if (platform === "darwin") {
    const macEnv =
      trial.kind === "git"
        ? { PATH: macPath, ...gitEnvironment }
        : {
            PATH: trial.kind === "agent" ? trial.path || macPath : macPath,
            HOME: trial.temp,
            TMPDIR: trial.temp,
            ...(trial.kind === "agent" ? { CODEX_HOME: trial.temp } : judgeEnvironment),
          };
    const envArgs = [
      "-i",
      ...Object.entries(macEnv).map(([name, value]) => `${name}=${value}`),
      ...args,
    ];
    if (trial.kind === "agent") return { command: "/usr/bin/env", args: envArgs };
    const system = [
      "/System",
      "/usr",
      "/bin",
      "/sbin",
      "/opt/homebrew",
      "/Library/Developer/CommandLineTools",
      "/Applications/Xcode.app",
      "/private/var/db/dyld",
    ];
    const profile = [
      "(version 1)",
      "(deny default)",
      "(deny network*)",
      "(allow process-fork process-exec sysctl-read)",
      '(allow file-write* (literal "/dev/null"))',
      '(allow file-read* (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random"))',
      ...(trial.kind === "git"
        ? // Git resolves checkpoint refs in both ordinary and linked working trees.
          [
            "(allow file-read*)",
            ...(trial.writable ? [`(allow file-write* ${subpath(trial.writable)})`] : []),
          ]
        : [
            `(allow file-read* ${[...system, cwd, trial.temp].map(subpath).join(" ")})`,
            `(deny file-read* (require-all ${subpath(trial.home)} (require-not ${subpath(cwd)}) (require-not ${subpath(trial.temp)})))`,
            `(allow file-write* ${(trial.writable ? [cwd, trial.temp] : [trial.temp]).map(subpath).join(" ")})`,
          ]),
    ].join("\n");
    return { command: "/usr/bin/sandbox-exec", args: ["-p", profile, "/usr/bin/env", ...envArgs] };
  }

  const isolation = ["--unshare-all", "--die-with-parent", "--new-session", "--clearenv"];
  const mounts = ["--dev", "/dev", "--proc", "/proc"];
  let chdir = cwd;
  let env: Record<string, string>;
  switch (trial.kind) {
    case "agent":
      isolation.push(
        "--share-net",
        ...linuxAgentSystem,
        ...mounts,
        "--tmpfs",
        "/tmp",
        "--tmpfs",
        trial.temp,
        "--bind",
        trial.auth,
        `${trial.temp}/auth.json`,
        trial.writable ? "--bind" : "--ro-bind",
        cwd,
        cwd,
      );
      env = { PATH: `/usr/local/bin:${linuxPath}`, HOME: trial.home, CODEX_HOME: trial.temp };
      break;
    case "judge":
      chdir = "/work";
      isolation.push(
        ...linuxSystem,
        ...mounts,
        "--tmpfs",
        "/tmp",
        trial.writable ? "--bind" : "--ro-bind",
        cwd,
        chdir,
      );
      env = { PATH: linuxPath, HOME: "/tmp", ...judgeEnvironment };
      break;
    case "git":
      isolation.push("--ro-bind", "/", "/", ...mounts);
      if (trial.writable) isolation.push("--bind", trial.writable, trial.writable);
      env = { PATH: `/usr/local/bin:${linuxPath}`, ...gitEnvironment };
      break;
  }
  return {
    command: "bwrap",
    args: [
      ...isolation,
      "--chdir",
      chdir,
      ...Object.entries(env).flatMap(([name, value]) => ["--setenv", name, value]),
      "--",
      ...args,
    ],
  };
}
