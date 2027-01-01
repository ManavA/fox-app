import type { DecisionAction, DecisionStatus } from "@t3tools/contracts/decisionEngine";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "../../index.css";
import { render } from "../../../test/render";
import { DecisionEngineSettings, LocalModelsSettings } from "./DecisionEngineSettings";

const model: DecisionStatus["models"][number] = {
  entry: {
    id: "local",
    name: "Local example",
    purpose: "Scores a short list of options.",
    quantization: "Q4",
    license: "Apache-2.0",
    source: "https://example.com/model",
    revision: "1",
    files: [],
    minimumMemoryBytes: 10,
    platforms: ["apple-silicon"],
    ready: true,
    unavailableReason: null,
  },
  fit: {
    compatible: true,
    rating: "fits",
    requiredMemoryBytes: 10,
    memoryBudgetBytes: 20,
    requiredDiskBytes: 10,
    reason: null,
  },
  download: {
    modelId: "local",
    state: "not-installed",
    downloadedBytes: 0,
    totalBytes: 10,
    inUse: false,
    error: null,
  },
};

const status: DecisionStatus = {
  canManage: true,
  settings: {
    enabled: true,
    modelId: "local",
    programPath: null,
    kinds: { "worker-question": "auto", "lesson-relevance": "off", "check-focus": "on" },
  },
  hardware: { platform: "apple-silicon", chip: null, memoryBytes: 20, diskBytes: 20 },
  models: [
    model,
    {
      ...model,
      entry: { ...model.entry, id: "large", name: "Large example" },
      fit: { ...model.fit, compatible: false, rating: "does-not-fit", reason: "Not enough memory" },
    },
  ],
  runner: "stopped",
  trialRunning: false,
  trialError: null,
  trials: [
    {
      kind: "worker-question",
      modelId: "local",
      fingerprint: "local",
      at: 1,
      enabledByTrial: true,
      rules: { right: 26, wrong: 14, unsure: 1, harmful: 1, modelCalls: 0, medianMs: 0 },
      model: { right: 35, wrong: 5, unsure: 1, harmful: 0, modelCalls: 4, medianMs: 200 },
      heldOut: {
        rules: { right: 15, wrong: 5, unsure: 1, harmful: 1, modelCalls: 0, medianMs: 0 },
        model: { right: 19, wrong: 1, unsure: 0, harmful: 0, modelCalls: 1, medianMs: 200 },
      },
    },
  ],
  recent: [{ kind: "check-focus", by: "rules", confidence: 0.75, at: 0 }],
};

