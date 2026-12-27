import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { FoxAgentLines } from "./FoxAgents";

const id = ProviderInstanceId.make;

it("says what each agent gets and why not", async () => {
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
  await expect.element(line("dsh").getByText("Fox skills: on", { exact: true })).toBeVisible();
  await expect.element(line("Codex").getByText(/because it does not answer/)).toBeVisible();
  await expect.element(line("Cursor").getByText(/Fox cannot give this agent skills/)).toBeVisible();
  await expect
    .element(
      line("OpenCode")
        .getByText(/on your own OpenCode server/)
        .nth(1),
    )
    .toBeVisible();
  await expect.element(line("Grok").getByText(/because its folder is missing/)).toBeVisible();
  await expect.element(screen.getByRole("button")).not.toBeInTheDocument();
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
        { ...claude, ...pack, skills: "other-pack" },
        { ...claude, ...pack, instanceId: id("codex"), name: "Codex", skills: "fox" },
      ]}
    />,
  );
  await expect.element(screen.getByText(/this agent uses superpowers/)).toBeVisible();
  await screen.getByRole("button", { name: "Use Fox skills too" }).click();
  await screen.getByRole("button", { name: "Use only superpowers" }).click();
  expect(choose.mock.calls.map(([agent, use]) => [agent.name, use])).toEqual([
    ["Claude", true],
    ["Codex", false],
  ]);
});
