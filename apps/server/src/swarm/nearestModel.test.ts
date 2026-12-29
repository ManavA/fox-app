import { expect, it } from "vite-plus/test";

import { nearestModel } from "./nearestModel.ts";

const pick = (wanted: string, ...models: ReadonlyArray<string>) =>
  nearestModel(
    models.map((model) => ({ model })),
    wanted,
  )?.model;

it("takes the nearest version of the same model family", () => {
  expect(pick("gpt-6.2-sol", "gpt-5.4-sol", "gpt-6.1-sol", "gpt-6.2-terra")).toBe("gpt-6.1-sol");
  expect(pick("gpt-6.2-sol", "gpt-6.10-sol", "gpt-6.2-sol")).toBe("gpt-6.2-sol");
  expect(pick("claude-opus-5-5", "claude-opus-5-4", "claude-opus-5-6")).toBe("claude-opus-5-6");
  expect(pick("gpt-6.2-sol", "claude-opus-5-6")).toBeUndefined();
});
