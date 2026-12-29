# Updating Fox

Download the new disk image from [Fox Releases](https://github.com/ManavA/fox-app/releases). Quit Fox, replace it in Applications, then open the new copy. Your threads and settings are stored outside the app.

## Updating from an older version

Back up your Fox data folder before updating. The new server can migrate the database when it starts. See [Thread migration](./thread-migration.md).

<a id="update-refused-old-service-launcher"></a>

## Existing background services

Fox 2 beta ships as a desktop app with manual updates. If an earlier installation runs a background service, stop that service from its host before replacing the app. Use the command from its installer and the same data folder. Start the new Fox app to open that folder. See [Background service](./background-service.md).

## Updates wait for your agents

An update never stops running agents or terminals. Fox downloads it, then restarts once nothing runs. A terminal that has been idle at an empty prompt for 5 minutes does not hold it up; it [opens again](./terminal.md#after-a-restart) in the same folder with its text. **Settings → About** and **Settings → Environments** show what it waits for, with **Update now** to stop that work and restart at once. After a day, the same line also shows at the bottom of the sidebar.

A machine that still runs an older version of Fox cannot wait: updating it stops its agents. A background service from an older version switches only when you choose **Update now**.

Provider updates are separate. Open **Settings → Providers**, select a provider, and use **Update** when available.

## Continue threads after restarts

**Settings → Maintenance → Continue threads after restarts** lets supported active threads continue once Fox starts again.

A chat that was working and did not continue by itself says "Fox restarted while this was running." **Continue** lets the agent go on in the same conversation. It is told to check whether its last command finished before it repeats it. For an agent that cannot reopen its conversation, **Send again** puts your last message back in the text field, and you send it. A chat you had stopped, settled or archived shows nothing.
