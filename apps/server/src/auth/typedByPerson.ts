import { AGENT_THREAD_ENV } from "../preview/PortScanner.ts";
import { TERMINAL_ENV } from "../superAgent/AgentPrograms.ts";

const AGENT_NAMES = [
  "CLAUDECODE",
  "CLAUDE_CODE_SESSION_ID",
  "CODEX_SESSION_ID",
  "CODEX_THREAD_ID",
  "FOXDB_AGENT",
  "FOXDB_HARNESS",
  "FOXDB_SESSION",
  "OPENCODE_SESSION_ID",
];
/**
 * Whether a command was not started by an agent, as far as its environment tells. Fox's own
 * terminals carry their chat's id too, but there the person types.
 */
export const typedByPerson = (env: NodeJS.ProcessEnv) =>
  !AGENT_NAMES.some((name) => env[name]) && (!env[AGENT_THREAD_ENV] || Boolean(env[TERMINAL_ENV]));
