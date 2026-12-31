export interface ComputerPlace {
  readonly kind: "app" | "site";
  readonly name: string;
}

const ACTION_KINDS = [
  "open",
  "click",
  "type",
  "key",
  "scroll",
  "drag",
  "choose",
  "look",
  "read",
  "hover",
  "wait",
  "list",
  "upload",
] as const;
export type ComputerActionKind = (typeof ACTION_KINDS)[number];
export const isActionKind = (kind: string): kind is ComputerActionKind =>
  (ACTION_KINDS as ReadonlyArray<string>).includes(kind);

export interface ComputerAction {
  readonly kind: ComputerActionKind;
  readonly place?: ComputerPlace;
  /** What the person sees on the button, link or menu. */
  readonly target?: string;
  readonly keys?: string;
  /** How many characters were typed. Absent for a password field or when it is not known. */
  readonly count?: number;
}

/** What an earlier step put in a variable. */
export interface ComputerVariable {
  readonly place?: ComputerPlace;
  readonly text?: string;
}
export type ComputerVariables = ReadonlyMap<string, ComputerVariable>;
export const EMPTY_COMPUTER_VARIABLES: ComputerVariables = new Map();

export const sameName = (name: string) => name.replaceAll(/[_-]/gu, "").toLowerCase();

const APP_NAMES: Readonly<Record<string, string>> = {
  "com.apple.finder": "Finder",
  "com.apple.dt.xcode": "Xcode",
  "com.apple.ical": "Calendar",
  "com.apple.mobilesms": "Messages",
  "com.apple.addressbook": "Contacts",
  "com.apple.systempreferences": "System Settings",
  "com.apple.activitymonitor": "Activity Monitor",
  "com.apple.textedit": "TextEdit",
  "com.apple.appstore": "App Store",
  "com.apple.ibooksx": "Books",
  "com.apple.iwork.pages": "Pages",
  "com.apple.iwork.numbers": "Numbers",
  "com.apple.iwork.keynote": "Keynote",
  "com.apple.quicktimeplayerx": "QuickTime Player",
  "com.apple.voicememos": "Voice Memos",
  "com.apple.tv": "TV",
  "com.google.chrome": "Chrome",
  "com.microsoft.edgemac": "Microsoft Edge",
  "com.microsoft.vscode": "VS Code",
  "com.microsoft.teams2": "Microsoft Teams",
  "com.tinyspeck.slackmacgap": "Slack",
  "com.hnc.discord": "Discord",
  "com.mitchellh.ghostty": "Ghostty",
  "com.googlecode.iterm2": "iTerm",
  "org.mozilla.firefox": "Firefox",
  "company.thebrowser.browser": "Arc",
  "us.zoom.xos": "Zoom",
};
const NO_APP = /^(?:computer[ _-]?use|codex|browser|cdp|iab|desktop|screen\d*|menu ?bar)$/iu;
const LAST_WORDS = new Set(["app", "desktop", "mac", "macos", "client", "electron", "helper"]);

/** The name a person knows an app by, from its name, its id or its path. */
export function appNameOf(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  let name = value.trim();
  if (name.length > 512) return undefined;
  if (/[\\/]/u.test(name)) name = name.split(/[\\/]/u).findLast((part) => part !== "") ?? "";
  name = name.replace(/\.(?:app|exe|desktop)$/iu, "");
  const known = APP_NAMES[name.toLowerCase()];
  if (known !== undefined) return known;
  if (/^[\w-]+(?:\.[\w-]+){2,}$/u.test(name)) {
    const parts = name.split(".").slice(1);
    const last = parts.findLast((part) => !LAST_WORDS.has(part.toLowerCase())) ?? parts.at(-1)!;
    name = last.replaceAll(/[-_]+/gu, " ").replaceAll(/(?<=[a-z])(?=[A-Z][a-z])/gu, " ");
    name = name.charAt(0).toUpperCase() + name.slice(1);
  }
  return name === "" || name.length > 60 || NO_APP.test(name) || !/\p{L}/u.test(name)
    ? undefined
    : name;
}

