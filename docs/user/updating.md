# Updating Fox

On desktop, open **Settings**, then **About** to see your version, check status and when Fox last checked. Select **Check now** to look for an update, or **What is new** to open the release notes.

Fox checks when it starts, once an hour, after wake and when the network returns. It downloads updates in the background on unmetered connections. The first time you open a build with automatic installation, Fox lets you know if you previously turned automatic downloads off.

Under **Install updates automatically**, choose **When I am away** to install at a quiet moment after ten minutes without input. The last five of those minutes show as a countdown, which ends when you are back. Choose **When I quit** to install during a quit you confirm. Quiet updates can also run overnight while your computer is awake.

You choose the time during the first day, with **In 1 hour** or **Tonight**. After that, Fox installs the update by itself.

## Updates after the first day

The day starts when Fox first offers you a newer version. A release that follows before you update does not start the day again. After the day, a notice says **Fox must update now**, with **What is new**, **Update now** and a countdown of ten minutes. If your computer slept or Fox was closed, you get the whole ten minutes when you are back. Your settings for automatic installation no longer hold the update back, and Fox downloads it on a metered connection too. The notice says so.

If agents still work, or something else from the list below runs, Fox waits for the first gap for up to an hour after the day. Then it stops the work, installs, and the chats go on with a line that says why. Drafts, tabs, queued messages and the steps of a task you showed Fox are kept.

Fox stays usable if the download or the installation fails. The notice says what went wrong, links to the release page, and Fox tries again by itself. Nothing is required while you are offline, for a release that was withdrawn, or for a version that failed to start twice. The rules of an administrator stay in force.

## What an update waits for

An automatic install never ends a running agent turn, an agent's command, a browser recording, the recording or run of a task you show Fox, the installation or update of an agent, an import of chats, a clone, a Git action such as a commit, push, pull or new pull request, or the script of a settled chat. Steps you have not saved hold it back too. Each of these holds it back for one hour after the first day at most. During the first day it also waits for terminals in use. If the countdown ends while agents work, Fox takes the first gap between turns: new turns wait in their queues, a one minute countdown runs, and the turns start again after the update. A waiting message says "Runs after the update"; choose **Run now, update later** to start it at once. A chat that a running agent wrote to or waits for still starts. After two hours without a gap, waiting messages start by themselves, and Fox looks for a gap again five minutes later. The notice and About say what it waits for, such as "Waits for: Fix login, working for 40 min".

After the first day, these no longer hold an update back: an open terminal, a dev server, a watcher, a chat that waits for your answer, and a paused queue. The update stops programs in terminals. A question that waited for you stays open, and your answer starts the next turn. A request for approval is closed, and the agent can ask again when the chat goes on. The chat says so. A message queued behind either waits until you resume it.

You can still read your chats when Fox is offline. On systems where a package manager owns Fox, install the update through that package manager.

Fox makes a recovery copy of the local database before installing and removes aged copies after a successful startup. If a build repeatedly fails to start and you return to a working version, Fox holds the failed build and shows a recovery message. Previous installers are available from **What is new** on the release page.

**Beta versions** gives you new versions early. It stays on if you have used a beta. Turn it off to wait for the next stable version. Fox never goes back to an older version.

After a failed download, Fox retries after an hour. The wait grows on repeated failures, up to three days. After the first day, Fox tries every hour. **Check now** looks up the current release. If Fox asks you to move it to Applications, move the app there and open it again before updating.

## Managed installations

Administrators can set `limits.updates` in their managed policy. Use `mode: "off"` to disable updates. In `mode: "auto"`, `holdVersion` limits which exact version Fox offers. Set `installWindow` with integer `startHour` and `endHour` from 0 to 23 to allow automatic installation during a local time window. For example, a start of 22 and an end of 6 allows installs overnight, up to 6 a.m. The window applies to automatic installs, including at quit. Its end is exclusive.

## Updating from the public beta 2

Beta 2 needs one manual update. Download the disk image from [Fox Releases](https://github.com/ManavA/fox-app/releases), quit Fox, and replace it in Applications. Then open Fox from Applications for future updates.

## Linux

Fox does not update itself on Linux. It looks for a new version when it starts and every hour, and shows a button that opens the release page. Download the new AppImage or `.deb` there and replace your copy. Fox downloads and installs nothing by itself. A day after it found the version, a notice stays in the window until you have updated. You can hide it for an hour at a time. Open **Settings**, then **About** and select **Check now** to check between scheduled checks.

A release without a Linux package is not announced. If an administrator set an update source for your computer, or your distribution packages Fox, update through them.

## Updating from an older version

When replacing Fox by hand, back up your Fox data folder before updating. The new server can migrate the database when it starts. See [Chat migration](./thread-migration.md).

<a id="update-refused-old-service-launcher"></a>

## Existing background services

If an earlier installation runs a background service, stop that service from its host before replacing the app. Use the command from its installer and the same data folder. Start the new Fox app to open that folder. See [Background service](./background-service.md).

## Updates wait for your agents

When you choose to install a downloaded update, Fox waits for work that a restart would interrupt. A terminal that has been idle at an empty prompt for 5 minutes does not hold it up; it [keeps running or opens again](./terminal.md#after-a-restart) in the same folder with its text. **Settings → About** and **Settings → Computers** show what it waits for, with **Update now** to restart at once. Work that Fox cannot keep running may stop. The sidebar shows the countdown and the work Fox is waiting for.

A computer that still runs an older version of Fox cannot wait: updating it stops its agents. A background service from an older version switches only when you choose **Update now**.

Provider updates are separate. Open **Settings → Agents & accounts**, select a provider, and use **Update** when available.

## Continue chats after restarts

**Settings → Maintenance → Continue chats after restarts** lets supported active chats resume in the same conversation once Fox starts again. Background commands that the restart ended may need to be started again. This also holds after the computer itself restarted: a card then tells you which chats go on. With the setting off, the card asks whether to continue them.

A chat that was working and did not continue by itself says "Fox restarted while this was running." **Continue** lets the agent go on in the same conversation. It is told to check whether its last command finished before it repeats it. For an agent that cannot reopen its conversation, **Send again** puts your last message back in the text field, and you send it. A chat you had stopped, settled or archived shows nothing. A chat that was working through several quick restarts stops and says so, because it may have caused them. **Continue** starts it again.
