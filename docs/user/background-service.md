# Running Fox in the background

Run Fox as a background user service on Linux, macOS, or Windows so your host stays reachable without keeping a terminal open.

> **In Fox, the desktop app installs the service.** `fox-app service install`, `fox-app up` and `fox-app update` need standalone server archives, which the Mac beta does not ship. On a computer without the desktop app, run `fox-app serve` instead.

## Keep agents working after you quit Fox

On a supported desktop, choose **Keep my work running when I quit Fox** during setup or in **Settings → General**. If the host supports keeping ordinary shells through server restarts, choosing **Keep working** also enables it for new terminals.

If you leave the choice open, Fox asks on your first quit. **Keep working** leaves the background service running. **Stop everything** stops agents and terminals and removes the service. Chats and settings stay.

- The first time you choose **Keep working**, commands in open terminals end once, because the service has to start in place of the app's own server. Agents resume by themselves if [Continue chats after restarts](./updating.md#continue-chats-after-restarts) is on. After that, terminals go on too.
- [Computer control](./computer-control.md) needs the open app. While it is on, Fox uses the service only after you quit: agents go on, but they can no longer control this computer. If one is controlling it when you quit, Fox asks first. When you open Fox again, computer control starts once no agent or terminal is running.
- Agents use a browser of the service instead of the browser tab in the Fox window.
- After you install a newer Fox, or change how other devices reach this computer, Fox restarts the service once no agent or terminal is running. **Settings → About** shows what it waits for, with **Update now** to stop that and restart at once.
- If the service cannot start, Fox says why, runs its own server and asks again when you quit.

Open **Running in the background** at the bottom of the sidebar or from the quit dialog. You can open or stop work on this computer and connected computers. If a computer is unavailable, try again when it reconnects.

On macOS and Linux, Fox can offer to continue saved work after the computer restarts. Choose **Continue all** or choose individual chats and terminals. Supported chats pick up their conversation. Terminals open a new shell in their saved folder when it is available. Fox shows a saved command so you can decide whether to select **Run again**.

## Manage the service

