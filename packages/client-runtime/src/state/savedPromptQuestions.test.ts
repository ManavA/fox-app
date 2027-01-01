import { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  type SavedPrompt,
  SavedPromptError,
  type SavedPromptSaveResult,
} from "@t3tools/contracts/savedPrompts";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, vi } from "vite-plus/test";

import {
  fillPromptByAsking,
  matchSavedPrompts,
  savePromptByAsking,
} from "./savedPromptQuestions.ts";

const prompt: SavedPrompt = { place: "all", name: "move-file", text: "Move {from} to {to}" };

it("asks for each blank and gives nothing after a cancel", async () => {
  const askText = vi.fn().mockResolvedValueOnce("a.ts").mockResolvedValueOnce("b.ts");
  expect(await fillPromptByAsking(prompt, { askText })).toBe("Move a.ts to b.ts");
  expect(askText.mock.calls[0]![0].message).toBe("/move-file · All projects");
  const cancelled = vi.fn().mockResolvedValueOnce("a.ts").mockResolvedValueOnce(undefined);
  expect(await fillPromptByAsking(prompt, { askText: cancelled })).toBeUndefined();
});

it("lists prompts by name before those found by text", () => {
  const byText: SavedPrompt = { place: "all", name: "other", text: "please move it" };
  expect(matchSavedPrompts([byText, prompt], "Move")).toEqual([prompt, byText]);
});

it("replaces another prompt only after a yes", async () => {
  const projectId = ProjectId.make("project:one");
  const answer = (value: SavedPromptSaveResult) => AsyncResult.success(value);
  const existing = answer({ _tag: "Exists", text: "old" });
  const save = vi
    .fn()
    .mockResolvedValueOnce(existing)
    .mockResolvedValueOnce(answer({ _tag: "Saved" }));
  const confirm = vi.fn().mockResolvedValue(true);
  const questions = {
    askText: vi.fn().mockResolvedValue("Fix tests"),
    choose: vi.fn().mockResolvedValue(2),
    confirm,
    tell: vi.fn(),
  };
  const input = { text: "Fix it", projectId, projectTitle: "Shop" };
  await savePromptByAsking(input, questions, save);
  const saved = { name: "fix-tests", text: "Fix it", place: "shared" };
  expect(save.mock.calls).toEqual([
    [{ projectId, prompt: saved, replaces: null }],
    [{ projectId, prompt: saved, replaces: "old" }],
  ]);
  expect(questions.tell).toHaveBeenCalledWith("Saved as /fix-tests");

  save.mockClear().mockResolvedValueOnce(existing);
  confirm.mockResolvedValueOnce(false);
  await savePromptByAsking(input, questions, save);
  expect(save).toHaveBeenCalledTimes(1);

  const unreadable = new SavedPromptError({ reason: "unreadable" });
  save.mockResolvedValueOnce(AsyncResult.failure(Cause.fail(unreadable)));
  await savePromptByAsking(input, questions, save);
  expect(questions.tell).toHaveBeenLastCalledWith(expect.stringContaining("Choose another name"));
});
