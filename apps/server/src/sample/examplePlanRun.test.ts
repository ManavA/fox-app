// oxlint-disable effecttsgo/node-builtin-import -- a real repository and a small tool server stand around the recorded run
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { expect, it } from "vite-plus/test";

import { commitFiles, makeRepository } from "../../testkit/CommanderFixtures.ts";
import { gitIn } from "../../testkit/RunStepFixtures.ts";
import { appPrompt } from "../commander/planPrompts.ts";
import { playPlan } from "./examplePlanRun.ts";
import { PRICES_FILE, PRICES_FILES, pricesAfter, SHOP_FILES } from "./samplePlanFiles.ts";

const TOOL_SERVER = `
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  require("node:fs").appendFileSync(process.env.CALLS, line + "\\n");
  const { id } = JSON.parse(line);
  if (id) console.log(JSON.stringify({ jsonrpc: "2.0", id, result: {} }));
});`;

it("carries each change into the shop, commits it and hands in the commit", async () => {
  const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fox-example-plan-"));
  try {
    const calls = NodePath.join(home, "calls.jsonl");
    const tools = [
      {
        name: "t3-code",
        command: process.execPath,
        args: ["-e", TOOL_SERVER],
        env: [{ name: "CALLS", value: calls }],
      },
    ];
    const library = NodePath.join(home, "prices");
    const shop = NodePath.join(home, "shop");
    const from = makeRepository(library, PRICES_FILES);
    makeRepository(shop, SHOP_FILES);
    expect(playPlan({ cwd: shop, tools }, "Hello")).toBeNull();
    for (const change of [1, 2]) {
      const to = commitFiles(library, "Change", { [PRICES_FILE]: pricesAfter(change) });
      const message = appPrompt({
        plan: { title: "Prices", task: "Follow", when: { branch: "main" } } as never,
        app: { project: "shop", name: "shop", checks: ["node --test"] } as never,
        libraryFolder: library,
        from,
        history: change === 1 ? "before" : "gone",
        to,
        kind: "run",
      });
      for await (const _ of playPlan({ cwd: shop, tools }, message)!);
      const last = NodeFS.readFileSync(calls, "utf8").trim().split("\n").at(-1)!;
      const { params } = JSON.parse(last);
      expect(params.name).toBe("t3_submit_output");
      expect(JSON.parse(params.arguments.json)).toMatchObject({
        outcome: "done",
        commit: gitIn(shop, "rev-parse", "HEAD").trim(),
      });
      expect(gitIn(shop, "status", "--porcelain")).toBe("");
      const read = (file: string) => NodeFS.readFileSync(NodePath.join(shop, file), "utf8");
      expect(read("lib/prices.js")).toBe(pricesAfter(change));
      expect(read("shop.js")).toContain('"USD"');
    }
  } finally {
    NodeFS.rmSync(home, { recursive: true });
  }
});
