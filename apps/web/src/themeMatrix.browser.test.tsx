import { AuthAccessWriteScope, AuthStandardClientScopes } from "@t3tools/contracts/auth";
import {
  NodeId,
  RunId,
  RuntimeRequestId,
  type ThreadId,
  TurnItemId,
  ProjectId,
} from "@t3tools/contracts/baseSchemas";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type { TaughtTasksState } from "@t3tools/contracts/taughtTasks";
import type { TerminalSessionSnapshot } from "@t3tools/contracts/terminal";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { Plan, PlanAppResult } from "@t3tools/contracts/commander";
import {
  DEFAULT_GOAL_LIMITS,
  type Goal,
  type GoalCheckResult,
  type GoalTurn,
} from "@t3tools/contracts/goal";
import { OPEN_GOAL_PANEL } from "./components/goal/goalEvents";
import { createModelCapabilities } from "@t3tools/shared/model";
import { getThemeColorsForAppearance, type ThemeAppearance } from "@t3tools/shared/themePalettes";
import { APP_THEMES } from "@t3tools/shared/themeCollection";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/components/ChatView";
import "@fontsource-variable/inter";
import "~/index.css";
import { saveTour } from "~/components/tour/tourStore";
import { closeSteps } from "~/components/chat/steps/stepsStore";
import { openCommandPalette } from "~/commandPaletteBus";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { openPageChanges, pageChangesDialogAtom } from "~/components/pageChanges/usePageChanges";
import { closePromptDialog, openPromptDialog } from "~/components/prompts/promptDialogStore";
import { toastManager } from "~/components/ui/toast";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { newChatPath, sampleBot, startNewChat } from "../test/sampleBot";
import {
  draftState,
  findState,
  questionState,
  quietState,
  recordingState,
  runningState,
} from "~/components/taughtTasks/taskSamples.testkit";
import { previewThemePalette } from "~/themePalette";
import { WORKSPACE_LAYOUT_STORAGE_KEY, workspaceLayoutStore } from "~/workspaceLayoutStore";
import {
  answerRpc,
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../test/fakeEnvironment";
import { answerRunSteps, fakeStepList } from "../test/fakeRunSteps";
import { samplePageChanges, samplePicture } from "../test/pageChanges";
import { layoutIssues } from "../test/layoutIssues";
import { openSampleTour } from "../test/sampleTour";
import { answerTaughtTasks, setTaughtTasks } from "../test/fakeTaughtTasks";
import { openApp } from "../test/openApp";
import { contrastIssues, selectionIssues, takePicture } from "../test/themeAudit";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- The socket is the only fake layer.
vi.mock("../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Stored pictures need a server; these are drawn in the page.
vi.mock(import("~/assets/assetUrls"), async (original) => ({
  ...(await original()),
  useAssetUrlState: (_environment, resource) => samplePicture(resource),
}));

const select = (
  id: string,
  label: string,
  currentValue: string,
  labels: ReadonlyArray<string>,
) => ({
  id,
  label,
  type: "select" as const,
  currentValue,
  ...(id === "thinking" ? { role: "reasoning" as const } : {}),
  options: labels.map((name) => ({ id: name.toLowerCase(), label: name })),
});
const THINKING = ["Low", "Medium", "High", "Extra high", "Max"];
const model = (
  slug: string,
  name: string,
  notice: string,
  contextWindowTokens: number,
  more: object = {},
) => ({
  slug,
  name,
  notice,
  contextWindowTokens,
  isCustom: false,
  capabilities: createModelCapabilities({
    optionDescriptors: [
      select("thinking", "Thinking", "high", THINKING),
      {
        ...select("serviceTier", "Speed", "standard", ["Standard"]),
        options: [
          { id: "standard", label: "Standard" },
          { id: "priority", label: "Fast", description: "Uses your usage limit faster" },
        ],
      },
      { id: "webSearch", label: "Web search", type: "boolean", currentValue: true },
    ],
  }),
  ...more,
});
const PROVIDERS = [
  {
    ...CODEX_PROVIDER,
    models: [
      model("gpt-5.4", "5.4 Sol", "Fast everyday work", 256_000),
      model("gpt-5.5", "5.5 Astra", "Complex work across many files", 1_000_000),
      model("gpt-5.4-luna", "5.4 Luna", "Lightweight tasks", 128_000),
      model("gpt-5.3", "5.3 Terra", "Straightforward edits", 256_000),
      model("gpt-5.1", "5.1 Sol", "Earlier everyday model", 256_000, { isLegacy: true }),
    ],
  },
  {
    ...CLAUDE_PROVIDER,
    models: [
      model("claude-opus-4-6", "Opus 4.6", "Long and difficult work", 1_000_000),
      model("claude-haiku-4-5", "Haiku 4.5", "Quick answers", 200_000),
    ],
  },
];
const RECENT = "t3code:recent-models:v1";

const build = threadWithHistory("build", 1);
const AT = build.runs[0]!.requestedAt;
const runId = RunId.make("build-run-0");
const item = (thread: ThreadId, id: string, ordinal: number, run: RunId | null = null) => ({
  id: TurnItemId.make(id),
  threadId: thread,
  runId: run,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal,
  status: "completed" as const,
  title: null,
  startedAt: AT,
  completedAt: AT,
  updatedAt: AT,
});
const REPLY = `## Build complete

The north ridge loop is **6.4 km** with \`350 m\` of climbing. See [the route notes](https://example.com/notes).

\`\`\`ts
// Clamp the marker to the printed map.
export function clamp(value: number, limit = 42) {
  return value > limit ? "outside" : \`km \${value}\`;
}
\`\`\`

\`\`\`diff
- const distance = 6.1;
+ const distance = 6.4;
\`\`\`

| Check | Result |
| --- | --- |
| Route distance | 6.4 km |
| Junction markers | 8 verified |

> Proof: 12 checks passed.`;

const chat: FakeThread = {
  ...build,
  title: "Check the north ridge route",
  items: [
    { ...build.items[0]!, text: "Build the trail map, then tabulate the checks." } as never,
    {
      ...item(build.id, "build-command", 1, runId),
      type: "command_execution",
      input: "trail-map build --print",
      output: "12 checks passed\nWrote dist/north-ridge.html",
      exitCode: 0,
    },
    {
      ...item(build.id, "build-change", 2, runId),
      type: "file_change",
      fileName: "src/route.ts",
      additions: 1,
      deletions: 1,
      diffStr:
        "--- a/src/route.ts\n+++ b/src/route.ts\n@@ -1,2 +1,2 @@\n-const distance = 6.1;\n+const distance = 6.4;\n export { distance };\n",
    },
    { ...build.items[1]!, ordinal: 3, text: REPLY } as never,
  ],
};
const approvalId = RuntimeRequestId.make("approval");
const questionId = RuntimeRequestId.make("question");
const waiting = (name: string, title: string, id: RuntimeRequestId, asked: object): FakeThread => {
  const base = threadWithHistory(name, 1);
  const activeRun = { ...base.runs[0]!, status: "running" as const, completedAt: null };
  return {
    ...base,
    title,
    runs: [activeRun],
    items: [
      { ...base.items[0]!, text: "Prepare the printable map of the north ridge." } as never,
      {
        ...item(base.id, `${name}-read`, 1, activeRun.id),
        type: "command_execution",
        input: "trail-map check",
        output: "8 markers",
        exitCode: 0,
      },
      {
        ...item(base.id, `${name}-item`, 2, activeRun.id),
        status: "running",
        completedAt: null,
        requestId: id,
        ...asked,
      } as never,
    ],
    runtimeRequests: [
      {
        id,
        nodeId: NodeId.make(`${name}-node`),
        providerTurnId: null,
        nativeRequestRef: null,
        kind: name === "question" ? "user_input" : "command",
        status: "pending",
        responseCapability: { type: name === "question" ? "message" : "live" },
        createdAt: AT,
        resolvedAt: null,
      } as never,
    ],
    shell: {
      status: "waiting",
      activeRunId: activeRun.id,
      pendingRuntimeRequest: {
        id,
        kind: name === "question" ? "user_input" : "command",
        createdAt: AT,
        status: "pending",
      } as never,
    },
  };
};
const approval = waiting("approval", "Review the route build", approvalId, {
  type: "approval_request",
  requestKind: "command",
  prompt: "trail-map publish --route north-ridge",
  command: { text: "trail-map publish --route north-ridge", cwd: "/workspace/render" },
  reason: "The map is sent to the ranger station.",
});
const question = waiting("question", "Choose the north ridge path", questionId, {
  type: "user_input_request",
  questions: [
    {
      id: "route",
      header: "North ridge",
      question: "Which route should appear on the printable map?",
      options: [
        { label: "North ridge loop (Recommended)", description: "6.4 km with 350 m of climbing" },
        { label: "Creek crossing", description: "Shorter, closed after rain" },
        { label: "Lake shore", description: "Flat and open all year" },
        { label: "Both ridge and shore", description: "Two maps on one sheet" },
      ],
      multiSelect: false,
    },
  ],
});
const ownCopy: FakeThread = {
  ...threadWithHistory("own-copy", 1),
  title: "Redraw the creek crossing",
  worktreePath: "/workspace/render-copy",
};
const homeStatus = (threadId: ThreadId) => ({
  state: threadId === ownCopy.id ? ("clash" as const) : ("none" as const),
  files: 3,
  lines: 12,
  clashes: [
    { path: "src/route.ts", reason: "lines" as const },
    { path: "maps/creek.svg", reason: "present" as const },
  ],
  leftOut: [],
  commitBlock: null,
  added: null,
  target: null,
  copyExists: true,
});
const others = [
  "Mark the ridge junction",
  "Review the summit distances and compare them with the survey",
  "Check the switchbacks",
  "Compare the contour lines",
  "Trace the south fork",
  "Name the lake loop",
  "Export the printable map",
  "Review trail signs",
  "Update river crossings",
].map((title, index) => ({ ...threadWithHistory(`note-${index}`, 1), title }));
// oxlint-disable-next-line t3code/no-wall-clock-in-tests -- Only the ages in the pictures follow the clock; nothing asserts them.
const age = Date.now() - DateTime.toEpochMillis(AT) - 6 * 60_000;
const recent = <Value,>(value: Value): Value => {
  if (DateTime.isDateTime(value)) return DateTime.add(value, { milliseconds: age }) as Value;
  if (Array.isArray(value)) return value.map(recent) as Value;
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, recent(entry)]),
  ) as Value;
};
const goalChat = { ...threadWithHistory("goal", 1), title: "Finish the printable map" };
const tests = { type: "command" as const, command: "trail-map test" };
const printBuild = { type: "command" as const, command: "trail-map build --print" };
const GOAL: Goal = {
  goalId: "goal",
  threadId: goalChat.id,
  projectId: ProjectId.make("project"),
  text: "The printable map shows every junction",
  checks: [tests, printBuild],
  limits: DEFAULT_GOAL_LIMITS,
  otherAgent: true,
  status: "stopped",
  stopReason: "no-progress",
  missing: ["trail-map build --print fails"],
  needsYou: false,
  held: false,
  turns: 4,
  tokens: 84_000,
  workedMs: 754_000,
  workingSince: null,
  results: [
    { check: tests, status: "passed", exitCode: 0, output: "12 checks passed", durationMs: 2_400 },
    {
      check: printBuild,
      status: "failed",
      exitCode: 1,
      output: "Marker 7 lies outside the sheet",
      durationMs: 900,
    },
  ],
  changedSince: true,
  review: null,
  editedTests: ["test/markers.test.ts"],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:12:00.000Z",
  endedAt: "2026-01-01T00:12:00.000Z",
};
const GOAL_TURNS: ReadonlyArray<GoalTurn> = (
  ["continue", "continue", "other-approach", "stopped"] as const
).map((next, index) => ({
  turn: index + 1,
  at: "2026-01-01T00:00:00.000Z",
  agent: "codex gpt-5.4",
  passed: 1,
  checks: 2,
  missing: ["trail-map build --print fails"],
  next,
}));
const planChat = { ...threadWithHistory("plan", 1), title: "Commander" };
const planCheck = (command: string, status: "passed" | "failed"): GoalCheckResult => ({
  check: { type: "command", command },
  status,
  exitCode: status === "passed" ? 0 : 1,
  output: status === "passed" ? "" : "1 marker moved",
  durationMs: 900,
});
const planResult = (
  name: string,
  status: PlanAppResult["status"],
  more: Partial<PlanAppResult> = {},
): PlanAppResult => ({
  project: ProjectId.make(name),
  name,
  status,
  problem: null,
  detail: null,
  base: null,
  commit: null,
  threadId: null,
  before: [],
  after: [],
  changedTests: [],
  files: 1,
  ...more,
});
const PLAN: Plan = {
  planId: "plan",
  threadId: planChat.id,
  state: "on",
  version: 2,
  body: {
    title: "Keep the maps on the newest trail library",
    when: { project: ProjectId.make("trails"), branch: "main" as never, commits: "pushed" },
    task: "Bring the project to this version of the library. Change only what it needs.",
    apps: [
      {
        project: ProjectId.make("Map"),
        name: "Map",
        folder: "/work/map",
        prepare: "npm ci",
        checks: ["npm test"],
      },
      { project: ProjectId.make("Guide"), name: "Guide", checks: ["npm test"], env: ["MAP_KEY"] },
    ],
    agent: {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.5",
      options: [{ id: "effort", value: "high" }],
    },
    mode: "auto-accept-edits",
    limits: { atOnce: 2, minutes: 30, runsPerDay: 4 },
  },
  approved: { version: 1, at: "2026-01-01T00:00:00.000Z", by: "Fox" },
  look: null,
  runs: [
    {
      runId: "run",
      version: 1,
      kind: "run",
      from: "a",
      to: "b",
      state: "ended",
      startedAt: "2026-01-01T00:00:00.000Z",
      endedAt: "2026-01-01T00:10:00.000Z",
      apps: [
        planResult("Map", "passed"),
        planResult("Guide", "passed-tests-changed", { changedTests: ["guide.test.ts"] }),
        planResult("Poster", "failed", {
          before: [planCheck("npm test", "passed")],
          after: [planCheck("npm test", "failed")],
        }),
        planResult("Signs", "not-finished", { problem: "agent-stuck", detail: "Which colour?" }),
        planResult("Archive", "unreachable"),
      ],
    },
  ],
  updatedAt: "2026-01-01T00:10:00.000Z",
};

