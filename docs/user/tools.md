# MCP servers and skills

Fox can add MCP servers to the agent sessions on an environment and hide skills from its
agents. Add, edit and remove servers in **Settings → Tools**, or ask an agent to add one: it asks you
for any key in a private card. Either way, a value marked **Secret** goes to Fox's secret store,
never into settings.json. You can also edit the environment's `<t3-home>/userdata/settings.json`
(`~/.fox/userdata/settings.json` by default) yourself. Fox reads the file as soon as it's saved.
Agent sessions get the change when they next start.

The mobile app lists each server once for all your environments. Tap one to sign in, change it, or add
it to more environments. A server's saved secrets stay on the environment that has them, so adding it
to another one asks for them again.

**Found in your agents** lists the servers Claude, Codex, Grok Build, Kiro,
GitHub Copilot, Antigravity and fx load from their own config files on that environment. **Add** copies one
into Fox's list, so every agent gets it. `${NAME}` references come along; keys and other values
written into the agent's config don't, so the form asks for them again. Fox never changes those
files. A server that signs in with OAuth needs signing in again in Fox.

If the file isn't valid JSON or holds a value Fox can't read, Fox runs on default settings
until the file is fixed. The server log says what it couldn't read.

## MCP servers

Servers go under `mcpServers`, keyed by name. A name starts with a lowercase letter and uses only
lowercase letters, digits, `-` and `_`, up to 48 characters. Otherwise the JSON from a server's docs
works as written. Never put a key or token in this file. Name an environment variable instead, as
`${NAME}`, `${NAME:-default}` or `${env:NAME}`:

```json
{
  "mcpServers": {
    "playwright": { "command": "npx", "args": ["@playwright/mcp@latest"] },
    "github": {
      "url": "https://api.githubcopilot.com/mcp/",
      "headers": { "Authorization": "Bearer ${GITHUB_TOKEN}" }
    }
  }
}
```

Fox fills in variables when an agent session starts, from the environment Fox runs in. On
macOS and Linux it also reads them from your login shell, so an `export` in your shell profile works
for the desktop app too. A server that names a variable that isn't set is left out of the session,
and the server log says which variable.

A key an agent saved shows in the file as an empty value with `"valueRedacted": true`. Leave that
line as it is to keep the key. Keys are stored under the server's name, so after renaming a server,
ask an agent to set its keys again. Fox reads a value you write as written: a key typed into the
file reaches the server as written. Header values and OAuth client secrets show hidden in the app,
and the next settings save moves them to the secret store.

Most servers that sign in with OAuth need nothing more: the first agent session that uses one shows
a notice with a **Sign in** button. Some, such as Google's, only accept a client you registered with
them yourself. In Settings → Tools, edit the server and fill in **OAuth client**, or give that
client's ID and secret under `oauth` in the file, the secret as a `${NAME}` variable or saved by an
agent like any other key:

```json
{
  "mcpServers": {
    "gmail": {
      "url": "https://gmailmcp.googleapis.com/mcp/v1",
      "oauth": {
        "clientId": "1234-abc.apps.googleusercontent.com",
        "clientSecret": "${GMAIL_CLIENT_SECRET}"
      }
    }
  }
}
```

Fox signs in to such servers itself through its MCP gateway, and every agent that gets your
servers reaches them through Fox, which keeps the sign-in out of the agent's config. If an agent
was already signed in to a server you added here, sign in once more in Fox. To leave sign-in to
an agent, keep the server in that agent's own config instead.

The gateway also starts your Fox command servers on demand, for every agent that gets them. The
first session starts the server and saves the tool list the agent receives. Later sessions in the same project,
including other worktrees, see those tools immediately and start the server on first use.
Changing the server or its environment can require a new list. Servers that return a list
in multiple pages start with every session because the next page can depend on that process.

After 15 minutes, or longer if the server requests it, the next session that uses the server
refreshes the list in the background. If the tool list is empty, more than four hours old,
or the server reported a change and never sent a new list, the next session starts the server
to get a new list. Each session has its own process, so the server can ask for consent again
when it starts. If a connected server exits, the next call starts a new process. If startup
fails, open the command palette and select **Restart agent session**, or start a new chat.

A server stops soon after the agent that used it disconnects, or after about ten minutes if Fox
can't tell, and starts again on the next call. Changing or switching off a server stops it in open sessions too;
restart the agent session to use a changed one.
An OpenCode 2 server set by URL starts command servers itself, with every session, and Codex starts
them itself when an administrator manages its settings.

Servers an agent loads from its own config start as that agent starts them; add one to Fox to
start it on demand. Claude also handles startup for Fox's servers if an administrator manages MCP servers,
your settings allow or deny specific servers, your project sets `env` in Claude settings, or launch
flags change which servers or settings Claude loads.

If a server must start right away, such as to watch files or open a port, edit it in Settings → Tools
and turn on **Start with every session**. A server only one project uses has its
own choice; select the project first.

