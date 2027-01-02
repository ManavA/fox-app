# Bots

A Bot is a saved helper. It has a name, a role, one agent with its model, a permission, a project, notes, routines and one lasting chat. It runs on your computer with the agents you already use.

## Make a Bot

1. Press **⌘K** (Ctrl+K) and choose **Make a Bot**. When you already have a Bot, the **+** beside **Bots** in the sidebar does the same.
2. Write a sentence, such as "Every weekday at 9, tell me what changed in Shop", and press **Next**. Or take one of these: **Pull request reviewer**, **Dependency keeper**, **Morning summary**, **Researcher**. Each of them only reports.
3. Check the role, the agent, the permission, the project and the routine.
4. Press **Make**.

Fox reads the time, the project and the work from the sentence without an agent, so check the form. A new Bot is **Supervised**, and its routine is off.

## Talk to it

Bots stand in the sidebar above your chats, with Commander first. Click one to open its lasting chat. Its role and notes go with each message. In a new chat, the model picker lists your Bots above the models: what you already wrote or attached moves to the Bot's chat. When that chat holds a message that you have not sent, yours stays in the new chat and Fox says so.

**Bot settings** above the message field opens its page. Its agent and its permission are changed there and not in the chat. When the Bot works, stop it before you change one of these two. A Bot stays in its project. To work in another one, make another Bot.

## Routines

A routine is work that the Bot repeats:

| When                         | What starts it                                                                       |
| ---------------------------- | ------------------------------------------------------------------------------------ |
| At a time                    | The days and the time you choose                                                     |
| After a new commit           | A new commit on a branch, pushed to `origin` or in the project folder                |
| After a pull request changes | A new pull request, or a new commit in an open one. This needs GitHub's `gh` command |

Fox looks for commits and pull requests every five minutes without an agent. The first look only remembers what is there. An agent starts when something is new, and it gets the commit and pull request numbers alone, not their titles or messages. Fox sees the newest 1,000 open pull requests. When the branch does not exist, the routine says so.

Each routine has a chat of its own, and each run begins without the earlier ones. What the Bot must know the next time goes into its notes.

**Try once** runs a routine now. A Supervised Bot may wait for your answer at its first command, and trying it shows you that. Then turn the routine on.

## Limits and reasons

A new Bot has at most 4 routine runs a day and 30 minutes for each. Change both on its page. The time covers the run and the helpers it started, also after a helper reports back. Time in which it waits for you does not count. There is no limit on tokens. What you start with **Try once** counts as a run of the day, but the limit does not stop it.

The page shows the last seven days: runs, minutes and tokens, and money where the agent tells it. "More than" means that some runs did not tell their tokens.

Under each routine you see what came of the last time. When a run did not start, it says why: the Bot was paused, the run before was not finished, the runs of this day are used up, or there was nothing to do.

Fox must run on the computer. The window can be closed when Fox runs in the [background](./background-service.md). While the computer is off, nothing runs.

## Notes

Each Bot has one page of notes, up to about 3,000 letters. You write there, and the Bot can add short facts. Each of those has its source and date. It shows above the message field of the chat it came from and on the Bot's page, with **Undo**. What the Bot adds while you edit its page stays when you save. Notes that you save in [Memory](./memory.md) are shared by all agents and are not part of this page.

## Pause, stop, delete

- **Pause**: no routine starts. You can still write to the Bot.
- **Stop**: ends what it does now, with the helpers it started.
- **Delete**: removes its role, notes and routines, and puts its chats in the archive. Shared Memory notes stay.

## What only you can do

Only you make a Bot, change its role, agent, permission and routines, turn a routine on, write to it and answer its requests. Fox checks this on the computer, so an agent or another Bot is refused. Scheduled tasks and goals do not send to a Bot's chat: add a routine instead. A Bot itself starts no scheduled tasks, goals, workflows or copies of its chat, so its work stays within its limits. Every app may pause and stop a Bot.

An app that Fox does not know, such as one connected with a command, shows **Ask** once. Then choose **Allow** in the Fox window on the computer itself. This is the same permission that [Plans](./plans.md) need.

[Super agent mode](./super-agent-mode.md) does not change a Bot's permission. A Bot gets **Full access** only when you choose it on its page. With Full access a Bot can change everything your user account can, also Fox's own data, and its project is then no wall.

## Commander

Commander is the built-in first Bot. It appears with its first use, and a Commander chat you already have becomes it. It starts with the permission your new chats have; change it on its page. Other Bots start with **Supervised**. Commander runs several agents: see [Commander and plans](./plans.md).
