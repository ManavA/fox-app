# Updating Fox

Fox looks for a new version when it starts and every hour, and downloads it in the background. When it is ready, an update button shows at the bottom of the sidebar. Choose it to restart into the new version. Your threads and settings stay.

**Settings → About** has a switch for **Automatic updates**. With it off, Fox looks only when you choose **Check for Updates**. Fox does not download by itself on a connection that your system marks as metered.

**Beta versions** in the same place gives you new versions early. It is on if you have used a beta, and stays on when a stable version comes out. Turn it off to wait for the next stable version. Fox never goes back to an older version.

Fox installs an update only if the download is complete and unchanged. On a Mac, it must also come from the same developer as your copy.

## Fox 2 beta 3 and older

These versions cannot update themselves. Once, download the disk image from [Fox Releases](https://github.com/ManavA/fox-app/releases), quit Fox, and replace it in Applications. Then open the new copy from Applications: macOS does not let an app update itself from a disk image or the Downloads folder.

## Linux

The AppImage updates itself. A copy that you installed from the `.deb` asks for your password before it installs an update. Either works only when the release has a Linux package; otherwise Fox reports that it is up to date.

## Updating from an older version

Back up your Fox data folder before updating. The new server can migrate the database when it starts. See [Thread migration](./thread-migration.md).

<a id="update-refused-old-service-launcher"></a>

## Existing background services

If an earlier installation runs a background service, stop that service from its host before replacing the app. Use the command from its installer and the same data folder. Start the new Fox app to open that folder. See [Background service](./background-service.md).

## Updates wait for your agents

An update never stops running agents or terminals. Fox downloads it, then restarts once nothing runs. A terminal that has been idle at an empty prompt for 5 minutes does not hold it up; it [opens again](./terminal.md#after-a-restart) in the same folder with its text. **Settings → About** and **Settings → Environments** show what it waits for, with **Update now** to stop that work and restart at once. After a day, the same line also shows at the bottom of the sidebar.

A machine that still runs an older version of Fox cannot wait: updating it stops its agents. A background service from an older version switches only when you choose **Update now**.

Provider updates are separate. Open **Settings → Providers**, select a provider, and use **Update** when available.

## Continue threads after restarts

**Settings → Maintenance → Continue threads after restarts** lets supported active threads continue once Fox starts again.

A chat that was working and did not continue by itself says "Fox restarted while this was running." **Continue** lets the agent go on in the same conversation. It is told to check whether its last command finished before it repeats it. For an agent that cannot reopen its conversation, **Send again** puts your last message back in the text field, and you send it. A chat you had stopped, settled or archived shows nothing.