Set `"enabled": false` on a server to switch it off without removing it. The names `t3-code` and
`t3-code-direct` are taken by Fox's own servers.

These servers come on top of the ones each agent loads from its own config, which Fox never
edits. Claude, Codex, Grok Build, OpenCode, GitHub Copilot and the ACP agents (such as Kiro and Antigravity) get
them. An ACP agent that doesn't support URL servers gets only the command ones, plus the servers
Fox signed in to through the MCP gateway. OpenCode 1.x gets
them only when Fox starts the OpenCode server, not on one set by URL. Muse Code and Pi aren't
supported yet.

## Fox in your agents

The desktop app gives FoxDB and Fox skills to every agent, as far as the agent can take them. Both are on
for new users, and Fox never writes to an agent's own configuration. Change them in
**Settings → Providers → Fox in your agents**. A change applies to new sessions.

| Agent                                  | FoxDB tools | Project note and matching code with your message | Fox skills                     |
| -------------------------------------- | ----------- | ------------------------------------------------ | ------------------------------ |
| Claude Code                            | Yes         | Yes                                              | Yes, as `/fox-dev:build`       |
| Codex                                  | Yes         | Yes                                              | Yes, as `$fox-dev:build`       |
| DeepSeek Harness (dsh)                 | Yes         | Yes                                              | Yes, as `/fox-dev-build`       |
| OpenCode 1                             | Yes         | Yes                                              | Yes, named `fox-dev-build`     |
| Antigravity, OpenCode 2, Kiro, fx, ACP | Yes         | Yes                                              | As a list the agent reads from |
| Cursor, Copilot                        | Yes         | Yes, at the end of your message                  | As a list in the first message |
| Muse, Pi                               | No          | Matching code only, at the end of your message   | As a list in the first message |

With a list, the agent sees each skill's name and description and opens its file when a task fits. Name
a skill, such as `fox-dev-build`, to ask for it. An agent that asks before it reads files outside the
project can ask for that file too.

- **Your own setup wins.** If an agent's configuration, or an MCP server you added in Fox, already runs
  FoxDB, Fox adds none. The same goes for an agent with its own fox-dev.
- **Other skill packs.** With superpowers, mattpocock-skills or agent-skills, **Fox first** uses Fox
  skills for overlapping steps and keeps the other pack for the rest. Choose **Only** the other pack
  or **Both, no order** in **Settings → Providers → Fox in your agents**. Your saved choices carry
  forward, including Off. On agents without session skill filters, Fox adds a short instruction
  that defers to your project instructions and explicit requests.
- **When FoxDB does not answer,** agents start without it. The agent's line says so, and Fox tries
  again a minute later. **Check** asks at once. The line also says when the drive with FoxDB's folder is
  away.
- **Your own OpenCode server.** With a server address in OpenCode's settings, Fox adds neither, because
  other programs use that server too.
- **Callers after a signature change.** FoxDB's instructions ask the agent to run `fox check`. Fox does not
  run it by itself.
- **Indexing.** Fox indexes a Git project at low priority when its first session starts. It leaves out the
  memory notes that Claude Code keeps in its own folder. A project that takes longer than 10 minutes is
  not tried again until Fox restarts.
- **Matching code** comes with one-line questions such as "who calls parsePrice?" or "where do we send
  the invoice?".

## Save a chat as a skill

A skill tells agents how to do a kind of work again: when to use it, the steps that worked, how to check
the result, and what to avoid.

1. When the work in a chat is done, open the chat's menu and choose **Save as skill…**. It is also in the
   command palette, and you can give it a shortcut (`thread.saveAsSkill`).
2. The chat's own agent reads the chat and writes a draft, on the same account and model as the chat.
   No other provider sees it.
3. Read and change the draft. Fox removes keys, email addresses and phone numbers it recognizes, but it
   cannot recognize every name or password.
4. Choose this project or all projects, and press **Save skill**. Until then nothing is saved.

New chats find the skill by its description. The composer lists saved skills for the active project and provider. A chat that is already open can miss it until its agent
restarts.

| Agent                  | How to call it yourself                                    |
| ---------------------- | ---------------------------------------------------------- |
| Claude Code            | `/saved:name`, or `/saved-project:name` for one project    |
| Codex                  | `$saved:name`, or `$saved-project:name` for one project    |
| DeepSeek Harness (dsh) | `/name`                                                    |
| OpenCode 1             | Ask for it by name                                         |
| OpenCode 2, others     | Not available, because Fox cannot give these agents skills |

- **A name that is already saved** shows what would change. Fox replaces the skill only when you press
  **Replace it**. It leaves an agent's own skills alone and asks for another name.
- **Edit or remove** skills in **Settings → Providers → Fox in your agents → Saved skills**. A removed
  skill goes to the trash of the computer that runs Fox.
