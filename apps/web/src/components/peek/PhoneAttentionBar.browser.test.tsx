import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import type { AttentionItem } from "../../state/attention";
import { AttentionBar } from "./PhoneAttentionBar";

const item = (threadId: string, name: string) =>
  ({
    kind: "chat",
    reason: "question",
    key: threadId,
    name,
    computer: "Workshop",
    ref: { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make(threadId) },
  }) as AttentionItem;

it("counts the waiting requests and opens the first one", async () => {
  const open = vi.fn();
  const items = [item("a", "Fix the discount"), item("b", "Add a page")];
  await using screen = await render(<AttentionBar items={items} onOpen={open} />);
  const bar = screen.getByRole("button", { name: /2 need you/ });
  await expect.element(bar).toHaveTextContent("2 need youFix the discount");
  await bar.click();
  expect(open).toHaveBeenCalledExactlyOnceWith(items[0]);

  await screen.rerender(<AttentionBar items={items.slice(1)} onOpen={open} />);
  await expect.element(screen.getByRole("button", { name: /Add a page/ })).toBeVisible();
  await screen.rerender(<AttentionBar items={[]} onOpen={open} />);
  await expect.element(screen.getByRole("button")).not.toBeInTheDocument();
});
