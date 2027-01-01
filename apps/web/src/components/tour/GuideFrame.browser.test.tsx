import { useRef } from "react";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { GuideFrame, useSeen, visibleBoxOf } from "./GuideFrame";

it("marks only the part of a control that its list shows", () => {
  const list = document.createElement("div");
  list.style.cssText = "position:fixed;left:10px;top:100px;width:200px;height:50px;overflow-y:auto";
  list.innerHTML = '<div style="height:300px;width:150px"></div>';
  document.body.append(list);
  const control = list.firstElementChild!;
  expect(visibleBoxOf(control)).toEqual({ left: 10, top: 100, width: 150, height: 50 });
  list.scrollTop = 280;
  expect(visibleBoxOf(control)).toMatchObject({ top: 100, height: 50 });
  control.insertAdjacentHTML("afterend", '<button style="height:20px">Below</button>');
  list.scrollTop = 0;
  expect(visibleBoxOf(list.lastElementChild!).height).toBeLessThanOrEqual(0);
  list.remove();
});

function Guide() {
  const card = useRef<HTMLElement>(null);
  const seen = useSeen("#far", true, card);
  return (
    <GuideFrame
      card={card}
      seen={seen}
      label="Walkthrough"
      count={null}
      title="Step"
      text={seen?.target ? "It is there" : "It is gone"}
      actions={[]}
      next={null}
      leave={{ label: "Leave", run: () => {} }}
    />
  );
}

it("knows a control that its list has scrolled away, and then marks nothing", async () => {
  const mark = () => document.querySelector('[class*="bg-primary/15"][aria-hidden]');
  await using screen = await render(
    <>
      <div id="list" style={{ height: 100, overflowY: "auto" }}>
        <div style={{ height: 400 }} />
        <button id="far">Try once</button>
      </div>
      <Guide />
    </>,
  );
  await expect.poll(mark).not.toBeNull();
  document.querySelector("#list")!.scrollTop = 0;
  await expect.poll(mark).toBeNull();
  await expect.element(screen.getByText("It is there")).toBeVisible();
});
