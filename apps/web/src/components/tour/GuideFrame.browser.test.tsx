import { useRef } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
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

const done: string[] = [];
function Guide({ on, text = "Press it." }: { readonly on: string; readonly text?: string }) {
  const card = useRef<HTMLElement>(null);
  const seen = useSeen(on, card);
  const does = (name: string) => () => void done.push(name);
  return (
    <GuideFrame
      card={card}
      seen={seen}
      label="Walkthrough"
      count={{ number: 2, total: 3 }}
      title="Step"
      text={seen?.target === null ? "It is gone" : text}
      actions={[]}
      back={{ label: "Back", run: does("back") }}
      next={{ label: "Next", run: does("next"), isMain: true }}
      leave={{ label: "Skip", run: does("skip") }}
    />
  );
}
const at = (style: string, id = "it") => (
  <button
    id={id}
    ref={(element) => void (element && (element.style.cssText = `position:fixed;${style}`))}
    onClick={() => done.push(id)}
  >
    Changes
  </button>
);
const spot = () => document.querySelector("[data-tour-spot]");
const card = () => page.getByRole("region", { name: "Walkthrough" }).element();
const isApart = (a: DOMRect, b: DOMRect) =>
  a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
const START = { [Symbol.dispose]: () => void done.splice(0) };

it("knows a control that its list has scrolled away, and then marks nothing", async () => {
  await using screen = await render(
    <>
      <div id="list" style={{ height: 100, overflowY: "auto" }}>
        <div style={{ height: 400 }} />
        <button id="far">Try once</button>
      </div>
      <Guide on="#far" text="It is there" />
    </>,
  );
  await expect.poll(spot).not.toBeNull();
  document.querySelector("#list")!.scrollTop = 0;
  await expect.poll(spot).toBeNull();
  await expect.element(screen.getByText("It is there")).toBeVisible();
});

it("dims the rest of the window, and takes no click away from it", async () => {
  using _start = START;
  await page.viewport(1100, 780);
  await using screen = await render(
    <>
      {at("left:900px;top:60px;width:90px;height:30px")}
      {at("left:40px;top:600px;width:90px;height:30px", "other")}
      <Guide on="#it" />
    </>,
  );
  await expect.poll(spot).not.toBeNull();
  const ring = spot()!.getBoundingClientRect();
  expect([ring.left, ring.top, ring.right, ring.bottom]).toEqual([894, 54, 996, 96]);
  expect(getComputedStyle(spot()!).boxShadow).toMatch(/9999px/u);
  await screen.getByRole("button", { name: "Changes" }).first().click();
  await screen.getByRole("button", { name: "Changes" }).last().click();
  expect(done).toEqual(["it", "other"]);
});

it.each([
  ["left:900px;top:60px", 1100, 780],
  ["left:20px;top:300px", 1100, 780],
  ["left:500px;top:740px", 1100, 780],
  ["left:20px;top:60px", 390, 844],
  ["left:290px;top:790px", 390, 844],
  ["left:200px;top:200px", 560, 480],
])("points from the card to the control at %s in %i x %i", async (place, width, height) => {
  await page.viewport(width, height);
  await using _screen = await render(
    <>
      {at(`${place};width:90px;height:30px`)}
      <Guide on="#it" />
    </>,
  );
  await vi.waitFor(() => {
    const control = document.querySelector("#it")!.getBoundingClientRect();
    const box = card().getBoundingClientRect();
    expect(isApart(box, control)).toBe(true);
    expect(Math.min(box.left, box.top)).toBeGreaterThanOrEqual(0);
    expect(box.right).toBeLessThanOrEqual(width);
    expect(box.bottom).toBeLessThanOrEqual(height);
    const pointer = document.querySelector("[data-tour-pointer]")!.getBoundingClientRect();
    const middle = { x: pointer.x + pointer.width / 2, y: pointer.y + pointer.height / 2 };
    const isLevel = middle.y > control.top && middle.y < control.bottom;
    const isAbove = middle.x > control.left && middle.x < control.right;
    expect(isLevel || isAbove).toBe(true);
  });
});

it("says its text in the color and size of normal text", async () => {
  await using screen = await render(
    <>
      {at("left:20px;top:20px")}
      <Guide on="#it" />
    </>,
  );
  const text = screen.getByText("Press it.");
  await expect.element(text).toBeVisible();
  const style = getComputedStyle(text.element());
  expect(style.color).toBe(getComputedStyle(card()).color);
  expect(parseFloat(style.fontSize)).toBeGreaterThanOrEqual(15);
});

it("goes on with Return and the arrows, and leaves these keys to a field", async () => {
  using _start = START;
  await using screen = await render(
    <>
      {at("left:20px;top:20px")}
      <input aria-label="Message" style={{ position: "fixed", left: 20, top: 300 }} />
      <Guide on="#it" />
    </>,
  );
  await expect.element(card()).toHaveFocus();
  await userEvent.keyboard("{Enter}{ArrowRight}{ArrowLeft}");
  expect(done.splice(0)).toEqual(["next", "next", "back"]);
  await screen.getByRole("textbox").click();
  await userEvent.keyboard("{Enter}{ArrowRight}{ArrowLeft}");
  expect(done).toEqual([]);
  await userEvent.keyboard("{Escape}");
  expect(done).toEqual(["skip"]);
});

it("keeps the page as it is", async () => {
  await page.viewport(390, 400);
  await using _screen = await render(
    <>
      {at("left:0;top:60px;width:390px;height:330px")}
      <Guide on="#it" />
    </>,
  );
  await expect.element(card()).toBeVisible();
  expect(document.documentElement.style.getPropertyValue("--tour-bar")).toBe("");
  const box = card().getBoundingClientRect();
  expect(box.bottom).toBeLessThanOrEqual(400);
  expect(box.top).toBeGreaterThan(60);
});

it("waits while a page in a window of its own hides the control", async () => {
  await page.viewport(1100, 780);
  const tree = (isOpen: boolean) => (
    <>
      {at("left:900px;top:60px;width:90px;height:30px")}
      {isOpen ? <div data-app-modal="" style={{ position: "fixed", inset: 20 }} /> : null}
      <Guide on="#it" />
    </>
  );
  await using screen = await render(tree(false));
  await expect.poll(spot).not.toBeNull();
  await screen.rerender(tree(true));
  await expect.poll(spot).toBeNull();
  expect(getComputedStyle(document.querySelector('[aria-label="Walkthrough"]')!).visibility).toBe(
    "hidden",
  );
  await screen.rerender(tree(false));
  await expect.poll(spot).not.toBeNull();
});

it("marks the next control while a pane lies over the first", async () => {
  await page.viewport(390, 844);
  await using _screen = await render(
    <>
      {at("left:10px;top:10px;width:30px;height:30px")}
      <div style={{ position: "fixed", inset: 0, background: "white", zIndex: 1 }}>
        {at("left:300px;top:10px;width:60px;height:30px", "back")}
      </div>
      <Guide on="#it, #back" />
    </>,
  );
  await expect.poll(() => document.querySelector("[data-tour-target]")?.id).toBe("back");
});

it("sees a control in a layer over the page that starts above its own parent", () => {
  document.body.innerHTML = `
    <div style="position:absolute;top:44px;left:0;width:300px;height:300px;overflow:clip">
      <div style="position:fixed;inset:0"><button id="up" style="position:absolute;left:10px;top:2px;width:40px;height:28px">Back</button></div>
    </div>`;
  expect(visibleBoxOf(document.querySelector("#up")!)).toEqual({
    left: 10,
    top: 2,
    width: 40,
    height: 28,
  });
  document.body.innerHTML = "";
});
