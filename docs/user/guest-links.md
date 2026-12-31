# Guest links

Share a single chat with a teammate in their browser—no account required. Guests see messages and agent activity stream live, and any message they send waits for your approval before running.

## Prerequisites and sharing

- Enable **Settings → Labs → Guest links** on the host computer (turning it off pauses all active guest links on that computer).
- Link the host to [T3 Connect](./remote-access.md) and keep it online while the guest uses the link.

1. Open the chat's menu (or command palette / mobile long-press) and choose **Share with guest**.
2. Send the copied link to one person (works in one browser and expires after 24 hours).
3. Guest messages appear at the end of the chat (**Request** in the sidebar). Choose **Send** to run as a normal turn (in the chat's current permission mode—review text and files first) or **Dismiss**.

Choose **Stop sharing** in the chat anytime to revoke immediately. To see every chat a computer shares, open **Settings → Sharing & access** and pick the computer (on mobile: **Settings → Computers**, then the computer). **Shared chats** lists each link that has not expired, used or not, with its own **Stop sharing**. Archiving the chat, generating a new link, or unlinking T3 Connect also ends the link.

## What guests can see and attach

- **Visible**: Chat messages, files, agent replies, images, reasoning, plans, questions, and command output. Anything the agent printed is visible—only share chats you're comfortable exposing.
- **Restricted**: No diffs, file browser, model switching, forking, reverting, or answering approvals/questions.
- **Attachments**: Up to 4 files (10 MB total) per message (PNG, JPEG, GIF, WebP images + other files), up to 20 MB total across pending unapproved messages. Dismissing or ending the link deletes pending files.
