import { expect } from "e2e";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

import { T3_HOME } from "../e2e.config.ts";
import { run } from "./shell.ts";
import { makeState, runPromise, test, WEB } from "./t3.ts";

const decodeThread = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ threadId: Schema.String })),
);

test(
  "Deleting a chat names what its folder copy loses, and asks again when that changed",
  WEB,
  async ({ t3, app, screen }) => {
    const project = await t3.project("demo", { ".gitignore": ".env\n" });
    const title = "Worktree thread";
    const git = async (...args: string[]) =>
      (await runPromise(run("git", args, { cwd: project }))).stdout.trim();
    const start = (model: string) =>
      runPromise(
        makeState(T3_HOME).cli([
          "thread",
          "start",
          project,
          "Start",
          "--title",
          title,
          "--worktree",
          "main",
          "--provider",
          "devReplay",
          "--model",
          model,
          "--wait",
          "--json",
        ]),
      );
    const started = await start("default").catch((error: unknown) => {
      if (!String(error).includes("Model default is not advertised by provider devReplay.")) {
        throw error;
      }
      return start("showcase");
    });
    const worktree = (await git("worktree", "list", "--porcelain"))
      .split("\n")
      .filter((line) => line.startsWith("worktree "))[1]
      ?.slice("worktree ".length);
    if (!worktree) throw new Error("The thread has no linked worktree");

    const write = (path: string, text: string) =>
      runPromise(Effect.flatMap(FileSystem.FileSystem, (fs) => fs.writeFileString(path, text)));
    const exists = (path: string) =>
      runPromise(Effect.flatMap(FileSystem.FileSystem, (fs) => fs.exists(path)));
    await write(`${project}/.env`, "KEY=project\n");
    await write(`${worktree}/.env`, "KEY=mine\n");

    await t3.open(decodeThread(started.stdout));
    const row = screen.getByRole("button", `${title}, demo`);
    await row.waitFor({ timeout: 60_000 });
    await row.secondaryTap();
    await screen.getByRole("menuitem", "Delete…", { exact: true }).tap();
    const dialog = screen.getByRole("alertdialog");
    await dialog.getByText(`Delete chat "${title}"?`, { exact: false }).waitFor();
    await dialog.getByRole("button", "Confirm", { exact: true }).tap();
    await dialog.getByText("Delete the folder copy too?", { exact: false }).waitFor();
    await dialog.getByText("Ignored by Git: .env", { exact: false }).waitFor();

    await write(`${worktree}/late.txt`, "late\n");
    await dialog.getByRole("button", "Delete the folder", { exact: true }).tap();
    await dialog.getByText("1 uncommitted file", { exact: false }).waitFor();
    await app.screenshot("asks-again");
    expect(await exists(`${worktree}/.env`)).toBe(true);
    expect(await exists(`${worktree}/late.txt`)).toBe(true);

    await dialog.getByRole("button", "Delete the folder", { exact: true }).tap();
    await expect.poll(() => exists(worktree)).toBe(false);
    expect(await exists(`${project}/.env`)).toBe(true);
    await app.screenshot("deleted");
  },
);
