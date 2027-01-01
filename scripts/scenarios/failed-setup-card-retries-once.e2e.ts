import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect } from "e2e";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

import { T3_HOME } from "../e2e.config.ts";
import { makeState, rpcClient, runPromise, test, WEB } from "./t3.ts";

const decodeThread = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ threadId: ThreadId })),
);

test(
  "Retry in the setup card runs the failed script again and sends the message once",
  WEB,
  async ({ t3, app, screen, browser }) => {
    const project = await t3.project("demo");
    const { cli } = makeState(T3_HOME);
    const first = decodeThread(
      (
        await runPromise(
          cli([
            "thread",
            "start",
            project,
            "Warm up",
            "--provider",
            "devReplay",
            "--model",
            "multi-turn",
            "--wait",
            "--json",
          ]),
        )
      ).stdout,
    );
    await runPromise(
      Effect.gen(function* () {
        const client = yield* rpcClient(T3_HOME, app.baseUrl);
        const { thread } = yield* client["orchestration.getThreadProjection"](first);
        yield* client["server.updateSettings"]({
          patch: {
            projectSettingsOverrides: {
              [thread.projectId]: {
                defaultProjectScripts: [
                  {
                    id: "prepare",
                    name: "Prepare",
                    command: 'echo Installing; test -f "$T3CODE_PROJECT_ROOT/allow-setup"',
                    icon: "play",
                    runOnWorktreeCreate: true,
                    async: false,
                  },
                ],
              },
            },
          },
        });
      }).pipe(Effect.scoped),
    );
    const started = await runPromise(
      cli(
        [
          "thread",
          "start",
          project,
          "Fix the discount",
          "--worktree",
          "main",
          "--provider",
          "devReplay",
          "--model",
          "multi-turn",
          "--wait",
          "--json",
        ],
        [0, 1],
      ),
    );
    const thread = decodeThread(started.stdout);
    await t3.open(thread);
    const prompt = screen.getByText("Fix the discount", { exact: true });
    const card = screen.getByRole("region", "Folder copy setup");
    await expect(card.getByRole("button", "Retry")).toBeVisible({ timeout: 90_000 });
    await expect(screen.getByRole("button", "Retry")).toHaveCount(1);
    await prompt.first().waitFor();
    await app.screenshot("failed-setup");
    await runPromise(
      Effect.flatMap(FileSystem.FileSystem, (fs) =>
        fs.writeFileString(`${project}/allow-setup`, ""),
      ),
    );
    await card.getByRole("button", "Retry").tap();
    const runs = () =>
      runPromise(
        Effect.gen(function* () {
          const client = yield* rpcClient(T3_HOME, app.baseUrl);
          const projection = yield* client["orchestration.getThreadProjection"](thread);
          return {
            sent: projection.turnItems.filter(({ type }) => type === "user_message").length,
            runs: projection.runs.map(({ status }) => status),
          };
        }).pipe(Effect.scoped),
      );
    await expect(screen.getByText("first fixture turn complete")).toBeVisible({ timeout: 60_000 });
    expect((await runs()).runs).toEqual(["completed"]);
    expect((await runs()).sent).toBe(1);
    await expect(browser.locator('[data-worktree-setup-phase="failed"]')).toHaveCount(0);
    await app.screenshot("after-retry");
  },
);
