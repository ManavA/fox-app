import {
  COMPUTER_HOST_SUFFIX,
  RELAY_FILE_MAX_BYTES,
  RELAY_FILE_PATH,
} from "@t3tools/shared/foxLink/browserLink";

/** A player asks for the rest of a file at once. It gets this much and asks again. */
const RANGE_BYTES = 4 * 1024 * 1024;
/** A chat full of pictures must leave room for its own messages. */
const AT_ONCE = 6;
const CONTROLLED_WITHIN_MS = 3_000;
/** A player that pauses for longer asks again by itself. */
const WANTED_WITHIN_MS = 60_000;

export interface RelayFileRequest {
  readonly type: "fox-relay-file";
  readonly url: string;
  readonly method: string;
  readonly range: string | null;
}

/** `bytes=5-` becomes the next few megabytes; a range with an end stays, if it is short enough. */
export const shortRange = (range: string): string => {
  const [, start, end] = /^bytes=(\d+)-(\d*)$/.exec(range) ?? [];
  if (start === undefined) return range;
  const last = Number(start) + RANGE_BYTES - 1;
  return `bytes=${start}-${end ? Math.min(Number(end), last) : last}`;
};

const mayRead = ({ url, method }: RelayFileRequest) => {
  const parsed = URL.parse(url);
  return (
    (method === "GET" || method === "HEAD") &&
    parsed?.hostname.endsWith(COMPUTER_HOST_SUFFIX) === true &&
    parsed.pathname.startsWith(RELAY_FILE_PATH)
  );
};

let running = 0;
const waiting: Array<() => void> = [];
const inTurn = async (run: () => Promise<void>) => {
  if (running >= AT_ONCE) await new Promise<void>((resolve) => void waiting.push(resolve));
  running++;
  try {
    await run();
  } finally {
    running--;
    waiting.shift()?.();
  }
};

/** Answers the service worker part by part, as fast as it asks. */
export const serveRelayFile = (
  request: RelayFileRequest,
  port: MessagePort,
  fetchOverRelay: typeof globalThis.fetch,
  wantedWithinMs = WANTED_WITHIN_MS,
) => {
  if (!mayRead(request)) return port.postMessage({});
  const stopping = new AbortController();
  let wanted = () => {};
  let asked = 0;
  port.addEventListener("message", ({ data }) => {
    if (data === "more") asked++;
    else stopping.abort();
    wanted();
  });
  port.start();
  return inTurn(async () => {
    if (stopping.signal.aborted) return;
    // Its patience starts now, and not while the file stood in line.
    port.postMessage({ started: true });
    const more = async () => {
      // The browser may have ended the service worker, which then asks for nothing any more.
      const late = setTimeout(() => {
        stopping.abort();
        wanted();
      }, wantedWithinMs);
      while (asked === 0 && !stopping.signal.aborted) {
        await new Promise<void>((resolve) => (wanted = resolve));
      }
      clearTimeout(late);
      asked--;
      stopping.signal.throwIfAborted();
    };
    try {
      const response = await fetchOverRelay(request.url, {
        method: request.method,
        headers: request.range === null ? {} : { range: shortRange(request.range) },
        signal: stopping.signal,
      });
      port.postMessage({ status: response.status, headers: [...response.headers] });
      if (request.method === "HEAD") return;
      const reader = response.body?.getReader();
      for (let size = 0; ;) {
        const part = await reader?.read();
        await more();
        if (part?.value === undefined) return port.postMessage({});
        size += part.value.length;
        if (size > RELAY_FILE_MAX_BYTES) throw new Error("The file is too large.");
        port.postMessage({ bytes: part.value });
      }
    } catch {
      port.postMessage({ failed: true });
      stopping.abort();
    }
  });
};

let opened: Promise<void> | undefined;
/** Lets pictures, sound and files load over the relay. Without it a chat still shows its text. */
export const openRelayFiles = (fetchOverRelay: typeof globalThis.fetch): Promise<void> =>
  (opened ??= (async () => {
    const workers = navigator.serviceWorker;
    if (workers === undefined) return;
    workers.addEventListener("message", ({ data, ports }) => {
      const [port] = ports;
      if (data?.type !== "fox-relay-file" || port === undefined) return;
      void serveRelayFile(data as RelayFileRequest, port, fetchOverRelay);
    });
    await workers.register("/sw-relay.js");
    if (workers.controller !== null) return;
    await new Promise<void>((resolve) => {
      workers.addEventListener("controllerchange", () => resolve(), { once: true });
      setTimeout(resolve, CONTROLLED_WITHIN_MS);
    });
  })().catch(() => undefined));
