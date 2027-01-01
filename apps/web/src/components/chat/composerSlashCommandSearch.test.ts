import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { expect, it } from "vite-plus/test";

import {
  searchSlashCommandItems,
  slashCommandItemsForPromptPosition,
} from "./composerSlashCommandSearch";

it("finds a saved prompt by its name or its text, also inside a message", () => {
  const prompt = {
    id: "prompt:all:fix-tests",
    type: "prompt" as const,
    prompt: { place: "all" as const, name: "fix-tests", text: "Repair the failing suite" },
    label: "/fix-tests",
    description: "Repair the failing suite",
  };
  const fork = {
    id: "slash:fork",
    type: "slash-command" as const,
    command: "fork" as const,
    label: "/fork",
    description: "",
  };
  const items = slashCommandItemsForPromptPosition([fork, prompt], false);
  expect(items).toEqual([prompt]);
  expect(searchSlashCommandItems([fork, prompt], "tests")).toEqual([prompt]);
  expect(searchSlashCommandItems([fork, prompt], "failing")).toEqual([prompt]);
});

it("puts the agent's own command first, then the prompt of the nearest place", () => {
  const prompts = (["all", "shared", "project"] as const).map((place) => ({
    id: `prompt:${place}:review`,
    type: "prompt" as const,
    prompt: { place, name: "review", text: place },
    label: "/review",
    description: place,
  }));
  const own = {
    id: "provider:review",
    type: "provider-slash-command" as const,
    provider: ProviderDriverKind.make("codex"),
    command: { name: "review" },
    label: "/review",
    description: "",
  };
  expect(searchSlashCommandItems([...prompts, own], "review").map(({ id }) => id)).toEqual([
    "provider:review",
    "prompt:project:review",
    "prompt:shared:review",
    "prompt:all:review",
  ]);
});
