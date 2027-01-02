# Commander and plans

Commander runs several agents for you. For one task in one project, use a normal chat.

## Several agents

1. Press **⌘K** (Ctrl+K) and choose **Open Commander**, or press **Commander** on the Workflows page.
2. Write what you want after the text that is already in the message field. For example: "Have two agents review shop and compare."

Fox starts the work at once and turns on Workflows by itself, unless your administrator turned them off. A new Commander chat has the permission your new chats have.

- With **Full access**, Fox starts without a question. In the other modes the plan waits for your yes on its card.
- A step never gets more rights than the Commander chat, and never more than your administrator allows.
- To look first, write "plan only" or "do not start yet".
- Later steps start after the results of earlier steps are checked. Each agent works in its own copy of the project.
- When all agents have ended, the chat shows one line with links to their chats. Commander then answers with the results.

## Carry a change into other projects

A plan can also carry a change into your other projects. When a branch gets new commits, an agent updates each project you chose, in a folder copy of its own. Fox then runs that project's checks on the agent's commit. You look at the results and add them yourself.

1. Open Commander. Pick the agent that writes the plan.
2. Say what should happen, and that you want the plan first, such as "when main of the price library changes, bring the shop and the billing app to the new version".
3. The plan shows as a card above the message field. It names the branch, the task, the projects with their folders and check commands, the agent with its options, and the limits. Your yes covers exactly this. When a project gets another folder later, Fox does not work there. Press **Turn on** again: the card then shows the new folder, and your next yes covers it.
4. Press **Try once**. Fox uses the last change of the branch and works in copies only.
5. Press **Turn on** when you like the result. Only commits that come after this start a run.

In a repository with several projects, only changes in the folder of the first project count, also for **Try once**.

**Change** puts a request into the message field. A changed plan is a new version. The version you turned on goes on until you turn on the new one. The new one then goes on from the same commit, so nothing between them is lost. A run of the old version stops, and the new version does its work. Turning a plan off and on again starts from now.

You need Workflows for this. The card offers to turn them on.

## Read the results

| Result                                                  | What it means                                                                           |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Checks passed                                           | The checks ended without an error, in a clean copy at the agent's commit                |
| Checks passed, but tests or check settings were changed | The same, and the agent changed what is checked. Read these files first                 |
| Checks failed                                           | At least one check failed. Open the project to compare with the check before the change |
| Nothing to change, checks passed                        | The agent changed nothing, and the checks pass on the project as it is                  |
| Not checked                                             | A check could not start or took too long                                                |
| Not finished                                            | The agent stopped, needs you, or left no usable commit                                  |
| Folder not reachable                                    | The project folder was away. While the plan is on, Fox does it later by itself          |

The card shows the newest result of each project.

**Open chat** shows the agent's work in that project. Add the result there. Until you do, the next run gives the agent the same changes again, together with the new ones and the commit of the earlier run. When the agent has nothing to add to that commit, the card shows it again.

A result counts as added when a merge of its commit would change nothing in the project. So it does not matter whether you merge, squash or pick it, or whether its checks passed. When you then change the same lines again yourself, a squashed result can look as if it is not added. The next agent gets its commit and sees that.

Fox calls a file a test or check setting by its name, by what a check command or its `package.json` script names, and by a list of common settings files. A check can depend on other files too, so read what the agent changed before you add it.

## What a plan may do

- Only your own message to Commander, or you on the card, starts a plan. Text from a web page, a file or another agent starts nothing. An agent in another chat can write, change and stop plans, but not start them.
- The Fox window on the computer can approve plans, and so can a device that you connect from **Settings → Connections** there.
- Fox does not know who connected any other app: one from before this version, one from a link that `fox-app serve` or `fox-app pair` printed. An agent can run these commands too. Such an app shows **Ask for permission** on the card. Then open **Workflows** in the Fox window on the computer and choose **Allow**. You do this once for each app. Allow only what you asked for yourself.
- A computer that runs Fox without its window has nobody who can allow an app, so plans cannot be turned on there.
- A plan names its agent and model. "Automatic" is refused.
- Checks get only the usual environment variables, such as `PATH` and `HOME`, and those the plan names.
- Fox compares the branch once a minute, without a model. When a project fails the same way in two of its runs in a row, the plan pauses. Turn it on again to go on with the changes that came since.
- The projects must be on this computer, and Fox must run.

An agent with full access can change anything your user account can, also Fox's own data, and it can start a Fox of its own that looks like the window. Fox refuses approvals from a window whose server was started in an agent's shell, but an agent that hides this on purpose gets through. Give full access only to agents that you trust. If you start the Fox app from an agent's shell yourself, you cannot approve plans in it: start it the usual way.

## From the command line

`fox-app plan list`, `show`, `draft`, `change` and `off`. `fox-app plan draft --help` shows the file format.