const THREADS = [chat, approval, question, goalChat, planChat, ownCopy, ...others].map(recent);

interface Scene {
  readonly path: string;
  readonly ready: string | RegExp;
  /** Left out where the screen is the same as another one. */
  readonly widths?: ReadonlyArray<number>;
  readonly before?: () => void;
  readonly open?: (width: number) => Promise<void>;
  readonly tasks?: TaughtTasksState;
  /** The computer has Bots. */
  readonly bots?: boolean;
  /** What stands in front; the layout check leaves out what it covers. */
  readonly front?: string;
}
const button = (name: string | RegExp) => page.getByRole("button", { name }).first();
const chatPath = `/${ENVIRONMENT_ID}/${chat.id}`;
const pane = async (name: string) => {
  await page.getByRole("button", { name: "Split", exact: true }).first().click();
  await expect.element(page.getByRole("menuitemcheckbox", { name }).first()).toBeVisible();
  await page.getByRole("menuitemcheckbox", { name }).first().click();
  await vi.waitFor(
    () =>
      expect(document.querySelector(`[data-workspace-pane][aria-label^="${name}"]`)).not.toBeNull(),
    { timeout: 5_000 },
  );
};
const TASK = { front: '[role="dialog"]', path: chatPath };
const openStepBar = async () => {
  closeSteps();
  const open = button("Go through the steps");
  await expect.element(open).toHaveAttribute("aria-pressed", "false");
  (open.element() as HTMLElement).click();
  const slider = page.getByRole("slider", { name: "Step" });
  await expect.element(slider).toBeVisible();
  (slider.element() as HTMLElement).focus();
  await userEvent.keyboard("{Home}".concat("{ArrowRight}".repeat(16)));
  await expect.element(page.getByText("Step 17 of 24")).toBeVisible();
};
const note = (handle: string, text: string, byPerson: boolean) => ({
  handle,
  text,
  kind: "fact",
  projectId: null,
  byPerson,
  savedAt: "2026-01-01T00:00:00Z",
  archived: false,
  chats: [{ threadId: chat.id, title: chat.title }],
});
const SCENES: Record<string, Scene> = {
  chat: {
    path: chatPath,
    ready: "Build complete",
    open: async (width) => {
      if (width > 700) return page.getByText("Show more").first().click();
      // A long new answer opens at its first line; this scene shows the table and the quote at its end.
      await vi.waitFor(() => {
        document.querySelector<HTMLElement>('[data-scroll-to-end="true"]')?.click();
        const list = document.querySelector(".messages-timeline-scroll")!;
        expect(list.scrollHeight - list.clientHeight - list.scrollTop).toBeLessThanOrEqual(1);
      });
    },
  },
  approval: { path: `/${ENVIRONMENT_ID}/${approval.id}`, ready: "Approve" },
  question: { path: `/${ENVIRONMENT_ID}/${question.id}`, ready: "Creek crossing" },
  picker: {
    front: '[data-slot="popover-popup"]',
    path: chatPath,
    ready: "Build complete",
    open: async () => {
      document.querySelector<HTMLElement>('[data-chat-provider-model-picker="true"]')!.click();
      await expect.element(page.getByText("Lightweight tasks")).toBeVisible();
    },
  },
  changes: {
    front: '[data-workspace-pane][aria-label^="Changes"]',
    path: `/${ENVIRONMENT_ID}/${ownCopy.id}`,
    ready: "Redraw the creek crossing",
    open: async () => {
      await pane("Changes");
      await expect.element(page.getByText("Let the agent fit it")).toBeVisible();
    },
  },
  terminal: {
    front: '[data-workspace-pane][aria-label^="Terminal"]',
    path: chatPath,
    ready: "Build complete",
    open: async () => pane("Terminal"),
  },
  "settings-list": {
    widths: [390],
    front: "[data-app-modal]",
    path: "/settings",
    ready: "Appearance",
  },
  settings: {
    front: "[data-app-modal]",
    path: "/settings/general",
    ready: "Navigation entries",
  },
  goal: {
    path: `/${ENVIRONMENT_ID}/${goalChat.id}`,
    ready: "The printable map shows every junction",
    open: async () => {
      await button(/The printable map shows every junction/).click();
      await expect.element(page.getByText("Tests were changed")).toBeVisible();
    },
  },
  plan: {
    front: '[data-slot="popover-popup"]',
    path: `/${ENVIRONMENT_ID}/${planChat.id}`,
    ready: PLAN.body.title,
    open: async () => {
      await button(new RegExp(PLAN.body.title)).click();
      await page.getByText("Checks failed").click();
      await expect.element(page.getByText("On the agent's commit")).toBeVisible();
      button("Turn on").element().scrollIntoView({ block: "nearest" });
    },
  },
  tour: {
    front: 'section[aria-label="Walkthrough"]',
    path: chatPath,
    ready: "Build complete",
    open: async () => {
      openSampleTour({ step: "find", chat: chat.id });
      await expect.element(page.getByText("Find anything")).toBeVisible();
      // The walkthrough dims the rest of the window on purpose, so this is measured without it.
      const bright = document.createElement("style");
      bright.textContent = `.tour-spot, [data-workspace-area="tour"] { box-shadow: none !important; }`;
      document.querySelector('section[aria-label="Walkthrough"]')!.append(bright);
      // The card covers half of this line. The chat scene measures it uncovered.
      document
        .querySelector('[data-testid="sidebar-agents-idle"]')
        ?.setAttribute("data-theme-audit-skip", "");
    },
  },
  walkthrough: { front: "[data-app-modal]", path: "/walkthrough", ready: "See and undo changes" },
  "goal-panel": {
    front: '[role="dialog"]',
    path: chatPath,
    ready: "Build complete",
    open: async () => {
      window.dispatchEvent(new Event(OPEN_GOAL_PANEL));
      await expect
        .element(page.getByRole("textbox", { name: "Command of check 1" }))
        .toHaveValue("trail-map test");
    },
  },
  search: {
    front: '[data-testid="command-palette"]',
    path: chatPath,
    ready: "Build complete",
    open: async () => {
      openCommandPalette({ query: "notifications" });
      await expect.element(page.getByRole("switch").first()).toBeVisible();
    },
  },
  memory: { front: "[data-app-modal]", path: "/memory", ready: "Loaves cost 4 dollars." },
  help: { front: "[data-app-modal]", path: "/help?page=memory", ready: "Save a note" },
  dialog: {
    front: '[role="dialog"]',
    path: chatPath,
    ready: "Build complete",
    open: async (width) => {
      if (width < 700) document.querySelector<HTMLElement>('[data-sidebar="trigger"]')?.click();
      await button("Add project").click();
      await expect.element(page.getByRole("dialog").first()).toBeVisible();
    },
  },
  "task-recording": {
    front: '[aria-label="Teach a task"]',
    path: chatPath,
    ready: "Fox is recording",
    tasks: recordingState,
  },
  "task-running": {
    front: '[aria-label="monthly-report"]',
    path: chatPath,
    ready: "Do this step",
    tasks: runningState,
  },
  "task-steps": {
    ...TASK,
    ready: "New task",
    tasks: draftState,
    open: async () => {
      await button(/^Write "\[File name\]"/u).click();
      await expect.element(page.getByLabelText("Text", { exact: true })).toBeVisible();
    },
  },
  "task-question": { ...TASK, ready: "Continue?", tasks: questionState },
  "task-find": {
    ...TASK,
    ready: "Which one is it?",
    tasks: findState,
    open: async () => page.getByRole("radio", { name: /^Send now/u }).click(),
  },
  steps: {
    front: "[data-step-bar]",
    widths: [390, 1280, 1920],
    path: chatPath,
    ready: "Build complete",
    open: async (width) => {
      await openStepBar();
      if (width > 700) await button("Changes at this step").click();
      await vi.waitFor(() => {
        const box = document.querySelector("[data-step-shown]")!.getBoundingClientRect();
        expect(box.top).toBeGreaterThan(0);
        expect(box.bottom).toBeLessThan(700);
      });
    },
  },
  "steps-changes": {
    path: chatPath,
    front: "[data-step-changes]",
    ready: "Build complete",
    widths: [390, 778],
    open: async () => {
      await openStepBar();
      await button("Changes at this step").click();
      await expect.element(button("Since the turn began")).toBeVisible();
    },
  },
  "steps-search": {
    front: '[role="dialog"]',
    path: chatPath,
    ready: "Build complete",
    open: async () => {
      await openStepBar();
      await button("Find the step that broke it").click();
      await expect.element(page.getByText(/^First fails at/)).toBeVisible();
    },
  },
  "steps-again": {
    front: '[role="dialog"]',
    path: chatPath,
    ready: "Build complete",
    open: async () => {
      await openStepBar();
      await button("Start again from here").click();
      await expect.element(page.getByText(/^Start again from step/)).toBeVisible();
    },
  },
  notification: {
    front: "[data-chat-composer-main-surface]",
    path: chatPath,
    ready: "Build complete",
    open: async () => {
      for (const type of ["success", "error"] as const) {
        toastManager.add({
          type,
          title: type === "success" ? "Trail map exported" : "The ranger station did not answer",
          description: "The printable route is ready.",
          timeout: 600_000,
        });
      }
      await expect.element(page.getByText("Trail map exported").first()).toBeVisible();
    },
  },
};

