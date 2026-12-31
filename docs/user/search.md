# Find and do anything

Press `Cmd+K` on macOS or `Ctrl+K` elsewhere, or tap the search button on a phone. Say what you want, look at the first row, and press `Enter` to do it. Common words, word forms and small typing errors work. If the row is not what you meant, try another word or choose **Show all results**.

| You type                                   | What the first row does                                      |
| ------------------------------------------ | ------------------------------------------------------------ |
| sound off                                  | Takes the sound from notifications                           |
| make text bigger                           | Makes the text one step larger; press `Enter` again for more |
| which chat fixed the rounding of invoices  | Opens the chat at that message                               |
| where do we retry payments                 | Opens the code at that line                                  |
| what did we decide about the export format | Opens the saved note                                         |
| three agents on the login bug              | Fills a new chat and lets you choose three agents            |
| stop everything                            | Asks, then stops every running agent                         |

Each row names its source: a setting, chat, file, code, note, terminal, page, skill, task or action. The list has at most eight rows. **Show all results** opens the longer lists.

- **Settings** change in their row, and the row says what `Enter` will do, such as **Turn off**. When the match is uncertain, `Enter` opens the setting and changes nothing.
- **Tasks** only fill the message field. You send them.
- **Stop, delete and restart** always ask first and name the chat.
- What you pick for some words comes first the next time you use those words. This stays on your computer. Choose **Forget search picks** to clear it.
- An empty field shows up to five things for now: chats that need you, a failed check and your last chats. Type `>` to list every action.

## What it can find

Settings, actions, chat names, terminals and open pages need no network. Messages, code and notes come from each connected computer a moment later. Once you move in the list, rows keep their places.

When the local decision model is on and running, it also moves likely rows up after a short pause. A change that it found, and your words did not, asks first or only opens the setting.

Code and notes need [FoxDB](https://github.com/ManavA/foxdb) and an open project. Notes cover the 100 newest of the project. "The failing test" is a test that failed in the last test run of the open chat.

The phone field finds actions, chats, messages, projects and terminals. Settings in their row, code, notes and remembered picks are on the computer only.

A computer with an older Fox still finds messages, but only those that hold every word.
