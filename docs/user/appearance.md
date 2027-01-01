# Appearance and themes

Customize Fox's theme, light/dark appearance, math rendering, motion, and custom CSS. Appearance settings are saved per device or browser.

## Switch themes and appearance

- On **web and desktop**, open **Settings → Appearance** to choose a theme and light, dark, or system mode. Basic is the default and follows the system appearance on a new installation. Your saved theme choice carries over.
- Browse **Fox**, **Fox**, **Classics**, **Vivid**, **Terminal**, and **Accessible**, or use **Search themes**. Choose **Both**, **Light**, or **Dark** before selecting a theme. Under **Your themes**, you can also select the light or dark preview on a card.
- In the built-in picker and the command palette, hover over a theme or highlight it with the arrow keys to preview it. Press **Escape** to restore your chosen theme. Click or press **Enter** to keep the previewed theme.
  - Open theme picker from anywhere: `Cmd+Option+A` (macOS) or `Ctrl+Alt+A` (Windows/Linux), or **Change theme** in the command palette.
  - Cycle System / Light / Dark: `Cmd+Option+Shift+A` (macOS) or `Ctrl+Alt+Shift+A` (Windows/Linux), or **Change appearance** in the command palette.
- **Mobile**: Open **Settings → Appearance**. Mobile uses its own themes and text/code/terminal preferences and does not follow computer themes.
  - On Android 12+, **Material You** pulls colors from your wallpaper (configurable separately for light and dark), and **Material You Layout** controls Material You shapes and spacing independently of the theme.

To replace the desktop interface with your own build or try live edits, see [Custom frontends on desktop](./custom-frontends.md).

## Code colors

On web and desktop, **Settings → Appearance → Code colors** sets the colors of code in chat, files and changes: **Fox** (default), **GitHub**, **One**, **Catppuccin** or **Pierre**. Each follows light and dark mode. An imported VS Code theme uses its own code colors while this is set to **Fox**.

If text looks thin on a Mac, turn off **Settings → Appearance → Font smoothing** and compare.

## Terminal look

**Settings → Appearance → Terminal look** (on by default, web and desktop) draws the agent's steps in chats [like its own terminal](./activity-log.md#terminal-look). **Monospace messages** (off by default) sets messages and thinking in the code font too.

## Terminal colors

Open **Settings → Appearance → Terminal colors** to give the terminal its own colors. **Match the theme** follows the app's theme. You can also choose a different theme or use your detected Ghostty colors. Import a Ghostty or iTerm2 color file with **Add theme**, then choose it from **Terminal colors**.

In every theme that comes with Fox, terminal text, all 16 terminal colors and selected text have a contrast of at least 4.5:1, and dim text at least 3:1. Imported themes keep their own colors. Turn on **Readable terminal colors** to change the ones that are hard to read.

## Composer context

Git-backed projects show branch and folder copy controls below the composer before the first message. Turn on **Settings → Appearance → Composer context** (web and desktop) to keep those controls visible after the chat starts.

## Math

Turn on **Settings → Appearance → Render math** (per device) to render LaTeX in agent replies and Markdown previews on web, desktop, and mobile.

- Supports `$…$`, `$$…$$`, `\(…\)`, `\[…\]`, and fenced `math` blocks outside of code.
- Currency like `$5 and $10` stays plain text; use `\$` to escape other literal dollar signs.
- Copying a formula or exporting a table preserves the raw TeX. The composer and sent prompts do not typeset math.

## Motion

**Settings → Appearance → Movement** sets how panels, panes, tabs, rows and menus move:

- **Snappy** (the default) is short and stops without a bounce.
- **Natural** takes twice as long and ends with a slight bounce.
- **Off** shows every change at once. Reduce Motion of your system does the same.

You can click and type while something moves. The next change starts from where things are.

**Settings → Appearance → Terminal movement** has three choices for terminals: **Cursor trail** and **Smooth scrolling** (both off by default), and **Light over copied text** (on by default).

## Controls that wait for the pointer

With a mouse or trackpad, some controls show only while you point at their area or reach them with the keyboard: the list and filter buttons next to **Search**, the buttons of a code block, the buttons under an answer, **Chat details**, **Split**, the buttons in a pane header, the attach, more and microphone buttons of the message field, and the close button of the open tab. On a touch screen they are always there.