SCENES["page changes"] = {
  front: '[role="dialog"]',
  path: chatPath,
  ready: "Build complete",
  open: async () => {
    openPageChanges({ environmentId: ENVIRONMENT_ID, threadId: chat.id });
    await button("Comment on change 1").click();
    await expect
      .element(page.getByRole("textbox", { name: "Comment for the agent" }))
      .toBeVisible();
  },
};

const promptPlace = { environmentId: ENVIRONMENT_ID, projectId: null };
SCENES["save-prompt"] = {
  front: '[role="dialog"]',
  path: chatPath,
  ready: "Build complete",
  open: async () => {
    openPromptDialog({ kind: "save", place: promptPlace, text: "Review {file}" });
    await page.getByLabelText("Name").fill("Review a file");
    await expect.element(page.getByText("/review-a-file")).toBeVisible();
  },
};
SCENES["saved-prompts"] = {
  front: '[role="dialog"]',
  path: chatPath,
  ready: "Build complete",
  open: async () => {
    openPromptDialog({ kind: "list", place: promptPlace, text: "", onUse: () => {} });
    await expect.element(page.getByText("/review-a-file")).toBeVisible();
  },
};

const botChat = { ...recent(threadWithHistory("bot-home", 1)), title: "Morning summary" };
const BOTS = [
  sampleBot({
    botId: "commander",
    kind: "commander",
    name: "Commander",
    homeThreadId: planChat.id,
    routines: [],
    recentNotes: [],
  }),
  sampleBot({
    homeThreadId: botChat.id,
    recentNotes: [
      {
        noteId: 1,
        threadId: botChat.id,
        text: "The ranger station reads the map on Mondays.",
        at: DateTime.formatIso(recent(AT)),
      },
    ],
  }),
  sampleBot({
    botId: "bot:ridge",
    name: "Pull request reviewer",
    icon: "branch",
    state: "paused",
    homeThreadId: approval.id,
  }),
];
SCENES["bot chat"] = {
  bots: true,
  path: `/${ENVIRONMENT_ID}/${botChat.id}`,
  ready: "Bot settings",
};
SCENES["bot page"] = {
  bots: true,
  front: "[data-app-modal]",
  path: "/bots?bot=bot:morning",
  ready: "Last 7 days",
};
SCENES["bot picker"] = {
  bots: true,
  front: '[data-slot="popover-popup"]',
  path: newChatPath,
  before: () => startNewChat("Name the lake loop"),
  ready: "5.4 Sol",
  open: async () => {
    document.querySelector<HTMLElement>('[data-chat-provider-model-picker="true"]')!.click();
    await expect.element(page.getByText("Lightweight tasks")).toBeVisible();
  },
};
SCENES["bots"] = {
  bots: true,
  front: "[data-app-modal]",
  path: "/bots",
  ready: "Make a Bot",
};
SCENES["make a bot"] = {
  bots: true,
  front: "[data-app-modal]",
  path: "/bots?make=true",
  ready: "What should it do?",
};
SCENES["check a bot"] = {
  bots: true,
  front: "[data-app-modal]",
  path: "/bots?make=true",
  ready: "What should it do?",
  open: async () => {
    await page.getByText("Morning summary").last().click();
    await expect.element(page.getByText("Starts turned off.", { exact: false })).toBeVisible();
    await page.getByLabelText("What to do").fill("");
    const lack = page.getByText("Write what the routine should do.");
    await expect.element(lack).toBeVisible();
    lack.element().scrollIntoView({ block: "end" });
  },
};

