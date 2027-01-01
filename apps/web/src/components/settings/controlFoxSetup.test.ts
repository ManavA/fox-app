// oxlint-disable-next-line effecttsgo/node-builtin-import -- Run the exact shell command copied by the web UI.
import * as NodeChildProcess from "node:child_process";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The installer fixture lives in a disposable home.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The installer fixture lives in a disposable home.
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import { controlFoxSetup } from "./controlFoxSetup";

const url = "https://fox.example/mcp";

describe("Control Fox setup", () => {
  it("copies one command to register the chosen client and install its skill", () => {
    const claude = controlFoxSetup("claude", url);
    expect(claude).toContain("$HOME/.claude/skills/control-fox");
    expect(claude).toContain(
      "claude mcp add --scope user --transport http fox 'https://fox.example/mcp'",
    );
    expect(claude).toContain("SKILL.md");
    expect(claude).toContain("t3_control_overview");

    const codex = controlFoxSetup("codex", url);
    expect(codex).toContain("$HOME/.codex/skills/control-fox");
    expect(codex).toContain("codex mcp add fox --url 'https://fox.example/mcp'");
    expect(codex).toContain("t3_control_overview");
  });

  it("runs both installers against a test home and leaves an existing skill alone", () => {
    const testHome = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fox-control-setup-"));
    try {
      const bin = NodePath.join(testHome, "bin");
      NodeFS.mkdirSync(bin);
      for (const client of ["claude", "codex"]) {
        NodeFS.writeFileSync(
          NodePath.join(bin, client),
          '#!/bin/sh\nprintf "%s\n" "$@" > "$HOME/registered"\n',
          {
            mode: 0o700,
          },
        );
      }
      const install = (client: "claude" | "codex") =>
        NodeChildProcess.execFileSync("/bin/sh", ["-c", controlFoxSetup(client, url)], {
          cwd: testHome,
          env: { HOME: testHome, PATH: `${bin}:/usr/bin:/bin` },
        });
      for (const client of ["claude", "codex"] as const) {
        install(client);
        const skill = NodePath.join(testHome, `.${client}`, "skills", "control-fox", "SKILL.md");
        expect(NodeFS.readFileSync(skill, "utf8")).toContain("t3_control_overview");
        expect(
          NodeFS.readFileSync(NodePath.join(testHome, "registered"), "utf8").split("\n"),
        ).toContain(url);
        NodeFS.writeFileSync(skill, "Existing skill");
        install(client);
        expect(NodeFS.readFileSync(skill, "utf8")).toBe("Existing skill");
      }
    } finally {
      NodeFS.rmSync(testHome, { recursive: true });
    }
  });

  it("gives compatible clients a project MCP config and a portable skill", () => {
    const command = controlFoxSetup("other", url);
    expect(command).toContain(".agents/skills/control-fox");
    expect(command).toContain(".mcp.json");
    expect(command).toContain('"url":"https://fox.example/mcp"');
  });
});
