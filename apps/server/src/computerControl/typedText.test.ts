import { expect, it } from "vite-plus/test";

import { rememberTypedText, withoutTypedText } from "./typedText.ts";

const steps = [
  { do: "click", on: "Password" },
  { do: "type", text: 'hun"ter2' },
  { do: "set", on: "Code", text: "hunter2" },
  { do: "key", keys: "h" },
  { do: "key", keys: "mod+s" },
  { do: "wait", text: "Welcome" },
];
const kept = [
  { do: "click", on: "Password" },
  { do: "type", text: "[not recorded]" },
  { do: "set", on: "Code", text: "[not recorded]" },
  { do: "key", keys: "[not recorded]" },
  { do: "key", keys: "mod+s" },
  { do: "wait", text: "Welcome" },
];

it("leaves typed text out wherever a provider puts the call", () => {
  expect(withoutTypedText({ a: { input: { steps } } })).toEqual({ a: { input: { steps: kept } } });
  const asText = withoutTypedText({ params: [{ arguments: JSON.stringify({ steps }) }] });
  expect(JSON.parse(asText.params[0]!.arguments)).toEqual({ steps: kept });
  const twice = JSON.stringify({ line: JSON.stringify({ steps }) });
  expect(withoutTypedText(twice)).not.toMatch(/hun|er2/);
});

it.each([
  JSON.stringify({ steps }).slice(0, -30),
  '{"steps":[{"do":"type","text":"hunt',
  '{"steps":[{"do":"type","text":"hunter\\',
  `Calling computer_act with ${JSON.stringify({ steps })}`,
  `Failed: ${JSON.stringify(JSON.stringify({ steps }))}`,
])("leaves it out of text that is not JSON: %s", (text) => {
  expect(withoutTypedText(text)).not.toMatch(/hun|er2/);
});

it("returns everything else as it was", () => {
  const other = {
    steps: [{ text: "one" }],
    note: '{"text":"keep"}',
    at: new Map([["text", 1]]),
    list: ["a", 1, null],
  };
  expect(withoutTypedText(other)).toBe(other);
});

const call = (typed: ReadonlyArray<Record<string, string>>, output: unknown) =>
  JSON.stringify(withoutTypedText({ input: { steps: typed }, output }).output);
const type = (text: string) => ({ do: "type", text });
const changes = (text: string) => ({ content: [{ type: "text", text: JSON.stringify({ text }) }] });

it.each([
  ["a field", [type("hunter2")], '~ e1 field "Name" = "hunter2" (focused)', "hunter2"],
  ["text before it", [type("hunter2")], '~ e1 field "Name" = "my hunter2"', "hunter2"],
  [
    "an error",
    [{ do: "set", text: "hunter2" }],
    'e4 has no option "hunter2". There are: One, Two.',
    "hunter2",
  ],
  ["a short value", [type("7")], '~ e1 field "Pin" = "7"', '"7'],
  [
    "a cut value",
    [type("abcd ".repeat(60))],
    `~ e1 field "Note" = "${"abcd ".repeat(40).trim()}…"`,
    "abcd",
  ],
  [
    "single keys",
    [..."pw9"].map((keys) => ({ do: "key", keys })),
    '~ e1 field "Name" = "pw9"',
    "pw9",
  ],
  ["two steps into one field", [type("hun"), type("ter2")], '~ e1 field "Name" = "hunter2"', "hun"],
  ["quotes", [type('hun"ter2')], '~ e1 field "Name" = "hun\'ter2"', "ter2"],
  [
    "lines",
    [type("first one\nsecond one")],
    '~ e1 field "Note" = "first one second one"\n+ t1 seen "second one"',
    "one",
  ],
  [
    "a wrapped line",
    [type("a long line of words")],
    '+ t1 seen "a long line"\n+ t2 seen "of words"',
    "words",
  ],
  [
    "repeats",
    [type("hunter2")],
    '~ e1 field "A" = "hunter2"\n~ e2 field "B" = "hunter2"\n+ text "Hello hunter2!"',
    "hunter2",
  ],
])("leaves it out of the result: %s", (_, typed, text, secret) => {
  for (const output of [
    text,
    changes(text),
    { failed: { message: text } },
    `Error: ${JSON.stringify({ text })}`,
  ]) {
    const kept = call(typed, output);
    expect(kept).not.toContain(secret);
    expect(kept).toContain("[not recorded]");
  }
});

