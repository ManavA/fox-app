import { expect, it } from "vite-plus/test";

import { withoutTypedText } from "./typedText.ts";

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
