const CHAT_DETAIL_WORDS = [
  "how much text",
  "amount",
  "amount of text",
  "less text",
  "more text",
  "shorter",
  "too long",
];

/** What people type when they do not know the name on the screen, by setting id or palette action. */
export const EVERYDAY_WORDS: Readonly<Record<string, ReadonlyArray<string>>> = {
  "interface-font": [
    "text size",
    "font size",
    "bigger",
    "bigger text",
    "larger text",
    "smaller text",
    "zoom",
    "letters",
  ],
  "color-scheme": ["dark", "dark mode", "light mode", "night mode", "black background", "white"],
  theme: ["colors", "colours", "color", "look", "skin"],
  "thread-notifications": [
    "sound",
    "sounds",
    "sound off",
    "turn off sound",
    "mute",
    "silent",
    "quiet",
    "noise",
    "ping",
    "bell",
    "notifications",
    "alerts",
  ],
  "phone-alerts": ["phone notifications", "notify my phone"],
  "phone-pairing": ["phone", "mobile", "tablet", "iphone", "android", "connect phone"],
  "paired-computers": [
    "second computer",
    "other computer",
    "another computer",
    "connect computer",
    "add computer",
    "add laptop",
    "laptop",
  ],
  language: ["german", "spanish", "french", "translate", "change language"],
  "default-permissions": [
    "allow",
    "ask first",
    "ask before",
    "stop asking",
    "may change files",
    "safety",
    "access",
  ],
  "default-model": ["which model", "change model", "agent", "smarter", "cheaper"],
  "scheduled-tasks": [
    "every morning",
    "every day",
    "each day",
    "daily",
    "weekly",
    "every week",
    "schedule",
    "timer",
    "repeat",
    "automatic",
    "cron",
    "automation",
  ],
  "chat-detail": CHAT_DETAIL_WORDS,
  "change-chat-detail": CHAT_DETAIL_WORDS,
  "send-shortcut": ["enter key", "return key", "enter sends"],
  "keep-awake-while-agents-work": ["sleep", "keep awake", "laptop closes"],
  "read-aloud": ["speak", "read to me", "talk"],
  "voice-microphone": ["talk", "speak", "dictate"],
  "delete-confirmation": ["ask before deleting"],
  archive: ["deleted chat", "old chats", "lost chat", "find old chat", "hidden chats"],
  "app-version": ["update", "new version", "which version"],
  providers: ["providers", "log in", "login", "sign in", "account", "add agent", "claude", "codex"],
  "storage-artifacts": ["disk space", "free space", "clean up"],
  "fox-db-agents": ["memory for agents"],
  keybindings: ["keys", "hotkeys", "shortcuts"],
  "privacy-policy": ["privacy", "my data"],

  "action:memory": [
    "remember",
    "remember this",
    "memory",
    "memories",
    "notes",
    "save for later",
    "forget",
    "what does it know",
  ],
  "action:scheduled-tasks": [
    "every morning",
    "every day",
    "each day",
    "daily",
    "weekly",
    "every week",
    "schedule",
    "timer",
    "repeat",
    "automatic",
    "cron",
    "automation",
  ],
  "action:help": ["help", "manual", "docs", "documentation", "how do i", "support", "questions"],
  "action:usage": ["price", "money", "how much", "costs", "bill", "spending", "cost", "limit"],
  "action:next-agent-needs-you": [
    "approve",
    "approval",
    "allow",
    "permission",
    "needs me",
    "waiting for me",
    "answer",
  ],
  "action:show-changes": [
    "undo",
    "revert",
    "undo change",
    "roll back",
    "go back",
    "restore file",
    "diff",
    "what changed",
    "changes",
  ],
  "action:race": ["race", "compete", "compare agents", "two agents", "which is better", "versus"],
  "action:add-project": ["open folder", "open project", "open a folder"],
  "action:setup": ["start over", "tutorial", "introduction"],
};

const FILLERS = new Set(
  "a an the my me i you it is are was do does did can could to of for in on at and please want how much many where".split(
    " ",
  ),
);
const meaning = (text: string) => {
  const words = text.split(/[^\p{L}\p{N}]+/u).filter((word) => word !== "" && !FILLERS.has(word));
  return words.join(" ");
};

/** Whether a question says one of the names, also inside "how do I ..." or "where is my ...". */
export function saysEverydayWords(query: string, names: ReadonlyArray<string>): boolean {
  if (names.includes(query)) return true;
  const asked = meaning(query);
  return asked !== "" && names.some((name) => meaning(name) === asked);
}

export function withEverydayWords<
  T extends {
    readonly searchTerms?: ReadonlyArray<unknown> | undefined;
    readonly everydayWords?: ReadonlyArray<string> | undefined;
  },
>(item: T, id: string): T {
  const words = EVERYDAY_WORDS[id];
  return words === undefined
    ? item
    : { ...item, searchTerms: [...(item.searchTerms ?? []), ...words], everydayWords: words };
}