it("leaves it out of the title of a window", () => {
  expect(call([type("hunter2")], { window: { id: "w1", title: "hunter2 - Notes" } })).toBe(
    '{"window":{"id":"w1","title":"[not recorded] - Notes"}}',
  );
});

it.each([
  [
    "a short code in other text",
    [type("pw9"), type("123")],
    '+ t1 seen "Code pw9 sent"\n~ e1 field "Note" = "the code 123 is old"',
    /pw9|123/,
  ],
  [
    "a number in groups",
    [type("4111222233334444")],
    '~ e1 field "Card" = "4111 2222 3333 4444"\n+ e2 button "Pay with 4111-2222-3333-4444"',
    /4111|3333/,
  ],
  ["capitals", [type("maria lopez")], '+ t1 seen "Dear MARIA LOPEZ, hello"', /maria|lopez/i],
  [
    "a text wrapped into short pieces",
    [type("a big red fox ran")],
    '+ t1 seen "a big"\n+ t2 seen "red"\n+ t3 seen "fox"\n+ t4 seen "ran"',
    /big|red|fox|ran/,
  ],
])("leaves it out where an app shows it in another form: %s", (_, typed, text, secret) => {
  for (const output of [text, changes(text), `Error: ${JSON.stringify({ text })}`]) {
    expect(call(typed, output)).not.toMatch(secret);
  }
});

it.each([
  ["7 - Notes", "[not recorded] - Notes"],
  ["Notes: pw9", "Notes: [not recorded]"],
  ["7 windows - Notes 7", "7 windows - Notes 7"],
])("leaves a short text out of the title of a window: %s", (title, expected) => {
  const typed = [type("7"), type("pw9")];
  expect(call(typed, { window: { id: "w1", title } })).toContain(JSON.stringify(expected));
  expect(call(typed, `Error: ${JSON.stringify({ window: { title } })}`)).toContain(expected);
});

it("keeps ordinary text that is only like what was typed", () => {
  const text =
    '+ e1 button "Save changes"\n+ t1 seen "12 results"\n+ t2 seen "to do"\n~ e2 field "City" = "Paris on 4 May"';
  expect(
    call([type("save changes"), type("12"), type("to"), type("on"), type("4")], { text }),
  ).toBe(JSON.stringify({ text }));
});

it("keeps the rest of a result", () => {
  const text =
    '~ e1 field "Name" = "[not recorded]"\n+ e2 button "Save as" (focused)\n+ e3 field "City" = "Paris"\nThe window closed.';
  expect(
    call([type("a"), type("on"), type("window"), type("Name"), type("1")], {
      done: 1,
      of: 1,
      text: text.replace('"Name"', '"First name"'),
      window: { id: "w1", app: "Notes", title: "A window" },
    }),
  ).toContain(JSON.stringify(text.replace('"Name"', '"First name"')).slice(1, -1));
  const look = { input: { find: "Name" }, output: 'e1 field "Name" = "hunter2"' };
  expect(withoutTypedText(look)).toBe(look);
});

it("remembers what a call typed for a result that comes alone", () => {
  const kept = rememberTypedText();
  kept("call", { input: { steps: [type("hunter2")] } });
  const result = { output: 'e1 field "Name" = "hunter2"' };
  expect(kept("call", result)).toEqual({ output: 'e1 field "Name" = "[not recorded]"' });
  expect(kept("other", result)).toBe(result);
});

it("leaves it out of repeated steps and of what they return", () => {
  const input = {
    steps: [
      { do: "type", text: "hunter2" },
      { do: "key", keys: "7", repeat: 5 },
      { do: "scroll", repeat: 9, until: "hunter2" },
      { do: "scroll", repeat: 9, until: "The end" },
    ],
    picture: "is hunter2 readable",
  };
  const changes = [
    "Came by on the way:",
    'field "Code" = "hunter2"',
    "The window now:",
    '+ t1 seen "77777"',
    '= e4 field "Name" = "hunter2"',
  ].join("\n");
  const failed = { code: "not_reached", message: '"hunter2" did not appear: the end.' };
  const result = withoutTypedText({ input, output: { changes, failed } });
  expect(JSON.stringify(result)).not.toMatch(/hunter2|777/);
  expect(result.input.steps[3]).toEqual(input.steps[3]);
  expect(withoutTypedText('{"steps":[{"do":"scroll","until":"hunter2')).not.toContain("hunter2");
});
