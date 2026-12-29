---
name: build
description: Builds a feature, bug fix or behavior change test-first. Use when asked to fix a bug, implement a TODO, or add an option or argument, even when the change is small, the code is pasted in and tests are not mentioned.
---

# Build

Implement in vertical slices, each proven by a test you watched fail and then pass.

## 1. Set up

- **Find the repo's own commands and test policy**: build, single test, full suite, lint, typecheck, and which of them CI runs. Read CLAUDE.md/AGENTS.md, package scripts, Makefile and CI config.
- Starting a plan (not a single fix) on `main` or `master`: create a branch before the first edit, without asking, and name it in your report. Stay on main when the user or the project's rules say so.
- Working from a plan: keep a ledger beside it, one line per task done and one `Ruling: <decision> - <why>` per conflict you decided.

## 2. Each slice

1. Write one test at the agreed seam. Run it and check it fails on its assertion, not on an import error or zero tests run. Cases that differ only in input and expected value share one table-driven test.
2. Write the least code that passes. Run that test again.
3. Commit when the repo's rules allow, with the tool `t3_worktree_commit` if you have it, not with git. Refactor only once green.

If the code came first, keep it. Write its test, then break the line under test once to show the test can fail, and reverse that edit by hand (`git checkout` would drop uncommitted work).

Touch only what the slice needs, and report failures that were there before you. For a bug, the first test reproduces the user's symptom; if the cause is unclear, call the Skill tool with `fox-dev:debug`. Before code that handles untrusted input, auth, secrets or computed delete paths, read [security.md](../review/security.md). Test examples: [tests.md](tests.md), [mocking.md](mocking.md).

When behavior spans several modules, `fox context "<your question>"` finds the code; for a shared API, `fox_graph target=<symbol> rel=impact` lists its consumers. Verify the cited lines before editing.

## 3. Stop conditions

Work task after task without asking "should I continue?". Stop and ask only for: an irreversible or destructive operation, a security-sensitive action, a push, merge to a shared branch or publish, or a plan so broken every path is a guess.

## 4. Finish

After the last slice and its ledger line:

1. Run lint and typecheck once, and fix what they report.
2. Run `fox tests diff --run` once, in the background when the build is slow. It runs only the tests that reach the branch's work, committed or not, under a CPU and memory cap, and stores the result for this exact tree, so later steps read it. A commit keeps the result; an edit voids it. Exit 0 means they passed; a timeout or "nothing ran" is not a pass.
3. The full suite belongs to CI. Without CI, run `fox tests --all --run` instead of step 2. The repo's test policy overrides both; report any suite you deferred and where it will run.

Without fox-db 0.4.0, or when your sandbox stops a `fox` command, ask nobody to approve it: find consumers with `fox_graph` or repository search. Run the project's affected tests with CI, or its full suite without CI, subject to repo policy.

Done when every acceptance criterion holds with a test seen failing then passing (where behaviour does not change, the existing tests still passing), the docs that name a changed flag, option, default or public API are updated, and the work is committed if the repo's rules allow. For a plan-driven change, or one past about 100 changed lines, call the Skill tool with `fox-dev:review`, then `fox-dev:ship`; anything smaller goes straight to `fox-dev:ship`.

Derived from: mattpocock-skills tdd, implement; superpowers test-driven-development, executing-plans; agent-skills test-driven-development, incremental-implementation (MIT, see NOTICE.md).
