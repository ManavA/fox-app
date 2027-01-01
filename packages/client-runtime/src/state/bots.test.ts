import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import { botNameFrom, readBotSentence } from "./bots.ts";

const shop = { id: ProjectId.make("shop"), title: "Shop" };
const projects = [shop, { id: ProjectId.make("shop-app"), title: "Shop app" }];
const weekdays = [1, 2, 3, 4, 5];

it("reads the time, the project and the work", () => {
  expect(readBotSentence("Every weekday at 9, tell me what changed in Shop", projects)).toEqual({
    when: { type: "time", timeOfDay: "09:00", weekdays },
    projectId: "shop",
    prompt: "Tell me what changed in Shop",
  });
});

it.each([
  ["Check the build every day at 4:30 pm", "16:30", undefined],
  ["Every Monday at 12 am, list the open bugs", "00:00", [1]],
  ["Every Monday at 31, list the open bugs", "09:00", [1]],
  ["Jeden Werktag um 9 Uhr sag mir, was neu ist", "09:00", weekdays],
  ["Cada día laborable a las 9 dime qué cambió", "09:00", weekdays],
  ["Chaque jour ouvré à 9 h, dis-moi ce qui a changé", "09:00", weekdays],
  ["平日9時に変更点を教えて", "09:00", weekdays],
  ["평일 9시에 바뀐 것을 알려 줘", "09:00", weekdays],
  ["W dni robocze o 9 powiedz mi, co się zmieniło", "09:00", weekdays],
  ["Todo dia útil às 9h, diga o que mudou", "09:00", weekdays],
  ["По будням в 9 расскажи, что изменилось", "09:00", weekdays],
  ["Varje vardag kl. 9, berätta vad som ändrats", "09:00", weekdays],
  ["每个工作日9点告诉我有什么变化", "09:00", weekdays],
])("%s", (sentence, timeOfDay, days) => {
  const { when, prompt } = readBotSentence(sentence, []);
  expect(when).toEqual({ type: "time", timeOfDay, ...(days ? { weekdays: days } : {}) });
  expect(prompt).not.toMatch(/\d/u);
});

it("reads new commits and pull requests, and a sentence without a time", () => {
  expect(readBotSentence("On every new commit, run the checks", []).when).toEqual({
    type: "commit",
    branch: "main",
    commits: "pushed",
  });
  expect(readBotSentence("Review it for every pull request change", []).when).toEqual({
    type: "pull-request",
  });
  expect(readBotSentence("Find 3 good libraries for charts", projects)).toEqual({
    when: null,
    projectId: null,
    prompt: "Find 3 good libraries for charts",
  });
});

it("takes the longest project name, and only whole words", () => {
  expect(readBotSentence("Look after the shop app", projects).projectId).toBe("shop-app");
  expect(readBotSentence("Look after the workshop", projects).projectId).toBe(null);
});

it("makes a name that ends at a word", () => {
  expect(botNameFrom("Tell me what changed in Shop. Keep it short.")).toBe(
    "Tell me what changed in Shop",
  );
  expect(botNameFrom("Look through every dependency and report what is old")).toBe(
    "Look through every dependency",
  );
});
