---
name: ship
description: Writes commit messages from diffs and finishes branches, PRs, merges and releases.
---

# Ship

The built-in `/ship` commits everything and pushes without this gate.

## 1. Evidence gate

1. Get the [verify](../verify/SKILL.md) verdict. Reuse passes on the same tree. Stop if blocked. If unproven, show the gap and let the user decide.
2. Follow local test limits and leave CI gates to CI. Run each local gate once, one heavy command at a time. Before a local merge or release without CI evidence, run allowed gates or show the user what is missing.
3. Scan `git diff <base>...HEAD` and pending changes for deleted, skipped or focused tests (such as `.only`), weaker assertions, new lint or type suppressions, stubs and swallowed errors. Justify or remove each. Cite `path:line` without content. Mark base locations `(removed)`.

If a gate fails, report it and stop before committing or shipping.

## 2. Commits

- Check branch, base (ask if unclear), worktree and status. Review staged and unstaged diffs for intended paths. If a path is partly staged, stop until the index and worktree agree on the contents the user wants.
- With the tool `t3_worktree_commit`, commit your own worktree through it (`message`, `paths`): it needs no approval. If it says that hooks did not run, run the same checks yourself and say so in your report. If it refuses, follow what it says.
- Otherwise use `git --literal-pathspecs add -- <paths>` then `git --literal-pathspecs commit --only -m <message> -- <paths>`. During a merge, commit the index only after verifying every staged change belongs to the merge. Stop if any change is unrelated or unclear.
- Each commit is one logical change that builds on its own; messages say why. Project commit rules (no attribution lines, sign-off, formats) override defaults.

## 3. Offer the choice

1. **Merge locally** into the base. If the base moved and local policy allows, run `fox tests diff --run --base <base before the merge>` (or affected tests) once on the merged result. Then remove worktrees you created by the rule below.
2. **Push and open a PR**: `git fetch` first and check again only if the base moved. If the base or another checkout moved since the verdict, run `fox radar --mine`; on exit 3 stop and show the rows. Without radar, compare changed files with the other open branches. Push by name: `git push -u <remote> HEAD:refs/heads/<branch>`. Never force-push a shared branch without permission. Confirm pushes unless the user asked.
3. **Keep the branch** and report its name and worktree path.

Discarding work needs the user to confirm by name.

### Remove a worktree

From its root, run [worktree-files.sh](worktree-files.sh) via `sh`. Save long inventories to a temporary file and inspect paths only. If it fails or files are opaque, private or unknown, keep tree and branch until the user names what to commit, move or delete. Confirm remaining files are reproducible and recheck the exact tree with no writer active. Never clear the list with `rm`, `git clean`, `git stash`, `git restore` or `--force`.

## 4. PR body

Write it from `git log <base>..HEAD` and `git diff --stat <base>...HEAD`; if either holds other work, stop and fix the branch base. If the repo has a PR template, fill that in and fit these parts into it.

```markdown
## Summary

<the smallest visual that makes the point: pseudocode, call tree, file tree or diff sketch>

## Evidence

**Before:** <failing run or screenshot> **After:** <passing run or screenshot>

## Merge danger

**Door:** one-way | two-way. **Blast radius:** <who or what could break>

## Deferred

<findings left open, suites left to CI, and each `Ruling:` from the ledger; omit if none>
```

A one-way door (data migration, deleted API, published format) states its rollback plan. A down migration restores the shape, not the data: back up what the change drops and test restoring it.

Run `fox drift` only when the PR touches cited docs or the symbols they describe.

## 5. Releases

Follow the repo's release recipe. Otherwise use semver, write the changelog entry in the same change, and tag (`git tag -a vX.Y.Z`). Publishing and pushing tags need confirmation. Production launches go behind a flag or in stages with named rollback signals.

Done when the chosen option is complete and you have reported the branch, commit range and PR link.

Derived from: superpowers finishing-a-development-branch, verification-before-completion; mattpocock-skills pr (Summary menu from Dex Horthy's show-me, humanlayer/skills); agent-skills git-workflow-and-versioning, shipping-and-launch (MIT, see NOTICE.md).
