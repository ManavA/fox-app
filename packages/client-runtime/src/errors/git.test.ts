import { GitCommandError } from "@t3tools/contracts/git";
import { RewindUndoError } from "@t3tools/contracts/workspaceFolders";
import { expect, it } from "vite-plus/test";

import { gitCommandErrorDetail } from "./git.ts";
import { thrownErrorMessage } from "./translatable.ts";

it("says in the shown language why files were not put back", () => {
  const error = new RewindUndoError({ reason: "shared", detail: "Another chat may be here." });
  expect(thrownErrorMessage(error)).toContain("Another chat may have changed files");
  expect(thrownErrorMessage(error, (() => "Ein anderer Chat") as never)).toBe("Ein anderer Chat");
});

it("says in the shown language how to give Git a name", () => {
  const error = new GitCommandError({
    operation: "commit",
    command: "git",
    cwd: "/workspace",
    reason: "author_unknown",
    detail: "Git command exited with a non-zero status.",
  });
  expect(gitCommandErrorDetail(error)).toContain("git config --global user.email");
  expect(gitCommandErrorDetail(error, (() => "Git braucht einen Namen") as never)).toBe(
    "Git braucht einen Namen",
  );
});
