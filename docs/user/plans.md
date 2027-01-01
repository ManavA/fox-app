# Plans

A plan carries a change into your other projects. When a branch gets new commits, an agent updates each project you chose, in a folder copy of its own. Fox then runs that project's checks on the agent's commit. You look at the results and add them yourself.

## Make a plan

1. Press **⌘K** (Ctrl+K) and choose **Open Commander**, or press **Commander** on the Workflows page. This opens a chat. Pick the agent that writes the plan.
2. Say what should happen, such as "when main of the price library changes, bring the shop and the billing app to the new version".
3. The plan shows as a card above the message field. It names the branch, the task, the projects with their check commands, the agent and the limits.
4. Press **Try once**. Fox uses the last change of the branch and works in copies only.
5. Press **Turn on** when you like the result. Only commits that come after this start a run.

**Change** puts a request into the message field. A changed plan is a new version. The version you turned on goes on until you turn on the new one.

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
| Folder not reachable                                    | The project folder was away. Fox does this project later, without a new commit          |

**Open chat** shows the agent's work in that project. Add the result there.

## What a plan may do

- Only you can try a plan or turn it on. Agents can write, change and stop plans, but not approve them.
- An app that you connected with a command, such as `fox-app pair`, cannot approve plans, because an agent can run that command too. Use the Fox app on the computer, or connect the device from **Settings → Connections** of an app that can.
- A plan names its agent and model. "Automatic" is refused.
- Checks get only the usual environment variables, such as `PATH` and `HOME`, and those the plan names.
- Fox compares the branch once a minute, without a model. After two runs with the same failure the plan pauses.
- The projects must be on this computer, and Fox must run.

An agent with full access can change anything your user account can, also Fox's own data. Give it that only when you trust it.

## From the command line

`fox-app plan list`, `show`, `draft`, `change` and `off`. `fox-app plan draft --help` shows the file format.
