---
name: swarm
description: Runs a plan's independent tasks in parallel, one writer per change. Reached from fox-dev:plan or by /fox-dev:swarm.
disable-model-invocation: true
---

# Swarm

Parallel execution with lean workers. The main session is the **orchestrator**: it dispatches, judges and merges.

## 0. Is it worth fanning out?

Fan out only when **2 or more tasks are independent**: no blocking edge between them, disjoint files, no shared mutable resource (same database, port, fixture). Otherwise call the Skill tool with `fox-dev:build` and work inline. Related failures (one may cause the others) are investigated together first, not split.

## 1. Isolate

- **Exactly one writer per working tree.** Each implementer gets its own git worktree: `git worktree add --no-track -b <branch> <path> <base>` under an ignored directory (for a branch that already exists: `git worktree add <path> <branch>`, then `git merge --ff-only <base>`). Use the Agent tool's `isolation: "worktree"` only when `worktree.baseRef` is `"head"` and your HEAD is the base; otherwise it starts from the remote default branch.
- A fresh worktree lacks ignored files. Copy in the fixtures and config the task's tests need, or name them in the brief.

## 2. Brief with pointers

Write each brief from [brief.md](brief.md). A brief is **pointers plus a code packet**; the worker reads the rest itself.

Use `fox-dev:implementer` for one task and `fox-dev:reviewer` for a read-only review (`fox_dev_implementer` and `fox_dev_reviewer` in Codex, when installed; otherwise give the brief to a plain worker).

Start every worker with a fresh context window, never a fork of this session. Use a new implementer for each task. Dispatch up to 3 frontier tasks in one message (more only if their tests are light). Log each in the ledger (`T<N>: dispatched, <worktree>, base <sha>, agent <id>`). On resume, check that worktree for commits, message the agent, and dispatch again only after several minutes without a reply or a file change. Leave the model unset, so the user's subagent default applies, unless a task is purely mechanical or needs hard judgement.

## 3. Handle each report

- **Judge the claim by the diff and the quoted output**, not the summary. Run the task's test command only when the output is missing or the diff changed after it.
- NEEDS_CONTEXT: supply the pointer and resume the same worker (in Claude Code by agent id, leaving it unnamed).
- BLOCKED: change something (context, task split, model) before retrying; never resend the same brief unchanged.

## 4. Review, then merge

1. Per task, dispatch a `fox-dev:reviewer` with the brief, the task's acceptance criteria, the diff range and the worker's test output. Give it the code, never your conclusion.
2. Fix loop: send the findings back to the same implementer and log each round in the ledger (`T<N>: fix round <R>/3`). After round 3, re-dispatch on a stronger model for this task only, or take it inline. Read the count from the ledger, not from memory.
3. Before each merge, run `fox radar <branch>` from the integration branch (`/foxdb:radar` watches all session). On exit 3, send the rows to that task's implementer: merge the integration branch into the worktree, fix, commit.
4. Merge the approved branch into the integration branch, run the affected tests once (`fox tests diff --run --base <commit before the merge>`), and recompute the frontier. If a fix changed an interface, update the plan and the briefs of later tasks. Dispatch newly unblocked tasks.

## 5. Finish

After the last merge, run one **whole-branch review** (call the Skill tool with `fox-dev:review`), then one fix pass and a check of that fix alone. If the fix itself broke something Critical or Required, fix that once more, then report. After the last ledger line, run `fox tests diff --run` once for the whole branch (without CI, `fox tests --all --run` instead). Then call the Skill tool with `fox-dev:ship`, which reads the evidence. Remove worktrees you created by [ship's rule](../ship/SKILL.md#remove-a-worktree).

Done when every task is merged, the integration branch is green, the final review has no open Critical or Required findings, and you have reported any worktree left in place.

Rulings and stop conditions are the same as in [build](../build/SKILL.md#3-stop-conditions).

## With the fox CLI

- `fox tests` runs one at a time per machine, so workers whose briefs name it do not overload it.
- `fox dispatch --writer` holds one writer lease per repo, `--reviewer` for reviewers; `fox wait` blocks on them; `fox swarm run plan.toml` runs a whole plan with a review panel.

`fox radar` and `fox tests` need fox-db 0.4.0. Without them, compare the branches' changed files and shared symbols before a merge, run only the test files that cover the merge, and let one worker at a time run a heavy command.

Derived from: superpowers subagent-driven-development, dispatching-parallel-agents, using-git-worktrees; mattpocock-skills implement-spec; agent-skills references/orchestration-patterns (MIT, see NOTICE.md).
