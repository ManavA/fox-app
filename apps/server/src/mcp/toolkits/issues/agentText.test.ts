import { expect, it } from "@effect/vitest";

import { cleanAgentText } from "./agentText.ts";

const token = `ghp_${"a1B2".repeat(9)}`;

it("removes keys and home folders, and names the lines it changed", () => {
  const text = [
    "The build fails.",
    `GITHUB_TOKEN=${token} make`,
    "See /home/someone/app/log.txt, /Users/someone/app and /home/someone.",
    "git clone https://someone:secret@example.com/app.git",
  ].join("\n");
  expect(cleanAgentText(text, "/home/someone")).toEqual({
    text: [
      "The build fails.",
      "GITHUB_TOKEN=[removed] make",
      "See ~/app/log.txt, ~/app and ~.",
      "git clone https://[removed]@example.com/app.git",
    ].join("\n"),
    changedLines: [2, 3, 4],
  });
});

it("removes a private key as a whole", () => {
  const key = ["-----BEGIN PRIVATE KEY-----", "abc", "-----END PRIVATE KEY-----"].join("\n");
  expect(cleanAgentText(`Used:\n${key}\nDone`, "/home/someone")).toEqual({
    text: "Used:\n[removed]\nDone",
    changedLines: [2],
  });
});

it("leaves links, hashes and ordinary paths as they are", () => {
  const text =
    "https://example.com/home/someone/page?tab=1#end 46f560796a7c /etc/hosts src/home/someone/a.ts";
  expect(cleanAgentText(text, "/home/someone")).toEqual({ text, changedLines: [] });
});

it("leaves ordinary words and routes that only look like keys or home folders", () => {
  const text = [
    "set npm_config_registry, npm_package_version and hf_hub_download",
    "GET /home/settings fails, and so does /Users/42/profile",
    "the class sk-button-primary-large and /home/someone-else/app",
  ].join("\n");
  expect(cleanAgentText(text, "/home/someone")).toEqual({ text, changedLines: [] });
});

it("removes tokens of package hosts", () => {
  for (const key of [`npm_${"a1B2".repeat(9)}`, `hf_${"aBcD".repeat(8)}`])
    expect(cleanAgentText(key, "/home/someone").text).toBe("[removed]");
});
