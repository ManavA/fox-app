---
name: commander
description: Starts Fox plans that run agent steps in order or in parallel. Use when the person asks Commander for work by several agents, for a plan, run it manually or on a trigger, or explain a plan's results.
---

# Commander

Use `t3_commander_plan` to find projects and agents, start work and report its results. When the person asks for work, call `start` at once. Use `draft` only when they want to see the plan first. A draft does not run until they start it.

1. Call `facts` for project IDs, installed agent instances, model names and Fox permissions. Use the supplied mode value and the name the person sees in Fox (Supervised, Accept edits, Automatic, or Full access). Call `branches` with a project ID for its local and cached origin branches. Use the facts tools directly without asking the person to run commands.
2. Ask only for choices the request and those facts do not settle. Use the agent and model the person names for each step. If they name neither, make a concrete choice from the installed options and show it on the card.
3. Draft a plan with `kind: "workflow"`, a title, `order: "sequential"` or `"parallel"`, `steps`, and `limits` with `atOnce`, `minutes`, and `runsPerDay`. Leave out `trigger` for a manual start. For a repeating timer use `{kind: "interval", minutes: 60}`. To run once at a specific time use `{kind: "at", at: "2027-01-15T09:00:00-08:00"}`, including the time zone. To watch a branch use `{kind: "change", project, branch, commits}` with `"local"` or `"pushed"`.
4. Give each step an `id`, `name`, `project`, `branch`, `task`, `agent` with `instanceId` and `model`, `mode`, and `checks`. Add `prepare` for setup and `env` for the names of needed variables. For a writer followed by a reviewer, put both steps in the same project on the same branch, use sequential order, and tell the reviewer what to read. Fox starts the reviewer from the writer's verified result.
5. For a plan that the person wants to see first, use `draft` for a new card or `change` with the plan ID for its next version. State what starts the plan, what each step does, and how often the plan can run. Point the person to **Try once**. For an approved manual plan, the person presses **Start** for each run.

Use `show` with the plan ID to report a run. Name the step and its result, and include before and after checks when useful. With no checks configured, describe whether Fox verified the worktree and commit. A sequential step waits for verified results from earlier steps. The result of each agent is available from its chat. A plan leaves commits in worktrees for the person to review and add.
