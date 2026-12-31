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
  "Removing the copy of an added result names its ignored files and keeps the result",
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
    const read = (path: string) =>
      runPromise(Effect.flatMap(FileSystem.FileSystem, (fs) => fs.readFileString(path)));
    await write(`${project}/.env`, "KEY=project\n");
    await write(`${worktree}/.env`, "KEY=mine\n");
    await write(`${worktree}/result.txt`, "made in the copy\n");

    await t3.open(decodeThread(started.stdout));
    await screen
      .getByRole("button", /^Changes/)
      .first()
      .tap({ timeout: 60_000 });
    await screen.getByRole("button", "Add to project", { exact: true }).tap({ timeout: 60_000 });
    const remove = screen.getByRole("button", "Remove the copy", { exact: true });
    await remove.waitFor();
    await screen.getByRole("button", "Undo", { exact: true }).waitFor();
    expect(await read(`${project}/result.txt`)).toBe("made in the copy\n");
    await app.screenshot("added");

    await remove.tap();
    const dialog = screen.getByRole("alertdialog");
    await dialog.getByText(".env", { exact: false }).waitFor();
    await app.screenshot("names-the-ignored-file");
    await dialog.getByRole("button", "Cancel", { exact: true }).tap();
    expect(await read(`${worktree}/.env`)).toBe("KEY=mine\n");

    await remove.tap();
    await dialog.getByText(".env", { exact: false }).waitFor();
    await dialog.getByRole("button", "Confirm", { exact: true }).tap();
    await expect.poll(() => exists(worktree)).toBe(false);
    await expect.poll(() => remove.isVisible()).toBe(false);
    expect(await screen.getByRole("button", "Undo", { exact: true }).isVisible()).toBe(false);
    await app.screenshot("removed");
    expect(await read(`${project}/result.txt`)).toBe("made in the copy\n");
    expect(await read(`${project}/.env`)).toBe("KEY=project\n");
  },
);
