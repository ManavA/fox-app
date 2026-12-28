import { describe, expect, it } from "vite-plus/test";
import { historyDestinations } from "./navigationHistory";

describe("workspace history", () => {
  const entries = ["first", "first", "settings", "empty", "deleted", "second", "second", "third"];
  const resolve = (url: string) =>
    ["settings", "empty", "deleted"].includes(url) ? null : { id: url, title: url };

  it("skips unavailable places and the chat already open in either direction", () => {
    const source = entries.map((url, index) => ({ key: String(index), url }));
    expect(historyDestinations(source, 6, "back", resolve)).toEqual([
      { key: "1", id: "first", title: "first" },
    ]);
    expect(historyDestinations(source, 5, "forward", resolve)).toEqual([
      { key: "7", id: "third", title: "third" },
    ]);
  });

  it("limits the browser menu to the nearest ten distinct destinations", () => {
    const source = Array.from({ length: 20 }, (_, index) => ({
      key: String(index),
      url: String(index),
    }));
    expect(historyDestinations(source, 19, "back", resolve).map(({ key }) => key)).toEqual([
      "18",
      "17",
      "16",
      "15",
      "14",
      "13",
      "12",
      "11",
      "10",
      "9",
    ]);
  });
});
