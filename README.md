<p align="center"><img src="./docs/images/fox-logo.png" alt="Fox logo" width="128" /></p>

# Fox

Fox is a free, open source desktop app that runs **your own** Claude Code, Codex, DeepSeek, OpenCode and other agents side by side. Each agent runs in its own app (its native harness), with its own tools, settings and sign-in, on the accounts and subscriptions you already have. Your agents can split a big job as a swarm, and they share one code graph and memory, kept on your own computers.

Fox is in beta on Mac and Linux. [Help us test it or build it](#help-test-or-build-fox).

- **Multi-agent.** Up to four panes in a tab, with agents and terminals next to each other. Zoom one while the others run. They keep working when you close the window, and **Needs you** lists the ones that wait for an answer.
- **Your own agents, in their own harness.** Claude runs in Claude Code and GPT runs in Codex. Fox starts the copy you have installed and uses the sign-in you already made. Most agents need no API key, and Fox adds no charge of its own.
- **Swarms.** A lead splits the job between 1 to 64 workers, each on its own branch and folder copy. Message one worker or the whole group, and see where branches overlap before you merge.
- **Shared memory.** Every agent can look up callers in the code graph and the reasons behind earlier decisions.
- **Self-improving.** With learning on, a failed check becomes a suggested rule for later chats. No agent gets it until you approve it. [How learning works](#recursive-learning-and-self-improvement)
- **Decision engine**. [Small choices, made on your computer](#decision-engine).

[Install beta 7](#install-beta-7) · [Use cases](#use-cases) · [Features](#features) · [Supported agents](#supported-agents) · [User guide](./docs/user/README.md) · [foxapp.us](https://foxapp.us)

![A lead and two workers check a basket before an approved edit adds a pickup receipt](./docs/images/real-tour.gif)

_Follow a pickup receipt from the first prompt to a $10 preview. Sped up._

**Using an agent to set up or learn Fox?** Send it to [FOR-AGENTS.md](./FOR-AGENTS.md).

## Contents

- **Work together** · [Groups](#agent-groups) · [Code graph and memory](#code-graph-and-memory) · [Ready and Map](#ready-and-map) · [Skills](#skills-from-idea-to-release) · [Terminals](#terminals-and-panes) · [Native Mac app](#native-mac-app)
- **Try it out** · [Computer control](#computer-control) · [Preview](#preview) · [Data](#data-work) · [Learning](#recursive-learning-and-self-improvement) · [Race](#race)
- **Set up Fox** · [Phone](#phone) · [Looks](#looks) · [Companies](#fox-for-companies) · [Install](#install-beta-7) · [Agents](#supported-agents) · [Decision engine](#decision-engine) · [Local models](#local-models)
- **Reference** · [Tokens](#how-fox-uses-tokens) · [Keys](#keys) · [Commands](#commands) · [Settings](#settings) · [Privacy](#privacy) · [Limits](#beta-limits)
- **Project** · [Help out](#help-test-or-build-fox) · [Architecture](#how-fox-is-built) · [Development](#development) · [FAQ](#questions-and-answers) · [Credits](#credits) · [Licence](#licence)

## Use cases

### Migrate an invoice field

The billing code and pickup API both read `count`. Start a group with one lead and two workers.

> Give one worker billing and another the pickup API. Rename count to quantity. List the callers of parseInvoice, run the tests together and leave the branches for review.

![Fox lists the three callers of parseInvoice and reports seven passing tests](./docs/images/real-migrate.gif)

_Two Sol workers update billing and the pickup API on separate branches. Sped up._

Check an invoice saved before the rename. Its total should stay the same.

### Check the checkout button on a phone

Give one worker a screenshot of the problem. Ask a second one to review the CSS.

> Open the basket at 390 px. Give Checkout the full row and at least 48 px of height. Keep the page margins and show me the desktop layout too.

![A full-width Checkout button in a 392-pixel preview beside the agent’s reply](./docs/images/real-layout.gif)

_Checkout grows from a small button to a full row at phone width. Sped up._

Test keyboard focus and larger text before accepting the patch.

### Compare two fixes that both pass

> /race Validate invoice prices in cents. Run the same tests on each branch. Show which inputs the two fixes treat differently.

![Two price checks each pass eight tests. The digit check stays on main](./docs/images/real-race.gif)

_Two Sol workers try different price checks. Both pass, but only one rejects 1e2. Sped up._

Try `1e2` yourself. If the field accepts only digits, the fix that reads it as 100 still needs work.

For other jobs, see [project decisions](#code-graph-and-memory), [data work](#data-work) and [answering a worker from your phone](#phone).

<details>
<summary>More jobs to try with a group</summary>

**On call.** Remove sensitive values before sending terminal output to Grok Build. Have Pi compare the deployed commit with the Git log.

> Match the invoice error to the Git log. Which price check reached main? Leave production alone.

![The Git log in Fox shows the two invoice fixes on separate branches](./docs/images/real-logs.webp)

_The terminal shows which commits reached main._

**Refactoring several packages.** Have Codex lead the work. Use OpenCode to update exports and Muse Code to change callers.

> Give each package its own branch. Rename total to invoiceTotal. Check Ready for missed callers before merging.

**Reviewing a pull request.** Start with a read-only review of the diff. Check each claim against the cited line.

> Ask GitHub Copilot to trace changed inputs and Claude Code to check the callers. Do not run code from the pull request.

**Writing release notes.** Give Muse Code the merged diff. Use Kiro to check the draft against the shipped settings.

> Draft notes for shoppers and staff from the last four commits. Separate planned work and flag any menu names the guide gets wrong.

![Fox drafts farm shop release notes for shoppers and staff from four local commits](./docs/images/real-notes.webp)

_An agent can summarize recent work for different readers._

</details>

## Features

### Agent groups

Give one agent the lead. Each worker editing code gets a Git branch and a separate folder copy (a Git worktree). Open any worker’s chat to read its progress or change its task. A [group](./docs/user/subagents.md) can run 16 workers at once by default. You can set the limit from 1 to 64. [Pair your own computers](./docs/user/remote-access.md#pair-your-own-computers) to run one group across them. Fox uses the computer with the smallest share of worker slots in use, then uses free memory to break ties.

![The Greenhouse lead and two Sol workers check the basket total and pickup details](./docs/images/real-group.gif)

_Watch the two workers finish, then read the lead’s findings. Sped up._

To share work by model cost, give small test edits to DeepSeek Harness. Reserve a separate Claude Code chat for review. Check both accounts before starting a large group.

<details>
<summary>Watch two workers play chess</summary>

![Codex plays White and Claude plays Black as the workers trade jokes and Claude wins by checkmate](./docs/images/fox-demo-chess.gif)

_Recording sped up. A script checks each move._

</details>

### Code graph and memory

[FoxDB](https://github.com/ManavA/fox-db) indexes the project on the machine running your agents. Ask who calls a function and which tests reach it. FoxDB gives file names and line numbers. It marks calls it can prove **certain**. Check the guesses in the code.

> Trace parseInvoice through billing and printing. Which tests would catch a rounding error?

![FoxDB lists six calls to parseInvoice with file names, line numbers and affected tests](./docs/images/real-impact.gif)

_Check which callers would need a currency argument. Sped up._

FoxDB keeps **memory** on your computer. Paired computers can sync notes for projects you choose. Agents save decisions with the reason and the date. Any agent in the same project can search it from a new chat. Notes that you replace stay in the history. Unfinished steps go on a handoff board.

> Why do we store prices in cents? Find the saved decision. Compare it with the current invoice code and flag anything that no longer matches.

![A saved decision about rounding appears above the invoice parser and total calculation](./docs/images/real-decision.gif)

_A new chat finds why the shop stores prices in cents. Sped up._

### Ready and Map

**Map** shows which branches touch the same modules. **Ready** can flag a call to a function another branch renamed, even when Git can merge the files cleanly. Inspect the diff and run the tests too. Changes to markup can slip through.

> Check the receipt branch against the invoice change. Which calls still omit the currency field?

![Ready marks the receipt call to parseInvoice at api/receipt.js line 3 as failed](./docs/images/real-ready.webp)

_Choose **Ask the agent** to put the missed call and its location in a draft message._

### Skills from idea to release

[fox-dev](https://github.com/ManavA/fox-dev) comes with Fox. It gives your agents one way of working: agree on a spec, write a failing test, make the change, ask a fresh agent for a review and show the evidence. Each step can use the code graph and the memory. You can keep another skill pack and choose which one goes first.

> /fox-dev:shape Add CSV export to reports. Keep the column order accounting uses.

![Six fox-dev steps from shape to ship, with what FoxDB adds to each step, and four more skills](./docs/images/fox-info-skills.webp)

A QA engineer can save a useful chat for the next release.

> Save the invoice price check as a skill. Include the sample rows and expected totals. Show the first mismatch.

![Save as skill shows how to trace a decision and limits the skill to Greenhouse](./docs/images/real-skill.webp)

_A saved workflow can guide a later agent in the same project._

Skills you save in Fox appear in the skill list for that project.

### Terminals and panes

Split a tab into up to four panes. Drag a pane to move it or drop it in the middle of another to swap them. Zoom in on a failure while the other programs keep running. Each [terminal](./docs/user/terminal.md) keeps up to 5,000 lines by default. Raise the limit to 50,000 in **Settings → Appearance → Terminal history** before opening a new pane.

> Open a pane to the right and start the test watcher. Send me the first failure with the command that produced it.

![Native Codex shows valid and invalid prices beside Git history and nine tests](./docs/images/real-panes.gif)

_Split the terminal, drag Git above the tests and expand the log. Sped up._

### Native Mac app

Fox-App is a native app for the Mac, written in Swift. It connects to Fox on another computer, where your agents run. It is in testing on TestFlight, and there is no public test link yet. Fox 2 beta 7 stays the full app and [the download](#install-beta-7).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/images/mac-window-dark-1920.webp">
  <img alt="A chat about an invoice total in Fox-App. The agent changed two files, ran the tests and asks to run a git commit." src="./docs/images/mac-window-light-1920.webp">
</picture>

_An invoice chat in Fox-App, with sample data._

What works today:

- **Connect with a link.** In Fox on the other computer, open **Settings → Sharing & access** and create a pairing link. Paste it into Fox-App.
- **Your computers in one window.** One list shows the chats of all connected computers, and **Needs you** collects their questions and requests. When a computer goes offline, you can still read the chats you had open.
- **Chats and terminals together.** Put a chat beside a terminal or a chat from another computer. Drag a tab or a chat from the list to the side of a pane to split it.
- **Clear requests.** A request shows the exact command in colour and the folder it runs in. Choose **Decline** or **Approve**, or write a message to send the agent another way.
- **Looks.** Go from the standard look to a full terminal look with a fixed-width font and prompt signs.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/images/mac-computers-dark-1440.webp">
  <img alt="The chat list in Fox-App. Two of the chats carry a small mark with the letter L, because they run on the computer Laptop." src="./docs/images/mac-computers-light-1440.webp">
</picture>

_Chats of two computers. The mark L stands for Laptop._

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/images/mac-request-dark-1440.webp">
  <img alt="A card says that Codex wants to run a command. It shows the git commit command in colour, the folder invoices, and the buttons Decline and Approve." src="./docs/images/mac-request-light-1440.webp">
</picture>

_A request to run a command._

### Computer control

On macOS 14 or later, open **Settings → Computer control** and grant the requested permissions. Set the chat to **Full access**. When an app exposes its accessibility controls, Fox can read fields and press buttons directly. Move the pointer to pause or click **Stop**. [Setup guide](./docs/user/computer-control.md)

> Put the parts for a studio PC in the cart. Check that they fit the case, show me the total and stop before checkout.

<details>
<summary>Watch Fox shop for parts and fill a Mac form</summary>

![An agent finds eight PC parts in the built-in browser and stops at the Amazon cart](./docs/images/fox-demo-shopping.gif)

_Sped-up recording. The original shopping trip took about three minutes. The cart came to $2,026.86. The agent stayed signed out and bought nothing._

<img src="./docs/images/fox-demo-form.gif" alt="Fox fills ten fields, selects three options and a seat, then submits a sample trip request" width="480">

_Real-time recording in our sample Mac app. Filling the form took one second._

</details>

### Preview

Open the [browser](./docs/user/browser.md) beside the chat. Pick an element on the page and send it with your message so the agent knows which button you mean.

> Make this button easier to tap on a phone. Check the page at 390 pixels wide and again on desktop.

[See the checkout example](#check-the-checkout-button-on-a-phone).

### Data work

Open a spreadsheet or notebook beside the conversation. Ask for an interactive chart in chat, then check a few points against the original file.

> Chart weekly harvest counts from harvest.csv. Let me switch crops and inspect the rows behind each point.

![The weekly basil harvest rises from 21 bunches in week one to 36 in week four](./docs/images/real-data.gif)

_An agent turns harvest.csv into a chart. Switch crops to compare weekly counts. Sped up._

### Recursive learning and self-improvement

Turn on learning in **Settings → Learning**. While your Mac is idle and plugged in, Fox can turn a failed check into a short rule for later chats that name the check.

Choose **Use it** before agents get the rule. Fox compares results with and without it and can turn it off if the check fails more often with it. **Undo** removes the rule and its copy in FoxDB.

> Run the web tests. If the command can’t find any tests, check which directory the project expects and try again there.

Use `fox-app learning try` to test a rule with Codex before deciding whether to use it.

### Race

Type `/race` to give up to four agents the same job on separate branches. Compare their tests and diffs, try each result and keep one.

> Build a game where a fox jumps through gaps. Use one key to jump. Include an autoplay mode so I can watch the games side by side.

![Three fox games playing side by side in the browser next to the race results](./docs/images/fox-demo-race.gif)

_Recording of the finished games playing themselves. All three passed the tests._

### Phone

Open a [pairing link](./docs/user/remote-access.md#pair-over-a-lan-or-private-network) in your phone browser over a LAN or private network. Keep the Mac awake. It runs the agent while you read, reply or start another task.

> Run the invoice tests on both fixes. Ask before keeping a branch, then continue the overnight queue. Leave the failing cases in this chat.

<img alt="A phone-width browser shows which invoice fix the team kept" src="./docs/images/real-phone.webp" width="360">

_A chat and its test results fit a 400-pixel mobile browser._

The iPhone app, [Fox-App](https://apps.apple.com/us/app/fox-app/id6853908907), is free in the App Store. It connects to Fox on your computer. On the Mac, see [Fox-App](#native-mac-app).

### Looks

Pick Standard, Monospace or Terminal in **Settings → Appearance**. Choose a theme and [how much detail to show](./docs/user/appearance.md). Try the same request in each look.

> Summarize the last change in two lines. Include the command you ran to verify it.

![One chat shown in Fox, Tokyo Night, Synthwave, Paper and Hacker themes, ending in the Terminal look](./docs/images/fox-looks.gif)

_Recording, sped up._

### Fox for companies

Use a [managed policy](./docs/user/managed-policy.md) to set defaults, lock settings and limit providers, permissions or remote access. The server applies the policy to all connected clients. Keep secrets out of the policy file. Local users can read it.

> Draft a desktop-only policy for our Macs. Show me how to validate it and check which settings it locks. Leave the installed policy alone.

![Illustration of a desktop-only policy on three Macs](./docs/images/scene-policy-poster.webp)

## Help test or build Fox

We are looking for people who use Claude Code, Codex or another agent a lot.

- **Test it.** [Install beta 7](#install-beta-7), use it for real work and [tell us what broke](https://github.com/ManavA/fox-app/issues). Confusing screens count too.
- **Build it.** Pick an [open issue](https://github.com/ManavA/fox-app/issues) or open one that says what you want to work on. Read [CONTRIBUTING.md](./CONTRIBUTING.md) first.

Fox is free and uses the [MIT licence](./LICENSE). [fox-dev](https://github.com/ManavA/fox-dev) and [FoxDB](https://github.com/ManavA/fox-db) are open source too.

## New in beta 7

- **Commander.** Describe work in a chat and get a plan you can read, approve and run again, also across projects.
- **Bots.** Save a helper with a role, a permission and routines of its own. New bots start supervised.
- **Needs your attention.** Questions and requests from all chats stand in one place.
- **Stop and continue.** Stop the work in your chats and continue it later.
- **Saved prompts and scheduled checks.** Reuse a message with blanks. Run a task only when its check finds something new.
- **Linux.** The desktop app is here as an AppImage and a Debian package.

[Everything new in beta 7](./docs/releases/2.0.0-beta.7.md)

## Install beta 7

Fox 2 beta 7 is free. On a Mac it requires Apple silicon and macOS 13 or later. Computer control needs macOS 14 or later. For Linux, see [below](#linux).

1. Download [Fox-2.0.0-beta.7-arm64.dmg](https://github.com/ManavA/fox-app/releases/download/v2.0.0-beta.7/Fox-2.0.0-beta.7-arm64.dmg).
2. Open the DMG and drag Fox to **Applications**. If you have an older Fox, let agents and terminals finish and quit it first, then replace the old copy. Your chats, settings and memory stay. Beta 6 can also update itself under **Settings → About**.
3. Open Fox. Setup finds installed agents. For Codex or Claude Code, choose **Set up** to install the CLI and sign in with your existing subscription. Neither requires an API key for this. Without an account, let Fox install OpenCode and start with its free models. Some of them may learn from what you send, so do not use them for private code.
4. Click **Add project**, select a folder and start a chat. Try “Where does this app start, and how do I run its tests? Leave the files unchanged.”

Open Fox from **Applications** for future automatic updates. Fox downloads them in the background and installs them while you are away, when you quit, or after at most a day. It never ends a running turn for an update.

### Linux

For x64 computers. Download new versions from the release page.

- **AppImage:** download [Fox-x86_64.AppImage](https://github.com/ManavA/fox-app/releases/download/v2.0.0-beta.7/Fox-x86_64.AppImage), run `chmod +x Fox-x86_64.AppImage` and open it.
- **Debian and Ubuntu:** download [Fox-2.0.0-beta.7-amd64.deb](https://github.com/ManavA/fox-app/releases/download/v2.0.0-beta.7/Fox-2.0.0-beta.7-amd64.deb) and run `sudo apt install ./Fox-2.0.0-beta.7-amd64.deb`. It needs glibc 2.39 or later, for example Ubuntu 24.04.

[Release notes](./docs/releases/2.0.0-beta.7.md) · [Installation guide](./docs/user/install.md)

## Supported agents

Fox has built-in support for Claude Code, Codex, OpenCode, Google Antigravity (Gemini), Grok Build, GitHub Copilot, Muse Code, Kiro, Pi and fx. It also runs DeepSeek Harness and other agents that speak the [Agent Client Protocol](./docs/user/providers-acp.md). DeepSeek and OpenRouter models can run [inside Claude Code](./docs/user/providers-claude.md#openrouter-and-deepseek) too.

**DeepSeek has two routes.** Choose DeepSeek Harness in **Add provider** for its own agent. To keep Claude Code’s tools, choose DeepSeek or OpenRouter, supply a key and select the models. OpenRouter also supports sign-in. The model provider bills the usage. This route requires Claude Code 2.1.222 or later and does not require a Claude account.

![Add provider shows Grok Build, Muse Code, Pi, Kiro, DeepSeek Harness and other choices](./docs/images/real-providers.gif)

_Select Muse Code, then DeepSeek Harness. Browse more agents in the ACP Registry. Sped up._

Choose providers on the machine running the agent in **Settings → Providers**. You can change model or provider mid-chat. Each provider has its own account requirements and charges.

<details>
<summary>Set up each agent</summary>

| Agent and guide                                                       | Setup and capabilities                                                                                                                         |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| [Codex](./docs/user/providers-codex.md)                               | Welcome **Set up** or `codex login`. Reasoning levels and image generation on supported models.                                                |
| [Claude Code](./docs/user/providers-claude.md)                        | Welcome **Set up** or `claude auth login`. MCP sign-in and Claude in Chrome.                                                                   |
| [OpenCode](./docs/user/providers-opencode.md)                         | Welcome **Set up**, no account needed for the free models. Local CLI or an external OpenCode server.                                           |
| [Antigravity](./docs/user/providers-antigravity.md)                   | Welcome **Set up**, then sign in with Google. Gemini models over ACP with a separate Fox sign-in.                                              |
| [GitHub Copilot](./docs/user/providers-copilot.md)                    | Install the Copilot CLI and sign in through Fox. Account models and project agents from `.github/agents`.                                      |
| [Grok Build](./docs/user/providers-grok.md)                           | **Sign in** on Welcome or in Settings. Image attachments and mid-turn text steering.                                                           |
| [Kiro](./docs/user/providers-kiro.md)                                 | Install the CLI and run `kiro-cli login`. Reasoning on supported models. No Auto or Auto-accept edits.                                         |
| [Pi](./docs/user/providers-pi.md)                                     | Install Pi 0.84.3 or later with Node.js 22.19 or later, then run `pi` and use `/login`. Delegated child threads. Auto behaves like Supervised. |
| [Muse Code](./docs/user/providers-muse.md)                            | Install Muse Code and run `muse login`. Supervised, Auto review and Full access.                                                               |
| [fx](./docs/user/providers-fx.md)                                     | Install fx and run `fx login`. Multiple model backends, skills and MCP.                                                                        |
| [DeepSeek Harness and other ACP agents](./docs/user/providers-acp.md) | **Add provider → More agents**. ACP v2 preview where supported, with v1 fallback.                                                              |

</details>

## Decision engine

A swarm makes many small choices. Does this worker need you, or did it only report? Which saved note belongs to this task? What should a reviewer check first? A full agent turn is too slow for that.

The engine gets the situation and a short list of allowed answers. Fixed rules go first. If they leave the choice open, a local decision model can pick an answer and say how sure it is. If it is unsure, the question goes to the agent or to you. Fox turns a model on for a kind of choice only if it clearly beats the built-in rules on that computer. Fox is an agent multiplexer and swarm coordinator. It never routes your chats to models or providers, and the decision engine never decides to delete, send, buy or approve.

PPLX Decider Flash is the recommended model for small choices. On 2026-12-30, we ran it and Clef-Flash on an NVIDIA RTX 4070 Ti SUPER using the same 198 cases. We wrote the cases ourselves. PPLX Decider Flash chose correctly in 184 cases, took about 40 ms per answer and used 4 GB of graphics memory. Clef-Flash chose correctly in 177 cases, took about 60 ms per answer and used 6.2 GB of graphics memory. The difference in correct answers was small.

## Local models

Connect Ollama or LM Studio as a [text generator](./docs/user/text-generation.md) for chat titles and commit messages. You can also use [dictation](./docs/user/voice-input.md) and have replies read aloud.

A local model can suggest edits to skills you’ve saved. If you enable testing, Codex compares results with and without the change on past work or faults Fox adds for the trial. Fox shows what changed and what the trial measured. You can use the edit and undo it later. Learning rules from failed checks requires no local model.

Open **Settings → Local models** to see the models Fox can download, with each model’s job, size and licence. **Try on this Mac** or **Try on this computer** compares the model with the built-in rules. Fox turns it on for a kind of choice only if it clearly beats those rules on that computer.

We ran the recommended model on a Mac with an M4 Max and on Linux with an NVIDIA card, which needs driver 580 or newer. It gave the same number of correct answers on both: 184 of 198. Linux with AMD graphics is built in but not tested yet.

Perplexity’s PPLX Decider Flash is the first choice for small decisions. It has 4 billion parameters and uses the Apache 2.0 licence. The download is 3.8 GB. It uses about 4.5 GB of graphics memory or Mac memory. Fox starts it only when about 6.3 GB are free.

| Model                            | Job                             | Download | Memory, estimated |
| -------------------------------- | ------------------------------- | -------: | ----------------: |
| PPLX Decider Flash by Perplexity | Recommended for small choices   |  3.82 GB |       4.5 GB free |
| Clef-Flash by Cloudflare         | Small choices                   |   6.7 GB |             10 GB |
| Clef by Cloudflare               | Small choices, larger computers |  19.5 GB |             26 GB |
| Clef-2 by Cloudflare             | Small choices, larger computers |    33 GB |             43 GB |
| Qwen3.5-4B                       | Titles and commit messages      |     3 GB |            5.3 GB |

## How Fox uses tokens

A caller lookup can return a handful of file names and lines. An agent can read those sections instead of sending every matching file to its model. Fox can also read accessible controls without asking the model to inspect a screenshot at every step.

**In our tests with real agents, we haven’t seen a clear token saving yet.** The large savings in the [FoxDB comparison](https://github.com/ManavA/fox-db/blob/main/docs/benchmarks.md#versus-grepread-and-caller-recall-021) are estimates for single lookups compared with reading whole files. An agent may still open those files, run tests and read the output.

## Keys

In **Settings → Keyboard shortcuts**, choose `Ctrl+B` or `Ctrl+Space` as the terminal prefix. It starts off. Press the prefix and pause for hints, or press it twice to send it through to the running program.

<details>
<summary>Keys to press after the terminal prefix</summary>

| Key                              | Action                           |
| -------------------------------- | -------------------------------- |
| `s` or `%`                       | Split right                      |
| `"`                              | Split down                       |
| Arrow keys or `h`, `j`, `k`, `l` | Focus the pane in that direction |
| `z`                              | Toggle pane zoom                 |
| `p` or `n`                       | Move to the previous or next tab |
| `1` through `9`                  | Jump to a tab                    |
| `?`                              | Show available keys              |

[All keybindings](./docs/user/keybindings.md)

</details>

## Commands

Run these in a Fox terminal in a **Full access** chat. The first command opens a second pane and saves its ID in a shell variable. Wait for Codex to show its prompt before sending the review.

```sh
reviewer=$(fox-app terminal open --split right --name Review -- codex)
```

```sh
fox-app terminal send "$reviewer" "Review the diff. Report regressions only." --enter
fox-app terminal wait "$reviewer" --for needs-you,done,failed,exit --timeout 10m
fox-app terminal read "$reviewer" --lines 40
```

Use `fox-app terminal list` to find existing panes, `fox-app swarm` to coordinate a group and `fox-app status` to check how devices can reach the host. See the [CLI reference](./docs/user/cli.md) and [examples for agents](./FOR-AGENTS.md).

## Settings

- **Providers** controls which agents are available. [fox-dev](https://github.com/ManavA/fox-dev) gives them a shared process for planning, testing, review and verification. Start with `/fox-dev:shape` in Claude Code or `$fox-dev:shape` in Codex.
- **General → When you quit Fox → Keep working** leaves the [background service](./docs/user/background-service.md) running so agents and terminals can continue.
- **Labs → Workflows** enables [workflows](./docs/user/workflows.md) with steps and approvals. For one recurring prompt, use a scheduled task.
- [Project settings](./docs/user/project-settings.md) let you override defaults for one project.

## Privacy

Fox stores app data and the FoxDB index on the host. Hosted agents send prompts and project context to their model providers. Connecting a local model for titles leaves your coding agent’s provider unchanged.

Fox ships without a product telemetry collector. Usage events, automatic error reports and feedback stay local unless an administrator configures a collector and the [telemetry settings](./docs/user/telemetry.md) allow sending.

Choose [Supervised](./docs/user/permission-modes.md) to review commands and file changes. **[Super agent mode](./docs/user/super-agent-mode.md) gives agents every permission you gave Fox and approves requests without asking again.** It starts off. Use it only with projects and pages you trust.

## Beta limits

- The Mac app requires Apple silicon. The Linux packages are for x64.
- Phone pairing has yet to be tested on a physical phone. The phone browser shows one terminal at a time and does not accept pasted files in a terminal.
- The encrypted relay at `relay.foxapp.us` is by invitation.
- Computer control stops when you quit Fox, even if agents keep working.
- Chat and agent terminal resume depend on what each program saves. To keep a shell running through an update or crash, turn on **Settings → Maintenance → Keep terminals running when Fox restarts** before opening it.

## How Fox is built

The Mac app bundles a Node.js server. The desktop and browser clients connect to it over WebSocket. The server runs agents and tools on the project host. A paired phone can disconnect without interrupting a job.

```text
 Mac app          Phone browser
    |                   |
    +---------+---------+
              |
       Fox server on host
              |
              ├── Agent CLI
              │     └── Model provider
              ├── Git and worktrees
              ├── FoxDB graph and memory
              ├── Terminals and preview
              └── Mac controls
```

## Development

Install [Vite+](https://viteplus.dev/guide/) for the project’s pinned Node.js version. Clone the [Fox repository](https://github.com/ManavA/fox-app) and start the desktop app.

```sh
git clone https://github.com/ManavA/fox-app.git
cd fox-app
vp i
vp run dev:desktop
```

Use `vp run build:desktop` to build it. See the [development runbook](./docs/operations/00_development.md) and [Mac packaging guide](./docs/operations/03_release.md#fox-for-mac).

## Questions and answers

**How do I find an agent waiting for me?** Open **Needs you** in the sidebar. The menu bar counts waiting agents even while you use another app. If a paired computer allows it, you can answer a worker from the computer that started it.

**Can I use Fox tools from another agent?** Yes. [Connect over MCP](./docs/user/outside-agents.md) or use the CLI. FoxDB and fox-dev also work independently. FoxDB runs on macOS and Linux.

**What happens if I quit during computer control?** If an agent is controlling your Mac, Fox asks before quitting. Choose **Keep working** to let agents continue in the background. They lose computer control until you reopen Fox.

**Where do I report a problem?** Check [diagnostics](./docs/user/diagnostics.md) and [search or open an issue](https://github.com/ManavA/fox-app/issues). Remove private project details before posting.

## Credits

Fox began as a fork of [T3 Code](https://github.com/pingdotgg/t3code) by T3 Tools, Inc. T3 Code supplies the multi-provider chat, Git worktrees and review tools, built-in browser, interactive replies, remote access, scheduled tasks and workflows. Fox is an independent project.

## Licence

Fox is open source under the [MIT licence](./LICENSE). See the [notices](./NOTICE) and [upstream trademark policy](./TRADEMARK.md).
