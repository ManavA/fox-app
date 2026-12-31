import { mSource } from "gt-i18n";
import { expect, it } from "vite-plus/test";

import { approvalRequestLabel, questionRequestLabel } from "./requestLabel.ts";

type Approval = Parameters<typeof approvalRequestLabel>[0];
const approval = (over: Partial<Approval>) =>
  approvalRequestLabel(
    {
      type: "approval_request",
      requestKind: "file-change",
      status: "waiting",
      ...over,
    } as Approval,
    mSource,
  );

it("says what was asked and how it ended", () => {
  expect(approval({})).toBe("Wants to change files");
  expect(approval({ status: "completed" })).toBe("Approved file change");
  expect(approval({ status: "completed", decision: "decline" })).toBe("Declined file change");
  expect(approval({ status: "cancelled" })).toBe("Approval requested");
  expect(approval({ requestKind: "mcp-elicitation", appName: "Linear" })).toBe(
    "Linear asks for approval",
  );
});

it("quotes the first question", () => {
  const label = (...texts: string[]) =>
    questionRequestLabel(
      { questions: texts.map((question) => ({ question })) } as unknown as Parameters<
        typeof questionRequestLabel
      >[0],
      mSource,
    );
  expect(label("Which\n database?")).toBe("Asked: Which database?");
  expect(label("Which database?", "Which port?")).toBe("Asked 2 questions: Which database?");
  expect(label()).toBe("Input requested");
});
