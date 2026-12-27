/** DeepSeek Harness (dsh), an agent Fox offers by name and runs as a local ACP command. */
export const DSH_LABEL = "DeepSeek Harness (dsh)";
export const DSH_VENDOR = "dsh";
export const DSH_KEY_VARIABLE = "DEEPSEEK_API_KEY";
export const DSH_INSTALL_COMMAND = "npm install -g @deepseek-ai/dsh";
/** The first release whose ACP profile can reopen a session. */
export const DSH_MIN_VERSION = "0.1.2";
/** What the dsh package declares it runs on, except for version 25. */
export const DSH_NODE_VERSION = "24.22.3";
export const DSH_NODE_REQUIREMENT = `Node.js ${DSH_NODE_VERSION} or newer (version 25 doesn't work)`;

export const DSH_NOT_INSTALLED_MESSAGE = `${DSH_LABEL} isn't installed. Install it with: ${DSH_INSTALL_COMMAND}`;

export const dshInstanceConfig = () => ({
  source: "local" as const,
  commandPath: "dsh",
  commandArgs: ["--profile", "acp"],
});

/** Where dsh's own flags may follow the arguments that pick its ACP profile, or 0 when they don't. */
export function dshAcpProfileEnd(args: ReadonlyArray<string>): number {
  if (args[0] === "acp") return 1;
  for (const [index, argument] of args.entries()) {
    if (argument === "--") return 0;
    if (argument === "--profile=acp") return index + 1;
    if (argument === "--profile" && args[index + 1] === "acp") return index + 2;
  }
  return 0;
}

/** Whether an instance's settings run dsh over ACP, whoever wrote them. */
export function isDshConfig(config: unknown): boolean {
  if (config === null || typeof config !== "object") return false;
  const { source, commandPath, commandArgs } = config as Record<string, unknown>;
  return (
    source === "local" &&
    typeof commandPath === "string" &&
    /^dsh(?:\.cmd|\.exe)?$/iu.test(commandPath.trim().split(/[\\/]/u).at(-1) ?? "") &&
    Array.isArray(commandArgs) &&
    dshAcpProfileEnd(commandArgs) > 0
  );
}