// The last one: the sidebar stays folded.
SCENES["bots folded"] = {
  bots: true,
  widths: [1280],
  path: `/${ENVIRONMENT_ID}/${botChat.id}`,
  ready: "Bot settings",
  open: async () => {
    const group = page.getByTestId("sidebar-bots");
    const fold = group.getByRole("button", { name: /^Bots/u });
    if (fold.element().getAttribute("aria-expanded") === "true") await fold.click();
    await expect.element(group.getByText("Needs you")).toBeVisible();
  },
};

const only = import.meta.env.VITE_THEME_ONLY as string | undefined;
const pictures = import.meta.env.VITE_THEME_PICTURES as string | undefined;
const widths = pictures
  ? ((import.meta.env.VITE_THEME_WIDTHS as string | undefined) ?? "390,778,1280")
      .split(",")
      .map(Number)
  : [390, 778, 1280];
const FORMS = APP_THEMES.flatMap((theme) =>
  (["light", "dark"] as const)
    .filter((mode) => getThemeColorsForAppearance(theme, mode) !== null)
    .map((mode): readonly [string, ThemeAppearance] => [theme.id, mode]),
).filter(([id]) => only === undefined || only.split(",").includes(id));

function registerThemeScenes(scenes: [string, Scene][], timeout: number) {
  // oxlint-disable-next-line t3code/no-test-timeout-or-unreasoned-skip -- The chat scene took 302s in the full Web run.
  it.each(scenes)("every theme keeps %s readable", { timeout }, async (name, scene) => {
    localStorage.setItem(RECENT, JSON.stringify([{ instanceId: "codex", model: "gpt-5.4-luna" }]));
    const terminal = (input: { threadId: string; terminalId: string; cwd: string }) =>
      ({
        threadId: input.threadId,
        terminalId: input.terminalId,
        cwd: input.cwd,
        worktreePath: null,
        status: "running",
        pid: 42,
        history:
          "$ trail-map build\r\n\u001b[32m12 checks passed\u001b[0m\r\n\u001b[31m1 marker moved\u001b[0m\r\n\u001b[34mdist/north-ridge.html\u001b[0m\r\n$ ",
        exitCode: null,
        exitSignal: null,
        label: "Terminal",
        updatedAt: "2026-01-01T00:00:00.000Z",
      }) as TerminalSessionSnapshot;
    using _open = answerRpc(WS_METHODS.terminalOpen, (input: never) =>
      Effect.succeed(terminal(input)),
    );
    using _attach = answerRpc(WS_METHODS.terminalAttach, (input: never) =>
      Stream.concat(
        Stream.make({ type: "snapshot" as const, snapshot: terminal(input) }),
        Stream.never,
      ),
    );
    using _goals = answerRpc(WS_METHODS.goalSubscribe, (input: never) => {
      const { threadId } = input as { readonly threadId?: string };
      return Stream.concat(
        Stream.make(
          threadId === goalChat.id
            ? { goals: [GOAL], turns: GOAL_TURNS }
            : { goals: [], turns: [] },
        ),
        Stream.never,
      );
    });
    using _plans = answerRpc(WS_METHODS.planSubscribe, (input: never) =>
      Stream.concat(
        Stream.make({
          plans: (input as { readonly threadId?: string }).threadId === planChat.id ? [PLAN] : [],
          workflows: true,
          mayApprove: true,
        }),
        Stream.never,
      ),
    );
    using _bots = answerRpc(WS_METHODS.botSubscribe, () =>
      Stream.concat(Stream.make({ bots: BOTS, mayDecide: true }), Stream.never),
    );
    using _proposal = answerRpc(WS_METHODS.goalPropose, () =>
      Effect.succeed({
        checks: [
          { check: tests, kind: "test" },
          { check: printBuild, kind: "build" },
        ],
      }),
    );
    using _prompts = answerRpc(WS_METHODS.savedPromptsList, () =>
      Effect.succeed([{ place: "all", name: "review-a-file", text: "Review {file}" }]),
    );
    using _tasks = answerTaughtTasks();
    setTaughtTasks(scene.tasks ?? quietState);
    using _steps = answerRunSteps(
      fakeStepList(chat.id, runId, (number) =>
        number === 17 ? "build-command" : `build-step-${number}`,
      ),
      {
        badStep: 17,
        goodStep: 16,
        checks: [
          { step: 24, result: "failed", exitCode: 1, durationMs: 400, output: "1 marker moved" },
          { step: 0, result: "passed", exitCode: 0, durationMs: 380, output: "" },
          { step: 12, result: "passed", exitCode: 0, durationMs: 390, output: "" },
          { step: 17, result: "failed", exitCode: 1, durationMs: 410, output: "1 marker moved" },
        ],
      },
    );
    using _status = answerRpc(WS_METHODS.homeStatus, ({ threadId }: { threadId: ThreadId }) =>
      Effect.succeed(homeStatus(threadId)),
    );
    using _changes = answerRpc(WS_METHODS.homeChatChanges, () =>
      Effect.succeed({
        files: [
          {
            path: "src/route.ts",
            additions: 1,
            deletions: 1,
            sharedWith: [{ threadId: chat.id, title: chat.title }],
          },
        ],
        patch:
          "diff --git a/src/route.ts b/src/route.ts\n--- a/src/route.ts\n+++ b/src/route.ts\n@@ -1,2 +1,2 @@\n-const distance = 6.1;\n+const distance = 6.4;\n export { distance };\n",
        truncated: false,
        known: true,
      }),
    );
    using _pages = answerRpc(WS_METHODS.pageChangesSubscribe, () =>
      Stream.concat(
        Stream.make({
          runs: [samplePageChanges(chat.id, runId)],
          comparing: false,
          start: null,
        }),
        Stream.never,
      ),
    );
    using _notes = answerRpc(WS_METHODS.memoryList, () =>
      Effect.succeed({
        notes: [
          note("g:1", "Loaves cost 4 dollars.", true),
          note("g:2", "The bakery opens at seven.", false),
        ],
      }),
    );
    using _environment = installFakeEnvironment(scene.bots ? [...THREADS, botChat] : THREADS, {
      bots: scene.bots === true,
      memoryNotes: true,
      scopes: [...AuthStandardClientScopes, AuthAccessWriteScope],
      providers: PROVIDERS,
      acceptCommands: true,
      goals: true,
      plans: true,
      taughtTasks: scene.tasks !== undefined,
      runSteps: true,
      resultHome: true,
      settings: { favorites: [{ provider: "codex", model: "gpt-5.5" }] },
    });
    const failures = new Map<string, string[]>();
    const add = (where: string, issues: ReadonlyArray<string>) => {
      for (const issue of issues) failures.set(issue, [...(failures.get(issue) ?? []), where]);
    };
    for (const width of widths.filter((width) => scene.widths?.includes(width) ?? true)) {
      await page.viewport(width, 900);
      localStorage.removeItem(WORKSPACE_LAYOUT_STORAGE_KEY);
      workspaceLayoutStore.setState(workspaceLayoutStore.getInitialState());
      await using _app = await openApp(scene.path, () => {
        scene.before?.();
        __setClientSettingsForTests({
          ...DEFAULT_CLIENT_SETTINGS,
          windowLayout: "tabs",
          onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
          favorites: [{ provider: "codex" as never, model: "gpt-5.5" }],
        });
      });
      await expect.element(page.getByText(scene.ready).first(), { timeout: 12_000 }).toBeVisible();
      await scene.open?.(width);
      await document.fonts.ready;
      await vi.waitFor(() => expect(document.querySelector("[data-starting-style]")).toBeNull());
      const forms = pictures || width === 1280 || scene.widths ? FORMS : FORMS.slice(0, 2);
      for (const [id, mode] of forms) {
        previewThemePalette(id, mode);
        const picture = await takePicture();
        if (pictures) {
          await page.screenshot({
            path: `${pictures}/${name}-${width}-${id}-${mode}.png`,
            animations: "disabled",
            scale: "css",
          } as never);
        }
        const where = `${id} ${mode} ${width}`;
        add(where, contrastIssues(picture));
        add(where, selectionIssues(picture));
        add(where, layoutIssues(document.querySelector(scene.front ?? "body")!));
      }
      toastManager.close();
      closePromptDialog();
      saveTour(null);
      appAtomRegistry.set(pageChangesDialogAtom, null);
    }
    const report = [...failures].map(
      ([issue, places]) => `${issue}\n    ${places.length}: ${places.slice(0, 4).join(", ")}`,
    );
    expect(report.join("\n")).toBe("");
  });
}

