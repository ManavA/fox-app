# Mobile notifications

There are two ways to hear from your agents on a phone: alerts through the phone's browser, which need no app and no T3 Connect, and the mobile app with T3 Connect.

## Alerts through the browser

Fox sends a message when an agent finishes, fails, or needs an answer or approval. It arrives with the browser and Fox closed. Tap it to open the chat.

Open **Settings → General → Phone** on the computer and press **Set up**. The setup shows what is missing and what comes next:

1. **An HTTPS address.** Browsers allow alerts only over HTTPS, so a plain LAN address is not enough. [Tailscale](https://tailscale.com/download) gives your computer such an address, which only your own devices can open. Fox tells you which part is missing: Tailscale itself, its connection, HTTPS certificates for your network, or sharing Fox (see [Tailscale HTTPS](./remote-access.md#tailscale-https)). Another HTTPS proxy in front of Fox works too, if you open the setup through it.
2. **On the phone.** Install Tailscale there and sign in to the same account. Scan the code.
   - **Android**: the page signs in by itself. Use Chrome or Firefox.
   - **iPhone and iPad** (iOS 16.4 or later): in Safari, tap **Share → Add to Home Screen**, open Fox from the Home Screen, and enter the pairing token from the setup. Safari itself cannot show alerts.

   Then open **Settings → General** on the phone and press **Turn on for this phone**.

3. **A test message.** Press **Send a test**. The line turns green once the phone has reported that the message arrived.

### What you get

- One message for each event. A newer message about a chat replaces the older one.
- Nothing about a chat you have open and used in the last minutes, about a turn you stopped, or about archived chats. Snoozed chats do not report finished turns.
- A page or price you [watch](./workflows.md#watch-a-page-or-a-price), and any question a workflow asks. Tap it to open the run. With alerts limited to pinned chats, these stay silent.
- A question you answer on the computer, or that ends without an answer, stops asking on the phone: its alert changes to "No longer waiting for you" without a sound. If the chat still has another open question, the phone shows that one. Opening a chat on the phone clears its alerts. A phone set up before this needs Fox opened once.
- A question from a subagent comes under the name of the chat it works for.
- The lock screen shows the chat's title and a short state. Turn on **Phone: show what the agent wrote** to add the start of the answer or question.
- **Chats that alert the phone** limits alerts to pinned chats, **Phone: only when a chat needs you** leaves out finished turns, and **Phone: quiet hours** sends nothing in those hours, also not afterwards.

These settings belong to the computer that runs Fox and apply to all its phones.

### Limits

- The computer must be on and online. A message for a phone that is off waits up to a day.
- Messages travel through the push service of the phone's browser, such as Google's or Apple's. They are encrypted for your phone, so the service sees that a message was sent, not what it says.
- An alert opens Fox only while the phone can reach the computer, so keep Tailscale on.
- Revoking the phone in **Settings → Sharing & access**, or removing it under **Phone**, ends its alerts.

## The mobile app

Get push alerts, Live Activities, and home-screen widgets on iOS and Android when agents finish, fail, or need your approval or input.

### Prerequisites

- Sign in to **T3 Connect** on both your phone and host computer (direct/Tailscale connections alone do not deliver background push notifications to the app).
- Enable **Publish agent activity** in **Settings → Sharing & access** on the host.
- Enable **Device Notifications** in **Settings → Notifications** on mobile (Android requires Android 7.0+ and Google Play services).

### Live updates and widgets

- **Live progress**: Enable **Live Activity Updates** (iOS), **Agent Live Updates** (Android 16+, check **Live Update Settings** if missing), or **Ongoing Agent Activity** (older Android). Finished results stay visible for up to 15 minutes.
- **Silent live updates (Android 8+)**: Keep **Ongoing agent activity** on and disable **Agent alerts** in Android system notification settings.
- **iOS widget**: Add the **Agent Activity** widget to your Home Screen or Lock Screen (refreshes when you open T3; marks unfinished work stale after 10 minutes).

### Notes

- Ordinary alerts are muted while the mobile app is in the foreground, though viewing a chat on another device does not silence your phone.
- Force-stopping T3 Code in Android system Settings pauses push delivery until you reopen the app.
