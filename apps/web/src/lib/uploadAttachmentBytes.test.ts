import { RELAY_FILE_MAX_BYTES } from "@t3tools/shared/foxLink/browserLink";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import type { sendOverTunnel } from "../connection/computerTunnel";
import { uploadOverRelay } from "./uploadAttachmentBytes";

const send = vi.fn<typeof sendOverTunnel>();

const upload = (file: File) => {
  const done: Array<number | "lost"> = [];
  const result = uploadOverRelay(
    {
      url: "https://0a.fox-link.invalid/api/attachments/upload/token",
      file,
      mimeType: "image/png",
      signal: new AbortController().signal,
      onProgress: (progress) => done.push(progress),
      onTransportFailure: () => done.push("lost"),
    },
    send,
  );
  return { done, result };
};

beforeEach(() => void send.mockReset());
afterEach(() => vi.useRealTimers());

it("sends an attachment for a computer in another network through the relay", async () => {
  send.mockResolvedValue(new Response(null, { status: 204 }));
  const file = new File(["picture"], "image.png");
  const { done, result } = upload(file);
  await result;
  expect(send.mock.calls[0]![1]).toMatchObject({ method: "POST", body: file });
  expect(done).toEqual([1]);
});

it("tells a lost connection from a refusal", async () => {
  send.mockRejectedValueOnce(new TypeError("gone"));
  const lost = upload(new File(["picture"], "image.png"));
  await expect(lost.result).rejects.toThrow("Upload failed");
  expect(lost.done).toEqual(["lost"]);

  send.mockResolvedValueOnce(new Response(null, { status: 403 }));
  const refused = upload(new File(["picture"], "image.png"));
  await expect(refused.result).rejects.toThrow("403");
  expect(refused.done).toEqual([]);
});

it("does not send a file above the relay's limit", async () => {
  const file = new File([], "film.mp4");
  Object.defineProperty(file, "size", { value: RELAY_FILE_MAX_BYTES + 1 });
  await expect(upload(file).result).rejects.toThrow("Files over 32 MB");
  expect(send).not.toHaveBeenCalled();
});

it("lets an upload take as long as it moves, and ends one that stands still", async () => {
  vi.useFakeTimers();
  let moved = (_: number) => {};
  send.mockImplementation(
    (_url, init, onSent) =>
      new Promise((_resolve, reject) => {
        moved = onSent!;
        init!.signal!.addEventListener("abort", () => reject(new Error("aborted")));
      }),
  );
  const { done, result } = upload(new File(["12345678901234567890"], "film.mp4"));
  const over = expect(result).rejects.toThrow("Upload timed out");
  for (let minute = 1; minute <= 10; minute++) {
    await vi.advanceTimersByTimeAsync(59_000);
    moved(minute);
  }
  expect(done.at(-1)).toBe(0.5);
  await vi.advanceTimersByTimeAsync(60_000);
  await over;
  expect(done.at(-1)).toBe("lost");
});
