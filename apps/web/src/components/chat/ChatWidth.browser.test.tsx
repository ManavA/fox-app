import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";
import { render } from "../../../test/render";
import { ChatCanvas } from "./ChatCanvas";
import { createChatCanvasStore } from "./canvasStore";

it("fits the Wide conversation and composer to the pane at different dimensions", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(2500, 1400);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const root = document.documentElement;
  const previous = root.getAttribute("data-chat-width");
  root.dataset.chatWidth = "wide";
  using _width = {
    [Symbol.dispose]: () => {
      if (previous === null) delete root.dataset.chatWidth;
      else root.dataset.chatWidth = previous;
    },
  };
  await using _screen = await render(
    <ChatCanvas
      store={createChatCanvasStore()}
      preview={null}
      composerOverlayElement={null}
      rightPanelOpen={false}
    >
      <div className="messages-timeline-scroll flex-1 overflow-y-auto">
        <div className="chat-content-lane">
          <div className="chat-markdown">
            <p>Reading width</p>
            <pre>Command output</pre>
          </div>
        </div>
      </div>
      <div className="chat-composer-lane">
        <div className="chat-content-lane" data-chat-composer-stack>
          Message
        </div>
      </div>
    </ChatCanvas>,
  );
  const canvas = document.querySelector<HTMLElement>("[data-chat-canvas]")!;
  const composer = canvas.querySelector<HTMLElement>("[data-chat-composer-stack]")!;
  const timeline = canvas.querySelector<HTMLElement>(".messages-timeline-scroll")!;
  const prose = canvas.querySelector<HTMLElement>(".chat-markdown p")!;
  const output = canvas.querySelector<HTMLElement>(".chat-markdown pre")!;

  for (const height of [500, 800, 1400]) {
    for (const [width, margin] of [
      [360, 12],
      [520, 12],
      [760, 24],
      [1000, 48],
      [1400, 48],
      [2200, 48],
    ] as const) {
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      const box = composer.getBoundingClientRect();
      const code = output.getBoundingClientRect();
      const text = prose.getBoundingClientRect();
      expect
        .soft(box.width, `${width} × ${height}`)
        .toBeCloseTo(Math.min(1400, width - margin * 2), 0);
      expect.soft(code.width).toBeCloseTo(box.width, 0);
      expect.soft(code.left).toBeCloseTo(box.left, 0);
      expect.soft(text.left).toBeCloseTo(box.left, 0);
      if (width >= 1000) expect.soft(text.width).toBeLessThan(code.width);
      expect.soft(timeline.getBoundingClientRect().height).toBeGreaterThanOrEqual(200);
      expect.soft(root.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
    }
  }
});