const themeScenes = Object.entries(SCENES);
registerThemeScenes(
  themeScenes.filter(([name]) => name === "chat"),
  360_000,
);
registerThemeScenes(
  themeScenes.filter(([name]) => name !== "chat"),
  300_000,
);

it("shows a pending approval as one box in the interface font", async () => {
  using _environment = installFakeEnvironment(THREADS, { providers: PROVIDERS });
  await page.viewport(1280, 900);
  await using _app = await openApp(SCENES.approval!.path);
  const title = page.getByText("Command approval");
  await expect.element(title).toBeVisible();
  const card = title.element().closest<HTMLElement>("[data-approval-card]")!;
  const font = (element: Element) => getComputedStyle(element).fontFamily;
  expect(font(title.element())).toBe(font(document.body));
  expect(font(page.getByRole("button", { name: "Approve" }).element())).toBe(font(document.body));
  const steps = card.closest(".font-mono")!;
  expect(getComputedStyle(steps).borderInlineStartWidth).toBe("0px");
  expect(getComputedStyle(steps).backgroundColor).toBe("rgba(0, 0, 0, 0)");
  expect(card.querySelectorAll("div.border")).toHaveLength(0);
});

it("gives a waiting chat's title the width no time needs, and shows a cut title in full", async () => {
  using _environment = installFakeEnvironment(THREADS, { providers: PROVIDERS });
  await page.viewport(1280, 900);
  await using _app = await openApp(SCENES.chat!.path, () => {
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      windowLayout: "tabs",
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
  });
  const waitingTitle = page.getByText("Choose the north ridge path", { exact: true }).first();
  await expect.element(waitingTitle).toBeVisible();
  const title = waitingTitle.element();
  const row = title.closest<HTMLElement>("[data-sidebar-row]")!;
  const free = row.getBoundingClientRect().right - title.getBoundingClientRect().right;
  expect(free).toBeLessThan(14);

  const long = page.getByText("Review the summit distances and compare them with the survey");
  await expect.element(long.first()).toBeVisible();
  await long.first().hover();
  await expect.element(long.nth(1)).toBeVisible();
});
