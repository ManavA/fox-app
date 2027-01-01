# Scheduled tasks

A scheduled task sends a prompt to an agent at the times you choose. Open **Scheduled tasks** in the sidebar, or search for "every morning".

## Make a task

1. Choose **New task**. The present project is already selected.
2. Write what the agent should do.
3. Choose the days and the time.
4. Choose the folder: the project folder, or a new folder copy for each run.
5. Save.

Each run is a chat in the sidebar. Fox must run on the computer.

If the computer was asleep at a daily or weekly time, Fox runs the task once, about a minute after it is back. To leave such a time out, choose **Skip** under **If the computer was asleep**. Tasks you made before this choice existed skip until you change them.

## Change, pause or run now

The switch of a task pauses it. Its menu has **Run now** and **Delete**, and a click on the task opens it to change it. The list shows the last run and the next one. **History** in the menu shows the runs before.

## Start a task from another program

A task can start from a web address instead of at a time. It can also have a check that runs before each start; the agent starts only if the check succeeds.

What the check prints goes to the agent with the prompt. Under **Start the agent**, choose **Only when its output changed** to skip runs where the check prints the same as before the last run. **Try the check now** runs it once and shows the result without starting an agent. A check gets no keyboard input and ends after 60 seconds. It gets the usual variables, such as `PATH` and the SSH agent, but no keys or passwords from the environment Fox runs in. Let the check read those from a file. When there is nothing to do, the history shows one quiet line that counts up.
