---
name: verify
description: Checks the evidence before a change is reported done, fixed or passing.
---

# Verify

Find out what already shows that this change works, and run only what is missing. The built-in `/verify` does a different job: it runs the app.

1. **Call the MCP tool `fox_graph rel=ready`** and report its verdict. Use the command `fox ready` only when you have no such tool or it does not know `ready`: the answer is the same, and a sandbox can stop the command. It joins untouched callers, conflicts with other checkouts, stale notes and the test result stored for this exact tree, and runs no tests.
   - `ready` (exit 0): report it with every coverage note. Open the guessed callers it counts before you call the change complete.
   - `blocked` (exit 3): something is certainly wrong. Fix it, starting with the first `next` line.
   - `unproven` (exit 5): run the first `next` command, usually `fox tests diff --run`, then call `fox_graph rel=ready` once more. If your sandbox stops the test command, run the project's own affected tests and report them with the verdict. Still unproven: report what is missing.
2. **Without fox-db 0.4.0, or if neither the tool nor the command answers**, ask nobody to approve the command. Reuse evidence for the same tree. Run missing checks with project commands, including the full suite without CI unless repo policy says otherwise. Check callers of changed signatures, renames or removals with the committed diff, pending changes and repository search.
3. **For a claim no test covers** (a screen, a speed), run the one thing that shows it, and check first that the running app is the new build.

Read the exit code, not only the text: no output is not success, and an error is not an empty result (`rg` exits 1 for no match, 2 for a failure). Claim only what the output shows, quote the command and its result line, and name any check that failed or did not run.

Derived from: superpowers verification-before-completion; agent-skills references/definition-of-done, constraint-driven-development (MIT, see NOTICE.md).
