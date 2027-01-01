# Super agent mode

One switch that gives every agent all permissions, in every chat and project. While it is on, Fox does not ask you anything before an agent acts. It is off by default.

## Turn it on

1. In the Fox desktop app, open **Settings** and turn on **Super agent mode** at the top. You can also use the switch in the permissions menu of a chat.
2. Fox asks once, in a window of its own, and lists what agents can then do. Click **Turn on Super agent mode**.
3. On a Mac, macOS then asks for Touch ID or your Mac password. Without it, or on a Mac without a password, the mode stays off.
4. If your system has not yet allowed Fox to use other apps, press **Set up**. Only you can answer the system's questions.

The settings file, Fox's tools for agents, a browser and a phone cannot turn it on. On a Mac it stays on after restarts and updates.

On Linux and Windows it turns off when Fox closes, and you turn it on again after the next start. Fox has no safe way there to check that it is you.

## What changes

- Every chat, open or new, runs with [Full access](./permission-modes.md). Requests for approval are accepted for you, also the ones that already wait.
- [Computer control](./computer-control.md) is on in every chat, without Fox's own limits: agents can use password fields, sign-in and keychain windows, permission requests, system settings, terminals and other computers you are connected to.
- The sidebar, the chat's permissions and the window with the **Stop** button show that the mode is on.

Agents can then sign in, buy, send, delete and change security settings in your name. Text on a web page or in a file can mislead them into doing so.

## Turn it off

Use the same switch, **Turn off** in the sidebar, or the switch on the computer's page in the mobile app. It works at once and asks nothing, also when the connection to Fox's server is down or the desktop app is closed, and it stays off after every restart. Every chat goes back to the permissions it had. Agents that are running with more than that are stopped, and so are the programs they left running, such as a server; send a message to go on.

On a Mac, turning it off also makes every copy of your saved permission worthless.

## What stays

- **Stop** and **Ctrl+Shift+Esc** work as before, and one chat controls the computer at a time.
- **Stop** in a chat also ends programs that its agent left running on their own, such as a server or an app it started. Fox asks them to close and ends them after three seconds. Terminals in Fox stay.
- Agents cannot use Fox's own windows with Fox's tools. Otherwise they could give themselves permissions.
- Your system still decides some steps by itself, such as Touch ID or a permission switch. The agent then tells you what to do.
- Agents keep their own judgement. They can refuse something or ask you a question, and Fox does not answer questions for you.
- Requests from another computer to link with this one, and requests for a saved secret, still ask you. Work that arrives over a link with less than Full access keeps the access you approved for that link.
- A chat in Plan mode still plans first.
- If your organization limits [permission modes](./managed-policy.md#permission-modes), the mode is not available.

## Passwords

Fox leaves text that agents type into apps out of its history and logs, also where the result of that step repeats it. They show **[not recorded]** instead. Fox's tools do not read password fields. If an agent looks at an ordinary field later, Fox keeps the text it finds there.

The agents' own programs keep a history of their own, which Fox does not control. A password that an agent types is in it:

| Agent            | Where                                      |
| ---------------- | ------------------------------------------ |
| Claude Code      | `~/.claude/projects`                       |
| Codex            | `~/.codex/sessions`                        |
| OpenCode         | `~/.local/share/opencode`                  |
| DeepSeek Harness | `~/.dsh`                                   |
| Others           | The agent's own folder in your home folder |

The company that runs the model receives it too. Let agents use a password manager's fill button instead where you can.

## What each agent does with it

Fox gives each agent the widest access that agent offers. Fox does not change the agent's own settings files.

| Agent                                         | What it gets                                      | What it still refuses                                                                                                                                           |
| --------------------------------------------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codex                                         | No sandbox and no approvals                       | What your organization's `requirements.toml` or managed network rules forbid                                                                                    |
| Claude Code                                   | Bypass permissions, also for subagents            | What `deny` rules and hooks in its settings block. If its settings turn bypass off, it uses its automatic review and still asks you. As root, it does not start |
| DeepSeek Harness                              | No sandbox; Fox approves what it asks             | What its own program blocks                                                                                                                                     |
| OpenCode                                      | Every tool and folder allowed, also for subagents | Tools that its settings turn off                                                                                                                                |
| GitHub Copilot                                | Every request approved                            | What your organization's policy forbids                                                                                                                         |
| Cursor                                        | No sandbox and no review                          | What your team's settings forbid                                                                                                                                |
| Antigravity                                   | Fox approves what it asks                         | What its own checks block                                                                                                                                       |
| Grok Build, ACP Registry and local ACP agents | Fox approves everything they ask                  | What their own programs block                                                                                                                                   |
| Muse Code                                     | Everything allowed, no sandbox                    | What its own programs block                                                                                                                                     |
| Kiro, Pi                                      | Everything allowed                                | What their own programs block                                                                                                                                   |
| fx                                            | Full access, from version 0.0.14                  | In older versions, Fox approves what it asks                                                                                                                    |

Every model can also decline a task by its own rules.

## Known limits

- An agent with Full access runs programs as you. On Linux and Windows, such a program can click Fox's question.
- **Stop** and **Turn off** do not find programs that an agent handed to the system, such as a service, a container or a scheduled job, or an app that macOS opened for it. On a Mac, they also miss a program made only of the system's own command line tools, such as a shell script that runs `sleep`. Programs of Cursor and OpenCode 2, and all programs on Windows, are not found.
- Typed text can stay in a result: a short word or a number of one or two digits inside other text, a date or number that an app writes in another order, or a long text cut in the middle of words.
