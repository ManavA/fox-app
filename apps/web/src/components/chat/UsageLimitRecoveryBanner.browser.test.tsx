import { RunId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { ComposerBannerStack } from "./ComposerBannerStack";
import { useUsageLimitRecoveryBannerItem } from "./UsageLimitRecoveryBanner";

const selection = { instanceId: ProviderInstanceId.make("claude"), model: "fable" };
const onContinue = vi.fn(async () => {});
const onChange = vi.fn(async () => {});

const onRetry = vi.fn(async () => {});
const onChooseModel = vi.fn();
const onSetUpAgent = vi.fn();

function Notice({ ready, free = false }: { ready: boolean; free?: boolean }) {
  const item = useUsageLimitRecoveryBannerItem({
    runId: RunId.make("limited"),
    agent: free ? "OpenCode" : "Codex",
    free,
    resetAt: null,
    waitAt: "2026-12-27T12:02:00Z",
    canOperate: true,
    waiting: false,
    timestampFormat: "locale",
    choices: ready ? [{ name: "Claude", selection }] : [],
    onContinue,
    onRetry,
    onChooseModel,
    onSetUpAgent,
    onChange,
  });
  return <ComposerBannerStack detached items={item ? [item] : []} />;
}

it("offers one-click continuation and lets the user wait without a known reset", async () => {
  {
    await using screen = await render(<Notice ready />);
    await expect.element(screen.getByText("Codex reached its limit.")).toBeVisible();
    await screen.getByRole("button", { name: "Continue with Claude" }).click();
    expect(onContinue).toHaveBeenCalledWith(selection);
  }
  await using screen = await render(<Notice ready={false} />);
  await expect
    .element(screen.getByRole("button", { name: /Continue with/ }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Wait", exact: true }).click();
  expect(onChange).toHaveBeenCalledWith({
    runId: "limited",
    resetAt: "2026-12-27T12:02:00Z",
    autoResume: true,
  });
});

it("says that the free models share their limit and offers what helps", async () => {
  await using screen = await render(<Notice ready={false} free />);
  await expect
    .element(screen.getByText("The free limit of OpenCode is used up. All free models share it."))
    .toBeVisible();
  await screen.getByRole("button", { name: "Choose another model" }).click();
  expect(onChooseModel).toHaveBeenCalledOnce();
  await screen.getByRole("button", { name: "Try again" }).click();
  expect(onRetry).toHaveBeenCalledOnce();
  await screen.getByRole("button", { name: "Set up another agent" }).click();
  expect(onSetUpAgent).toHaveBeenCalledOnce();
});
