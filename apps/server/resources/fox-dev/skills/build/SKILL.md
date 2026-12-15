---
name: build
description: Test-first implementation for features, bug fixes and behavior changes. Invoke before editing.
---

# Build

Implement in vertical slices, each proven by a test you watched fail and then pass.

## 0. Set up

- **Find the repo's own commands**: build, single test, full suite, lint, typecheck. Read CLAUDE.md/AGENTS.md, package scripts, Makefile and CI config, and use those.
- Run the relevant tests once before changing anything. Report pre-existing failures; do not fix them silently.
- Working from a plan: keep a ledger beside it, one line per task done and one `Ruling: <decision> - <why>` per conflict you decided.

## 1. Each slice

Skip Fox when a known file or one grep answers the question. If behavior spans several modules, try `fox context "Where do we rotate the refresh token?"` with your own question, or `fox_graph rel=packet target=<question>`. Verify the cited lines before editing. If results are empty or stale, use direct search. For a shared API, trace consumers with `fox_graph target=<symbol> rel=impact`.

1. Write one test at the agreed seam. Run it and check it fails for the expected reason, not an import error.
2. Write the least code that passes. Run the test, then the nearby suite.
3. Commit when the repo's rules allow. Refactor only once green.

Touch only what the slice needs. For a bug, the first test reproduces the user's symptom; if the cause is unclear, call the Skill tool with `fox-dev:debug`. Before code that handles untrusted input, auth, secrets or computed delete paths, read [security.md](../review/security.md). Test examples: [tests.md](tests.md), [mocking.md](mocking.md).

## 2. Code came first? Prove the test

If the implementation already exists (you wrote it early, the user pasted it, a subagent did), keep it and:

1. Write the test against the intended behaviour.
2. Stash or revert just the implementation (`git stash push <paths>`), confirm with `git status` that it is gone, run the test and record the failure.
3. Restore the implementation and show the test passes.

A test never seen failing is not evidence.

## 3. Stop conditions

Work task after task without asking "should I continue?". Stop and ask only for: an irreversible or destructive operation, a security-sensitive action, a push, merge to a shared branch or publish, or a plan so broken every path is a guess.

## 4. Finish

Done when every acceptance criterion holds with a test seen failing then passing, and the repo's gates are green. Commit the work when the repo's rules allow, then call the Skill tool with `fox-dev:review`; commit fixes the same way, then `fox-dev:ship`.

Derived from: mattpocock-skills tdd, implement; superpowers test-driven-development, executing-plans; agent-skills test-driven-development, incremental-implementation (MIT, see NOTICE.md).
