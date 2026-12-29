import type { ProcessRunInput } from "../processRunner.ts";

/** Programs outside the system folders that a trial may read. */
export interface TrialTools {
  readonly path: ReadonlyArray<string>;
  readonly read: ReadonlyArray<string>;
  readonly links: ReadonlyArray<{ readonly path: string; readonly target: string }>;
  readonly env?: Readonly<Record<string, string>>;
  /** Build caches of the trial itself. */
  readonly writable?: ReadonlyArray<string>;
}

/** One `node_modules` of the project. On the Mac it is already a clone inside the checkout. */
export interface TrialDependency {
  readonly source: string;
  readonly folder: string;
  readonly caches: ReadonlyArray<string>;
}

type TrialProcess =
  | {
      readonly kind: "agent";
      readonly cwd: string;
      readonly temp: string;
      readonly writable: boolean;
      readonly path?: string | undefined;
      readonly tools?: TrialTools | undefined;
      readonly dependencies?: ReadonlyArray<TrialDependency> | undefined;
    }
  | {
      readonly kind: "judge";
      readonly cwd: string;
      readonly home: string;
      readonly temp: string;
      readonly writable: boolean;
      readonly tools?: TrialTools | undefined;
      readonly dependencies?: ReadonlyArray<TrialDependency> | undefined;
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
const literal = (file: string) => `(literal ${JSON.stringify(file)})`;
const macTools = (tools: TrialTools | undefined) => {
  const files = [
    ...[...(tools?.read ?? []), ...(tools?.writable ?? [])].map(subpath),
    ...(tools?.links ?? []).map(({ path }) => literal(path)),
  ];
  return files.length === 0 ? [] : [`(allow file-read* ${files.join(" ")})`];
};

const joinPath = (tools: TrialTools | undefined, rest: string) =>
  [...(tools?.path ?? []), rest].join(":");

const linuxTools = (tools: TrialTools | undefined) => [
  ...(tools?.read ?? []).flatMap((file) => ["--ro-bind", file, file]),
  ...(tools?.links ?? []).flatMap(({ path, target }) => ["--symlink", target, path]),
  ...(tools?.writable ?? []).flatMap((folder) => ["--bind", folder, folder]),
];

const linuxDependencies = (
  checkout: string,
  dependencies: ReadonlyArray<TrialDependency> | undefined,
) =>
  (dependencies ?? []).flatMap(({ source, folder, caches }) => [
    "--ro-bind",
    source,
    `${checkout}/${folder}`,
    // Test runners write here, and fail if they cannot.
    ...caches.flatMap((name) => ["--tmpfs", `${checkout}/${folder}/${name}`]),
  ]);

const parents = (file: string): string[] => {
  const parent = file.slice(0, file.lastIndexOf("/"));
  return parent === "" ? ["/"] : [parent, ...parents(parent)];
};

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
            PATH: joinPath(trial.tools, trial.kind === "agent" ? trial.path || macPath : macPath),
            HOME: trial.temp,
            TMPDIR: trial.temp,
            ...(trial.kind === "agent" ? { CODEX_HOME: trial.temp } : judgeEnvironment),
            ...trial.tools?.env,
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
            ...macTools(trial.tools),
            // Node.js looks at every folder above a file to find its real path.
            `(allow file-read-metadata ${[
              ...new Set([cwd, trial.temp, ...(trial.tools?.read ?? [])].flatMap(parents)),
            ]
              .map(literal)
              .join(" ")})`,
            `(allow file-write* ${[...(trial.writable ? [cwd] : []), trial.temp, ...(trial.tools?.writable ?? [])].map(subpath).join(" ")})`,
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
        "--bind",
        trial.temp,
        trial.temp,
        trial.writable ? "--bind" : "--ro-bind",
        cwd,
        cwd,
        ...linuxTools(trial.tools),
        ...linuxDependencies(cwd, trial.dependencies),
      );
      env = {
        PATH: joinPath(trial.tools, `/usr/local/bin:${linuxPath}`),
        HOME: trial.temp,
        CODEX_HOME: trial.temp,
        ...trial.tools?.env,
      };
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
        ...linuxTools(trial.tools),
        ...linuxDependencies(chdir, trial.dependencies),
      );
      env = {
        PATH: joinPath(trial.tools, `/usr/local/bin:${linuxPath}`),
        HOME: "/tmp",
        ...judgeEnvironment,
        ...trial.tools?.env,
      };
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
