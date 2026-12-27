import { describe, expect, it } from "vite-plus/test";

import {
  readGhosttyLook,
  readItermColors,
  terminalLookSource,
  terminalLookTheme,
  type TerminalLookFiles,
} from "./terminalLook.ts";
import { themeColorToHex } from "./themeColors.ts";

const files = (
  contents: Record<string, string>,
  themes: Record<string, string> = {},
): TerminalLookFiles => ({
  read: async (path) => {
    const text = contents[path];
    return text === undefined ? null : { path, text };
  },
  readTheme: async (name) => themes[name] ?? null,
});

const config = (text: string) => [{ path: "/config", text }];

describe("readGhosttyLook", () => {
  it("reads colors, font and cursor in the ways Ghostty lets people write them", async () => {
    const look = await readGhosttyLook(
      config(
        [
          "# background = #ffffff",
          "  background = 1A1B26\r",
          'foreground="#abc"',
          "cursor-color = cornflower blue",
          "selection-background = gray20",
          "palette = 1=#f7768e",
          "palette = 0xa = green",
          "font-family = ",
          'font-family = "JetBrains Mono"',
          "font-family = Noto Color Emoji",
          "font-size = 13.5",
          "cursor-style = bar",
          "cursor-style-blink = false",
        ].join("\n"),
      ),
    );
    expect(look).toMatchObject({
      name: "Ghostty",
      dark: {
        background: "#1a1b26",
        foreground: "#aabbcc",
        cursor: "#6495ed",
        selection: "#333333",
      },
      fontFamily: "JetBrains Mono, Noto Color Emoji",
      fontSize: 14,
      cursorStyle: "bar",
      cursorBlink: false,
      notCarried: [],
      missing: [],
    });
    expect(look.light).toBeUndefined();
    expect(look.dark!.palette[1]).toBe("#f7768e");
    expect(look.dark!.palette[10]).toBe("#00ff00");
    expect(look.dark!.palette[2]).toBe("#b5bd68");
  });

  it("applies included files last, once each, and reports the ones it cannot read", async () => {
    const look = await readGhosttyLook(
      config("config-file = a\nconfig-file = ?gone\nconfig-file = lost\nbackground = #111111"),
      files({
        a: "background = #222222\nconfig-file = b",
        b: "background = #333333\nconfig-file = a",
      }),
    );
    expect(look.dark!.background).toBe("#333333");
    expect(look.missing).toEqual(["lost"]);
  });

  it("lets the config override its theme wherever the theme line stands", async () => {
    const look = await readGhosttyLook(
      config("background = #000000\ntheme = Night"),
      files({}, { Night: "background = #101010\nforeground = #eeeeee\ncursor-text = #000000" }),
    );
    expect(look.name).toBe("Night");
    expect(look.dark).toMatchObject({ background: "#000000", foreground: "#eeeeee" });
    expect(look.notCarried).toEqual(["cursor-text"]);
  });

  it("keeps both sides of a light and dark theme pair", async () => {
    const look = await readGhosttyLook(
      config("theme = dark:Night, light:Day"),
      files(
        {},
        { Day: "background = #fafafa\nforeground = #222222", Night: "background = #101010" },
      ),
    );
    expect(look.light!.background).toBe("#fafafa");
    expect(look.dark!.background).toBe("#101010");
    const theme = terminalLookTheme(look);
    expect(theme.label).toBe("Day / Night");
    expect(themeColorToHex(theme.colors.terminalBackground)).toBe("#fafafa");
    expect(themeColorToHex(theme.variants!.dark!.terminalBackground)).toBe("#101010");
    expect(theme.terminalPalette!.dark).toHaveLength(16);
  });

  it("names settings and themes it could not carry over", async () => {
    const look = await readGhosttyLook(
      config(
        "theme = Unknown\nbackground-opacity = 0.9\nkeybind = a\nkeybind = b\npalette = 200=#fff\ncursor-style = block_hollow\ncursor-color = cell-foreground",
      ),
    );
    expect(look.missing).toEqual(["Unknown"]);
    expect(look.notCarried).toEqual([
      "background-opacity",
      "cursor-color",
      "cursor-style",
      "keybind",
      "palette 16-255",
    ]);
  });

  it("names a theme file picked on its own after the file", async () => {
    const look = await readGhosttyLook([
      { path: "/themes/Tokyo Night", text: "foreground = #fff" },
    ]);
    expect(look.name).toBe("Tokyo Night");
  });

  it("converts points to pixels for computers where they differ", async () => {
    const look = await readGhosttyLook(config("font-size = 12"), undefined, 4 / 3);
    expect(look.fontSize).toBe(16);
  });
});

const plistColor = (key: string, [red, green, blue]: readonly number[], space = "sRGB") =>
  `<key>${key}</key><dict><key>Alpha Component</key><real>1</real><key>Blue Component</key><real>${blue}</real><key>Color Space</key><string>${space}</string><key>Green Component</key><real>${green}</real><key>Red Component</key><real>${red}</real></dict>`;
const plist = (...colors: string[]) =>
  `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>${colors.join("\n")}</dict></plist>`;

describe("readItermColors", () => {
  it("reads sRGB and P3 colors and lists the ones without a match", () => {
    const look = readItermColors(
      plist(
        plistColor("Background Color", [1, 1, 1]),
        plistColor("Foreground Color", [0, 0, 0]),
        plistColor("Ansi 1 Color", [1, 0, 0], "P3"),
        plistColor("Ansi 12 Color", [0.2, 0.4, 0.6]),
        plistColor("Badge Color", [1, 0, 0]),
      ),
      "Paper.itermcolors",
    )!;
    expect(look.name).toBe("Paper");
    expect(look.light).toMatchObject({ background: "#ffffff", foreground: "#000000" });
    expect(look.light!.palette[1]).toBe("#ff0000");
    expect(look.light!.palette[12]).toBe("#336699");
    expect(look.notCarried).toEqual(["Badge Color"]);
  });

  it("keeps separate light and dark colors", () => {
    const look = readItermColors(
      plist(
        plistColor("Background Color", [0.5, 0.5, 0.5]),
        plistColor("Foreground Color", [0.5, 0.5, 0.5]),
        plistColor("Background Color (Light)", [1, 1, 1]),
        plistColor("Background Color (Dark)", [0, 0, 0]),
      ),
      "Both",
    )!;
    expect(look.light!.background).toBe("#ffffff");
    expect(look.dark!.background).toBe("#000000");
  });

  it("rejects a plist without terminal colors", () => {
    expect(readItermColors(plist("<key>Name</key><string>x</string>"), "x")).toBeNull();
  });
});

describe("terminalLookTheme", () => {
  it("keeps low-contrast terminal colors exact while the app text stays readable", async () => {
    const look = await readGhosttyLook(config("background = #fdf6e3\nforeground = #93a1a1"));
    const theme = terminalLookTheme(look);
    expect(theme.appearance).toBe("light");
    expect(themeColorToHex(theme.colors.terminalForeground)).toBe("#93a1a1");
    expect(themeColorToHex(theme.colors.text)).not.toBe("#93a1a1");
  });
});

describe("terminalLookSource", () => {
  it.each([
    ["config", "font-size = 13", "ghostty"],
    ["x.itermcolors", "", "iterm2"],
    ["theme.json", '{"name": "a = b"}', null],
    ["notes", "hello", null],
  ])("recognizes %s", (name, text, source) => {
    expect(terminalLookSource(name, text)).toBe(source);
  });
});
