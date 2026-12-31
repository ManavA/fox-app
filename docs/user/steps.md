# Go through the steps

An agent can run fifty commands and edits within one turn. Fox saves the files after each of them, so you can see where it went wrong and go on from there.

## Open the steps

Point at a reply and choose **Go through the steps**, press `mod+alt+s` for the latest turn, or search for it in the command palette. On a phone, the button is below the reply.

- Drag the bar, or use the arrow keys, `Home` and `End`. The chat scrolls along.
- A red mark is a step that failed. A yellow mark is a step that cannot be taken back, such as a push or a sent message. Fox knows the common commands for this, not every one.
- **Play** goes through the steps as they happened, at 1, 4 or 16 times the speed. Waits longer than ten seconds are cut.
- The number of added and removed lines opens the changes of that step. Switch to **Since the turn began** for everything up to there, or open the whole file as it was.
- `Esc` closes the bar.

## Start again from a step

Choose **Start again from here** and write what to do differently. Fox opens a new chat in its own folder copy with the files of that step. The old chat and its files stay as they are.

Earlier turns come along. No agent can continue from the middle of a turn, so for this turn the new chat starts with a short summary of what was asked, said and done up to the step. You can pick another agent, or **Race a second agent** to compare two results.

## Find the step that broke it

Choose **Find the step that broke it** and enter a command that fails when something is broken, such as `npm test`. Fox runs it on saved files in a temporary folder copy and halves the range each time. 64 steps take about eight runs. You can stop at any time.

- The command runs on the computer of the chat, with your rights. Each run may take ten minutes.
- An exit code of 125 means "cannot be judged here", and Fox goes around that step.
- Fox copies `node_modules`, `.venv`, `venv` and `vendor` into the temporary folder copy. Other ignored files, such as `.env`, are not there.
- On Windows, installed packages are not copied.

## What is saved

Fox saves files after a step, in the background, and never makes the agent or your next message wait. When another part of Fox needs the folder, or saving takes longer than thirty seconds, the step has no files of its own and the bar says so. Steps that end close together share one snapshot. Your branch, index and stash are not touched.

- Only in a Git repository, and only its main folder in a project with several repositories. Ignored files are not saved.
- A step that adds more than 64 MB is not saved.
- Up to 200 snapshots per turn, 1,000 per chat and 512 MB per chat. Older ones are thinned out. After 14 days without work, a turn keeps its start and its first and last step.
- Someone else's edits in the same folder count toward the step that ended next.

Fox counts how often you use this, on your computer only.
