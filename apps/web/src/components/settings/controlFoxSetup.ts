import skill from "../../../../../skills/control-fox/SKILL.md?raw";

export type ControlFoxClient = "claude" | "codex" | "other";

function shellQuote(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

export function controlFoxSetup(agent: ControlFoxClient, mcpUrl: string): string {
  const directory =
    agent === "claude"
      ? "$HOME/.claude/skills/control-fox"
      : agent === "codex"
        ? "$HOME/.codex/skills/control-fox"
        : ".agents/skills/control-fox";
  const file = `"${directory}/SKILL.md"`;
  const url = shellQuote(mcpUrl);
  const configure = {
    claude: `claude mcp add --scope user --transport http fox ${url}`,
    codex: `codex mcp add fox --url ${url}`,
    other: `(set -C; printf '%s\\n' ${shellQuote(
      JSON.stringify({
        mcpServers: { fox: { type: "http", url: mcpUrl } },
      }),
    )} > .mcp.json)`,
  }[agent];
  return [
    `mkdir -p "${directory}"`,
    `(test -f ${file} || (set -C; printf '%s' ${shellQuote(skill)} > ${file}))`,
    configure,
  ].join(" && ");
}
