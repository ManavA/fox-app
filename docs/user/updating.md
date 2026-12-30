# Updating Fox

Starting with Fox 2 beta 5 on Mac, Fox looks for a new version when it starts and every hour, and downloads it in the background. When it is ready, an update button shows at the bottom of the sidebar. Choose it to restart into the new version. Your chats and settings stay.

**Settings → About** has a switch for **Automatic updates**. With it off, Fox looks only when you choose **Check for Updates**. Fox does not download by itself on a connection that your system marks as metered.

**Beta versions** in the same place gives you new versions early. It is on if you have used a beta, and stays on when a stable version comes out. Turn it off to wait for the next stable version. Fox never goes back to an older version.

Fox installs an update only if the download is complete and unchanged, holds the version that the release names, and comes from the same developer as your copy. If a download fails, Fox tries again after 1 hour, then after longer and longer waits of up to 3 days. **Check for Updates** tries at once.

"Move Fox to Applications to update" means that Fox runs from the disk image or from a folder it cannot write to. Nothing was stopped. Move Fox to Applications, open it there, and update again.

## Updating from the public beta 2

Beta 2 needs one manual update. Download the disk image from [Fox Releases](https://github.com/ManavA/fox-app/releases), quit Fox, and replace it in Applications. Then open Fox from Applications for future updates.

## Linux

Fox does not update itself on Linux. It looks for a new version when it starts and every hour, and shows a button that opens the release page. Download the new AppImage or `.deb` there and replace your copy. Fox downloads and installs nothing by itself. Turn off **Settings → About → Look for new versions** to look only when you choose **Check for Updates**.

A release without a Linux package is not announced. If an administrator set an update source for your computer, or your distribution packages Fox, update through them.

## Updating from an older version

Back up your Fox data folder before updating. The new server can migrate the database when it starts. See [Chat migration](./thread-migration.md).

<a id="update-refused-old-service-launcher"></a>

## Existing background services

If an earlier installation runs a background service, stop that service from its host before replacing the app. Use the command from its installer and the same data folder. Start the new Fox app to open that folder. See [Background service](./background-service.md).

## Updates wait for your agents

When you choose to install a downloaded update, Fox waits for work that a restart would interrupt. A terminal that has been idle at an empty prompt for 5 minutes does not hold it up; it [keeps running or opens again](./terminal.md#after-a-restart) in the same folder with its text. **Settings → About** and **Settings → Environments** show what it waits for, with **Update now** to restart at once. Work that Fox cannot keep running may stop. After a day, the same line also shows at the bottom of the sidebar.

A machine that still runs an older version of Fox cannot wait: updating it stops its agents. A background service from an older version switches only when you choose **Update now**.

Provider updates are separate. Open **Settings → Providers**, select a provider, and use **Update** when available.

## Continue chats after restarts

**Settings → Maintenance → Continue chats after restarts** lets supported active chats resume in the same conversation once Fox starts again. Background commands that the restart ended may need to be started again.

A chat that was working and did not continue by itself says "Fox restarted while this was running." **Continue** lets the agent go on in the same conversation. It is told to check whether its last command finished before it repeats it. For an agent that cannot reopen its conversation, **Send again** puts your last message back in the text field, and you send it. A chat you had stopped, settled or archived shows nothing.
