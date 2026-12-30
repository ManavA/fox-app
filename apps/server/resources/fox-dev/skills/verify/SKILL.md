---
name: verify
description: Checks the evidence before a change is reported done, fixed or passing.
---

# Verify

Follow local test limits. Reuse evidence and run only missing checks. Built-in `/verify` runs the app.

1. **Call the MCP tool `fox_graph rel=ready`** and report its verdict. Use the command `fox ready` only when you have no such tool or it does not know `ready`: the answer is the same, and a sandbox can stop the command. It joins untouched callers, conflicts with other checkouts, stale notes and the test result stored for this exact tree, and runs no tests.
   - `ready` (exit 0): report it with every coverage note. Open the guessed callers it counts before you call the change complete.
   - `blocked` (exit 3): something is certainly wrong. Fix it, starting with the first `next` line.
   - `unproven` (exit 5): run the first `next` command if local policy permits it, then call `fox_graph rel=ready` once more. If your sandbox stops the command, run the project's own affected tests and report them with the verdict. Report any remaining gap.
2. **Without fox-db 0.4.0, or if neither the tool nor the command answers**, ask nobody to approve the command. Reuse evidence for the same tree. Without CI, run the full suite only if allowed. Check consumers of changed signatures, renames and removals across committed and pending diffs and source.
3. **For an untested claim**, check the running build and measure what you claim. Check live state before trusting screenshots and persisted state before retrying a timed-out save.

Read the exit code, not only the text: no output is not success, and an error is not an empty result (`rg` exits 1 for no match, 2 for a failure). Claim only what the output shows, quote the command and its result line, and name any check that failed or did not run.

Derived from: superpowers verification-before-completion; agent-skills references/definition-of-done, constraint-driven-development, browser-testing-with-devtools (MIT, see NOTICE.md).