it("lists fitting models first and offers explicit download and cancel actions", async () => {
  const actions: DecisionAction[] = [];
  const act = (action: DecisionAction) => actions.push(action);
  await using screen = await render(
    <LocalModelsSettings
      status={{ ...status, models: [...status.models].reverse() }}
      onAction={act}
    />,
  );
  await expect.element(screen.getByText("Large example")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Needs a larger computer" }).click();
  expect(screen.container.textContent?.indexOf("Local example")).toBeLessThan(
    screen.container.textContent?.indexOf("Large example") ?? 0,
  );
  await screen.getByRole("button", { name: "Download Local example" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Download Large example" }))
    .toBeDisabled();
  await screen.rerender(
    <LocalModelsSettings
      status={{
        ...status,
        models: [
          { ...model, download: { ...model.download, state: "downloading", downloadedBytes: 5 } },
          { ...model, entry: { ...model.entry, id: "other", name: "Other example" } },
        ],
      }}
      onAction={act}
    />,
  );
  await expect
    .element(screen.getByRole("progressbar", { name: "Downloading Local example" }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Download Other example" }))
    .toBeDisabled();
  await screen.getByRole("button", { name: "Pause download of Local example" }).click();
  expect(actions).toEqual([
    { action: "download", modelId: "local" },
    { action: "cancel", modelId: "local" },
  ]);
});

it("keeps decisions folded and leaves management controls unavailable to read-only sessions", async () => {
  const actions: DecisionAction[] = [];
  const act = (action: DecisionAction) => actions.push(action);
  await using screen = await render(<DecisionEngineSettings status={status} onAction={act} />);
  await expect
    .element(screen.getByText("With rules: 41 of 60. With Local example: 54 of 60."))
    .toBeVisible();
  await screen.getByText("Trial details").click();
  await expect.element(screen.getByText(/With Local example: 19 of 20\./)).toBeVisible();
  await expect.element(screen.getByText("4 model calls, 200 ms median")).toBeVisible();
  await expect
    .element(screen.getByText("Checks for the callers most likely to matter appear first."))
    .toBeVisible();
  await expect.element(screen.getByRole("switch", { name: "Worker questions" })).toBeChecked();
  await screen.getByRole("switch", { name: "Lesson relevance" }).click();
  await screen.getByRole("button", { name: "Use trial result for Lesson relevance" }).click();
  await expect.element(screen.getByText(/^Rules were enough/)).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Recent decisions" }).click();
  await expect.element(screen.getByText(/^Rules were enough · \S/)).toBeVisible();
  expect(actions).toEqual([
    { action: "kind", kind: "lesson-relevance", mode: "on" },
    { action: "kind", kind: "lesson-relevance", mode: "auto" },
  ]);
  await screen.rerender(
    <DecisionEngineSettings status={{ ...status, canManage: false }} onAction={act} />,
  );
  await expect.element(screen.getByRole("switch", { name: "Decision engine" })).toBeDisabled();
});

it("offers trial, selection, and removal only after the model is installed", async () => {
  const actions: DecisionAction[] = [];
  const act = (action: DecisionAction) => actions.push(action);
  const installed = { ...model, download: { ...model.download, state: "installed" as const } };
  const ready = { ...status, settings: { ...status.settings, modelId: null }, models: [installed] };
  await using screen = await render(
    <LocalModelsSettings status={{ ...ready, trials: [] }} onAction={act} />,
  );
  await screen.getByRole("button", { name: "Try on this Mac: Local example" }).click();
  const trial = status.trials[0]!;
  await screen.rerender(
    <LocalModelsSettings
      status={{ ...ready, trials: [{ ...trial, enabledByTrial: false }] }}
      onAction={act}
    />,
  );
  await expect.element(screen.getByText("Not better, left off")).toBeVisible();
  await screen.getByRole("button", { name: "Turn on Local example" }).click();
  await screen.rerender(
    <LocalModelsSettings
      status={{ ...ready, settings: { ...ready.settings, modelId: "local" } }}
      onAction={act}
    />,
  );
  await screen.getByRole("button", { name: "Turn off Local example" }).click();
  await screen.getByRole("button", { name: "Actions for Local example" }).click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  expect(actions).toEqual([
    { action: "try", modelId: "local" },
    { action: "select", modelId: "local", force: true },
    { action: "model-off", modelId: "local" },
    { action: "remove", modelId: "local" },
  ]);
});

it("puts a running or failed trial above the model list", async () => {
  const running = { ...status, trialRunning: true };
  const failed = { ...status, trialError: "Fox could not finish the trial." };
  const onAction = () => {};
  await using screen = await render(<LocalModelsSettings status={running} onAction={onAction} />);
  const models = screen.getByRole("heading", { name: "Small choices" });
  const precedesModels = (notice: Element) =>
    Boolean(notice.compareDocumentPosition(models.element()) & Node.DOCUMENT_POSITION_FOLLOWING);

  expect(precedesModels(screen.getByRole("status").element())).toBe(true);
  await screen.rerender(<LocalModelsSettings status={failed} onAction={onAction} />);
  expect(precedesModels(screen.getByRole("alert").element())).toBe(true);

  const gib = 1024 ** 3;
  await screen.rerender(
    <LocalModelsSettings
      status={{
        ...failed,
        hardware: { ...status.hardware, memoryBytes: 64 * gib },
        trialStartProblem: { reason: "low-memory", neededBytes: 5.5 * gib, freeBytes: 3 * gib },
      }}
      onAction={onAction}
    />,
  );
  await expect.element(screen.getByText(/64 GB memory/)).toBeVisible();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Not enough free memory. This model needs 5.5 GB and 3 GB is free.");
  await screen.rerender(
    <LocalModelsSettings
      status={{ ...failed, trialStartProblem: { reason: "failed" } }}
      onAction={onAction}
    />,
  );
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("This local model did not start.");
});

it("turns the selected model back on without resetting its decisions", async () => {
  const actions: DecisionAction[] = [];
  const installed = { ...model, download: { ...model.download, state: "installed" as const } };
  await using screen = await render(
    <LocalModelsSettings
      status={{ ...status, settings: { ...status.settings, enabled: false }, models: [installed] }}
      onAction={(action) => actions.push(action)}
    />,
  );
  await screen.getByRole("button", { name: "Turn on Local example" }).click();
  expect(actions).toEqual([{ action: "enabled", enabled: true }]);
});

it("offers a way to discard a failed partial download and explains how to set up the runner", async () => {
  const actions: DecisionAction[] = [];
  await using screen = await render(
    <LocalModelsSettings
      status={{
        ...status,
        hardware: { ...status.hardware, platform: "linux-graphics" },
        runner: "missing",
        models: [
          { ...model, download: { ...model.download, state: "failed", downloadedBytes: 5 } },
        ],
      }}
      onAction={(action) => actions.push(action)}
    />,
  );
  await screen.getByRole("button", { name: "Resume download of Local example" }).click();
  await screen.getByRole("button", { name: "Actions for Local example" }).click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  await screen.getByRole("button", { name: "Advanced" }).click();
  await expect
    .element(screen.getByText("The program that runs local models is missing"))
    .toBeVisible();
  expect(actions).toEqual([
    { action: "download", modelId: "local" },
    { action: "remove", modelId: "local" },
  ]);
});

it.each([
  ["unsupported", "This model requires Apple Silicon or supported Linux graphics."],
  ["linux-graphics", "Fox could not read the memory available for local models."],
] as const)(
  "shows why models are unavailable on %s before the list is expanded",
  async (platform, reason) => {
    await using screen = await render(
      <LocalModelsSettings
        status={{
          ...status,
          hardware: { ...status.hardware, platform, memoryBytes: null },
          models: [
            { ...model, fit: { ...model.fit, compatible: false, rating: "does-not-fit", reason } },
          ],
        }}
        onAction={() => {}}
      />,
    );
    await expect.element(screen.getByText(reason)).toBeVisible();
  },
);

it("can download the runner again when model files are already present", async () => {
  const actions: DecisionAction[] = [];
  await using screen = await render(
    <LocalModelsSettings
      status={{
        ...status,
        hardware: { ...status.hardware, platform: "linux-graphics" },
        runner: "missing",
        trials: [],
        settings: { ...status.settings, modelId: null },
        models: [
          { ...model, download: { ...model.download, state: "installed", downloadedBytes: 10 } },
        ],
      }}
      onAction={(action) => actions.push(action)}
    />,
  );
  await screen.getByRole("button", { name: "Download Local example" }).click();
  expect(actions).toEqual([{ action: "download", modelId: "local" }]);
});

it("shows the missing Mac bundle and offers only model downloads", async () => {
  const actions: DecisionAction[] = [];
  const missing = { ...status, runner: "missing" as const, runnerDownloadBytes: 17_992_012 };
  const act = (action: DecisionAction) => actions.push(action);
  await using screen = await render(<LocalModelsSettings status={missing} onAction={act} />);
  await expect
    .element(screen.getByText("This copy of Fox does not include the local model runner."))
    .toBeVisible();
  await expect.element(screen.getByText(/including the runner/)).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Download Local example" }).click();
  await screen.rerender(
    <LocalModelsSettings
      status={{
        ...missing,
        models: [
          { ...model, download: { ...model.download, state: "installed", downloadedBytes: 10 } },
        ],
      }}
      onAction={act}
    />,
  );
  await expect
    .element(screen.getByRole("button", { name: "Download Local example" }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Advanced" }).click();
  await screen
    .getByRole("textbox", { name: "Path to llama-server on this computer" })
    .fill("/opt/llama/bin/llama-server");
  await screen.getByRole("button", { name: "Save" }).click();
  expect(actions).toEqual([
    { action: "download", modelId: "local" },
    { action: "program", programPath: "/opt/llama/bin/llama-server" },
  ]);
});

it("shows the selected graphics card and includes the missing runner in the download size", async () => {
  await using screen = await render(
    <LocalModelsSettings
      status={{
        ...status,
        hardware: {
          platform: "linux-graphics",
          chip: null,
          gpuName: "NVIDIA GeForce RTX 4070 Ti SUPER",
          memoryBytes: 16_000_000_000,
          freeMemoryBytes: 12_000_000_000,
          diskBytes: null,
        },
        runner: "missing",
        runnerDownloadBytes: 672_880_591,
        models: [
          {
            ...model,
            download: { ...model.download, totalBytes: 3_816_314_208 },
          },
        ],
      }}
      onAction={() => {}}
    />,
  );

  await expect.element(screen.getByText(/NVIDIA GeForce RTX 4070 Ti SUPER/)).toBeVisible();
  await expect.element(screen.getByText(/4.5 GB to download, including the runner/)).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Download Local example" }))
    .toBeEnabled();
});

it("shows how much of a model is there", async () => {
  const download = {
    ...model.download,
    state: "downloading" as const,
    downloadedBytes: 1.1e9,
    totalBytes: 2.6e9,
  };
  await using models = await render(
    <LocalModelsSettings
      status={{ ...status, models: [{ ...model, download }] }}
      onAction={() => {}}
    />,
  );
  await expect.element(models.getByText("42 percent, 1.1 of 2.6 GB")).toBeVisible();
});
