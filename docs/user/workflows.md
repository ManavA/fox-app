# Workflows

Workflows (Labs) are durable TypeScript scripts that chain agents, code steps, schedules, webhooks, issue/PR triggers, and human approvals into multi-stage runs that survive server restarts. Each completed step is checkpointed so restarts resume where they left off.

Use a **scheduled task** for a single prompt on a timer or webhook; use a **workflow** for multi-stage pipelines (e.g., triage → fix → approval → release).

For agent steps you want to start from a chat, use [Commander](./plans.md). Commander uses the same durable workflow runtime.

## Enable workflows

Turn on **Settings → Labs → Workflows** on the server that will run them (or set `"workflowsEnabled": true` in `~/.fox/userdata/settings.json` on headless servers). Existing runs pause while disabled and resume when re-enabled.

## Create a workflow

Place `.ts` files in `~/.fox/workflows/` (or the path in `T3CODE_WORKFLOWS`). The server watches the folder and hot-reloads valid edits.

- **With an agent (recommended)**: Copy the [`t3-workflows` skill](https://github.com/pingdotgg/t3code/blob/main/skills/t3-workflows/SKILL.md) into your agent's skills folder (e.g. `~/.claude/skills/` or `~/.agents/skills/`) and describe what you want.
- **Directly**: Edit files in `~/.fox/workflows/` or use **Definitions** on the Workflows page (**Open workflows** in the command palette; saving/deleting in the app requires terminal access).

Example (`~/.fox/workflows/release.ts`):

```ts
const { workflow, step, ask, stop, title } = T3;

export default workflow(
  "release",
  { version: 1, payload: Schema.Struct({ name: Schema.String }) },
  Effect.fn(function* (payload) {
    yield* title(`Release ${payload.name}`);
    const notes = yield* step("notes", { returns: Schema.String }, Effect.succeed("3 fixes"));
    const answer = yield* ask("ship", {
      title: `Ship ${payload.name}? ${notes}`,
      choices: ["Ship", "Hold"],
    });
    if (Option.isNone(answer) || answer.value.choice !== "Ship") return yield* stop("held back");
    return { shipped: payload.name };
  }),
);
```

- `T3`, `Effect`, `Schema`, and `Option` are globals, so no imports are needed.
- Filenames may use letters, digits, `-`, `_`, and `.`. Dot-files and subfolders are ignored (put shared helpers in a subfolder; edits to them reload the workflows that import them).
- **Versioning**: Keep older workflow versions defined while they have unfinished runs; bump `version` to deploy new steps alongside active runs.

## Name steps ahead of time

For a workflow with a fixed order, set `steps` in its options to the names it will use in order.
For example, `steps: ["notes", "ship"]` describes the release workflow above. When a loop has a
known set of iterations, use the same list to declare and run its steps. The chat uses the list for
the step count and next step while the actual steps follow that order.

## Watch a page or a price

Tell an agent what to look for, such as "watch this page and tell me when the price is under 50", or press **Watch a page** on the Workflows page to start from a ready request. If Workflows are off, both offer to turn them on and then go on. Fox reads the page by itself every 30 minutes, and starts no model while nothing changes.

- The agent tells you which price or text it found at the start. If it is the wrong one, say so and it picks another part of the page.
- Fox compares only that part. It ignores dates, times and visitor counters.
- When it happens, Fox shows it on your computer while the app is open, even with other alerts off, and on your phone if you set up [phone alerts](./mobile-notifications.md#alerts-through-the-browser). The alert opens the watch.
- **Once** is the default for a price or a text: Fox asks whether to keep watching, and pauses until you answer. After you keep watching, it tells you of a price only when it is lower than the last one.
- **Each time** is the default for any change: Fox tells you and goes on by itself. Say which you want, or pick **Tell me each time** in the question. A page that changes at every check is checked less often, and Fox says so.
- You can also ask that an agent does something first, such as comparing two offers. It is told not to buy, order or submit anything.

**All runs** shows each watch with what it last read and when. Press **Stop** in a watch to end it. From a terminal:

```sh
fox-app workflow watch https://example.com/shoes --part '.price' --below 50 --name Shoes
fox-app workflow watch https://example.com/shoes --contains 'In stock' --every 60 --tell each
fox-app workflow list --tag watch
fox-app workflow cancel <run>
```

Fox reads pages without your accounts and only looks at them. It asks you what to do when a page is gone, needs a sign-in, or checks whether a person is reading; it does not try to pass such a check. While the computer sleeps nothing is read; Fox checks once after it wakes.

The first watch adds `watch-page.js` to your workflows folder. You can change it like any other workflow file.

## Wait for delegated work

If a later step needs the result of delegated work, give `T3.agent` a `returns` schema. In the `brief`, tell the agent to end its turn while it waits and call `t3_submit_output` when the result arrives.

Choose a `quiet` period longer than the expected wait. With `quiet: "20 minutes"`, the workflow can prompt the agent for a missing result after its chat has been idle for 20 minutes, even if a delegated task is still running. The `timeout: "45 minutes"` timer starts after the first turn launches and includes the wait for the result and any corrections.

Without `quiet`, the workflow asks for a missing result as soon as the turn ends. Without `returns`, the step ignores `quiet` and returns the agent's last message when the first turn completes. If the agent sends no text, Fox supplies `Child task completed without an assistant result.` on the workflow server or an empty string in a linked computer.

## CLI commands

```sh
fox-app workflow start <name> --input '<json>' --key <key>
fox-app workflow list [--status paused] [--tag <tag>] [--subject <url or id>]
fox-app workflow show <run>
fox-app workflow resume <run>
fox-app workflow cancel <run> [--reason '<why>']
fox-app workflow questions [--kind <kind>]
fox-app workflow signal '{"choice":"yes"}' --run <run> --wait <name>
fox-app workflow signal '<json>' --workflow <name> --channel <channel>
fox-app workflow withdraw --run <run> --wait <name> [--reason '<why>']
fox-app workflow hooks
fox-app workflow store list
fox-app workflow store set <key> '<json>'
```

- `--key` deduplicates starts across retries and version bumps.
- `signal` answers an open question or wakes a channel wait (signals sent before a channel wait are buffered for 7 days by default).
- `withdraw` cancels an open question so `ask` returns `None`.
- `store` reads/writes shared state persisted between runs.

## Questions, tags, and subjects

- **Question kinds & tags**: Declare `asks: { kindKey: "Label" }` in workflow options and pass `kind` to `ask(...)` to filter open questions under **Needs you** (and `fox-app workflow questions --kind <kind>`). Use `tags([...])` to label runs for filtering.
- **Rich choices & links**: Pass `links: [{ label, url }]` and choice objects `{ value, description, requireReason }` to require an explanation before answering. Answers record `answeredAt` and `answeredBy`.
- **Subjects**: Call `subject(issueOrPrOrThreadOrUrl)` (or pass `{ subject }` to `start(...)`) to display and link the target item in run lists, issue/PR views, and `fox-app workflow list --subject <url>`. An issue or pull request view, and `--subject`, also show the runs that opened or touched that item, not only the run it is the subject of.

## Concurrency limits

- **Whole-workflow cap**: Set `concurrency: 4` in workflow options.
- **Step pools**: Wrap a section in `within("builders", { limit: 4 }, ...)` (`limit: 1` acts as a lock). Waiting runs show as **Queued** in FIFO order; resumed runs re-acquire their pools first.
- Avoid nesting `within` on the same pool name (or a workflow's own concurrency pool), and avoid holding a lock across `invoke` if the child needs the same pool. Step names starting with `@pool:` are reserved.

## Triggers

- **Schedules**: `every` runs on an interval; `daily` runs at a local time of day (skipped if missed by >10 minutes while offline).
- **Webhooks**: Run `fox-app workflow hooks` to get each hook's secret path (prepend your server URL). Deduplicates retries by delivery header (e.g. `X-GitHub-Delivery`), rejects bodies >1 MiB, and rate-limits to 60 runs/min (`429`). Blocked if managed policy disables webhooks.
- **Issues & PRs**: Triggers automatically on new issues or PRs via **Settings → Source control & issues** (polled ~every minute; only items opened after the workflow first loads).

## Follow runs, agent chats, and failures

Select the progress line above the chat box to see its tasks, waiting messages, agent groups, and workflow or plan steps. A workflow with declared steps can show the current step number and the next step when it follows that order.

Open **Open workflows** from the command palette (web/desktop). **Needs you** lists the questions waiting on you and moves to the next one once you answer; **All runs** lists recent runs, along with any older ones that still need you. Either way, pick a run to answer its question right there (press a number, then Enter), open its linked issue or pull request with L, read its steps and agent chats, or resume or cancel it. J and K move through the list.

- **Agent steps**: Each `agent` step runs in a regular chat (hidden from sidebar lists) that you can open live from the run. Supports custom `workspace`, `runtimeMode`, `interactionMode`, `title`, typed `returns`, and [linked computers](./remote-access.md#link-another-computer).
- **Retries & pausing**: Failed code steps auto-retry after 5, 20, and 80 minutes (or immediately on **Resume**). Failed or timed-out agent steps pause for manual resume (offline-start failures auto-retry). Cancelling stops active agent turns and child runs permanently.
- **Skipped runs**: Up to 500 skipped top-level runs are kept per workflow (configurable via **Settings → Labs → Skipped runs kept** or `"workflowSkippedRunsKept"` in `settings.json`).
- **Always-on requirement**: Runs only advance while the server that started them is online.