Install the `fox-app` CLI first ([Command line](./install.md#command-line)), then run these commands on the host computer:

| Task                                    | Command                                                         |
| --------------------------------------- | --------------------------------------------------------------- |
| Set up access from other devices        | `fox-app up`                                                    |
| Check how other devices reach it        | `fox-app status`                                                |
| Install and start (or repair)           | `fox-app service install`                                       |
| Check status and log path               | `fox-app service status`                                        |
| Update to a newer release               | `fox-app update`                                                |
| Restart                                 | `fox-app service restart`                                       |
| Stop and remove from startup            | `fox-app service uninstall`                                     |
| Remove service, launcher, and downloads | `fox-app uninstall` (keeps `~/.fox/userdata` and `service.env`) |

- Pairing codes are never written to logs; run `fox-app pair` or `fox-app up` on the host to connect a device.
- `fox-app update`, `fox-app service install` and `fox-app service restart` never stop agents or terminals. If something runs, they say what it is, and the service restarts by itself once it ends. Add `--now` to stop it and restart at once.
- `fox-app update` asks before updating (pass `--yes` in scripts). Pin a version with `fox-app update 0.0.42`, switch tracks with `--channel nightly`, or downgrade with `--allow-downgrade`.

## Use the desktop app on the same computer

Only one server can use a T3 home at a time. On macOS and Linux, the desktop app connects to a running service by itself. To go back to the app's own server, set **Settings → General → Keep my work running when I quit Fox** to **Stop everything**, then quit and open Fox again.

On Windows, choose **Turn off and open** if the service is already running when you open the desktop app. This turns off **Settings → Computers → Local computer** and leaves the service running. If your projects don't appear, sign in to T3 Connect, or run `fox-app pair` and add the link in **Settings → Computers**. To go back to the app's own server, run `fox-app service uninstall`, then turn **Local computer** back on.

## Local network access

With T3 Connect on, your signed-in desktop and mobile apps connect directly over your LAN or Tailscale when they can reach the host there, and through T3 Connect otherwise. There is nothing to turn on. A Linux virtual computer opens only Tailscale by itself, because its other network can belong to a hosting provider. If it is on your own LAN, run `fox-app up --lan`. Direct connections use plain HTTP, so on a network you don't trust, add `T3CODE_HOST=127.0.0.1` to `service.env` to keep every connection inside T3 Connect. Hosted `app.t3.codes` always uses T3 Connect.

To pair devices over your LAN or tailnet without T3 Connect, run `fox-app up --lan` (sets `T3CODE_LAN=true` in `service.env`), or `fox-app up --no-lan` to stop. `T3CODE_HOST` overrides `T3CODE_LAN`.

## Configure the service environment

Add `KEY=VALUE` entries to `service.env` in your T3 home directory (`~/.fox/service.env` by default). Values are literal (quote spaces or `#`; no shell expansion) and survive installs and updates.

```dotenv
T3CODE_PORT=3773
T3CODE_HOST=127.0.0.1
```

- `PATH`, `T3CODE_HOME`, `T3_BOOT_SERVICE_UNIT`, and `T3_SERVICE_LAUNCHER_CONTEXT` cannot be overridden here.
- Run `fox-app service restart` after editing (and `chmod 600 ~/.fox/service.env` if it holds secrets).

## Platform support

- **Linux**: Requires systemd user services with lingering enabled so Fox starts at boot and survives logout.
- **macOS**: Starts at login, stops at logout. Keep the Mac logged in and awake for unattended access. If agents can't read Desktop/Documents/Downloads, grant Full Disk Access to the `fox-app` path in `~/Library/LaunchAgents/com.foxapp.server.plist`. That path stays the same across updates, so the grant carries over; a service installed by an older version moves to it on its next update and needs the grant once more.
- **Windows**: Runs windowless via Task Scheduler (`fox-server-<domain>-<user>`) while signed in and auto-restarts on exit. Lock the screen instead of signing out for unattended access.

> Note: Signing out of T3 Connect does not stop or uninstall the background service.

## Keep the server responsive under memory pressure (Linux)

On Linux, agents run at lower priority than the server, but heavy memory use can still trigger the OOM killer. Run as your normal user:

```sh
fox-app service protect
```

It previews system changes, asks for confirmation and `sudo`, and optionally protects Tailscale and SSH too. Run `fox-app service restart` for OOM-killer protection to take effect, or `fox-app service protect --undo` to remove it.

When the host is in trouble, the sidebar (or a pill at the bottom of the chat
list on mobile) says so: **Low on memory** (this can happen before
memory runs out), **Almost out of disk space** (where Fox keeps its data and
folder copies), **Computer overloaded** (work waiting for a CPU), or **Disk I/O waits**
(some tasks are waiting for disk reads or writes).
A computer that is merely busy shows nothing. With several computers in trouble,
one notice covers them all. On Linux the warning names the agents using the most
memory or CPU, and you can force stop one there to free the computer for the
rest. Their chats also show a warning icon in the chat list.

You can hide the notice until the problem clears, for an hour, or until tomorrow
(on mobile, swipe the pill away to hide it until the problem clears). Hiding
lasts only on that device, and a different problem always shows. A notice hidden
until the problem clears also shows again if the problem comes back later, or if
no device was connected to that computer for a while. The chat warning icons
stay. A computer running an older T3
Code can't tell when a problem clears, so there only the timed choices are
offered and a swipe hides the pill for an hour.

## Troubleshooting

Run `fox-app service status` on the host to see the log path and health checks:

| Status                                 | Fix                                                                                                                                         |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `linger-disabled`                      | Run `sudo loginctl enable-linger "$(id -un)"` (or `ssh -t your-server '...'`), then retry setup as your normal user. Never run Fox as root. |
| `linger-unavailable`                   | Check `loginctl show-user "$(id -un)" --property=Linger` and verify `systemd-logind`.                                                       |
| `user-manager-unavailable`             | Run `systemctl --user status` in a login session to verify systemd user support.                                                            |
| `service-disabled` / `service-stopped` | Check the log and `systemctl --user status fox-server.service`, then run `fox-app service install`.                                         |
| `restart-pending`                      | Run `fox-app service restart` to switch to the newly installed version.                                                                     |

For T3 Connect issues, see [T3 Connect troubleshooting](./t3-connect-troubleshooting.md).

## Reclaim database space

Fox automatically prunes old internal history while keeping conversations. To keep large databases small, turn on **Settings → Labs → Delete old tool calls** on each computer. Once its database passes 1 GiB, Fox then permanently deletes tool calls, their output and reasoning that nobody has needed for a while:

- **Subagents:** after 2 days without activity. The parent chat keeps the prompt and the answer.
- **Other chats:** after 30 days without activity.
- **Compacted chats:** 2 days after a compaction, long tool input and output from before it goes. The calls stay with the start and end of a long input, and commands keep the last 2,000 characters of their output.

Messages, answers, plans, failed steps, checkpoints, rendered pages, side chats and anything a live fork still shows stay. Turning it off stops the deletion but does not bring anything back. The provider's own session files are separate and are not changed.

With or without it, very long tool input and output is shortened when it is saved.

Fox returns freed space to the disk in the background while you keep working. With 1 GiB or more to return, that takes minutes to a few hours. To get it back at once, use **Reclaim** in **Settings → Maintenance** on any client. Fox on that computer goes offline for a few minutes, and running agents stop. Databases from older versions never shrink on their own until you do this once.

For manually started servers (or CLI use), stop any hand-started server or desktop app and run:

```sh
fox-app doctor          # Interactive repair (auto-stops/restarts a background service)
fox-app doctor --dry-run
fox-app doctor --fix    # Non-interactive recommended repairs
```

- Needs free disk space of ~2× active data size (in `TMPDIR`/`/var/tmp` and beside the database). Large databases can take over an hour.
- `fox-app doctor` optionally offers to remove the legacy pre-0.1.0 `state.sqlite` backup only when all active projects and chats exist in the current database (`--fix` never deletes it automatically).
