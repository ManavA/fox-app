import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";
import { installFakeEnvironment, type FakeDriver } from "../test/fakeEnvironment";
import { openApp } from "../test/openApp";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- The socket is the only fake layer.
vi.mock("../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const open = async (path: string) => {
  await page.viewport(390, 844);
  return openApp(path);
};
const listed = (name: string) => page.getByRole("button", { name, exact: true });

// oxlint-disable-next-line t3code/no-test-timeout-or-unreasoned-skip -- The first start compiles the settings route.
it("starts settings on a phone with the named pages and leads there and back", async () => {
  using _environment = installFakeEnvironment([]);
  await using _app = await open("/settings");
  await expect.element(listed("Appearance"), { timeout: 40_000 }).toBeVisible();
  const name = listed("Appearance").element().querySelector("span")!;
  expect(name.getBoundingClientRect().width).toBeGreaterThan(40);
  await expect.element(page.getByRole("button", { name: "All settings" })).not.toBeInTheDocument();

  await listed("Appearance").click();
  await expect.element(page.getByRole("button", { name: "All settings" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "All settings" })).toHaveFocus();
  await expect.element(listed("Keyboard shortcuts")).not.toBeInTheDocument();

  await page.getByRole("button", { name: "All settings" }).click();
  await expect.element(listed("Keyboard shortcuts")).toBeVisible();
  await expect.element(listed("Appearance")).toHaveFocus();
}, 60_000);

it("opens a linked settings page itself on a phone", async () => {
  using _environment = installFakeEnvironment([]);
  await using _app = await open("/settings/appearance");
  await expect.element(page.getByRole("button", { name: "All settings" })).toBeVisible();
  await expect.element(listed("Keyboard shortcuts")).not.toBeInTheDocument();
});
