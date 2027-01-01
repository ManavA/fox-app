# Remote access

The Mac beta can pair directly over LAN or Tailscale. T3 Connect needs a relay and sign-in configured in the build. The native Fox-App for Mac, iPhone and iPad can connect to a running Fox server directly. You can pair a phone or tablet through its browser today. The T3 Connect mobile instructions below apply to the upstream T3 Code app.

Drive Fox from your phone, browser (`app.t3.codes`), or another desktop app while your agents run on a computer or server. The host must stay awake and running while you work.

## Open a running session on another device

On the host, choose **Open on another device** in the chat header or terminal toolbar. Choose **Watch only**, **Allow replies**, or **Allow terminal control** as offered. The dialog describes what the device can do across the host. Scan the QR code to open the selected chat or terminal in the other browser. The line under the code says from where it works: the same network, Tailscale, or any network through the relay. If the other device cannot reach Fox directly, choose **Connect from anywhere** to turn on the relay on the host. It starts off. A supported host can register itself with the hosted relay without an invite word. The relay is offered when it is on and set up for browsers, and passes on only encrypted data. Pictures, sound and files in a chat, and files that you attach, work over it up to 32 MB each. Documents that open as a page do not. Without a camera, select **Copy link** and open the link on the other device. Select **New code** to replace the code. When the relay cannot be used, the dialog says why.

Share a control code with a device you trust. **Allow replies** also lets the device manage chats and projects on the host. Terminal control lets the device run commands on the host. The code works once. In **Settings → Sharing & access**, select a device to see when it last connected or revoke its access.

## T3 Connect (recommended)

T3 Connect links your host to your other devices without router port-forwarding. When a device can reach the host over your LAN or Tailscale, the desktop and mobile apps connect directly instead, which is faster and allows attachments up to 2 GB. This needs no setup. On Windows, allow Fox when Windows Firewall asks.

- **Desktop host**: Open **Settings → Sharing & access**, sign in, and turn on **T3 Connect**. Closing the desktop app's last window stops its local server unless [agents keep working after you quit](./background-service.md#keep-agents-working-after-you-quit-fox) or you turn on **Settings → Labs → Keep running in tray** on Windows or Linux; then Fox keeps running in the system tray until you choose **Quit** from the tray icon. Use the [background service](./background-service.md) for unattended access.
- **CLI / headless host**: Run `fox-app up` (or `fox-app connect` / `fox-app up --connect --lan --yes` for non-interactive scripts) and complete the printed sign-in link on any device. Check status with `fox-app status [--json]`.
- **Other devices**: Sign in to the same T3 Connect account. Every computer on the account is added and connects by itself. To leave one out on a device, switch it off or remove it in **Settings → Computers**. A removed computer stays removed on that device until you add it again or sign out.

On Linux, **Keep running in tray** needs a desktop with a system tray. Without one, closing the window quits Fox.

While Fox is hidden in the tray, it can still notify you when a chat finishes or needs you. If notifications are off, choose **Turn on notifications** next to the setting.

### Add a computer without signing in on it

On the computer you want to add, run this command with a verified email address on your T3 account. Check the address carefully. Whoever owns it can approve the request and control this computer.

```sh
fox-app connect --for you@example.com
```

Save the code the command prints. You can close the terminal. In the Fox desktop app, click the T3 Connect notification to review the request. The computer supplies its own name. Only select **Add computer** if the code matches the one you saved. The background service connects it automatically.

Closing the notification, selecting **Not now**, or rejecting a request mutes join notifications for this account on this desktop for 24 hours. Requests made during that time stay silent. To turn off these notifications, go to **Settings → General → Notifications → T3 Connect join requests**.

To review pending requests on any signed-in device, open your account menu → **T3 Connect**. Requests last up to 7 days and can expire earlier if the list fills up. If your request disappears before you approve it, run the command again and compare the new code.

Run `fox-app connect request status` to check progress or `fox-app connect request cancel` to withdraw the request. If setup fails after the computer uses your approval, run the command again and approve the new code.

### Name your computers

Computers use their computer's name. To rename one on every device, choose **Rename…** from its menu in **Settings → Computers**, run `fox-app environment name "Big Box"` on the host, or set `"environmentName"` in its `userdata/settings.json`. Connected devices show the new name right away.

