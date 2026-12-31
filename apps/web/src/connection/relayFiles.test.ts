import { RELAY_FILE_MAX_BYTES } from "@t3tools/shared/foxLink/browserLink";
import { expect, it, onTestFinished } from "vite-plus/test";

import { serveRelayFile, shortRange, type RelayFileRequest } from "./relayFiles";

const FILE = "https://0a.fox-link.invalid/api/assets/token/picture.png";

/** The service worker's side: asks for each part once it has the one before. */
const ask = async (
  change: Partial<RelayFileRequest>,
  answer: (url: string, init?: RequestInit) => Response,
) => {
  const { port1, port2 } = new MessageChannel();
  onTestFinished(() => port1.close());
  const fetched: Array<[string, HeadersInit | undefined]> = [];
  const got: Array<Record<string, unknown>> = [];
  const over = new Promise<void>((resolve) => {
    port1.addEventListener("message", ({ data }) => {
      got.push(data);
      if (data.started) return;
      if (data.status === undefined && data.bytes === undefined) return resolve();
      port1.postMessage("more");
    });
  });
  port1.start();
  void serveRelayFile(
    { type: "fox-relay-file", url: FILE, method: "GET", range: null, ...change },
    port2,
    (async (url: string, init?: RequestInit) => {
      fetched.push([url, init?.headers]);
      return answer(url, init);
    }) as typeof fetch,
  );
  await over;
  return { fetched, got };
};

it("passes a picture on part by part", async () => {
  const { got } = await ask({}, () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
  expect(got).toEqual([
    { started: true },
    { status: 200, headers: [] },
    { bytes: new Uint8Array([1, 2, 3]) },
    {},
  ]);
});

it.each([
  { url: "https://0a.fox-link.invalid/api/orchestration" },
  { url: "https://elsewhere.example/api/assets/token/picture.png" },
  { method: "POST" },
])("does not ask the computer for anything else: %o", async (change) => {
  const { fetched, got } = await ask(change, () => new Response("secret"));
  expect(fetched).toEqual([]);
  expect(got).toEqual([{}]);
});

it("breaks off a file above the limit", async () => {
  const part = new Uint8Array(RELAY_FILE_MAX_BYTES / 2 + 1);
  const { got } = await ask(
    {},
    () =>
      new Response(
        new ReadableStream({
          pull: (controller) => controller.enqueue(part.slice()),
        }),
      ),
  );
  expect(got.at(-1)).toEqual({ failed: true });
  expect(got).toHaveLength(4);
});

it("asks for a long recording a few megabytes at a time", () => {
  expect(shortRange("bytes=0-")).toBe("bytes=0-4194303");
  expect(shortRange("bytes=100-")).toBe("bytes=100-4194403");
  expect(shortRange("bytes=5-9")).toBe("bytes=5-9");
  expect(shortRange("bytes=-500")).toBe("bytes=-500");
});

it("gives the place of a file away that nobody takes any more", async () => {
  const started: Array<number> = [];
  const jobs = Array.from({ length: 8 }, (_, index) => {
    const { port1, port2 } = new MessageChannel();
    onTestFinished(() => port1.close());
    port1.addEventListener("message", ({ data }) => void (data.started && started.push(index)));
    port1.start();
    // The seventh is given up while it stands in line.
    if (index === 6) port1.postMessage("stop");
    return serveRelayFile(
      { type: "fox-relay-file", url: FILE, method: "GET", range: null },
      port2,
      (async () => new Response("picture")) as typeof fetch,
      50,
    );
  });
  await Promise.all(jobs);
  await expect.poll(() => started).toEqual([0, 1, 2, 3, 4, 5, 7]);
});