/** Only the host of an address: the rest can hold names and tokens. */
export function hostOf(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  const address = /^https?:\/\//iu.test(text)
    ? text
    : /^(?:localhost|[\w-]+(?:\.[\w-]+)+)(?::\d+)?(?:[/?#]|$)/iu.test(text)
      ? `http://${text}`
      : undefined;
  if (address === undefined || !URL.canParse(address)) return undefined;
  return new URL(address).host.replace(/^www\./u, "") || undefined;
}

export function computerPlaceOf(value: string): ComputerPlace | undefined {
  if (/^https?:\/\//iu.test(value.trim())) {
    const name = hostOf(value);
    return name === undefined ? undefined : { kind: "site", name };
  }
  const name = appNameOf(value);
  return name === undefined ? undefined : { kind: "app", name };
}

const MAX_LABEL = 40;
const ROLES =
  /^(?:button|link|checkbox|radio|tab|menu ?item|row|cell|text ?field|text ?box|image|icon|heading|option|switch|combo ?box|pop ?up ?button)\s+(?=\S)/iu;
const TAGS =
  /^(?:a|button|input|textarea|select|div|span|form|body|main|nav|li|ul|p|img|svg|label|h\d|tr|td|link|textbox|checkbox|menuitem|option|row|cell|tab|heading|searchbox|combobox)$/u;

/** The words on what was pressed. Ids, numbers, coordinates and selectors are no name. */
export function labelOf(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  let text = value.replaceAll(/\s+/gu, " ").trim();
  const quoted =
    /(?:^text=|has-text\(|\[?(?:name|aria-label|title|placeholder|alt)[*^~$]?=)\s*["']?([^"'\])]+)/iu.exec(
      text,
    )?.[1];
  if (quoted !== undefined) text = quoted.trim();
  else if (
    /^(?:[#.[/*:]|\/\/)|>>|::|\s>\s|=|^[a-z][\w-]*[.#[:][\w-]/u.test(text) ||
    TAGS.test(text) ||
    /^[a-z]{0,3}[-_:]?\d+$/iu.test(text)
  ) {
    return undefined;
  }
  text = text.replace(ROLES, "").replace(/^(["'“])(.+)["'”]$/u, "$2");
  if (!/\p{L}/u.test(text) || /^\(?\s*x\s*[:=]/iu.test(text)) return undefined;
  return text.length > MAX_LABEL ? `${text.slice(0, MAX_LABEL - 1).trimEnd()}…` : text;
}

export const isPrivateField = (value: unknown) =>
  typeof value === "string" &&
  /pass(?:word|code|phrase|wort)|kennwort|contrase|mot de passe|senha|hasło|lösenord|пароль|密码|パスワード|비밀번호|secure|secret|\bpin\b|\botp\b|2fa|token|api.?key|cvc|cvv/iu.test(
    value,
  );

const KEY_NAMES: Readonly<Record<string, string>> = {
  cmd: "Command",
  command: "Command",
  meta: "Command",
  super: "Super",
  win: "Windows",
  mod: "Ctrl/Cmd",
  controlormeta: "Ctrl/Cmd",
  ctrl: "Control",
  control: "Control",
  alt: "Alt",
  opt: "Option",
  option: "Option",
  shift: "Shift",
  fn: "Fn",
  enter: "Return",
  return: "Return",
  esc: "Escape",
  escape: "Escape",
  del: "Delete",
  delete: "Delete",
  backspace: "Backspace",
  tab: "Tab",
  space: "Space",
  up: "Up",
  down: "Down",
  left: "Left",
  right: "Right",
  arrowup: "Up",
  arrowdown: "Down",
  arrowleft: "Left",
  arrowright: "Right",
  home: "Home",
  end: "End",
  pageup: "Page Up",
  pagedown: "Page Down",
};
const MODIFIERS = new Set(["Command", "Super", "Windows", "Ctrl/Cmd", "Control", "Alt", "Option"]);

/** A shortcut as words. One typed sign says nothing: a password can be pressed key by key. */
export function keysOf(value: unknown, modifiers?: unknown): string | undefined {
  const given = Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
  const parts = [...(Array.isArray(modifiers) ? modifiers : []), ...given]
    .filter((part): part is string => typeof part === "string")
    .flatMap((part) => (part.length > 1 ? part.split(/[+\s]+|(?<=\w{2,})-(?=.)/u) : [part]))
    .map((part) => part.trim())
    .filter((part) => part !== "");
  if (parts.length === 0 || parts.length > 5) return undefined;
  const names = parts.map((part) => {
    const plain = sameName(part)
      .replace(/^(?:key|digit)(?=.$)/u, "")
      .replace(/^(control|alt|shift|super|meta)[lr]$/u, "$1");
    return (
      KEY_NAMES[plain] ??
      (/^f\d{1,2}$/u.test(plain) || [...plain].length === 1 ? plain.toUpperCase() : undefined)
    );
  });
  if (names.includes(undefined)) return undefined;
  const held = names.some((name) => name !== undefined && MODIFIERS.has(name));
  if (!held && names.some((name) => [...name!].length === 1)) return undefined;
  return names.join("-");
}

const KINDS: Readonly<Record<string, ComputerActionKind>> = {
  click: "click",
  leftclick: "click",
  rightclick: "click",
  middleclick: "click",
  doubleclick: "click",
  dblclick: "click",
  tripleclick: "click",
  tap: "click",
  check: "click",
  uncheck: "click",
  performsecondaryaction: "click",
  performaction: "click",
  type: "type",
  typetext: "type",
  inserttext: "type",
  presssequentially: "type",
  fill: "type",
  setvalue: "type",
  settext: "type",
  set: "type",
  paste: "type",
  key: "key",
  press: "key",
  presskey: "key",
  presskeys: "key",
  keypress: "key",
  hotkey: "key",
  sendkeys: "key",
  shortcut: "key",
  scroll: "scroll",
  scrollby: "scroll",
  scrollto: "scroll",
  scrollintoview: "scroll",
  scrollintoviewifneeded: "scroll",
  wheel: "scroll",
  drag: "drag",
  dragto: "drag",
  draganddrop: "drag",
  select: "choose",
  selectoption: "choose",
  selectmenuitem: "choose",
  menu: "choose",
  selecttext: "choose",
  screenshot: "look",
  getscreenshot: "look",
  takescreenshot: "look",
  capturescreenshot: "look",
  look: "look",
  zoom: "look",
  read: "read",
  getappstate: "read",
  getstate: "read",
  getwindowstate: "read",
  getaccessibilitytree: "read",
  accessibilitysnapshot: "read",
  snapshot: "read",
  ariasnapshot: "read",
  domsnapshot: "read",
  innertext: "read",
  textcontent: "read",
  gettext: "read",
  readtext: "read",
  open: "open",
  launch: "open",
  activate: "open",
  focus: "open",
  goto: "open",
  navigate: "open",
  createbrowsertab: "open",
  createtab: "open",
  newtab: "open",
  openurl: "open",
  hover: "hover",
  move: "hover",
  mousemove: "hover",
  movemouse: "hover",
  wait: "wait",
  waitfor: "wait",
  waitfortext: "wait",
  waitforselector: "wait",
  waitforloadstate: "wait",
  waitfortimeout: "wait",
  listapps: "list",
  apps: "list",
  upload: "upload",
  setinputfiles: "upload",
};
export const isActionName = (name: string) => Object.hasOwn(KINDS, name);

const asRecord = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const LABEL_KEYS = [
  "on",
  "label",
  "name",
  "title",
  "element",
  "description",
  "locator",
  "selector",
];
const PRIVATE_KEYS = [...LABEL_KEYS, "role", "field", "placeholder"];

export interface ComputerActionResult {
  readonly action: ComputerAction;
  readonly place?: ComputerPlace;
  readonly typed?: string;
}

/** What one call did, from its name and the arguments that are known. */
export function computerAction(
  name: string,
  args: ReadonlyArray<unknown>,
  about: { readonly finder?: string | undefined; readonly secret?: boolean } = {},
): ComputerActionResult | undefined {
  const kind = isActionName(name) ? KINDS[name] : undefined;
  if (kind === undefined) return undefined;
  const record = args.map(asRecord).find((value) => value !== undefined);
  const texts = args.filter((value): value is string => typeof value === "string");
  const labels = LABEL_KEYS.map((key) => labelOf(record?.[key]));
  const target = labels.find((label) => label !== undefined) ?? about.finder;
  switch (kind) {
    case "type": {
      const given = [record?.text, record?.value, record?.content].find(
        (value) => typeof value === "string",
      ) as string | undefined;
      const text = given ?? texts.at(-1);
      if (name === "fill" && args.length > 0 && text === undefined && typeof args[0] === "number") {
        return undefined;
      }
      const secret =
        about.secret === true ||
        PRIVATE_KEYS.some((key) => isPrivateField(record?.[key])) ||
        (given === undefined && texts.length > 1 && texts.slice(0, -1).some(isPrivateField));
      return {
        action: {
          kind,
          ...(text === undefined || secret || text === "" ? {} : { count: [...text].length }),
        },
        ...(text === undefined || text === "" ? {} : { typed: text }),
      };
    }
    case "key": {
      const value = record?.keys ?? record?.key ?? (texts.length > 0 ? texts : args[0]);
      const keys = keysOf(value, record?.modifiers);
      return { action: { kind, ...(keys === undefined ? {} : { keys }) } };
    }
    case "click": {
      const label = target ?? labelOf(record?.text) ?? texts.map(labelOf).find((text) => text);
      return { action: { kind, ...(label === undefined ? {} : { target: label }) } };
    }
    case "choose": {
      const path = Array.isArray(record?.path) ? record.path : name === "menu" ? args.flat() : [];
      const shown = path.map(labelOf).filter((part) => part !== undefined);
      return {
        action: { kind, ...(shown.length > 0 ? { target: shown.join(" > ") } : {}) },
      };
    }
    case "open": {
      const target = asRecord(record?.target);
      const port = target?.port;
      const address =
        [record?.url, target?.url, ...texts].map(hostOf).find((host) => host !== undefined) ??
        (typeof port === "number" ? `localhost:${port}` : undefined);
      if (address !== undefined) {
        return { action: { kind }, place: { kind: "site", name: address } };
      }
      if (name === "focus" || name === "goto" || name === "navigate") {
        return name === "focus" && args.length === 0 ? { action: { kind } } : undefined;
      }
      const app = appNameOf(record?.app ?? texts[0]);
      return {
        action: { kind },
        ...(app === undefined ? {} : { place: { kind: "app", name: app } }),
      };
    }
    default:
      return { action: { kind } };
  }
}
