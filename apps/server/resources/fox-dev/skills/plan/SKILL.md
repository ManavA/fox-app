---
name: plan
description: Before exploring code, break an agreed spec into test-first tasks, including migrations and removals.
---

# Plan

Turn an agreed spec into a task graph of thin vertical slices, each with its own test and its blockers. No spec yet? Call the Skill tool with `fox-dev:shape` first.

## 1. Read, then slice

Use the agreed spec and current conversation first. If a missing decision could change the plan, try `fox_memory op=recall q=<spec topic>` and check it against the spec.

Read the spec and the code it touches: entry points, modules on the path, existing tests and their command. A prefactor that makes the change easy becomes the first task.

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

## Indexed planning and handoff

- For a shared interface with uncertain consumers, use `fox_graph target=<symbol> rel=impact` once to identify affected files. Check dynamic calls and missing edges in source. Skip Fox for a local change with known callers.
- If the CLI is available, `fox handoff create --goal ... --next ...` can pass the approved plan to the next session. Point the packet at the plan file, which `swarm` uses to write each worktree brief.

Derived from: superpowers writing-plans; mattpocock-skills to-tickets, wayfinder; agent-skills planning-and-task-breakdown, deprecation-and-migration (MIT, see NOTICE.md).
