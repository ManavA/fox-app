<p align="center"><img src="./docs/images/fox-logo.png" alt="Fox logo" width="128" /></p>

# Fox

Fox is a Mac app for coding agents that joins a terminal workspace with a visual one. Codex, Claude Code and other agents work in tabs, split panes and groups. Their charts, notebooks, diagrams, documents and web pages open beside the chat.

![An interactive chart in a chat, with the notebook that made it beside it](./docs/images/fox-data.webp)

_Data work: Codex ran a notebook, drew an interactive chart in the chat, and the notebook is open beside it. Theme: Tokyo Night._

## Download

Fox 2 beta needs a Mac with Apple silicon and macOS 13 or later.

1. Download `Fox-2.0.0-beta.1-arm64.dmg` from [GitHub Releases](https://github.com/ManavA/fox-app/releases). Apple has notarized it.
2. Open it, drag Fox to Applications, then open Fox.
3. Follow the setup. It finds the agents on your Mac and lets you choose a look.

Fox uses the subscriptions you already have. It needs no API key for Codex or Claude Code.

## Run a team of agents

Ask one agent to lead a group. The workers can be Codex and Claude together, each with its own branch and its own copy of the code. The sidebar shows who works, who needs you and who is done, with one line about what each agent does now.

![A lead agent with Codex and Claude workers, each with its live activity](./docs/images/fox-team.webp)

_One request, four workers: Codex writes tests and a command, Claude writes the README and does research. Theme: Fox._

- 16 workers run at the same time. You can set 1 to 64, and more tasks wait for a free place.
- Open any worker to read its work, or write to it.
- Start, message and stop groups from a terminal too, with [`fox-app swarm`](./docs/user/subagents.md#agent-groups).
- Let agents race on the same task, then keep the best result.

## Work in real terminals

Run the real Codex or Claude Code program in a pane, with your shells beside it. A terminal tab holds up to four panes. Fox keeps the layout when you restart it.

![The Codex program, a test run and Git in three panes of one tab](./docs/images/fox-panes.webp)

_Codex on the left, tests and Git on the right. Theme: Catppuccin._

- Commands get colors while you type. A mark shows if each command passed or failed.
- Tabs and the sidebar show when a program works, needs you or is done.
- Make one pane full size, then bring the others back. Undo a terminal that you closed by mistake.
- Agents with full access can use the same terminals: start a server, read its output and wait for a result.

## See the work, not only text

Agents answer with things you can use: interactive charts, Mermaid diagrams, formulas and tables. Notebooks, CSV and Excel files, PDFs, Word and PowerPoint documents, images and web pages open in a side pane.

![A flowchart and a formula in the chat, with a notebook beside them](./docs/images/fox-diagram.webp)

_The same analysis, explained for a new teammate. Theme: Catppuccin._

## Find conflicts before you merge

**Ready** reads the code graph of your project. It lists callers that a change left behind, the tests that reach it, and work in other checkouts that will conflict.

![Ready lists conflicts between this branch and two worker branches](./docs/images/fox-ready.webp)

_Ready compares the branch with the workers' branches. It also lists possible conflicts that Git does not report. Theme: Paper._

## What you can do with it

| Work                 | Example                                                                                                                                                                 |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Data science**     | "Load these CSV files, make a notebook and chart sales by region." Use the chart in the chat, look at the notebook beside it, then ask about the week that looks wrong. |
| **Web work**         | Keep the site in a preview pane and the server in a terminal. Mark the button that is wrong on a screenshot and send it to the agent.                                   |
| **A large refactor** | Give each package to a worker on its own branch. Use Ready to find missed callers and conflicts before you merge.                                                       |
| **A hard bug**       | Let Codex and Claude race on it. Compare the changes and the tests, then keep one.                                                                                      |
| **Research**         | Send workers to read papers and documentation. Get one table with sources, a diagram and the formulas.                                                                  |
| **Reports**          | Put a spreadsheet, a PDF and the draft beside the chat, and let the agent check the numbers.                                                                            |
| **Long jobs**        | Leave a group to work. Fox tells you when an agent needs you or is done.                                                                                                |

## Use your own style

Use Fox as a chat app, or turn the whole window into a terminal with a prompt line, numbered tabs and a status row. Choose how much of the agent's output and thinking you see. Fox has more than 30 color themes, with choices for color-blind people and high contrast.

![A chat in the full terminal look](./docs/images/fox-terminal.webp)

_The full terminal look. Theme: Hacker._

## What else is in Fox

- **Shared memory.** Agents save project notes with [FoxDB](https://github.com/ManavA/fox-db). The next agent can read them, also when it comes from a different company.
- **Fox skills.** Every agent gets the bundled [fox-dev](https://github.com/ManavA/fox-dev) skills for planning, tests, debugging and review. If you already use another skill pack, both stay, and you choose which one goes first.
- **Computer control.** Agents can use Mac apps after you give macOS permission. A card in System Settings shows you what to drag.
- **Import.** Bring in projects and chats from Codex, Claude Code, ChatGPT and Claude.

## Beta limits

- Updates are manual. This release is only for Apple silicon.
- Native resume and the return to a Fox chat depend on what the agent program saves.
- **Super agent mode gives agents every permission that you gave Fox, and they do not ask again.** It is off until you turn it on. Use it only with projects and web pages that you trust.

## Build from source

Install [Vite+](https://viteplus.dev/guide/), clone this repository, then run `vp i`. Use `vp run dev:desktop` to run Fox or `vp run build:desktop` to build it. See the [development runbook](./docs/operations/00_development.md) and [Mac packaging](./docs/operations/03_release.md#fox-for-mac).

## License and origin

Fox has the [MIT license](./LICENSE). It started as a fork of [T3 Code](https://github.com/pingdotgg/t3code) by T3 Tools, Inc. and is not an official T3 product. See the [notices](./NOTICE) and the [upstream trademark policy](./TRADEMARK.md).
