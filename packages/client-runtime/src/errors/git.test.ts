import { GitCommandError } from "@t3tools/contracts/git";
import { expect, it } from "vite-plus/test";

import { gitCommandErrorDetail } from "./git.ts";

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
