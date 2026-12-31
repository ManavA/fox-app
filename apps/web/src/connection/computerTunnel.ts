import {
  ComputerTunnel,
  joinComputer,
  sendSocketClose,
  sendSocketMessage,
  type BrowserInvitation,
  type BrowserPair,
} from "@t3tools/shared/foxLink/browserLink";
import type { LinkPlatform, LinkSocket } from "@t3tools/shared/foxLink/client";
import { fromBase64Url } from "@t3tools/shared/foxLink/protocol";
import {
  browserIdentity,
  makeBrowserKey,
  type SecureChannel,
} from "@t3tools/shared/foxLink/secureChannel";

/** Computers behind the relay have an address that no name server knows, so nothing leaves by mistake. */
const SUFFIX = ".fox-link.invalid";
const DATABASE = "fox-link";
const STORE = "computers";

interface SavedComputer {
  readonly pair: BrowserPair;
  readonly key: CryptoKeyPair;
}

const platform: LinkPlatform = {
  socket: (url, protocols) => new WebSocket(url, protocols) as unknown as LinkSocket,
  post: async (url, { authorization, body }) => {
    const response = await globalThis.fetch(url, {
      method: "POST",
      headers: { authorization },
      body,
      credentials: "omit",
      redirect: "error",
    });
    return { status: response.status, text: await response.text() };
  },
  now: () => Date.now(),
  after: (milliseconds, run) => {
    const timer = setTimeout(run, milliseconds);
    return () => clearTimeout(timer);
  },
  random: (length) => crypto.getRandomValues(new Uint8Array(length)),
};

const settled = <A>(request: IDBRequest<A>) =>
  new Promise<A>((resolve, reject) => {
    request.addEventListener("success", () => resolve(request.result));
    request.addEventListener("error", () => reject(request.error));
  });
const store = async (mode: IDBTransactionMode) => {
  const opening = indexedDB.open(DATABASE, 1);
  opening.addEventListener("upgradeneeded", () => opening.result.createObjectStore(STORE));
  return (await settled(opening)).transaction(STORE, mode).objectStore(STORE);
};

const hostOf = (computer: string) =>
  `${Array.from(fromBase64Url(computer)!.subarray(0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("")}${SUFFIX}`;

export const isTunnelUrl = (url: string | URL) => {
  const parsed = typeof url === "string" ? URL.parse(url) : url;
  return parsed?.hostname.endsWith(SUFFIX) === true;
};

const tunnels = new Map<string, Promise<ComputerTunnel>>();
const tunnelTo = (host: string) => {
  const known = tunnels.get(host);
  if (known !== undefined) return known;
  const opening = (async () => {
    const saved = (await settled((await store("readonly")).get(host))) as SavedComputer | undefined;
    if (saved === undefined) throw new TypeError("This browser is not paired with that computer.");
    const tunnel = new ComputerTunnel(saved.pair, await browserIdentity(saved.key), platform);
    const retry = () => {
      if (document.visibilityState === "visible") tunnel.retryNow();
    };
    window.addEventListener("online", retry);
    document.addEventListener("visibilitychange", retry);
    return tunnel;
  })();
  tunnels.set(host, opening);
  opening.catch(() => tunnels.delete(host));
  return opening;
};

/** Pairs this browser over the relay and returns the address to use from now on. */
export const joinOverRelay = async (invitation: BrowserInvitation): Promise<string> => {
  const key = await makeBrowserKey();
  const pair = await joinComputer({ invitation, identity: await browserIdentity(key), platform });
  const host = hostOf(pair.computer);
  await settled((await store("readwrite")).put({ pair, key } satisfies SavedComputer, host));
  const old = tunnels.get(host);
  tunnels.delete(host);
  void old?.then((tunnel) => tunnel.stop()).catch(() => undefined);
  return `https://${host}`;
};

export const tunnelFetch: typeof globalThis.fetch = async (input, init) => {
  const address = input instanceof Request ? input.url : input;
  if (!isTunnelUrl(address)) return globalThis.fetch(input, init);
  const request = new Request(input, init);
  const tunnel = await tunnelTo(new URL(request.url).host);
  try {
    return await tunnel.fetch(request);
  } catch (cause) {
    request.signal.throwIfAborted();
    // What the browser's own fetch says when a host cannot be reached.
    throw new TypeError("Failed to fetch", { cause });
  }
};

/** The part of a WebSocket that the app uses, through the tunnel. */
class TunnelSocket extends EventTarget {
  readonly url: string;
  readonly protocol = "";
  readonly extensions = "";
  binaryType: BinaryType = "blob";
  readyState: number = WebSocket.CONNECTING;
  bufferedAmount = 0;
  #channel: SecureChannel | undefined;

  constructor(url: string) {
    super();
    this.url = url;
    void this.#run();
  }

  async #run() {
    try {
      const { host, pathname, search } = new URL(this.url);
      const tunnel = await tunnelTo(host);
      const { channel, read } = await tunnel.socket(pathname + search, (event) => {
        if ("close" in event) return this.#over(event.close.code, event.close.reason);
        const data =
          typeof event.data === "string"
            ? event.data
            : this.binaryType === "blob"
              ? new Blob([event.data])
              : event.data.buffer;
        this.dispatchEvent(new MessageEvent("message", { data }));
      });
      if (this.readyState !== WebSocket.CONNECTING) return channel.close();
      this.#channel = channel;
      this.readyState = WebSocket.OPEN;
      this.dispatchEvent(new Event("open"));
      await read();
    } catch {
      if (this.readyState === WebSocket.CLOSED) return;
      this.dispatchEvent(new Event("error"));
      this.#over(1006, "");
    }
  }

  #over(code: number, reason: string) {
    if (this.readyState === WebSocket.CLOSED) return;
    this.readyState = WebSocket.CLOSED;
    this.#channel?.close();
    this.dispatchEvent(new CloseEvent("close", { code, reason, wasClean: code !== 1006 }));
  }

  send(data: string | ArrayBuffer | ArrayBufferView) {
    if (this.readyState === WebSocket.CONNECTING) {
      throw new DOMException("Still connecting.", "InvalidStateError");
    }
    if (this.#channel === undefined || this.readyState !== WebSocket.OPEN) return;
    const bytes =
      typeof data === "string"
        ? data
        : data instanceof ArrayBuffer
          ? new Uint8Array(data.slice(0))
          : new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
    this.bufferedAmount += bytes.length;
    sendSocketMessage(this.#channel, bytes).then(
      () => void (this.bufferedAmount -= bytes.length),
      () => this.#over(1006, ""),
    );
  }

  close(code = 1000, reason = "") {
    if (this.readyState >= WebSocket.CLOSING) return;
    const channel = this.#channel;
    if (channel === undefined) return this.#over(1006, "");
    this.readyState = WebSocket.CLOSING;
    sendSocketClose(channel, code, reason)
      .then(() => channel.end())
      .catch(() => undefined)
      .finally(() => this.#over(code, reason));
  }
}

export const openSocket = (url: string, protocols?: string | Array<string>): WebSocket =>
  isTunnelUrl(url)
    ? (new TunnelSocket(url) as unknown as WebSocket)
    : new WebSocket(url, protocols);
