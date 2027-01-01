/// <reference lib="dom" />
import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect } from "e2e";
import * as Effect from "effect/Effect";

import { T3_HOME } from "../e2e.config.ts";
import { withProposedPlan } from "./proposed-plan-fixture.ts";
import { rpcClient, runPromise, test, WEB } from "./t3.ts";

test(
  "A finished plan stays under Needs you until it is started or changed",
  WEB,
  async ({ t3, app, browser, screen }) => {
    await withProposedPlan(
      t3,
      app.baseUrl ?? "",
      "# Release\n\n1. Tag it\n2. Ship it",
      async () => {
        const path = await browser.evaluate(() => location.pathname);
        await runPromise(
          Effect.gen(function* () {
            const client = yield* rpcClient(T3_HOME, app.baseUrl);
            yield* client["orchestration.dispatchCommand"]({
              type: "thread.interaction-mode.set",
              commandId: CommandId.make("scenario:plan-mode"),
              threadId: ThreadId.make(decodeURIComponent(path.split("/").at(-1)!)),
              interactionMode: "plan",
            });
          }).pipe(Effect.scoped),
        );
        const project = await t3.project("other");
        const other = await t3.thread({ project, title: "Other work", messages: ["Other prompt"] });
        await t3.open(other, { sidebarAgentsByState: true });
        const detail = screen.getByText("Plan ready. Start or change it");
        await expect(detail.first()).toBeVisible({ timeout: 90_000 });
        for (const [width, height] of [
          [390, 844],
          [778, 900],
          [1280, 800],
          [1920, 1080],
        ] as const) {
          await browser.setViewport({ width, height });
          await app.screenshot(`plan-waits-${width}`);
        }
      },
    );
  },
);
