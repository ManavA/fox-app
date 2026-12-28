# Updating Fox

Download the new disk image from [Fox Releases](https://github.com/ManavA/fox-app/releases). Quit Fox, replace it in Applications, then open the new copy. Your threads and settings are stored outside the app.

## Updating from an older version

Back up your Fox data folder before updating. The new server can migrate the database when it starts. See [Thread migration](./thread-migration.md).

<a id="update-refused-old-service-launcher"></a>

## Existing background services

Fox 2 beta ships as a desktop app with manual updates. If an earlier installation runs a background service, stop that service from its host before replacing the app. Use the command from its installer and the same data folder. Start the new Fox app to open that folder. See [Background service](./background-service.md).

Provider updates are separate. Open **Settings → Providers**, select a provider, and use **Update** when available.

## Continue threads after restarts

**Settings → Maintenance → Continue threads after restarts** lets supported active threads continue once Fox starts again.
