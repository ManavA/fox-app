import { describe, expect, it } from "vite-plus/test";
import {
  createChatCanvasStore,
  selectCanvasMeasurements,
  type ChatCanvasMeasurements,
} from "./canvasStore";

const measurements = (width: number, height = 900): ChatCanvasMeasurements => ({
  width,
  height,
  padding: 48,
  maxChatWidth: 768,
  maxHtmlPreviewWidth: 768,
  minChatWidth: 640,
  composerHeight: 180,
  timelineGutter: 0,
  findBar: null,
});

describe("chat canvas measurements", () => {
  it("keeps measurements for either right panel state and ignores repeated values", () => {
    const store = createChatCanvasStore();
    store.getState().setMeasurements(measurements(1400), false);
    const before = store.getState();
    store.getState().setMeasurements(measurements(1400), false);
    expect(store.getState()).toBe(before);
    store.getState().setMeasurements(measurements(900), true);
    expect(selectCanvasMeasurements(store.getState(), false).width).toBe(1400);
    expect(selectCanvasMeasurements(store.getState(), true).width).toBe(900);
  });
});
