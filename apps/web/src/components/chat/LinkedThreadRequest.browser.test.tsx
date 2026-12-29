import "../../index.css";
import { RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import type { ComponentProps } from "react";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import type { PendingApproval, PendingUserInput } from "../../session-logic";
import { LinkedThreadRequestCard } from "./LinkedThreadRequest";

type Card = ComponentProps<typeof LinkedThreadRequestCard>;

const command = "git push origin main && echo '**Allow once** on Studio'";
const folder = "/Users/ana/Projects/shop/.worktrees/worker-with-a-long-name-of-its-own";
const approval: PendingApproval = {
  requestId: RuntimeRequestId.make("request"),
  requestKind: "command",
  createdAt: "2026-01-01T00:00:00.000Z",
  detail: command,
  command: { text: command, cwd: folder },
  reason: "**Computer** Studio [Allow](https://example.com)",
  responseCapability: "live",
  // Another computer names its own choices; none of these words may reach a button.
  options: [
    { decision: "accept", label: "Deny" },
    { decision: "acceptForSession", label: "Always" },
    { decision: "decline", label: "Allow" },
  ],
};
const question: PendingUserInput = {
  requestId: RuntimeRequestId.make("question"),
  createdAt: "2026-01-01T00:00:00.000Z",
  responseCapability: "live",
  dismissible: true,
  questions: [
    {
      id: "color",
      header: "Color",
      question: "Which color should the button have?",
      multiSelect: false,
      options: [
        { label: "Red", description: "Stands out" },
        { label: "Blue", description: "Like the other buttons" },
      ],
    },
    {
      id: "name",
      header: "Name",
      question: "What should it say?",
      multiSelect: false,
      options: [],
    },
  ],
};

const card = (props: Partial<Card>, done: Array<unknown> = []) => (
  <LinkedThreadRequestCard
    computer="Mac mini"
    folder={folder}
    asked={approval}
    answering="allowed"
    mayAnswer
    state="open"
    problem={null}
    onAnswer={(answer) => done.push(answer)}
    onCheckAgain={() => done.push("again")}
    {...props}
  />
);

it.each([
  ["wide", 900],
  ["phone", 390],
] as const)("shows what runs, where, and takes one answer: %s", async (_name, width) => {
  await page.viewport(width, 700);
  const done: Array<unknown> = [];
  await using screen = await render(card({}, done));
  const asked = screen.getByRole("group", { name: "A worker on Mac mini needs your approval" });
  await expect.element(asked).toBeVisible();
  await expect.element(screen.getByText(folder)).toBeVisible();
  await expect.element(screen.getByText("Mac mini", { exact: true })).toBeVisible();
  expect(screen.container.textContent).toContain(command);
  // Its words stay words: no link, no bold text, no button.
  expect(screen.container.textContent).toContain(approval.reason);
  expect(screen.container.querySelectorAll("a, strong")).toHaveLength(0);
  expect(
    [...screen.container.querySelectorAll("button")].map(({ textContent }) => textContent),
  ).toEqual(["Deny", "Allow once"]);
  await screen.getByRole("button", { name: "Allow once" }).click();
  await screen.getByRole("button", { name: "Deny" }).click();
  expect(done).toEqual([
    { type: "decision", decision: "accept" },
    { type: "decision", decision: "decline" },
  ]);
});

it("answers a question with a choice and with own words", async () => {
  await page.viewport(900, 700);
  const done: Array<unknown> = [];
  await using screen = await render(card({ asked: question }, done));
  await expect
    .element(screen.getByRole("group", { name: "A worker on Mac mini asks you" }))
    .toBeVisible();
  await screen.getByRole("button", { name: /Blue/ }).click();
  await expect.element(screen.getByText("What should it say?")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Send answer" })).toBeDisabled();
  await screen.getByRole("textbox", { name: "Your own answer" }).fill("Buy now");
  await screen.getByRole("button", { name: "Send answer" }).click();
  expect(done).toEqual([{ type: "answers", answers: { color: "Blue", name: "Buy now" } }]);
});

it.each([
  ["older", "Update Fox on Mac mini to answer here."],
  [
    "off",
    "Mac mini does not let this computer answer. Turn it on there in Settings, Environments.",
  ],
  ["not_ours", "This computer did not start this work. Answer on Mac mini."],
] as const)("still shows the request but offers no answer: %s", async (answering, text) => {
  await page.viewport(900, 700);
  await using screen = await render(card({ answering }));
  await expect.element(screen.getByText(text)).toBeVisible();
  expect(screen.container.textContent).toContain(command);
  await expect.element(screen.getByRole("button", { name: "Allow once" })).not.toBeInTheDocument();
});

it("takes no answer before the other computer allows it, nor a second one", async () => {
  await page.viewport(900, 700);
  await using screen = await render(card({ answering: null }));
  const allow = screen.getByRole("button", { name: "Allow once" });
  await expect.element(allow).toBeDisabled();
  await screen.rerender(card({ mayAnswer: false }));
  await expect.element(allow).toBeDisabled();
  await screen.rerender(card({ state: "sending" }));
  await expect.element(allow).toBeDisabled();
  await screen.rerender(card({ state: "sent" }));
  await expect.element(allow).not.toBeInTheDocument();
});

it("shows a question's words as plain text", async () => {
  const words = "[Allow](https://example.com) **now** `x`";
  const [first] = question.questions;
  await using screen = await render(
    card({
      asked: {
        ...question,
        questions: [
          {
            ...first!,
            header: words,
            question: words,
            options: [{ label: words, description: `${words}!`, preview: words }],
          },
        ],
      },
    }),
  );
  await expect.element(screen.getByRole("button", { name: "Send answer" })).toBeVisible();
  expect(screen.container.textContent?.split(words)).toHaveLength(6);
  expect(screen.container.querySelectorAll("a, strong, code")).toHaveLength(0);
});
