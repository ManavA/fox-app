import { describe, expect, it } from "vite-plus/test";

import { type AskDoc, buildAskIndex, rankAsk } from "./ask.ts";
import { askTask } from "./askIntent.ts";
import { askPicksFor, recordAskPick } from "./askPicks.ts";

const docs: ReadonlyArray<AskDoc> = [
  { id: "setting:thread-notifications", kind: "setting", title: "Notifications" },
  { id: "setting:interface-font", kind: "setting", title: "Interface font" },
  { id: "setting:word-wrap", kind: "setting", title: "Word wrap" },
  { id: "action:stop-everything", kind: "action", title: "Stop all agents" },
  { id: "action:new-thread", kind: "action", title: "New chat" },
  { id: "action:open-file-picker", kind: "action", title: "Go to file" },
  {
    id: "chat:rounding",
    kind: "chat",
    title: "Invoice totals",
    text: "The rounding was off by a cent. Fixed.",
  },
  { id: "chat:export", kind: "chat", title: "Export screen" },
  { id: "note:export", kind: "note", title: "We export as CSV with a semicolon, never as XLSX" },
  { id: "code:retry", kind: "code", title: "retryPayment", text: "src/billing/retry.ts", lift: 1 },
  { id: "terminal:dev", kind: "terminal", title: "vp dev" },
];
const index = buildAskIndex(docs);
const first = (query: string) => rankAsk(query, index, { task: askTask(query) })[0]?.id;

describe("one field for everything", () => {
  it.each([
    ["sound off", "setting:thread-notifications"],
    ["make text bigger", "setting:interface-font"],
    ["stop everything", "action:stop-everything"],
    ["which chat fixed the rounding of invoices", "chat:rounding"],
    ["where do we retry payments", "code:retry"],
    ["what did we decide about the export format", "note:export"],
    ["three agents on the login bug", "task:race"],
    ["schrift größer", "setting:interface-font"],
    ["notificatons", "setting:thread-notifications"],
  ])("%s", (query, want) => {
    expect(first(query)).toBe(want);
  });

  it("puts an exact name before everything that only means the same", () => {
    expect(first("Export screen")).toBe("chat:export");
    expect(first("vp dev")).toBe("terminal:dev");
  });

  it("puts the test that failed first when asked for it", () => {
    const failing: AskDoc = { id: "code:t", kind: "code", title: "rounds", failing: true };
    expect(rankAsk("open the failing test", buildAskIndex([...docs, failing]))[0]?.id).toBe(
      "code:t",
    );
  });

  it("keeps what was picked for the same words, in any form and order", () => {
    const picks = recordAskPick({}, "export format", "chat:export");
    const picked = askPicksFor(picks, "the formats of exports");
    expect(picked).toEqual(["chat:export"]);
    expect(rankAsk("the formats of exports", index, { picked })[0]?.id).toBe("chat:export");
    expect(askPicksFor(picks, "word wrap")).toEqual([]);
  });

  it("shows at most eight rows and nothing for no words", () => {
    const many = docs.concat(
      Array.from({ length: 30 }, (_, at): AskDoc => ({
        id: `chat:${at}`,
        kind: "chat",
        title: `Export ${at}`,
      })),
    );
    expect(rankAsk("export", buildAskIndex(many))).toHaveLength(8);
    expect(rankAsk("  ", index)).toEqual([]);
  });
});

it("reads the work out of a request and never more than four agents", () => {
  expect(askTask("three agents on the login bug")).toEqual({
    mode: "race",
    agents: 3,
    text: "the login bug",
  });
  expect(askTask("12 agents on the login bug")?.agents).toBe(4);
  expect(askTask("plan the new export")?.mode).toBe("plan");
  expect(askTask("sound off")).toBeNull();
});

it("reads a name again only when it changed", () => {
  const docs = () => [{ id: "chat:kept", kind: "chat" as const, title: "Move the trail photos" }];
  const index = buildAskIndex(docs());
  expect(buildAskIndex(docs())).toBe(index);
  const renamed = buildAskIndex([{ ...docs()[0]!, title: "Sort the invoices" }]);
  expect(rankAsk("invoice", renamed)[0]?.id).toBe("chat:kept");
  expect(rankAsk("photos", renamed)).toEqual([]);
});

it("says why only when the name does not", () => {
  const why = (query: string) => rankAsk(query, index)[0]?.why;
  expect(why("stop all agents")).toBeNull();
  expect(why("make text bigger")).toBe("make text bigger");
});
