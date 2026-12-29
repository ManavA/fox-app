import { assert, it } from "@effect/vitest";

import { untranslatedEntries } from "./i18n-check.ts";

it("lists entries of two or more words that equal the English", () => {
  const english = {
    a: "Open the chat",
    b: ["Close ", ["name"], " now"],
    c: { t: "b", i: 1, c: "Read this first" },
    d: "Save",
    e: "Send to chat",
  };
  assert.deepStrictEqual(untranslatedEntries(english, { ...english, e: "An Chat senden" }), [
    { key: "a", text: "Open the chat" },
    { key: "b", text: "Close now" },
    { key: "c", text: "Read this first" },
  ]);
});

it("counts the words of each plural branch on its own", () => {
  const plural = (one: string, other: string) => [
    ["count", "plural", { one: [["count"], ` ${one}`], other: [["count"], ` ${other}`] }],
  ];
  const english = { short: plural("page", "pages"), long: plural("open page", "open pages") };
  assert.deepStrictEqual(untranslatedEntries(english, english), [
    { key: "long", text: "open page" },
  ]);
});

it("accepts names that stay English", () => {
  const english = { a: "Fox Connect", b: ["Pull request ", ["number"]], c: "Fox Connect is off" };
  assert.deepStrictEqual(untranslatedEntries(english, english), [
    { key: "c", text: "Fox Connect is off" },
  ]);
});