### Approve new devices

By default, any device signed into your T3 Connect account can connect. Turn on **Require approval for new devices** in **Settings → Sharing & access** on the host so new devices must present a short code (valid 10 minutes) that you approve from an existing device or via `fox-app auth connect-device approve <code>`. Revoke devices anytime in **Settings → Sharing & access** or `fox-app auth connect-device revoke <code>`.

### More computers with T3 Chat

Free T3 Connect accounts can link up to **3 host computers** (phones and browsers don't count). Link a paid T3 Chat account from your account menu → **T3 Chat → Link T3 Chat** to raise the limit to **10** (Pro) or **100** (Premier).

## Pair over a LAN or private network

- **Desktop host**: Enable **Settings → Sharing & access → Network access** (restarts desktop) and create a one-time pairing link.
- **CLI host**: Run `fox-app up --lan` (background service) or `fox-app serve --lan` (foreground), then run `fox-app pair` to generate a QR code / pairing URL (`fox-app://pair` opens directly in the desktop app).
- **Hosted web app (`app.t3.codes`)**: Requires an HTTPS endpoint (T3 Connect or Tailscale HTTPS). For plain HTTP on a LAN, open the direct pairing URL in a local browser or pair from the desktop/mobile app. For custom CAs on Android, install the CA certificate in Android security settings.
- **Session lifetime**: Paired devices stay signed in while active; sessions unused for 30 days must re-pair.

### Reach one computer several ways

A host can have multiple routes (LAN, Tailscale, VPN, public URL, SSH, T3 Connect). Fox learns LAN and Tailscale routes from any host that has T3 Connect or network access on. It reconnects over the route that worked last, then moves to a higher-priority route once that one is connected, so switching never interrupts your session. Reorder or add routes in **Settings → Computers** (**Add route**).

Routes Fox finds for a computer you added through T3 Connect still sign in through T3 Connect, so they stop working within an hour if T3 Connect is unreachable. To make one independent, choose **Pair directly** on that route while you are connected through T3 Connect. The button appears only when the computer runs a Fox version that supports it; update the computer if you don't see it. The host then lists this device under **Sharing & access** like any paired device, and you can revoke it there. Signing out of T3 Connect, or switching accounts, removes these routes from the device.

### Tailscale HTTPS

Join both devices to a tailnet with [MagicDNS and HTTPS certificates](https://tailscale.com/docs/how-to/set-up-https-certificates) enabled (on Linux, grant [operator permission](https://tailscale.com/docs/reference/troubleshooting/linux/linux-operator-permission)).

- **Desktop**: Enable **Settings → Sharing & access → Tailscale HTTPS**. In WSL-only mode, sign in to Tailscale on Windows and keep WSL localhost forwarding enabled.
- **CLI**: Run `fox-app serve --tailscale-serve` or `fox-app pair --tailscale` (use `--tailscale-serve-port` if 443 is taken; remove with `tailscale serve --https=443 --set-path=/ off`).

### Balance new chats across computers

On web and desktop with 2+ connected computers, enable **Settings → Computers → Load balancing** (per client) to auto-select a host for new chats in shared projects. Set each computer to **Prefer**, **Normal**, **Less often**, or **Manual only**.

### Computers that are often offline

Fox learns which computers stay online. A computer that is online less than 22 hours on most days, such as a laptop, counts as often offline after two days of use. While another computer is connected or connecting, mobile loads without waiting for it and does not report it as failing to connect. Load balancing picks it only when no other computer can take the chat, also while it is online. There is no setting.

## Desktop-managed SSH

> **The SSH choice appears only when your Fox release includes a server to install on the other computer.** The beta does not yet. Run Fox on the other computer and add it with a code instead. SSH computers you already saved stay in the list.

In the desktop app, open **Settings → Computers → Add computer → SSH** and enter a host or SSH alias (e.g. `user@example.com`). Fox downloads its runtime to `~/.fox/runtime` on the Linux or Apple Silicon macOS host, starts or reuses a server, and manages port forwarding automatically.

- Provider CLIs must be on a non-interactive login shell's `PATH` (check with `ssh user@example.com 'sh -lc "command -v claude codex"'`).
- For 2FA/Duo hosts on macOS/Linux, enable SSH `ControlMaster` in `~/.ssh/config` and open a terminal SSH session first.
- Revoke unused SSH sessions in **Settings → Sharing & access** or `fox-app auth session revoke <id>`.
- If you open the Fox app on the host itself while a server started over SSH uses the host's default T3 home, the app stops that server and uses the home, and the SSH computer reconnects to the app's server. This interrupts work running on that server. A server from a newer Fox version is left running, and the app explains how to stop it.

## Browser on a remote computer

Browser tabs belong to the host environment so you and your agents share them from any device.

- **Streaming & local loading**: Web and mobile stream tabs from the host. In the desktop app, tabs you open for a remote computer load locally while routing `localhost` requests to the host over the **preview tunnel** (so element picker and annotations work locally).
- **Port forwarding (desktop)**: Forward any remote host port to your local `localhost` via the chat's **Servers** list or **Forwarded ports** in the command palette (`Cmd/Ctrl-click` forwards and opens in your browser).
- **Open on this device (mobile)**: Tap **Open on this device** on a streamed `localhost` tab or long-press a `localhost` link in chat for native touch scrolling.
- **Disable preview tunnel**: Turn off **Settings → Sharing & access → Preview tunnel** on the host (or via [managed policy](./managed-policy.md#other-capabilities)) to disable port forwarding and **Open on this device** (streamed tabs continue working).
- **Take control**: Click **Take control** before typing into an agent's tab, and release control when done.
- **Local servers**: Fox lists listening ports from your terminals and agents as `http://localhost:<port>` (set a script's **Preview URL** for HTTPS or subpaths). Disable discovery with `T3CODE_PORT_DISCOVERY=0`.

### Browser host setup

The first server browser tab downloads ~120 MB headless Chromium (shared with [HTML renders](./html-renders.md)). On Ubuntu 23.10+ or minimal Linux containers, run the one-time setup command on the host:

```sh
sudo fox-app browser setup
```

This installs an AppArmor profile for Chrome's sandbox plus missing libraries and fonts. Never run the T3 server as root (Chrome's sandbox rejects root); if sandboxing is impossible on your host, set `T3CODE_SERVER_BROWSER_SANDBOX=0` in the server environment and restart.

## Pair your own computers

Pair two of your computers so they can share memory and start workers on each other. Pair only computers that are yours: a paired computer is trusted.

1. On the first computer, open **Settings → Computers → Pair a computer** and choose **Show a code**.
2. On the second one, open the same place, choose **Enter a code**, pick the first computer and type its code. If it is not listed, choose **Another address** and type the address under the code.
3. Check that both show the same number. On the second computer choose what the two may do, then **Pair**. Then choose **Pair** on the first one, which can also allow less.

| Choice                 | What it allows on each computer                                                                                          |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| **Memory only**        | Shares project notes once memory sync is on, and can change and delete the shared notes. No chats, no agents.            |
| **Memory and workers** | Agents on the other computer also start workers here and can read the chats here. Code and task text go between the two. |
| **Full access**        | Agents on the other computer also act as you here.                                                                       |

Under **Paired computers** you can change this later. Three settings are yours alone:

- **What it may do here** is the menu beside each computer. The line under its name says what the other computer allows in return.
- **My work may go there** lets your agents send code and tasks to it. **Memory and workers** turns it on when you pair. The other computer cannot turn it on.
- **_Name_ may answer for the workers it starts here**, with the other computer's name, lets the person at that computer answer what its workers here ask for. It is on when you pair with workers, and off for computers that you paired before Fox had it. Turning it off, choosing **Memory only** or removing the computer ends it at once.

**Remove** ends it on both and stops the work that the other computer started here. That includes its turns in your own chats, but the chats stay. Webhook URLs are not shown to a paired computer or its devices, and the schedules that it saved here get a new one. If the other computer is off, it can no longer connect, and still lists this one until you remove it there. Devices that it let in with its own access under **Full access** lose theirs too, also when you lower it. Its agents acted as you, though, so still check **Sharing & access** for devices you do not know. That page lists the paired computer as well, but it signs in again after a revoke there.

- **Connection**: everything between the two is encrypted, and each accepts only the key it saved when you paired. Fox listens on the network for this only while a code is shown or a computer is paired. It uses the first free port from 37730 to 37739; a firewall must let it in.
- **The code** works once, for five minutes, and ends after five wrong tries from one device or 20 in total.
- **Names**: any device on the network can announce any name, so compare the address with the one under the code. If a paired computer changes its name, the page also shows the name you paired.
- **macOS asks for the local network** when Fox first looks for a computer or shows a code. Choose **Allow**. Without it the Mac cannot reach the other computer, though the other one may still reach the Mac. To change it later, open **System Settings → Privacy & Security → Local Network**. Fox shows a hint and a button for that page when macOS seems to block it. The background server uses the permission of the Fox app.
- **It reaches this computer, but this computer cannot reach it**: the other computer is on, but no work can go there from here. Besides macOS, a firewall on the other computer or a guest network can cause this. [Reach your computers from anywhere](#reach-your-computers-from-anywhere) can get around it.
- **No computer found**: both must be on the same Wi-Fi or on Tailscale. On a Mac, check **Local Network** as above. Guest and office Wi-Fi often keeps computers apart; Tailscale works there.
- **Groups** use a paired computer by themselves once it allows workers and **My work may go there** is on. It needs a project with the same Git repository. Fox takes the computer with the smallest share of its places in use, then the one with more free memory, then this one.
- **Choosing the computer yourself**: while a group works, the chat's details show **Run workers on** and, for each worker, where it runs or why it waits. **Settings → Agent defaults → Run workers on** sets the default. Your choice beats what an agent asks for, and applies to workers that have not started. If the computer you chose is off, they wait for it.
- **Links**: a paired computer with workers also appears under **Linked computers**. Change or remove it under **Paired computers**. A link that you made yourself stays as it is. Forget it if the pair should be used instead.
- **Phones** list and remove paired computers. Pairing and shared memory need the two computers.

### Reach your computers from anywhere

Paired computers find each other on the same Wi-Fi or over Tailscale. To reach them on other networks too, turn on **Settings → Computers → Paired computers → Reach my computers from anywhere** on both. It is off at first, and the two must have been paired on one network before.

- **When it is used**: Fox tries the direct way first and uses the relay only if that fails.
- **What the relay sees**: which computers connect, when, from which IP address and how much they send. It cannot read code, chats, notes or names, and it cannot pose as one of your computers.
- **Invite word**: use **Advanced** if your relay requires a word or you already have one. Fox saves it on this computer and sends it to the relay when it connects. Supported hosts can register themselves with the hosted relay at `relay.foxapp.us`.
- **Paused**: the service has daily limits. Fox shows when to try again if the relay gives a reset time. Direct access is still available when the two devices can reach each other.
- **Your own relay**: under **Advanced** you can enter another address, the same on both computers. [How to run one](../../infra/fox-link/README.md).

**Remove** also ends the pair at the relay.

### Share memory between paired computers

fox-db keeps notes per project. Paired computers can keep the notes of the projects you choose the same.

1. On both computers open **Settings → Computers → Paired computers → Choose projects** and turn on the project. Everything is off at first.
2. Projects match by their Git history. If one does not, the other computer appears with **Connect to**; choose the project it belongs to.

Fox syncs when the computers meet, within about a minute after an agent finishes, every 15 minutes, and on **Sync now**. A computer that is off catches up later. Deleting a note on one computer deletes it on the other.

- **Who can change them**: every computer that shares a project can also change and delete its notes. A computer you pair later gets the projects that are already shared, once they are on there too.
- **Whose words**: a note that you wrote or confirmed on another computer names that computer as its author, for example `person at "Desk"`. Agents see that too. Only what you wrote or confirmed here counts as yours here. Save the same text here to confirm it.
- **What stays here**: notes that look private, chats, file paths and the rules that Fox learned. A learned rule's note can travel with its project, but no agent on the other computer gets it as a rule.
- **Old fox-db**: Fox says so when fox-db on either computer cannot sync yet.
- Only you can turn this on. Agents cannot, and fox-db refuses if an agent started Fox.

### Answer for a worker on another computer

When a worker on a paired computer needs your approval, the chat that started it says **Needs your approval on** and the computer's name. Open that chat from the sidebar, the notification or **Next**: the card is open beside it. If you closed the card, choose **Open approval** in the chat. The card shows the whole command, its folder and the computer.

- **Approvals**: choose **Allow once** or **Deny**. If you deny it, the agent that started the worker is told so with the worker's result. Lasting permissions and other access can only be given on the computer where the worker runs.
- **Questions** go to the agent that started the worker first. You can also open the worker and choose an answer or write your own.
- **Who can answer**: only you, in the Fox app, its web page or that page on a phone. Fox gives agents no tool or command for it. It works only for workers that this computer started and that nobody there took over.
- **What this does not stop**: a program on this computer that can read the pair's token in Fox's state folder (`~/.fox`) can answer as you. So can a program with a Fox token that may manage access, because it can pair an app of its own. If you run agents here that you do not trust, turn the switch off on the other computer.
- **One answer**: if someone answered there first, or the request changed, Fox says so and sends nothing.
- **The other computer decides**: its setting that this computer **may answer for the workers it starts here** must be on, and its Fox must be new enough. Both computers write the answer to their logs.

## Link another computer

Link two Fox computers so agents on one can launch, message, delegate to, and manage chats on the other.

1. On the source computer, open **Settings → Computers → Linked computers → Link** (or drag from one computer's `+` to another on the Computers map, or run `fox-app environment link <address> --pairing-code <code> --access <mode>`). Use **Link several…** or `--from <file>` for batch linking. Update both computers first: older versions refuse links unless **Settings → Labs → Linked computers** is on (or `"linkedEnvironmentsEnabled": true` in `userdata/settings.json`).
2. Links are one-way (tick **Also link … back** for two-way) and do not chain. Links expire after 30 days of inactivity and can be revoked in **Settings → Sharing & access** or **Forget**.

- **Access boundary**: Agents never get more permissions on the target than the link's access level or their own chat mode. Below Full access, linked agents can only modify chats they started and skip project setup scripts.
- **Delegation**: Agents can target a linked computer with `delegate_task`, or ask you to link an unlinked computer via an in-chat approval card.
- **Encryption**: A new link needs an `https://` address. Plain `http://` works only on the same computer. Without an HTTPS address, [pair the two computers](#pair-your-own-computers) instead. Links that you made earlier over plain HTTP keep working and show **Not encrypted. Pair again.** To replace one, forget it, then pair with workers.

### Read a linked computer's chats

Open a delegated task or chat link on a linked computer to follow it live (read-only) in the right panel without pairing your client directly. If you paired the two computers, you can also [answer what its worker asks](#answer-for-a-worker-on-another-computer) there. Otherwise click **Connect to interact** to pair and take action (one-click if the link has Full access and you can manage access). Files, images, and HTML renders stay on the remote computer until you connect directly.

### Continue a chat on another computer

A chat can move to a linked computer with its conversation and its code: commits you have not pushed, uncommitted edits and new files. Choose **Continue on another computer** from the chat's menu or the command palette (the chat's long-press menu on mobile), then pick the computer. The chat has to be idle.

You can also tell the agent to move it, for example "I need to wrap up, move this to my VPS". The agent can only ask: a card in the chat lets you pick the computer and confirm, or decline. Once you accept, the agent finishes its reply, then the chat moves and picks up where it said it would. Sending a message before then cancels the move.

If you choose a computer this app is connected to and it still needs a link, you can set up that link from the move card. If the project is missing, choose **Add project and move** to clone it on the destination as part of the move.

A **No project** chat continues in its own new folder under **No project** on the other computer. Update Fox on both computers first. The folder can contain up to 10,000 files and folders and must fit in a 50 MiB transfer. Files excluded by `.gitignore`, `.env` files and their variants, and `node_modules` stay behind. The move stops if the folder contains links, special files, nested Git repositories, or names with colons or backslashes. If the other computer treats two names as the same file, the move also stops. In both cases the original chat stays active.

A Git folder continues in a new folder copy of the project with the same repository. After either kind of move, the copy here becomes read-only with a way to open it there.

If the chat's branch is already checked out on the other computer, that folder is left alone and the new folder copy starts without a branch, on the chat's commit. Scheduled tasks that send to the chat stay on this computer and turn off the next time they run, so create them again on the other computer. Ignored files such as `.env` stay behind, and a move larger than 50 MB asks you to push the branch first. A long conversation arrives with its most recent messages. Review comments, terminal excerpts and page annotations come along when Fox is up to date on both computers. Submodules are checked out on the other computer from their remotes according to its folder copy submodule setting (a move with uncommitted submodule or parent gitlink changes is refused if that setting is **Skip**—commit the parent gitlink change or choose another submodule setting on the other computer), so commit and push any changes inside a submodule first; run `git submodule init -- <path>` there if you later run Git submodule commands in the moved folder copy.

If the other computer's branch is not checked out there and has commits this one lacks, the move is refused and nothing changes on either side. Outside **No project**, the chat's folder must be a Git repository with at least one commit.

Update Fox on both computers before moving a chat with Git LFS files or subagent branches. Stage any renames, copies or deletions of LFS files before moving. Commit and push new or changed LFS content first. LFS files inside a submodule cannot move.

Git LFS files arrive as pointers. To download their contents, the other computer needs Git LFS installed and a trusted LFS endpoint. If the agent cannot verify the endpoint, it will ask you to confirm it before downloading.

Let subagents finish or stop them before moving. Their chats stay on the original computer. The conversation brings their tasks and last reports, with shorter summaries for older tasks when space is limited.

If a subagent’s separate folder has only pushed commits that the chat’s branch lacks, the report gives the remote commit. Unpushed work travels as a branch named `t3code/moved/…`. Its last commit includes any uncommitted changes. If the staged version differed, the preceding commit preserves it. These branches travel with the chat on later moves. The report lists work left behind, for example when a folder contains unpushed LFS files or the bundle would exceed 50 MB.

If the other computer has one of these subagent branches checked out at a different commit, the move is refused. Switch that folder copy to another branch before you try again.

Over a link with less than full access, the chat arrives limited the way that link's delegated work is: it runs at most in the link's mode, and its agent cannot change your other chats there or use that computer's links. Moving it from an app that is also connected to the other computer lifts this. Otherwise open the chat there and choose **Make it a normal chat**.

## Manage or revoke access

Manage pairing links and active client sessions in **Settings → Sharing & access** or via `fox-app auth --help`.

The page covers every computer at once. It lists each client once, with when it last connected to each computer, followed by the pairing links still open. Pick one computer at the top on web and desktop, or in the filter on mobile, to see only that one; on web and desktop this also shows what belongs to that computer, such as network access and its MCP address.

The switches below, such as **Require approval** and the managed tunnel, change every computer shown that allows it. A switch is off and says "Mixed" while computers differ; turning it on turns it on everywhere. Most phones can turn a tunnel off but not on again, so the app asks first.

Open a device to revoke it on every computer shown that lists it and that you can manage. **Sign out all other clients** signs out every client except this one, ends unused pairing links, and breaks the links other computers have to these computers. The app names any computer where a client may still have access, so you can try again there. Clients that only look alike stay separate sessions, because Fox can't tell whether they are the same device. If a device you revoke is also listed as a separate client, revoke that one too.

- **Scoped tokens**: Pass `--scope <scope>` (repeatable) to `fox-app pair`, `fox-app auth pairing create`, or `fox-app auth session issue` to restrict permissions (e.g. `orchestration:read`, `source-control:write`, `filesystem:read`, `filesystem:write`, `terminal:operate`, `relay:configure`). Re-pair with a fresh link to change an existing client's scopes.
- **Deregister from T3 Connect**: Open your account menu → **T3 Connect → Deregister** (or `fox-app connect unlink` / `fox-app connect logout` on CLI hosts). Your other devices drop it the next time they check your account, and keep any connection you added another way. Restarting the computer does not add it back: link it again to do that. Idle tunnels are automatically cleaned up after 5–10 minutes offline and recreated on reconnect (hosts on older versions offline for 7+ days need an update first).
- Treat pairing URLs and codes as passwords—never paste them into logs or screenshots.

## Desktop app as a remote only

Switch off **Settings → Computers → Local computer** in the desktop app to run with no local server, WSL backend, or incoming connections while continuing to drive remote hosts (if a local background service uses the same T3 home, **Open in** still works locally).

## Troubleshooting

See [T3 Connect troubleshooting](./t3-connect-troubleshooting.md) for step-by-step connection diagnostics, and [Outside agents](./outside-agents.md) for MCP connections.
