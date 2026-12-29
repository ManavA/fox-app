<p align="center"><img src="./docs/images/fox-logo.png" alt="Fox logo" width="128" /></p>

# Fox

Fox is a terminal multiplexer plus a GUI for coding agents. It runs the native Claude Code, Codex and OpenCode harnesses on the subscriptions you already have.

It does cross-agent swarms, with Claude and Codex workers under one lead, each in its own Git worktree. It does computer control through the Mac accessibility API instead of only screenshots. You get split panes, live previews and notebooks next to the chat, and sessions that keep running when you quit.

Your agents share a graph of your code, a long-term memory and a set of skills. Fox also learns from checks that failed.

![What Fox adds: a code graph, shared memory, skills and learning](./docs/images/fox-info-overview.webp)

**Are you an agent, or do you want yours to explain Fox?** Read [FOR-AGENTS.md](./FOR-AGENTS.md). It tells agents what Fox is, how to set it up with you, and what they can do with it.

Fox is free and open source. The app is for Apple silicon only for now, and fox-db also runs on Linux. It is a beta, so things will break. [Tell us what does](https://github.com/ManavA/fox-app/issues).

![A lead agent with Codex and Claude workers in a large repository, with a terminal and the Codex program in other tabs](./docs/images/fox-swarm.webp)

_Codex leads a group of Codex and Claude workers through a repository of more than 40,000 files. The other tabs hold a shell and the real Codex program, which needs an answer. Theme: Fox._

## Download

Fox 2 beta needs a Mac with Apple silicon and macOS 13 or later.

1. Download `Fox-2.0.0-beta.2-arm64.dmg` from [GitHub Releases](https://github.com/ManavA/fox-app/releases). Apple has notarized it.
2. Open it, drag Fox to Applications, then open Fox.
3. Follow the setup. It finds the agents on your Mac and lets you choose a look.

Fox uses the subscriptions you already have. It needs no API key for Codex or Claude Code.

New in beta 2: learning from failed checks, tmux-style keys, panes you can drag, and terminals that agents can script. See the [release note](./docs/releases/2.0.0-beta.2.md).

## What is new here

### FoxDB: agents know your code before they change it

[FoxDB](https://github.com/ManavA/fox-db) keeps a graph of your project on your computer. An agent asks it who calls a function and what a change can break, and gets the file and the line. A call that FoxDB can prove is marked **certain**. Everything else is marked as a guess.

![The callers of a function, the tests that reach it and a branch that will clash with it](./docs/images/fox-info-graph.webp)

_An example. In [our comparison](https://github.com/ManavA/fox-db/blob/main/docs/compare-gitnexus.md#paired-direct-call-retrieval) of 40 tasks in Git, ripgrep and fzf, FoxDB found 99.6% of the direct calls, and GitNexus found 69.8%._

In the app, **Map** shows which worker changes which part of the code, and **Ready** answers one question before you merge: is something left behind?

![Ready lists conflicts between this branch and two worker branches](./docs/images/fox-ready.webp)

_Three agents changed the same project. Ready shows where their branches conflict, also where Git reports nothing. Theme: Paper._

### Memory: one agent learns it, all of them know it

An agent saves a decision once. Every later agent can find it, in a new chat, next month, or from a different company. The handoff board carries unfinished work from one agent to the next.

![Codex saves a decision on Monday, Claude explains it on Thursday, and Codex finishes the open step next month](./docs/images/fox-info-memory.webp)

The same thing in the app:

![Claude explains a decision that Codex saved, with the saved memory open beside the chat](./docs/images/fox-memory.webp)

_Codex made this decision and saved it. In a new chat, Claude finds it, gives the reason and compares it with the code. Theme: Synthwave._

### Skills: from an idea to a pull request

[fox-dev](https://github.com/ManavA/fox-dev) gives your agents a way of working. They agree on a spec, write the failing test first, let a fresh agent review the change, and show proof before they say "done". At each step the skill asks FoxDB for what it needs.

![Six steps from shape to ship, with what FoxDB adds to each, and four more skills](./docs/images/fox-info-skills.webp)

Type `/fox-dev:shape` to start with an idea, or ask for the work and let the right skill load. If you use another skill pack, both stay, and you choose which one goes first.

### Recursive learning and self-improvement

Fox turns checks that failed into short rules for your next chats. You choose the rules, and one click takes a rule back.

![A failed check becomes a suggested rule that you turn on, and a local model suggests a change to a saved skill that you keep or leave](./docs/images/fox-info-learning.webp)

1. **A check fails.** An agent runs `npm test`. It fails, and passes after a fix.
2. **Fox suggests a rule.** "If `npm test` fails, fix the reported error before running it again."
3. **You turn it on.** No agent gets a rule before that. It says "Not tested" in Fox, and the agent reads the same words.
4. **New chats use it** when their first message names the check. Fox leaves the rule out of about one in four of them to compare, and turns it off if the check fails more often with it.
5. **Undo** removes it. A copy that an earlier beta put in FoxDB goes too.

Your saved skills can get better as well. A model on your Mac suggests a small change, and Fox shows you the old and the new line. If you allow it, Codex first tries the change on past work in your project, with at most 40 runs a week from your subscription. This needs 12 suitable commits, and most projects have fewer. Then Fox says that it cannot tell, and leaves the skill as it is. A change that passes still waits for your **Keep**.

Fox learns while the Mac is idle and plugged in. Turn it on in **Settings → Providers → Fox in your agents**. Rules need no local model. Changes to skills do.

This is how the next release works. In beta 2, agents get a rule without asking you, and **Undo** leaves its copy in FoxDB until you press **Forget**.

### Local models for the small jobs

Claude and Codex write the code. A model on your Mac can do the work around it: dictate a message, listen to a reply, write chat titles and commit messages, and suggest changes to the skills that you saved. Use Ollama or LM Studio.

![Four jobs for a local model, and a test where a small model passed 5 of 12 runs with grep and 10 of 12 with FoxDB](./docs/images/fox-info-local.webp)

_The test is in the [FoxDB benchmarks](https://github.com/ManavA/fox-db/blob/main/docs/benchmarks.md#local-models)._

### Fewer tokens

Agents read a graph instead of whole files, and the controls of an app instead of pictures.
![Token savings for finding code, using an app, starting with skills and writing small texts](./docs/images/fox-info-tokens.webp)

_See how we measured [code lookups](https://github.com/ManavA/fox-db/blob/main/docs/benchmarks.md#versus-grepread-and-caller-recall-021) and [skills](https://github.com/ManavA/fox-dev/blob/master/evals/RESULTS.md)._

FoxDB and fox-dev also work without the app, in your own terminal.

## Things you can do with it

Type these in a chat, or change them for your own project.

### Mix and match agents

- _"Start a group: Codex writes the API, Claude writes the settings page, and a second Claude reviews both."_ Each worker has its own branch, and the lead brings the work together.
- Race up to four agents on one task: _"Build a beautiful Flappy Bird game with a fox."_ Each works on its own branch, Fox runs the tests on every result, and you keep the one you like.
- Plan with Claude, then change the same chat to Codex to build it. Go back for the review.
- Let one agent write the code, and give a different model the job of finding its bugs.
- Put Sol on ten small fixes, and keep your strongest model for the lead.

![Three Flappy Bird games with a fox play by themselves beside the race results](./docs/images/fox-demo-race.gif)

_One prompt, three agents. Codex finished in 2 minutes, Claude in 3 and DeepSeek in 7, and all three passed the tests. Here the games play by themselves in Fox's browser._

![Codex and Claude workers of one group at work](./docs/images/fox-example-mix.webp)

_Codex writes the code and the tests while Claude writes the guide._

### Coordinate a swarm

- _"Split this migration by package, with one worker for each. Tell me when one needs a decision."_
- _"Send four read-only workers through this repository. How does a payment get from the button to the database?"_
- Change direction once for everyone: _"Tell the whole group that we keep the old endpoint."_
- Open **Map** to see which worker changes which part of the code. Before you merge, let **Ready** find the branches that will conflict.
- Let two companies' models play chess: _"Codex plays White, Claude plays Black. Say one short, funny line to the opponent with every move."_
- Send the slow half of the work to another Mac or a Linux server, and follow it in the same window.

![Codex and Claude play chess and make jokes about rent until Claude wins by checkmate](./docs/images/fox-demo-chess.gif)

_Codex against Claude, as two workers of one group, about three times faster than real time. A small script in the project checks every move. "Eviction complete. Please leave the begonias."_

![The lead's report: each worker, its model, its branch and its result](./docs/images/fox-example-swarm.webp)

_The lead brought four branches together, ran the tests, and reported what each worker did._

<img src="./docs/images/fox-example-map.webp" alt="Map shows the branches that change each module" width="420" />

_Map: seven branches, and the modules that they change._

### Multiplex everything

- Put Codex on the left, a test watcher at the top right and Git below it. Zoom one pane while the others run.
- Run native Claude Code in one tab, native Codex in the next and a Fox chat in a third, all in the same project.
- Keep a server, its log and a preview of the page open while an agent works on it.
- Quit the window at night. The agents continue, and your tabs and panes are there in the morning.

![Git, a test run and Codex in three panes, with the list of shortcut keys open](./docs/images/fox-example-panes.webp)

_The merged work of the swarm, its tests, and native Codex. Press the prefix key and wait, and the pane shows what the next key does._

### Let agents run your terminals

One agent can open a pane, start a different agent in it and wait for the answer. So can your own script:

```sh
reviewer=$(fox-app terminal open --split right --name Review -- codex)
fox-app terminal send "$reviewer" "Review the current diff. List only real bugs." --enter
fox-app terminal wait "$reviewer" --for needs-you,done,failed --timeout 10m
fox-app terminal read "$reviewer" --lines 40
```

![A script starts Codex in the pane beside it, sends a question and waits until it is done](./docs/images/fox-example-script.webp)

_The left pane started Codex on the right, asked it a question, and waited for `done`._

### Hand over the browser and your apps

- _"Pick parts for a whole gaming PC on Amazon, about $2,000 with the GPU. Add each part to the cart, then show me the cart. Do not sign in or buy."_ In our test, all eight parts were in the cart after about three minutes.
- _"Find a USB-C hub under $40 with 4 stars or more. Compare the top three and put the best one in the cart."_
- _"Fill in the Trip Request app and submit it."_ Fox sends all the fields together and does not take a screenshot for each one.
- _"Open my site at phone width, go through the checkout with test data and list each step that breaks."_
- Click an element in the preview and say what to change. The agent gets the element with your message.

![An agent finds eight PC parts on Amazon and puts them in the cart](./docs/images/fox-demo-shopping.gif)

_A whole gaming PC in Fox's browser, sped up from about three minutes. The agent stops at the cart: $2,026.86, not signed in and nothing bought._

<img src="./docs/images/fox-demo-form.gif" alt="A Mac form fills in all at once and is submitted" width="480" />

_Computer control in real time, in our sample app: ten text fields, three options and the seat in one second, then Submit._

### Use what was learned before

- _"Why did we stop using Redis for sessions?"_ Claude can answer from a decision that Codex saved last month.
- _"Continue the work that the last agent left on the board."_
- _"Who calls `parseInvoice`, and which tests reach it?"_
- _"What did we try the last time this test was flaky?"_
- Save a chat that went well as a skill, so that every agent can work that way.

### Go past the code

- _"Open the app in the simulator, sign up as a new user and tell me where it gets confusing."_
- _"Move the open items in my Notes list to GitHub issues. Show me the list first."_
- _"Read these three CSV files, find what changed in March and give me a chart that I can filter."_
- _"Build the landing page, look at it at phone width and fix what looks wrong."_
- Schedule a task: _"Every weekday at 8, read the new issues and write a short summary."_

![An interactive chart with a switch for each field, and a short answer below it](./docs/images/fox-example-chart.webp)

_The question was "Which field depends most on rain?" Codex read the CSV file and put a live chart in the chat._

## What else is in Fox

### Computer control

Agents can use the apps on your Mac: click, type, draw and read what is in a window. Where an app allows it, Fox reads and presses its controls directly. Your pointer stays free, and the agent does not need a screenshot for each step.

- Setup opens the right page in System Settings with a card. Drag the Fox icon from the card into the list.

  <img src="./docs/images/fox-demo-permission.gif" alt="The Fox icon is dragged from the card into the list in System Settings" width="640" />

  _A drawing of the step. macOS can ask for your password before it turns the switch on._

- A **Stop** button stays on the screen. Fox pauses when you move the pointer.
- It works with Claude, Codex and other agents in Fox, and Codex can use its own control if you prefer it.

## One window for all the work

### Give a large project to a group

One agent leads. The workers can be Codex and Claude together, each with its own branch and its own copy of the code, or read-only as here. 16 workers run at the same time, and you can set 1 to 64.

![The group's answer: a diagram of how the web, desktop and phone apps save a message](./docs/images/fox-large-project.webp)

_The answer from the group in the first screenshot: four workers read the server, desktop, web and phone code, and the lead drew how they connect. Theme: Dracula._

Open any worker to read or redirect it. Let agents race on one task and keep the best result. Start groups from a terminal with [`fox-app swarm`](./docs/user/subagents.md#agent-groups), also on other computers that you paired.

### Keep the programs you know

Run the real Codex, Claude Code or OpenCode program in a tab, with its own commands and shortcuts. Split the tab for your shells. Or use the same agents in Fox's own chat.

![The Codex program, a test run and Git in three panes of one tab](./docs/images/fox-panes.webp)

_Codex on the left, tests and Git on the right. Theme: Catppuccin._

- **Status:** a tab shows when a program works, needs you, is done or failed.
- **Panes:** up to four in a tab. Drag a pane to a new side, swap two, or give it its own tab. Make one full size while the others run.
- **tmux-style keys:** choose `Ctrl+B` or `Ctrl+Space` as the prefix, then split, move, zoom and change tabs. Wait a moment, and the pane shows the keys.
- **Find any terminal:** search by name, program, project or folder, also on your other computers.
- **Long prompts and files:** write many lines in a message box and send them as one block. Paste a picture or drop files, and the paths go in.
- **Command marks:** see which command failed, jump between commands, or send one with its output to the chat.
- **Long history:** keep up to 50,000 lines for each terminal, and search them.
- **Undo close:** the program keeps running for 10 seconds, so a wrong key costs nothing.
- **Quick terminal:** one shortcut drops a terminal over any app.
- **Shared terminals:** an agent with full access can start a server in your terminal, read its output and wait for a result.
- **Colors while you type:** commands, options, strings and paths are easy to tell apart.

### Leave, and come back to it

- **Work goes on without the window.** Quit Fox, and agents and terminals keep running. Open it again, and you are back in the same tabs and panes.
- **After a restart,** Fox restores the layout and resumes the agent programs that saved their session.
- **Several computers, one window.** Agents on your laptop, a server and another Mac are in one list. You can start work on any of them.
- **Agents can run agents.** Codex or Claude in a plain terminal can start a group, send it messages and wait for the result.
- **Agents can use your panes.** With [`fox-app terminal`](./docs/user/terminal.md#control-terminals-from-scripts), one agent opens a pane beside it, starts another agent there, gives it a task and waits until it is done or needs you.

### Always know who needs you

The sidebar sorts agents from all projects into **Needs you**, **Done**, **Working** and **Idle**. Each working agent shows its newest line. One shortcut opens the next agent that needs you, and you can answer it without leaving your page. The menu bar icon counts them while you use other apps, and you choose separate alerts for needs you, done and failed.

Keep a chat, a shell, a native program and a preview in separate tabs, and drag them into the order you want. Right-click a tab to rename it, mute it or mark it as unread. Put two chats side by side when you want to follow both.

### Continue on your phone

![A task starts on a Mac, continues on a phone and is up to date on the Mac again](./docs/images/fox-demo-phone.gif)

_A mockup: the laptop and the phone are drawn, and the screens are one real Fox chat at both sizes._

Make a [pairing link](./docs/user/remote-access.md#pair-over-a-lan-or-private-network) and open it in your phone's browser on the same network. The agent keeps working on the Mac, and you can read, answer and give the next task from the phone. The Mac must stay awake.

### See the result beside the chat

![A website in the preview panel beside the chat that built it](./docs/images/fox-preview.webp)

_The agent built this page, opened it in the preview, and checked it at desktop and phone widths. Theme: Dracula._

Mark something on the page and send it to the agent. The side panel also opens changes, files, notebooks, spreadsheets, PDFs and Word or PowerPoint documents.

![An interactive chart in a chat, with the notebook that made it beside it](./docs/images/fox-data.webp)

_The chart is interactive, and the notebook that made it stays open beside it. Theme: Tokyo Night._

### Make it a terminal

![A chat in the full terminal look](./docs/images/fox-terminal.webp)

_The whole window as a terminal, with a prompt line, numbered tabs and a status row. Theme: Hacker._

Choose the normal look, a monospace look or this one. Choose how much of the agent's output and thinking you see.

## What comes from T3 Code

Fox builds on [T3 Code](https://github.com/pingdotgg/t3code), and these parts come from there:

- **Many agents in one app:** Codex, Claude Code, OpenCode, Antigravity, Copilot, Grok, Kiro, Pi and more. Change the model or the provider in the middle of a chat.
- **Safe parallel work:** a Git worktree for each chat, with changes, commits and pull requests in the app.
- **A built-in browser** that you and the agent both use, with notes on the page and recording.
- **Interactive answers:** HTML pages, diagrams and MCP apps in the chat.
- **Work from anywhere:** remote computers and web access.
- **Automation:** scheduled tasks and workflows.

## Beta limits

- Updates are manual. This release is only for Apple silicon.
- Computer control does not work while agents run in the background after you quit Fox.
- Native resume and the return to a Fox chat depend on what the agent program saves.
- **Super agent mode gives agents every permission that you gave Fox, and they do not ask again.** It is off until you turn it on. Use it only with projects and web pages that you trust.

## Build from source

Install [Vite+](https://viteplus.dev/guide/), clone this repository, then run `vp i`. Use `vp run dev:desktop` to run Fox or `vp run build:desktop` to build it. See the [development runbook](./docs/operations/00_development.md) and [Mac packaging](./docs/operations/03_release.md#fox-for-mac).

## License and origin

Fox has the [MIT license](./LICENSE). It started as a fork of [T3 Code](https://github.com/pingdotgg/t3code) by T3 Tools, Inc. and is not an official T3 product. See the [notices](./NOTICE) and the [upstream trademark policy](./TRADEMARK.md).
