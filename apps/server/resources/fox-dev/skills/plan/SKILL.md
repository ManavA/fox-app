---
name: plan
description: Breaks an agreed spec into test-first tasks. Use for multi-step work, migrations and removals.
---

# Plan

Turn an agreed spec into a task graph of thin vertical slices, each with its own test and its blockers. No spec yet? Call the Skill tool with `fox-dev:shape` first.

## 1. Read, then slice

Read the spec and the code it touches: entry points, modules on the path, existing tests and their command. Run each check command the plan will name once, and correct any that fails to start. A prefactor that makes the change easy becomes the first task.

- Each task is a narrow path through every layer it needs, verifiable on its own. Risky parts go first.
- **Wide refactors**: expand (add the new form), migrate callers in batches, then contract (delete the old form) blocked by every batch.
- **Removals**: prove the replacement first, migrate consumers one per task, remove only once usage is zero.

## 2. Write each task

```markdown
### T<N>: <title>

**Blocked by:** T<a> | none
**Files:** create/modify/test paths
**Interfaces:** consumes <names and types>; produces <names and types>
**Acceptance:** observable criteria, each traced to a spec line
**Test first:** the failing test and the seam it drives
**Verify:** the exact command and what passing looks like
```

No full code in the plan. Add a **Global constraints** list (copied from the spec and project rules) and a **Review focus** list: 3 to 5 failure modes no task's tests exercise yet, each assigned a test in the task that owns it.

## 3. Check with the user

Show the tasks as a numbered list (title, blocked by, deliverable) and iterate until approved. Save beside the spec, else `docs/plans/YYYY-MM-DD-<slug>.md`.

Done when the user approves and every acceptance criterion maps to a task. Work too foggy to slice becomes decision tickets worked through `fox-dev:shape` or `fox-dev:research` first.

## Next

- Default: call the Skill tool with `fox-dev:build`.
- **2 or more independent tasks** on disjoint files: read [swarm](../swarm/SKILL.md) and follow it. It is not model-invoked, so the Skill tool cannot load it.

## With fox-db

- `fox map` (0.4.0) shows the modules and the calls between them when the repository is unknown.
- `fox radar` (0.4.0) shows, before you split the work, what parallel checkouts are already changing.
- `fox_graph target=<symbol> rel=impact` lists the files a shared interface reaches. Check dynamic calls in source.
- `fox_memory op=recall q=<spec topic>` finds a missing decision that could change the plan.
- `fox handoff create --goal ... --next ...` passes the approved plan file to the next session.

Without it, use `git worktree list`, the open branches' diffs and repository search.

Derived from: superpowers writing-plans; mattpocock-skills to-tickets, wayfinder; agent-skills planning-and-task-breakdown, deprecation-and-migration (MIT, see NOTICE.md).
