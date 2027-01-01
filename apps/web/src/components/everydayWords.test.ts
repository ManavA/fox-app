import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import { filterCommandPaletteGroups, type CommandPaletteActionItem } from "./CommandPalette.logic";
import { withEverydayWords } from "./everydayWords";
import {
  filterAvailableSettingsSearchItems,
  SETTINGS_NAV_LABELS,
  searchSettings,
  settingsForThisPlatform,
  SETTINGS_SECTION_LABELS,
} from "./settings/settingsSearch";

const action = (value: string, title: string, searchTerms: string[] = []) =>
  withEverydayWords<CommandPaletteActionItem>(
    { kind: "action", value, title, searchTerms, icon: null, run: async () => {} },
    value,
  );

const ACTIONS = [
  action("action:add-project", "Add project", ["add project", "folder", "clone", "repository"]),
  action("action:new-thread", "New chat", ["new chat", "create"]),
  action("action:next-agent-needs-you", "Next chat that needs you", ["next", "agent"]),
  action("action:usage", "Open usage", ["usage", "tokens", "cost", "spend"]),
  action("action:setup", "Open setup", ["setup", "welcome", "phone", "permissions", "import"]),
  action("action:settings", "Open settings", ["settings", "preferences"]),
  action("action:scheduled-tasks", "Scheduled tasks"),
  action("action:show-changes", "Show changes"),
  action("action:race", "Race agents"),
  action("action:memory", "Memory"),
  action("action:help", "Help"),
];

const AVAILABLE = filterAvailableSettingsSearchItems({
  hasCloudPublicConfig: true,
  hasEnvironment: true,
  hasProviderSettingsEnvironment: true,
  canManageLocalBackend: true,
  isWslSettingsRowVisible: true,
  hasThreadAutoSettlement: true,
  hasPeerLinkHost: true,
  hasPairingHost: true,
  hasPrimaryEnvironment: true,
});
const SETTINGS = settingsForThisPlatform(AVAILABLE).map((item): CommandPaletteActionItem => ({
  kind: "action",
  value: `setting:${item.id}`,
  title: mSource(item.title),
  searchTerms: [
    item.title,
    SETTINGS_SECTION_LABELS[item.to],
    SETTINGS_NAV_LABELS[item.to],
    ...(item.searchTerms ?? []),
  ].map((term) => mSource(term)),
  ...(item.everydayWords ? { everydayWords: item.everydayWords } : {}),
  ...(item.secondary ? { secondary: true } : {}),
  icon: null,
  run: async () => {},
}));

const found = (query: string) =>
  filterCommandPaletteGroups({
    activeGroups: [{ value: "actions", label: "Actions", items: ACTIONS }],
    query,
    isInSubmenu: false,
    projectSearchItems: [],
    settingsSearchItems: SETTINGS,
    threadSearchItems: [],
  }).flatMap((group) => group.items.map((item) => item.value));

const QUESTIONS: ReadonlyArray<readonly [query: string, expected: string]> = [
  ["text size", "setting:interface-font"],
  ["bigger", "setting:interface-font"],
  ["bigger text", "setting:interface-font"],
  ["font size", "setting:interface-font"],
  ["dark", "setting:color-scheme"],
  ["dark mode", "setting:color-scheme"],
  ["colors", "setting:theme"],
  ["sound", "setting:thread-notifications"],
  ["sound off", "setting:thread-notifications"],
  ["mute", "setting:thread-notifications"],
  ["notifications", "setting:thread-notifications"],
  ["phone", "setting:phone-pairing"],
  ["iphone", "setting:phone-pairing"],
  ["second computer", "setting:paired-computers"],
  ["german", "setting:language"],
  ["language", "setting:language"],
  ["stop asking", "setting:default-permissions"],
  ["stop asking me", "setting:default-permissions"],
  ["how much did it cost", "action:usage"],
  ["add my laptop", "setting:paired-computers"],
  ["how do i undo a change", "action:show-changes"],
  ["ask before", "setting:default-permissions"],
  ["change model", "setting:default-model"],
  ["every morning", "action:scheduled-tasks"],
  ["every day", "action:scheduled-tasks"],
  ["schedule", "action:scheduled-tasks"],
  ["remember", "action:memory"],
  ["remember this", "action:memory"],
  ["notes", "action:memory"],
  ["race", "action:race"],
  ["compare agents", "action:race"],
  ["approve", "action:next-agent-needs-you"],
  ["permission", "action:next-agent-needs-you"],
  ["undo", "action:show-changes"],
  ["revert", "action:show-changes"],
  ["what changed", "action:show-changes"],
  ["cost", "action:usage"],
  ["price", "action:usage"],
  ["how much", "action:usage"],
  ["help", "action:help"],
  ["how do i", "action:help"],
  ["old chats", "setting:archive"],
  ["update", "setting:app-version"],
  ["log in", "setting:providers"],
  ["open folder", "action:add-project"],
  ["shortcuts", "setting:keybindings"],
  ["how much text", "setting:chat-detail"],
  ["amount", "setting:chat-detail"],
  ["less text", "setting:chat-detail"],
];

describe("everyday questions", () => {
  it.each(QUESTIONS)("%s", (query, expected) => {
    expect(found(query).slice(0, 3)).toContain(expected);
  });

  it.each([...QUESTIONS.map(([query]) => query), "notificatons", "font interface"])(
    "%s finds the same settings in the search of Settings",
    (query) => {
      const inSettings = searchSettings(query, AVAILABLE).map((item) => `setting:${item.id}`);
      expect(inSettings).toEqual(
        expect.arrayContaining(found(query).filter((value) => value.startsWith("setting:"))),
      );
    },
  );

  it.each(QUESTIONS.filter(([, expected]) => expected.startsWith("setting:")))(
    "%s is among the first in the search of Settings",
    (query, expected) => {
      const inSettings = searchSettings(query, AVAILABLE).map((item) => `setting:${item.id}`);
      expect(inSettings.slice(0, 3)).toContain(expected);
    },
  );
});