"2 need you" shows at the top of the sidebar while the **Needs you** section is out of view, and in the tab bar while the sidebar is closed. A long description in Settings shows its first line; point at it to read the rest.

In the Mac app, **Settings → Appearance → Animations** has three choices: Snappy, Natural and Off. Reduce Motion in System Settings turns all movement off. The terminal has its own choices for a cursor trail, smooth scrolling and a light over copied text.

## Custom themes

On web and desktop, choose **Create theme** in **Settings → Appearance** to edit a palette, import a Fox or VS Code theme, or export your theme as JSON. An imported VS Code theme also colors code with its syntax colors.

### Use your Ghostty or iTerm2 look

**Settings → Appearance → Add theme** also takes a Ghostty config, a Ghostty theme file, or an iTerm2 `.itermcolors` file. If the desktop app finds a Ghostty look, **Use my terminal's look** appears in the **Terminal** theme group.

- The background, text, cursor, selection and 16 terminal colors become a theme for the whole app. A config with a light and a dark theme gives you both.
- A Ghostty config also sets the terminal font, size, and cursor shape and blink.
- Theme names are looked up in your Ghostty themes folder and in the installed Ghostty app. Included config files are followed on desktop.
- Settings with no match, such as key bindings and transparency, are listed before you apply the look.

Change the cursor later in **Settings → Appearance → Terminal cursor**. A blinking cursor stops 10 seconds after the last input or output and stays shown, which saves battery.

### Custom CSS

Open **Custom CSS** in the theme editor for styling beyond palette colors. Custom CSS is saved with the theme and included in exports.

- Use `.dark` or `:root:not(.dark)` to target one appearance.
- Target `data-slot` and other `data-` attributes (such as `[data-chat-header]` or `[data-slot="button"]`) rather than class names, which change between releases.
- External resource loading (`@import`, `image-set()`, and non-`data:`/`#id` `url()`) is blocked for security. Use a [background image](#background-image) for full-size images.
- **Recovery**: If custom CSS hides something you need, run `fox-app theme set t3-chat` on the server or press `Cmd+Option+A` / `Ctrl+Alt+A` to switch themes.

### Ask an agent

An agent running on the same computer as the server in **Full access** mode can restyle Fox for you (for example, "give Fox a solarized theme"). It publishes a [computer theme](#computer-themes) and switches connected web and desktop clients to it. Ask the agent to switch back to a built-in theme to undo. It can also arrange chat rows in the sidebar and the mobile chat list (for example, "put the branch on the top line and hide the project name"). Each device applies the layout once; your own later edits in **Settings → Appearance** (mobile: **Settings → Chat rows**) win.

## Computer themes

Computer themes come from the server serving your web app or the desktop app's local computer (or local [background service](./background-service.md) when the built-in local computer is off). Hosted `app.t3.codes` and remote connections do not apply them.

Select a published theme in **Settings → Appearance** to track server updates, or **Duplicate** it for an independent editable copy.

Manage the server default from the CLI:

```bash
fox-app theme set nightfall   # Set default and switch connected/reconnecting clients once
fox-app theme clear           # Remove the default without changing current client themes
fox-app theme show            # List the default and all published themes
```

### Publish a theme

Save an exported theme JSON into `~/.fox/userdata/themes/` on the server (or `themes/` under your custom state directory). The filename sets the theme ID (e.g. `nightfall.json` → `fox-app theme set nightfall`). Avoid reserved IDs (`system`, `light`, `dark`, or built-in theme IDs).

You can also use a minimal palette format—Fox generates the remaining tokens:

```json
{
  "name": "Nightfall",
  "appearance": "dark",
  "canvas": "#1a1b26",
  "accent": "#7aa2f7",
  "colors": {
    "terminalSelection": "#292e42",
    "error": "#f7768e"
  }
}
```

Include an optional `css` string for [custom CSS](#custom-css). Write updates atomically (temp file + rename) so clients never read a partial file.

### Background image

Place a JPEG, PNG, or WebP file (up to 16 MB) next to a published theme file with the same base name (e.g. `nightfall.jpg` beside `nightfall.json`), or ask an agent to set one. Reference it in the theme's CSS:

```css
[data-workspace-area="conversation"] {
  background: var(--theme-background-image) center / cover no-repeat;
}
```

Delete the image file to remove it.
