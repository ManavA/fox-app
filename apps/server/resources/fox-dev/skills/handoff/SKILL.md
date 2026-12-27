---
name: handoff
description: Compacts the current session into a handoff document another agent can pick up.
argument-hint: "What will the next session focus on?"
disable-model-invocation: true
---

# Handoff

Write a document that lets a fresh agent, with none of this session's context, continue the work.

Use this session and linked artifacts first. If an unresolved decision needs earlier context, try `fox_memory op=recall q=<goal or next focus>`. Check relevant hits against the current branch.

For a file handoff, save it outside the repo: `$TMPDIR` (else `/tmp`; `%TEMP%` on Windows), named `handoff-<slug>-<date>.md`, and print its path.

## Contents

Start with the date and time, and this warning: every claim was true then; check branches, PRs and issues before acting on them.

1. **Goal**: what the work is for, one paragraph.
2. **State**: what is done, with commits, branches and worktree paths; what is in progress and exactly where it stopped.
3. **Next steps**: ordered, each concrete enough to start without asking.
4. **Open questions**: decisions waiting on the user, with your recommended answer.
5. **Rulings and failed approaches**: what was decided and why; what was tried and ruled out, so it is not retried.
6. **Pointers**: specs, plans, ADRs, issues, PRs, logs, by path or URL. Point at them; do not copy their content.
7. **Suggested skills**: which skills the next agent should call (for example `fox-dev:build` to continue the plan, `fox-dev:review` before shipping).
8. **How to verify**: the test result that already exists and the commit it covers, and the commands that would show it again.

Redact secrets, tokens and personal data. If the user passed an argument, tailor the document to that next focus.

Done when a reader could run step 1 of Next steps without asking anything.

## With the fox CLI

- `fox handoff create --goal ... --state ... --next ... --question ...`, then `fox handoff render h:<N> --for claude|codex`, to share the redacted handoff. Include the full handoff in the packet and give the user its handle. Use the Markdown file if the CLI or packet creation is unavailable.

Derived from: mattpocock-skills handoff; agent-skills context-engineering; superpowers executing-plans (ledger) (MIT, see NOTICE.md).
