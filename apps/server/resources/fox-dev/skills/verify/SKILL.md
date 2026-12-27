---
name: verify
description: Checks the evidence before a change is reported done, fixed or passing.
---

# Verify

Find out what already shows that this change works, and run only what is missing. The built-in `/verify` does a different job: it runs the app.

1. **Run `fox ready`** and report its verdict. It joins untouched callers, conflicts with other checkouts, stale notes and the test result stored for this exact tree, and runs no tests.
   - `ready` (exit 0): report it with every coverage note. Open the guessed callers it counts before you call the change complete.
   - `blocked` (exit 3): something is certainly wrong. Fix it, starting with the first `next` line.
   - `unproven` (exit 5): run the first `next` command, usually `fox tests diff --run`, then `fox ready` once more. Still unproven: report what is missing.
2. **Without fox-db 0.4.0, or when `fox ready` exits with an error**, use a result you have already read if nothing it covers changed since. Otherwise run the narrowest command that proves the claim. For a changed signature, rename or removal, account for every caller: `fox check` for uncommitted changes, `git diff <base>...HEAD` plus repository search for committed ones.
3. **For a claim no test covers** (a screen, a speed), run the one thing that shows it, and check first that the running app is the new build.

Read the exit code, not only the text: no output is not success, and an error is not an empty result (`rg` exits 1 for no match, 2 for a failure). Claim only what the output shows, quote the command and its result line, and name any check that failed or did not run.

Derived from: superpowers verification-before-completion; agent-skills references/definition-of-done, constraint-driven-development (MIT, see NOTICE.md).
