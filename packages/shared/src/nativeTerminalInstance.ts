import type { ProviderInstanceConfig } from "@t3tools/contracts/providerInstance";
import type { NativeTerminalAgent } from "@t3tools/contracts/terminal";
import { tokenizeCliArgs } from "./cliArgs.ts";
import { dshAcpProfileEnd, isDshConfig } from "./dsh.ts";

export function nativeTerminalInstance(
  agent: NativeTerminalAgent,
  instance: ProviderInstanceConfig,
) {
  const { driver, environment } = instance;
  if (environment?.some(({ value }) => typeof value !== "string")) return null;
  const config =
    instance.config !== null && typeof instance.config === "object"
      ? (instance.config as Record<string, unknown>)
      : {};
  if (agent === "deepseek") {
    const { commandPath, commandArgs } = config;
    if (
      driver !== "acpRegistry" ||
      !isDshConfig(config) ||
      typeof commandPath !== "string" ||
      !Array.isArray(commandArgs) ||
      !commandArgs.every((arg): arg is string => typeof arg === "string")
    )
      return null;
    return { command: commandPath.trim(), args: commandArgs.slice(dshAcpProfileEnd(commandArgs)) };
  }
  if (driver !== (agent === "claude" ? "claudeAgent" : agent)) return null;
  if (
    (agent === "claude" && config.vendor !== undefined) ||
    (agent === "codex" && config.setupMode === "managed") ||
    (agent === "opencode" && typeof config.serverUrl === "string" && config.serverUrl.trim()) ||
    (agent === "antigravity" &&
      config.authMethod !== undefined &&
      config.authMethod !== "oauth-personal")
  )
    return null;
  return {
    command: typeof config.binaryPath === "string" ? config.binaryPath.trim() : "",
    args: tokenizeCliArgs(typeof config.launchArgs === "string" ? config.launchArgs : undefined),
  };
}
