# Built-in browser

Fox includes a built-in preview browser beside your conversation so you and your agents can inspect local dev servers, annotate UI issues, record flows, and test web apps without leaving the chat.

## Open and navigate

- Open the right panel in a chat and choose **Browser** (or click a running dev server in the chat's **Servers** list).
- **Local vs. remote**: On the desktop app, tabs for your local environment run natively. On web, mobile, or remote environments, tabs stream from the host's headless Chromium (~120 MB one-time download; see [Browser host setup](./remote-access.md#browser-host-setup)). On desktop, tabs you open for a remote environment can also load locally over the [preview tunnel](./remote-access.md#browser-on-a-remote-environment).
- **Passkeys**: Streamed tabs can't use passkeys from the device you're viewing on. If nothing answers a passkey sign-in or registration you start, it fails after about 30 seconds. Use another sign-in method or your own browser.
- **Find on page**: Press `mod+f` inside a desktop browser tab (or use its **⋮** menu if the page intercepts `mod+f`).
- **Default browser (macOS)**: You can set the desktop app as your [default web browser](./default-browser.md).
- **From the terminal**: On Linux hosts, pages that commands in a chat's terminal open, like sign-in links, can open as tabs here. On the desktop app this follows **Open links in** ([details](./terminal.md#links-that-open-a-browser)).

## Profiles, viewports, and settings

Configure defaults in **Settings → Browser & devices**:

- **Browser profiles**: Maintain separate cookie/storage profiles and set a **Default browser profile**. Desktop users can copy signed-in cookies from Chrome, Safari, Firefox, Zen, or Helium ([Import browser sessions](./browser-import.md)).
- **Viewport, zoom & appearance**: Set **Default browser viewport** (fill, freeform, or phone/tablet presets with portrait/landscape rotation), **Default browser zoom**, and **Default browser appearance** (system/light/dark).
- **Links & search**: Configure **Open links in** and **Search engine**.

## Pick elements, annotate, and record

- **Element picker & annotations**: Pick elements or annotate regions on the page to attach them directly into the composer as inline context chips.
- **Screen recordings**: Record browser interactions directly from the tab toolbar. Configure **Browser recording frame rate**, **Show key presses in recordings**, and **Show mouse presses in recordings** in **Settings → Browser & devices**.

## See how pages looked before

When a chat changes the look of a web project, Fox takes pictures of the pages before the first edit and after the run. It uses a phone width and a desktop width, in light and dark if the project has both.

- **What it compares**: Local pages open in the preview, pages the agent names, and pages whose files changed, up to 12 pictures per run.
- **See the changes**: Select **2 pages changed** under the answer, or **Show pages** in **Ready check**. Choose the page, **Phone** or **Desktop**, and **Light** or **Dark**. The left and right arrow keys go to the next changed view. Switch between **Side by side** and **Slider**. **Marks** shows the changed areas.
- **Comment**: Select a marked area, write, and select **Add to message**. The agent gets your comment, the cut picture, and the element.
- **No page was open**: Fox can build the earlier version from the commit the run started from. It needs the project action that has a preview address. **Ready check** shows its command; select **Allow this command and compare** once. Fox runs both versions on ports of their own and stops them afterward. A changed command needs your permission again.
- **Could not compare**: Fox gives the reason, such as a start command that stopped. **Looks different on every load** means that a difference would prove nothing.
- **Command palette**: **Show page changes** and **Compare pages now**.

The pictures stay on the computer that runs Fox: the last 20 runs of a chat, 200 MB in all, and none after you delete the chat. The agent can open them, so your model provider receives those it opens.

## Agent browser access

Agents can open tabs, navigate, click, type, inspect accessibility snapshots, and take screenshots using Fox's `preview_*` tools.

- Toggle **Settings → Browser & devices → Agent browser access** (per environment or project override; takes effect when the next agent session starts). When it is off, Fox also stops turning on [Claude in Chrome](./providers-claude.md#claude-in-chrome) automatically. Your own Claude in Chrome settings, such as `--chrome`, still apply.
- **Floating preview**: By default, agent-opened tabs float over chat, and closing the right panel floats its browser tab (**Settings → Browser & devices → Auto-show floating preview**). Turn this off to open agent tabs in the right panel instead and to close the panel without a float.
- **Take control**: Click **Take control** before interacting with an agent's tab, and release control when you want the agent to resume.
