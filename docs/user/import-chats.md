# Import projects and chats

Bring your earlier chats from Codex, Claude Code, ChatGPT and Claude into Fox and continue them with any agent.

Open **Import** from any of these places:

- the **Add project** menu in the sidebar
- the command palette
- the start screen, when you have no projects yet
- **Settings → Projects → Import projects and chats**

Fox copies your chats. It never changes the originals. Imported chats keep their titles and dates and appear in the sidebar under **Done**. The first line of each one says where it came from.

## Codex and Claude Code

Fox reads the chats saved on the computer you import to, including those from the Codex and Claude desktop apps when they are kept in the same folders. Pi sessions are included when Pi is turned on. Only agents that are turned on in **Settings → Agents & accounts** are read.

1. Choose how far back to go: 30 days, 90 days, 1 year or everything.
2. Pick the projects.
3. Select **Import**.

There is no limit on the number of chats. A long history can take several minutes. **Stop** keeps the chats that are already imported, and a later import skips them.

Fox keeps the first request and the newest messages of each chat, up to 200. It leaves out tool activity, images and files. Chats you archived in Codex are left out unless you tick **Include chats archived in Codex**.

## ChatGPT and Claude websites

Fox reads the file that ChatGPT and Claude give you when you ask for your data. It does not sign in to either website.

1. Ask for the export:
   - **ChatGPT**: **Settings → Data controls → Export data**. See [OpenAI's help page](https://help.openai.com/en/articles/7260999-exporting-your-chatgpt-history-and-data).
   - **Claude**: **Settings → Privacy → Export data**. See [Anthropic's help page](https://support.claude.com/en/articles/9450526-export-your-claude-data).
2. Download the file from the email. The link works for 24 hours.
3. In **Import**, choose **ChatGPT or Claude website**, then drop the `.zip` file or the `conversations.json` inside it. If you got several files, choose them all.
4. Search and pick chats, choose a project for them, and select **Import**.

The file is read in the app and is not uploaded. Only the chats you pick are saved in Fox, on the computer you import to.

When the file says which chats belonged to a ChatGPT or Claude project, Fox can give each of those projects its own Fox project. If the file has no name for a project, Fox numbers it. All other chats go into the one project you choose.

Importing the same file again adds nothing. A newer file adds the new messages to chats you already imported. If you continued such a chat in Fox, Fox leaves it alone and adds the website's version once as a separate chat with **(newer version)** in its title.

If you edited a message on the website, only the branch you last had open is imported.

Left out: images, files, voice recordings, the agent's reasoning and its tool activity. Text that was transcribed from voice is kept. In chats with more than 1,000 messages, Fox keeps the first request and the newest messages.

## Disk space

Fox keeps each message several times so that chats open and search quickly, so imported chats take about 15 times the size of their text. About a third of that is freed after a day. Before a large import, Fox shows roughly how much space it needs. It stops while 1 GB is still free and keeps the chats it has imported.

## Continue an imported chat

Open the chat and send a message. The agent receives the earlier messages as background. For a very long chat it receives only the most recent part, but you still see the whole imported chat.
