import { HACKER_THEME_ID } from "../themePalettes.ts";
import { seedTheme, type ThemeSeed } from "./themeSeed.ts";

const AMBER: ThemeSeed = {
  canvas: "#120b02",
  sidebar: "#0b0701",
  panel: "#1c1204",
  raised: "#2f1f08",
  line: "#50360f",
  text: "#ffc766",
  muted: "#c69344",
  accent: "#ffb000",
  onAccent: "#1a0f00",
  red: "#ff7049",
  amber: "#ffd84d",
  green: "#c9c94f",
  blue: "#e6b27a",
  terminal: {
    foreground: "#ffb833",
    cursor: "#ffb000",
    selection: "#5a3c0c",
    ansi: "#2f1f08 #ff7049 #c9c94f #ffd84d #dba066 #f09a80 #e6cf90 #ffca70 #97702f #ff9273 #dedf79 #ffe58a #ecbc8c #f8b9a5 #f3e3b5 #fff0cc",
  },
  code: {
    text: "#ffc766",
    comment: "#a87c39",
    punctuation: "#c69344",
    string: "#c9c94f",
    escape: "#ffd84d",
    number: "#ffd84d",
    keyword: "#ffa01f",
    operator: "#c69344",
    function: "#ffe0a0",
    type: "#e6cf90",
    variable: "#ffc766",
    property: "#ebb671",
    builtin: "#ff8a68",
    attribute: "#ffd84d",
    tag: "#ffa01f",
  },
};

const GREEN_PHOSPHOR: ThemeSeed = {
  canvas: "#030d07",
  sidebar: "#010804",
  panel: "#07170d",
  raised: "#0e2b19",
  line: "#1b4e2e",
  text: "#86ffa6",
  muted: "#55b873",
  accent: "#35ff6e",
  onAccent: "#01140a",
  red: "#ff8f6b",
  amber: "#e5e86a",
  green: "#35ff6e",
  blue: "#6af0d0",
  terminal: {
    foreground: "#4dff80",
    cursor: "#35ff6e",
    selection: "#14502b",
    ansi: "#0e2b19 #ff8f6b #35ff6e #e5e86a #5fd6b8 #c5e08a #7ff5e0 #a5f7bb #3f8a58 #ffae93 #86ffa6 #f2f49b #8eead2 #dcf0ab #b0fbee #e6ffed",
  },
  code: {
    text: "#86ffa6",
    comment: "#479a61",
    punctuation: "#55b873",
    string: "#c5e08a",
    escape: "#e5e86a",
    number: "#e5e86a",
    keyword: "#35ff6e",
    operator: "#55b873",
    function: "#b8ffca",
    type: "#7ff5e0",
    variable: "#86ffa6",
    property: "#9ceec0",
    builtin: "#ffae93",
    attribute: "#e5e86a",
    tag: "#35ff6e",
  },
};

const PAPER: ThemeSeed = {
  canvas: "#f8f4ea",
  sidebar: "#f0eadc",
  panel: "#fdfaf3",
  raised: "#e7dfcd",
  line: "#d5cbb4",
  text: "#2b2822",
  muted: "#635c4e",
  accent: "#2c4f86",
  onAccent: "#ffffff",
  message: "#ebe5d6",
  red: "#a83228",
  amber: "#875a00",
  green: "#3d6b35",
  blue: "#2c4f86",
  terminal: {
    cursor: "#2b2822",
    selection: "#dcd3bd",
    ansi: "#2b2822 #a83228 #3d6b35 #7f5600 #2c4f86 #7b3f73 #256a70 #746c5c #665f50 #bd453a #4b7a42 #916400 #3c639f #8e5186 #32797f #928a79",
  },
  code: {
    text: "#2b2822",
    comment: "#6f6757",
    punctuation: "#5a5345",
    string: "#3d6b35",
    escape: "#7f5600",
    number: "#8a4614",
    keyword: "#2c4f86",
    operator: "#5a5345",
    function: "#1f3f70",
    type: "#256a70",
    variable: "#2b2822",
    property: "#4f4a7a",
    builtin: "#a83228",
    attribute: "#7f5600",
    tag: "#7b3f73",
  },
};

export const AMBER_THEME = seedTheme("fox-amber", "Amber", { dark: AMBER });

export const GREEN_PHOSPHOR_THEME = seedTheme("fox-green-phosphor", "Terminal", {
  dark: GREEN_PHOSPHOR,
});

export const PAPER_THEME = seedTheme("fox-paper", "Paper", { light: PAPER });

export const HACKER_THEME = seedTheme(HACKER_THEME_ID, "Hacker", {
  dark: {
    ...GREEN_PHOSPHOR,
    canvas: "#000000",
    sidebar: "#020a05",
    panel: "#0a1a0e",
    amber: "#ffc35a",
  },
});
