import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { AssetResource } from "@t3tools/contracts/assets";
import type { PageChangesRun, PageViewChange } from "@t3tools/contracts/pageChanges";

const HEIGHT = 720;

const view = (
  width: number,
  scheme: "light" | "dark",
  change: Partial<PageViewChange> = {},
): PageViewChange => ({
  id: `/-${width}-${scheme}`,
  path: "/",
  url: "http://localhost:4000/",
  title: "Trail shop",
  width,
  scheme,
  state: "changed",
  before: { attachmentId: `before-${width}-${scheme}`, width, height: HEIGHT, sizeBytes: 10 },
  after: { attachmentId: `after-${width}-${scheme}`, width, height: HEIGHT, sizeBytes: 10 },
  areas: [
    {
      before: { x: 24, y: 160, width: 140, height: 44 },
      after: { x: 24, y: 160, width: 140, height: 44 },
      element: {
        selector: "main > button",
        tagName: "button",
        html: "<button>Order a map</button>",
        text: "Order a map",
      },
    },
  ],
  moving: [],
  reason: null,
  ...change,
});

export const samplePageChanges = (threadId: ThreadId, runId: RunId): PageChangesRun => ({
  runId,
  threadId,
  baseCommit: null,
  views: [
    view(390, "light"),
    view(1280, "light"),
    view(390, "dark"),
    view(1280, "dark", {
      id: "/news-1280-dark",
      path: "/news",
      title: "Guides",
      state: "notCompared",
      before: null,
      areas: [],
      reason: "The start command stopped with code 1",
    }),
  ],
  changedPages: 1,
  reason: null,
  comparedAt: "2026-01-01T00:00:00.000Z",
  durationMs: 4_000,
  sizeBytes: 80,
});

const pictures = new Map<string, string>();

/** A drawn page in place of a stored picture: `<before|after>-<width>-<scheme>`. */
export function samplePicture(resource: AssetResource | null) {
  if (resource?._tag !== "attachment") return { _tag: "Loading" } as const;
  const [side, size, scheme] = resource.attachmentId.split("-");
  let url = pictures.get(resource.attachmentId);
  if (url === undefined) {
    const canvas = document.createElement("canvas");
    canvas.width = Number(size);
    canvas.height = HEIGHT;
    const context = canvas.getContext("2d")!;
    const dark = scheme === "dark";
    context.fillStyle = dark ? "#0b0f19" : "#ffffff";
    context.fillRect(0, 0, canvas.width, HEIGHT);
    context.fillStyle = dark ? "#f8fafc" : "#0f172a";
    context.font = "bold 28px sans-serif";
    context.fillText("Maps for the ridge", 24, 80);
    context.font = "16px sans-serif";
    context.fillText("Printed on paper that survives rain.", 24, 120);
    context.fillStyle = side === "before" ? "#2563eb" : "#16a34a";
    context.fillRect(24, 160, 140, 44);
    context.fillStyle = "#ffffff";
    context.fillText("Order a map", 46, 187);
    url = canvas.toDataURL("image/png");
    pictures.set(resource.attachmentId, url);
  }
  return { _tag: "Success", url, expiresAt: Number.MAX_SAFE_INTEGER } as const;
}