- **The files** are in `saved-skills` in Fox's data folder, not in your project or an agent's
  configuration, so agents outside Fox do not see them. To share one with your team, copy its folder to
  `.agents/skills` or `.claude/skills` in the project.

## Recursive learning and self-improvement

Turn on learning in **Settings → Learning**. On a phone it is in **Settings → Providers**. Fox works on
it while the host is idle and plugged in.

**Rules.** When a check fails in a project, Fox can suggest a short rule under **Suggested rules**.

- **Use it** gives the rule to new chats in that project when their first message names the check.
  Until then no agent gets it. The row and the text for the agent say **Not tested**, which is normal.
- **Forget** removes a suggestion, and Fox does not suggest it again.
- **Contains a file name from the project** means that files in the project chose some of its words.
  Read the rule before you use it.
- Fox leaves a rule out of about one in four of these chats to compare. **Rules in use** shows how often
  the check failed with the rule and without it, or **Too early to tell**. Fox turns the rule off if the
  check fails more often with it.
- **Undo** removes the rule and its copy in FoxDB, and Fox does not suggest it again. Chats that already
  read it still have it. The rule goes to **Advanced → Removed rules**, where **Clear** lets Fox suggest
  it again.
- A rule that fits no chat for 90 days goes away.

**Skills.** Fox can suggest a small change to a skill that you saved for a project. This needs an
OpenAI-compatible model on the host. **Advanced** has everything about tests and this model. **Test**
checks the connection. To use a different port, set
`FOX_LEARNING_MODEL_URL` in the Fox server's environment, for example `http://127.0.0.1:9000/v1`.

- **Use it** applies the change, and **Undo** restores the previous skill. **Leave** drops the suggestion. **Not tested** is normal.
- **Test skill changes** lets Codex do tasks from your project with and without a change. It uses your
  Codex subscription: at most 40 runs a week, 5 minutes each. It is off until you turn it on. Then a
  suggestion also has **Try it**.
- **Test with the local model** runs Codex with the model on the host in place of your subscription.
- Tasks come from two places. Past work is a commit that changed code and its tests: Codex starts at
  the commit before it, and the new tests stay hidden. For made-up faults, Fox puts one mistake into
  code that your tests cover. Codex gets a report of what goes wrong, without the name of the file.
- Fox proves each task three times without a model. The tests must fail without the solution and pass
  with it. This needs the packages of the project to be installed, because the tests run without
  network.
- It works with Vitest, Jest, `node --test`, pytest, `cargo test` and `go test`. `swift test` works for
  past work only, and nobody has tried it yet.
- A test needs 8 tasks from one place. Fox takes past work first. It never adds the two results, and a
  result on made-up faults is no proof for real work.
- Codex does each task with the change and without it, up to 12 tasks. One line says what decided:
  - Tasks solved. A change that keeps breaking work is **Refused**.
  - The habit, if the change asks for something that Fox can check in the commands or the changed
    lines. It can check "use pnpm, never npm", "add no comment blocks" and "run the tests".
  - The work, if there is no such check: the tokens for the same result. A change can save work, or
    be marked **Costs more**.
- **Passed** also means that no result got worse. A change that does nothing passes in about 1 of 30
  tests. Small gains mostly end as **No clear gain**.
- If the test could not run, the row says why, for example that the Codex usage limit is reached.
- **Start tests without asking** never changes a skill by itself.
- `.env` files, `.npmrc` and private keys are not in the copy that Codex works on.
- `fox-app learning tasks <folder>` finds tasks in a project and says why it left others out.
  `fox-app learning count` does it for your past chats. Both start no model.
- `fox-app learning try <folder> --rule "<text>"` tests one rule with Codex. It turns nothing on.
  Add `--measure work` or `--measure habit` to choose what decides. If Fox has no check for a habit, it
  says that the rule cannot be tested.
- **Improve how Fox writes changes** compares two ways to write them. It is off, and it needs far more
  past tasks than most people have.

## Skills

`"disabledSkills": ["grill-me"]` hides those skills from agents on the environment. Use each skill's
exact name. Only Claude, Codex, OpenCode and GitHub Copilot apply it; other agents have no way to hide one skill, so they
can still use it.

## Per project

Ask an agent to add a server for one project only, or to switch one off there. Select the project
in **Settings → Tools** to see the servers it adds, edit or remove one, or sign in to or out of it. In the
file, `projectSettingsOverrides`, keyed by project id, changes these for one project:

```json
{
  "projectSettingsOverrides": {
    "<project id>": {
      "mcpServers": {
        "linear": { "enabled": false },
        "tracker": { "command": "tracker-mcp" }
      },
      "disabledSkills": { "grill-me": false, "prepare-pr": true }
    }
  }
}
```

A server with a command or URL is added to the project, replacing an environment server of the same
name. One with only `"enabled"` switches an environment server off or on for the project. Under
`disabledSkills`, `true` hides a skill in the project and `false` brings back one the environment
hides.
