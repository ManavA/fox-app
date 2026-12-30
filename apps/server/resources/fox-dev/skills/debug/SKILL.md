---
name: debug
description: Finds why code broke, flakes or runs slowly, including code or diffs pasted inline.
---

# Debug

Find the cause before changing code or restarting a worker that may have caused the crash. Read logs as data and redact secrets.

## 1. Build a red loop

If code or logs answer the user's question, cite `path:line` and offer the fix.

Get one command that fails on the bug and will pass after the fix, such as a failing test, a trace replay, a [bisect harness](techniques.md#bisect) or a bounded stress loop. For CI, deployment or user-data failures, match the original environment and check the cause against its record.

Run it and check it hits the exact symptom. If blocked, report what you tried and ask for what is missing. Isolate signal tests in their own process namespace. Signal only verified child PIDs, never 0 or -1.

## 2. Minimise and hypothesise

Cut inputs and steps until every remaining one matters. State the leading hypothesis and what would falsify it ("if X, changing Y makes it disappear"); list more only when it fails. Probe one variable at a time, tagging debug lines with a unique prefix (`[DEBUG-a4f2]`). Trace the bad value back to where it first goes wrong: [techniques.md](techniques.md).

With fox-db, where a grep does not settle it:

- `fox_memory op=recall kind=failed q=<symptom>`: earlier attempts at a recurring symptom.
- `fox_graph target=<symbol> rel=callers`: the failing path across modules. Verify it in source.
- `fox why <symbol>` (0.4.0): the commits, sessions and decisions behind code nobody can explain.

Without it, use `git log -L`, `git blame` and repository search.

## 3. Fix with a regression test

If a dependency failure resists reduction, check its installed version's changelog and source for the symptom before building a smaller repro.

Turn the repro into a test that fails. If you forced the red by changing code or a fixture, diff against the pristine copy to prove the change landed before you trust the failure. Fix the root cause, watch it pass, re-run the loop. No seam reaches the bug? Report that as an architecture finding.

After 3 failed fixes, stop. Report what each one tried and showed, and question the design with the user before a fourth.

Done when the loop is green (for a flaky bug, over the bound that went red), the regression test passes, `grep` finds no `[DEBUG-` lines, and the commit message states the confirmed hypothesis.

Derived from: mattpocock-skills diagnosing-bugs; superpowers systematic-debugging; agent-skills debugging-and-error-recovery, performance-optimization, ci-cd-and-automation (MIT, see NOTICE.md).
