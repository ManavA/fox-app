import { expect, it, vi } from "vite-plus/test";
import { createAttentionTray } from "./attentionTray.ts";

it("keeps one tray, shows the latest count and releases it when disabled", () => {
  const icon = { destroy: vi.fn(), update: vi.fn() };
  const create = vi.fn(() => icon);
  const tray = createAttentionTray(create);
  tray.setCount(2);
  tray.configure(true);
  tray.configure(true);
  expect(create).toHaveBeenCalledTimes(1);
  expect(icon.update).toHaveBeenLastCalledWith(2);
  tray.setCount(0);
  expect(icon.update).toHaveBeenLastCalledWith(0);
  tray.configure(false);
  tray.configure(false);
  expect(icon.destroy).toHaveBeenCalledTimes(1);
  tray.setCount(1);
  expect(icon.update).toHaveBeenCalledTimes(2);
  tray.configure(true);
  expect(create).toHaveBeenCalledTimes(2);
  expect(icon.update).toHaveBeenLastCalledWith(1);
});
