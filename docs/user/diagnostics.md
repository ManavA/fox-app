# Maintenance, power, and diagnostics

Control how aggressively Fox runs background checks, keep your computer awake while agents work, inspect server health, and analyze local trace files.

## Background activity and power

Configure under **Settings → Maintenance** (per environment):

- **Background activity**: Choose **Balanced**, **Performance**, or **Battery saver**—or expand **Advanced** to customize pausing on host lock / low-power / battery, **Git fetch interval**, and provider health check intervals.
- **Keep awake while agents work**: Prevents the host OS from sleeping while an agent turn or background agent is running, or while a pull request watch waits on running checks to resume its chat. On Linux, the system may not let a background service do this. Fox never asks for a password: it logs a warning, and the machine can still sleep. To allow it, add a polkit rule for `org.freedesktop.login1.inhibit-block-sleep`.
- **Continue chats after restarts**: Automatically resumes supported active chats after an update, crash, or reboot. After a reboot, a card tells you which chats go on. With this off, the card asks you first ([details](./updating.md#continue-chats-after-restarts)).
- **Keep terminals running when Fox restarts**: Lets normal shells go on through an update or crash ([details](./terminal.md#keep-terminals-running)).
- **Provider update checks**: Enables checking for newer provider CLIs and updated model catalogs.
- **Artifacts and logs / Delete now**: Manage disk cleanup ([Storage cleanup](./project-settings.md#storage-cleanup)) and database compaction ([Reclaim database space](./background-service.md#reclaim-database-space)).

## When Fox feels slow

- **The first answer in a new chat**: Fox starts the agent while it takes the snapshot that lets you undo the turn. A big project, or many changed files, makes the snapshot take longer.
- **A long chat**: Fox opens it at the end and loads earlier turns when you scroll up, so its length does not matter much.
- **Many chats**: Chats you visited keep no program running in the window. An agent whose chat you left ends after a while without use, and starts again with your next message. **Battery saver** makes Fox check less in the background.
- **Something else**: Run `fox-app trace summary --since 30m` right after it happened. It lists what the server did, with the usual and the longest time of each step ([more](#inspect-local-trace-files-fox-app-trace)).

## Diagnostics view

Open **Settings → Maintenance → Diagnostics** (select an environment) to inspect:

- Live server logs and recent failures
- Trace spans and CPU/memory resource history
- Running child processes (with controls to signal or stop them)
- **OpenTelemetry export** (OTLP HTTP endpoints; see [Export diagnostics](./telemetry.md#export-diagnostics-to-your-own-opentelemetry-receiver))

On mobile, startup crashes from the last 7 days are recorded under **Settings → Diagnostics** for bug reports.

## Inspect local trace files (`fox-app trace`)

Summarize latency, rates, interrupts, and failures from the server's rotated trace files directly from the host terminal:

```sh
fox-app trace summary                    # Top 25 busiest spans
fox-app trace summary --since 30m        # Spans ended in the last 30 minutes
fox-app trace summary --since 2h --limit 50
```

Pass `--base-dir <path>` (or set `T3CODE_HOME`) for a non-default data directory.
