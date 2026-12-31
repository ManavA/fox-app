import "~/index.css";

import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { PreviewPanelShell } from "../preview/PreviewPanelShell";
import { stackedThreadToast, ToastProvider, toastManager } from "./toast";

const description = "The folder is not empty. Choose another one.";
const actionProps = { children: "Show the folder", onClick: () => {} };
const kinds = (["info", "success", "warning", "error", "loading"] as const).flatMap((type) => {
  const title = `Could not clone owner/repo (${type})`;
  return [
    { type, title },
    { type, title, description, actionProps },
    stackedThreadToast({ type, title, description, actionProps }),
  ];
});
const places = [390, 520, 900].flatMap((width) =>
  [false, true].map((open) => [width, open] as const),
);

it.each(places)("keeps every notice readable at %i wide, panel open: %s", async (width, open) => {
  await page.viewport(width, 900);
  await using _screen = await render(
    <ToastProvider timeout={0}>
      <div className="flex h-screen">
        <main className="min-w-0 flex-1" />
        <PreviewPanelShell mode="inline" workspaceArea open={open}>
          <p>Panel</p>
        </PreviewPanelShell>
      </div>
    </ToastProvider>,
  );
  for (const kind of kinds) {
    const id = toastManager.add(kind);
    const title = page.getByText(kind.title as string);
    await expect.element(title).toBeVisible();
    const notice = document.querySelector('[data-slot="toast-viewport"]')!.getBoundingClientRect();
    expect(notice.width).toBeGreaterThanOrEqual(288);
    expect(notice.left).toBeGreaterThanOrEqual(0);
    expect(notice.right).toBeLessThanOrEqual(width);
    expect(title.element().getBoundingClientRect().width).toBeGreaterThan(80);
    toastManager.close(id);
    await expect.element(title).not.toBeInTheDocument();
  }
});
