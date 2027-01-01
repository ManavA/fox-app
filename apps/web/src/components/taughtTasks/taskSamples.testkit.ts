import type { TaskStep, TaughtTask, TaughtTasksState } from "@t3tools/contracts/taughtTasks";

const app = { name: "Ledger", id: "com.example.ledger" };
const step = (id: string, window: string, change: Partial<TaskStep>): TaskStep => ({
  id,
  do: "click",
  app,
  window,
  ...change,
});
const control = (role: string, name: string) => ({ role, name, path: [], nth: 1 });

export const reportTask: TaughtTask = {
  version: 1,
  fields: [
    {
      id: "month",
      name: "Month",
      kind: "date",
      value: "November 2026",
      date: { format: "MMMM YYYY", from: "month-start", shift: -1 },
    },
    { id: "name", name: "File name", kind: "text", value: "Sales report" },
  ],
  skipped: ["Passwords"],
  items: [
    step("s1", "Ledger", { control: control("button", "Export") }),
    step("s2", "Export", { do: "set", control: control("field", "From"), text: "{{month}}" }),
    step("s3", "Export", { do: "set", control: control("field", "Save as"), text: "{{name}}" }),
    {
      id: "l1",
      do: "each",
      over: { kind: "rows", app, window: "Orders", table: control("table", "Orders") },
      steps: [
        step("s4", "Orders", { control: control("button", "Open") }),
        step("s5", "Orders", { do: "key", keys: "mod+s" }),
      ],
    },
    step("s6", "Message to the whole sales team", { control: control("button", "Send") }),
  ],
};

const title = "Monthly report";

export const quietState: TaughtTasksState = {
  canRecord: true,
  recording: null,
  draft: null,
  run: null,
  tasks: [{ projectId: null, name: "monthly-report", description: title, task: reportTask }],
};

export const recordingState: TaughtTasksState = {
  ...quietState,
  recording: { paused: false, steps: 3, last: 'Write "Sales report" in "Save as" in Export' },
};
export const draftState: TaughtTasksState = { ...quietState, draft: reportTask };

const run = { id: "run1", name: "monthly-report", done: 9, step: "s6" };
const words = 'Click "Send" in Message to the whole sales team';
export const runningState: TaughtTasksState = {
  ...quietState,
  run: { ...run, status: "next", words, round: { at: 2, of: 3 } },
};
export const questionState: TaughtTasksState = {
  ...quietState,
  run: { ...run, status: "asks", words, message: "" },
};
const gone = '"Send" is not there any more.';
export const findState: TaughtTasksState = {
  ...quietState,
  run: {
    ...run,
    status: "find",
    words,
    message: gone,
    candidates: [
      { id: "7", role: "button", name: "Send now", near: "Toolbar" },
      { id: "9", role: "button", name: "Schedule", near: "Toolbar" },
    ],
  },
};
