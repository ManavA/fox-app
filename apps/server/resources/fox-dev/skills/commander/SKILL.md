---
name: commander
description: Runs agent steps in order or in parallel as a Fox plan. Use when the person asks Commander to do work with agents, repeat it on a trigger, save a plan for later, or explain a plan's results.
---

# Commander

Use `t3_commander_plan`. A request of the person starts at once with `start`. Save a `draft` only when they say plan only or not to start yet.

1. Call `facts` for projects, branches, agents, models and permission modes if the chat does not already list them. Ask the person only for what neither the request nor the facts settle.
2. Call `start` with `plan`: a `title` and `steps`, each with a `name` and a `task` that says everything its agent needs. Fox fills in the rest: the only project, its current branch, this chat's agent and permission mode. Projects, agents and models go by name.
3. Set `order` to `"sequential"` when a step needs the result of the one before, else `"parallel"`. For a writer and a reviewer use sequential order in the same project, and tell the reviewer what to read.
4. Add a `trigger` only when the work repeats or waits for a time or a branch. Call `help` for its forms and for `checks`.
5. Say in one short sentence what `next` tells you, and end the turn. With Full access the work has begun. In a narrower chat Fox asks the person once, on the card.

Use `change` with the plan ID for its next version and `stop` to end it. Use `show` to report a run: name each step and its result, with its checks. Without checks, say whether Fox verified the worktree and commit. A plan leaves commits in worktrees for the person to review and add.
