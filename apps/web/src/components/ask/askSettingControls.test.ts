import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it } from "vite-plus/test";

import { ASK_SETTING_CONTROLS, askSettingPatch, readAskSetting } from "./askSettingControls";

const read = (id: string, query: string, patch = {}) =>
  readAskSetting(id, ASK_SETTING_CONTROLS[id]!, { ...DEFAULT_CLIENT_SETTINGS, ...patch }, query);

it("turns a switch the way the words say, and the other way when they do not say", () => {
  expect(read("word-wrap", "word wrap off")).toEqual({ kind: "switch", on: true, next: false });
  expect(read("word-wrap", "word wrap off", { wordWrap: false })).toMatchObject({ next: false });
  expect(read("word-wrap", "word wrap", { wordWrap: false })).toMatchObject({ next: true });
  expect(
    read("hide-whitespace-changes", "ignore whitespace", { diffIgnoreWhitespace: false }),
  ).toMatchObject({ next: true });
});

it("makes text larger or smaller by one step, within its limits", () => {
  expect(read("interface-font", "make text bigger")).toMatchObject({ value: 16, next: 17 });
  expect(read("interface-font", "text is too small")).toMatchObject({ next: 17 });
  expect(read("interface-font", "smaller text")).toMatchObject({ next: 15 });
});

it("takes the choice that the words name", () => {
  expect(read("thread-notifications", "sound off")).toMatchObject({ named: "quiet" });
  expect(read("thread-notifications", "notifications off")).toMatchObject({ named: "off" });
  expect(read("thread-notifications", "sound on")).toMatchObject({ named: "sound" });
  expect(read("thread-notifications", "notifications")).toMatchObject({ named: null });
  expect(askSettingPatch(ASK_SETTING_CONTROLS["thread-notifications"]!, "quiet")).toEqual({
    needsYouAlert: "quiet",
    doneAlert: "quiet",
    failedAlert: "quiet",
  });
});
