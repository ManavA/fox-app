---
name: ship
description: Verify and finish a branch or release. Use for commits, PRs, merges and release cuts.
---

# Ship

Take a finished branch to merged, PR'd or parked, with nothing broken on the way.

## 1. Evidence gate

A claim of done, fixed or passing needs fresh output from a command that proves it, read in this turn.

1. **Collect the project's gates** from CLAUDE.md, AGENTS.md, CONTRIBUTING or CI config, plus the test covering the change and the commands the spec's acceptance criteria name.
2. **Check callers.** Skip this step for changes that leave interfaces and callers untouched. For a changed signature, rename or removal, if the CLI and index are available, run `fox check` from the project root for pending changes against HEAD. Inspect exit-3 findings and relevant guessed callers. Fix confirmed misses, rerun after fixes, and record why compatible callers need no edit. Inspect committed interface changes in `git diff <base>...HEAD` and trace their callers with the index or repo search. If `fox check` cannot run, report that and inspect pending changes the same way. Resolve confirmed misses before shipping.
3. **Run the project gates now.** Skip a re-run only when nothing it covers changed since its last green run, and say so.
4. **Read the output**: exit code, pass and fail counts, the assertion. No output is not success. An empty result is not an error and an error is not an empty result: check the exit code (`rg` exits 1 for no match, 2 for a failure).
5. **Scan the diff** (`git diff <base>...HEAD`) for deleted or skipped tests, loosened assertions, new lint or type suppressions, stubs standing in for behaviour, and swallowed errors. Justify each or remove it. Report each by `path:line`, not by quoting the line; for a removed line, give the base path and line, marked `(removed)`: a suppressed or TODO line often holds a secret-like value, and the report lands in logs and PR bodies.
6. **Claim only what the output shows**, quoting the command and result line. If a gate fails, report it; partial success is not done.

A subagent's "tests pass" is a claim: read its diff and run its command yourself.

If any gate fails, stop before committing or shipping.

## 2. Commits

- Check the branch, the base (ask if unclear) and whether you are in a linked worktree; `git status` shows only the intended change.
- Each commit is one logical change that builds on its own; messages say why. Project commit rules (no attribution lines, sign-off, formats) override defaults.

## 3. Offer the choice

1. **Merge locally** into the base, re-run the suite, remove clean worktrees you created.
2. **Push and open a PR**: `git fetch` first and re-verify if the base moved. Never force-push a shared branch without permission. Confirm pushes unless the user asked.
3. **Keep the branch** and report its name and worktree path.

Before removal, run `git status --porcelain` in the worktree. If it lists modified or untracked files, leave the worktree in place and report its path. Never force removal.

Discarding work needs the user to confirm by name.

## 4. PR body

```markdown
## Summary

<the smallest visual that makes the point: pseudocode, call tree, file tree or diff sketch>

## Evidence

**Before:** <failing run or screenshot> **After:** <passing run or screenshot>

## Merge danger

**Door:** one-way | two-way. **Blast radius:** <who or what could break>
```

A one-way door (data migration, deleted API, published format) states its rollback plan.

Use the caller inventory from the checks above. If a shared interface still has unknown consumers, try `fox_graph target=<changed symbol> rel=impact` and confirm the call sites in source. Run `fox drift` only when the PR touches cited docs or the symbols they describe.

## 5. Releases

Follow the repo's release recipe. Otherwise use semver, write the changelog entry in the same change, and tag (`git tag -a vX.Y.Z`). Publishing and pushing tags need confirmation. Production launches go behind a flag or in stages with named rollback signals.

Done when the chosen option is complete and you have reported the branch, commit range and PR link.

Derived from: superpowers finishing-a-development-branch, verification-before-completion; mattpocock-skills pr (Summary menu from Dex Horthy's show-me, humanlayer/skills); agent-skills git-workflow-and-versioning, shipping-and-launch (MIT, see NOTICE.md).
