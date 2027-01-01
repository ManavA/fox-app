// oxlint-disable effecttsgo/node-builtin-import -- a real repository and a small tool server stand around the recorded run
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type * as NodeNet from "node:net";

import { expect, it } from "vite-plus/test";

import { commitFiles, makeRepository } from "../../testkit/CommanderFixtures.ts";
import { gitIn } from "../../testkit/RunStepFixtures.ts";
import { appPrompt } from "../commander/planPrompts.ts";
import { playPlan } from "./examplePlanRun.ts";
import { PRICES_FILE, PRICES_FILES, pricesAfter, SHOP_FILES } from "./samplePlanFiles.ts";

it("carries each change into the shop, commits it and hands in the commit", async () => {
  const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fox-example-plan-"));
  const calls: Array<{ method: string; params?: { name?: string; arguments?: { json: string } } }> =
    [];
  const server = NodeHttp.createServer((request, response) => {
    let text = "";
    request.on("data", (part: Buffer) => (text += part.toString()));
    request.on("end", () => {
      calls.push(JSON.parse(text));
      response.end(JSON.stringify({ jsonrpc: "2.0", result: {} }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const library = NodePath.join(home, "prices");
    const shop = NodePath.join(home, "shop");
    const from = makeRepository(library, PRICES_FILES);
    makeRepository(shop, SHOP_FILES);
    const tools = [
      {
        name: "tools",
        url: `http://127.0.0.1:${(server.address() as NodeNet.AddressInfo).port}/mcp`,
      },
    ];
    expect(playPlan({ cwd: shop, tools }, "Hello")).toBeNull();
    for (const change of [1, 2]) {
      const to = commitFiles(library, "Change", { [PRICES_FILE]: pricesAfter(change) });
      const message = appPrompt({
        plan: { title: "Prices", task: "Follow", when: { branch: "main" } } as never,
        app: { project: "shop", name: "shop", checks: ["node --test"] } as never,
        libraryFolder: library,
        from,
        to,
        kind: "run",
      });
      for await (const _ of playPlan({ cwd: shop, tools }, message)!);
      const { params } = calls.at(-1)!;
      expect(params?.name).toBe("t3_submit_output");
      expect(JSON.parse(params!.arguments!.json)).toMatchObject({
        outcome: "done",
        commit: gitIn(shop, "rev-parse", "HEAD").trim(),
      });
      expect(gitIn(shop, "status", "--porcelain")).toBe("");
      expect(NodeFS.readFileSync(NodePath.join(shop, "lib/prices.js"), "utf8")).toBe(
        pricesAfter(change),
      );
      expect(NodeFS.readFileSync(NodePath.join(shop, "shop.js"), "utf8")).toContain('"USD"');
    }
  } finally {
    server.close();
    NodeFS.rmSync(home, { recursive: true });
  }
});
