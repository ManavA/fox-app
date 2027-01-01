import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { FoxProblemText } from "../fox/FoxAgentProblem";
import { FoxAgentLines } from "./FoxAgents";

const id = ProviderInstanceId.make;

it("shows what each agent gets", async () => {
  await using screen = await render(
    <FoxAgentLines
      canChange
      onChooseSkills={() => {}}
      agents={[
        { instanceId: id("dsh"), name: "dsh", foxdb: "fox", skills: "fox" },
        { instanceId: id("codex"), name: "Codex", foxdb: "broken", skills: "own" },
        { instanceId: id("cursor"), name: "Cursor", foxdb: "own", skills: "unsupported" },
        { instanceId: id("opencode"), name: "OpenCode", foxdb: "external", skills: "external" },
        { instanceId: id("grok"), name: "Grok", foxdb: "away", skills: "fox" },
      ]}
    />,
  );
  const line = (name: string) => screen.getByRole("listitem").filter({ hasText: name });
  await expect.element(line("dsh").getByText("Fox skills on", { exact: true })).toBeVisible();
  await expect
    .element(line("Codex").getByText("FoxDB did not answer. The agent works without it."))
    .toBeVisible();
  await expect.element(line("Cursor").getByText(/Fox skills unavailable/)).toBeVisible();
  await expect.element(line("OpenCode").getByText(/Own OpenCode server/)).toBeVisible();
  await expect.element(line("Grok").getByText(/FoxDB folder missing/)).toBeVisible();
  await expect.element(screen.getByRole("combobox")).not.toBeInTheDocument();
});

it("names the executable each agent uses", async () => {
  await using screen = await render(
    <FoxAgentLines
      canChange={false}
      onChooseSkills={() => {}}
      agents={[
        {
          instanceId: id("codex"),
          name: "Codex",
          version: "0.180.0",
          executable: { path: "/app/Resources/codex", source: "bundled" },
          foxdb: "fox",
          skills: "fox",
        },
        {
          instanceId: id("claudeAgent"),
          name: "Claude",
          version: "2.1.0",
          executable: { path: "/usr/local/bin/claude", source: "local" },
          foxdb: "fox",
          skills: "fox",
        },
      ]}
    />,
  );
  await expect.element(screen.getByText("Comes with Fox")).toBeVisible();
  await expect.element(screen.getByText("From this computer")).toBeVisible();
  await expect.element(screen.getByText("0.180.0")).toBeVisible();
});

it("lets the person choose between Fox skills and another pack", async () => {
  const choose = vi.fn();
  const claude = { instanceId: id("claudeAgent"), name: "Claude", foxdb: "fox" as const };
  const pack = { skillPack: "superpowers" };
  await using screen = await render(
    <FoxAgentLines
      canChange
      onChooseSkills={choose}
      agents={[
        { ...claude, ...pack, skills: "other-pack", skillOrder: "only-pack" },
        {
          ...claude,
          ...pack,
          instanceId: id("codex"),
          name: "Codex",
          skills: "fox",
          skillOrder: "fox-first",
        },
      ]}
    />,
  );
  const row = (name: string) => screen.getByRole("listitem").filter({ hasText: name });
  await expect.element(row("Claude").getByRole("combobox")).toHaveTextContent("Only superpowers");
  await expect.element(row("Codex").getByRole("combobox")).toHaveTextContent("Fox first");
  await row("Claude").getByRole("combobox").click();
  await screen.getByRole("option", { name: "Both, no order" }).click();
  await row("Codex").getByRole("combobox").click();
  await screen.getByRole("option", { name: "Only superpowers" }).click();
  expect(choose.mock.calls.map(([agent, use]) => [agent.name, use])).toEqual([
    ["Claude", "both"],
    ["Codex", "only-pack"],
  ]);
});

it("says what to do when agents get no FoxDB or no Fox skills, and nothing when they do", async () => {
  const agent = { instanceId: id("codex"), foxdb: "fox", skills: "fox" } as const;
  await using fine = await render(<FoxProblemText agents={[agent]} install="install" />);
  await expect.element(fine.locator).toBeEmptyDOMElement();
  for (const foxdb of ["missing", "broken"] as const) {
    await using screen = await render(
      <FoxProblemText agents={[{ ...agent, foxdb }]} install="install" />,
    );
    await expect.element(screen.getByText("install")).toBeVisible();
  }
  await using skills = await render(
    <FoxProblemText agents={[{ ...agent, skills: "unsupported" }]} install="install" />,
  );
  await expect.element(skills.getByText(/agents work without Fox skills/)).toBeVisible();
});
