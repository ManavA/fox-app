import { useRef } from "react";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../test/render";
import { observeGrowth, observeRise } from "./fold";
import { observeResize } from "./lib/observeResize";
import { applyMotionStyle, GlideScope, glideProps, motionTiming } from "./motion";

function motion(style: "snappy" | "off" = "snappy") {
  applyMotionStyle(document.documentElement, style);
  return {
    [Symbol.dispose]: () => {
      vi.restoreAllMocks();
      applyMotionStyle(document.documentElement, "off");
    },
  };
}

/** Resolves once size observers have seen the element at this height. */
const seenAt = (element: Element, height: number) =>
  new Promise<void>((resolve) => {
    const stop = observeResize(element, ([entry]) => {
      if (entry!.contentRect.height !== height) return;
      queueMicrotask(() => stop());
      resolve();
    });
  });

function Panes({
  side,
  page = "a",
  entry = "edge",
}: {
  side: boolean;
  page?: string;
  entry?: "edge" | "appear";
}) {
  const root = useRef<HTMLDivElement>(null);
  return (
    <div ref={root} style={{ position: "relative", width: 400, height: 100, overflow: "clip" }}>
      <GlideScope root={root} select="[data-glide]" layout={`${side}`} page={page} />
      <div
        data-testid="main"
        style={{ position: "absolute", left: side ? 200 : 0, width: 200, height: 100 }}
        {...glideProps("main")}
      />
      {side ? (
        <div
          data-testid="side"
          style={{ position: "absolute", left: 0, width: 200, height: 100 }}
          {...glideProps("side", { entry })}
        />
      ) : null}
    </div>
  );
}

const glides = (element: Element) =>
  element.getAnimations().filter((animation) => animation.id === "fox-glide");
const left = (element: Element) =>
  element.getBoundingClientRect().left - element.parentElement!.getBoundingClientRect().left;

it("has the final layout at once and moves from the old place", async () => {
  using _motion = motion();
  const screen = await render(<Panes side={false} />);
  const main = screen.getByTestId("main").element() as HTMLElement;
  await screen.rerender(<Panes side />);

  const [glide] = glides(main);
  glide!.pause();
  glide!.currentTime = 0;
  expect(main.offsetLeft).toBe(200);
  expect(left(main)).toBeCloseTo(0, 0);
  expect(glide!.effect!.getTiming().duration).toBe(160);

  const side = screen.getByTestId("side").element();
  glides(side)[0]!.pause();
  glides(side)[0]!.currentTime = 0;
  expect(left(side)).toBeCloseTo(-200, 0);
});

it("starts a new change from the present place", async () => {
  using _motion = motion();
  const screen = await render(<Panes side={false} />);
  const main = screen.getByTestId("main").element() as HTMLElement;
  await screen.rerender(<Panes side />);
  const [first] = glides(main);
  first!.pause();
  first!.currentTime = 40;
  const present = left(main);
  expect(present).toBeGreaterThan(5);
  expect(present).toBeLessThan(195);

  await screen.rerender(<Panes side={false} />);
  const [second, ...others] = glides(main);
  second!.pause();
  second!.currentTime = 0;
  expect(others).toEqual([]);
  expect(left(main)).toBeCloseTo(present, 0);
});

it("shows a removed pane while it leaves, without taking input", async () => {
  using _motion = motion();
  const screen = await render(<Panes side />);
  const side = screen.getByTestId("side").element() as HTMLElement;
  await screen.rerender(<Panes side={false} />);
  expect(side.isConnected).toBe(true);
  expect(side.inert).toBe(true);
  await vi.waitFor(() => expect(side.isConnected).toBe(false));
});

it("shows another page at once", async () => {
  using _motion = motion();
  const screen = await render(<Panes side={false} />);
  await screen.rerender(<Panes side page="b" />);
  expect(glides(screen.getByTestId("main").element())).toEqual([]);
});

it.each(["off", "reduced"])("moves nothing when motion is %s", async (kind) => {
  if (kind === "off") applyMotionStyle(document.documentElement, "off");
  else {
    const real = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) =>
      real(query.includes("prefers-reduced-motion") ? "all" : query),
    );
  }
  expect(motionTiming("move").duration).toBe(0);
  const screen = await render(<Panes side />);
  const side = screen.getByTestId("side").element();
  await screen.rerender(<Panes side={false} />);
  expect(side.isConnected).toBe(false);
  expect(screen.getByTestId("main").element().getAnimations()).toEqual([]);
});

it("slides what lies below a box that grows", async () => {
  using _motion = motion();
  const box = (height: number) => (
    <div>
      <div data-testid="box" ref={observeGrowth} style={{ height }} />
      <p data-testid="below">Below</p>
    </div>
  );
  const screen = await render(box(20));
  await seenAt(screen.getByTestId("box").element(), 20);
  await screen.rerender(box(60));
  const below = screen.getByTestId("below").element();
  await vi.waitFor(() => expect(glides(below)).toHaveLength(1));
  const [glide] = glides(below);
  expect((glide!.effect as KeyframeEffect).getKeyframes()[0]!.transform).toContain("-40px");
});

it("raises the message field from its old height, and not for another chat", async () => {
  using _motion = motion();
  const field = (chat: string, height: number) => (
    <div data-chat-thread-key={chat} style={{ position: "relative", height: 300 }}>
      <div
        data-testid="field"
        data-glide-y="end"
        ref={observeRise}
        style={{ position: "absolute", bottom: 0, height, width: 100 }}
      />
    </div>
  );
  const screen = await render(field("one", 40));
  const element = screen.getByTestId("field").element();
  await seenAt(element, 40);
  await screen.rerender(field("one", 60));
  await vi.waitFor(() => expect(glides(element)).toHaveLength(1));
  const [glide] = glides(element);
  expect((glide!.effect as KeyframeEffect).getKeyframes()[0]!.transform).toContain("20px");
  glide!.finish();
  await screen.rerender(field("two", 90));
  await seenAt(element, 90);
  expect(glides(element)).toHaveLength(0);
});

it("removes what its neighbours glide over at once", async () => {
  using _motion = motion();
  const screen = await render(<Panes side entry="appear" />);
  const side = screen.getByTestId("side").element();
  await screen.rerender(<Panes side={false} entry="appear" />);
  expect(side.isConnected).toBe(false);
  expect(glides(screen.getByTestId("main").element())).toHaveLength(1);
});
