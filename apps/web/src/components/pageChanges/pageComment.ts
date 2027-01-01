import type { PreviewAnnotationPayload } from "@t3tools/contracts/ipc";
import type {
  PageChangeArea,
  PageElement,
  PageRect,
  PageViewChange,
} from "@t3tools/contracts/pageChanges";

const MARGIN = 24;

/** The area with some of the page around it, kept inside the picture. */
export function cropAround(
  area: PageRect,
  page: { readonly width: number; readonly height: number },
): PageRect {
  const x = Math.max(0, area.x - MARGIN);
  const y = Math.max(0, area.y - MARGIN);
  return {
    x,
    y,
    width: Math.max(1, Math.min(page.width, area.x + area.width + MARGIN) - x),
    height: Math.max(1, Math.min(page.height, area.y + area.height + MARGIN) - y),
  };
}

const target = (element: PageElement, view: PageViewChange, pickedAt: string) => ({
  pageUrl: view.url,
  pageTitle: view.title === "" ? null : view.title,
  tagName: element.tagName,
  selector: element.selector,
  htmlPreview: element.html,
  componentName: null,
  source: null,
  stack: [],
  styles: "",
  pickedAt,
});

export function pageComment(input: {
  readonly id: string;
  readonly createdAt: string;
  readonly view: PageViewChange;
  readonly area: PageChangeArea;
  readonly comment: string;
  readonly screenshot: PreviewAnnotationPayload["screenshot"];
}): PreviewAnnotationPayload {
  const { id, view, area, createdAt } = input;
  const rect = (area.after ?? area.before)!;
  return {
    id,
    pageUrl: view.url,
    pageTitle: view.title === "" ? null : view.title,
    comment: `${input.comment.trim()}\n(${view.width} px wide, ${view.scheme}${area.after === null ? ", picture from before" : ""})`,
    elements:
      area.element === null
        ? []
        : [{ id: `${id}-element`, element: target(area.element, view, createdAt), rect }],
    regions: area.element === null ? [{ id: `${id}-region`, rect }] : [],
    strokes: [],
    styleChanges: [],
    screenshot: input.screenshot,
    createdAt,
  };
}

/** Cuts the area out of the picture at the picture's own sharpness. */
export async function cutPicture(url: string, area: PageRect, viewWidth: number) {
  const response = await fetch(url);
  if (!response.ok) throw new Error("The picture is gone");
  const bitmap = await createImageBitmap(await response.blob());
  const scale = bitmap.width / viewWidth;
  const cropRect = cropAround(area, { width: viewWidth, height: bitmap.height / scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(cropRect.width * scale);
  canvas.height = Math.round(cropRect.height * scale);
  canvas
    .getContext("2d")!
    .drawImage(
      bitmap,
      cropRect.x * scale,
      cropRect.y * scale,
      canvas.width,
      canvas.height,
      0,
      0,
      canvas.width,
      canvas.height,
    );
  bitmap.close();
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((made) => (made ? resolve(made) : reject(new Error("No picture")))),
  );
  return {
    file: new File([blob], "page-change.png", { type: "image/png" }),
    screenshot: {
      dataUrl: canvas.toDataURL("image/png"),
      width: canvas.width,
      height: canvas.height,
      cropRect,
    },
  };
}
