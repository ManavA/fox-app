import {
  COMPUTER_HOST_SUFFIX,
  computerHost,
  ComputerTunnel,
  joinComputer,
  sendSocketClose,
  sendSocketMessage,
  type BrowserInvitation,
  type BrowserPair,
} from "@t3tools/shared/foxLink/browserLink";
import type { TabPlatform } from "@t3tools/shared/foxLink/browserTabs";
import type { LinkPlatform, LinkSocket } from "@t3tools/shared/foxLink/client";
import {
  browserIdentity,
  makeBrowserKey,
  type SecureChannel,
} from "@t3tools/shared/foxLink/secureChannel";

import { openRelayFiles } from "./relayFiles";

const DATABASE = "fox-link";
const STORE = "computers";
const SIGN_IN_PATH = "/oauth/token";

interface SavedComputer {
  readonly pair: BrowserPair;
  /** One for each computer. A later scan uses it again, so the computer knows this browser. */
  readonly key: CryptoKeyPair;
  readonly environmentId?: string;
}
/** Beside the pair that works, until the sign-in is through. */
const newNameOf = (host: string) => `new ${host}`;
type NewComputer = Pick<SavedComputer, "key"> & Partial<SavedComputer>;

/** Longer waits may be late; these gather small messages, and one tab can hold the line of others. */
const SHORT_MS = 10;
/** Browsers hold up the timers of hidden pages for a second, but not their messages. */
export const laterIn = (isHidden: boolean, milliseconds: number, run: () => void) => {
  if (!isHidden || milliseconds > SHORT_MS) {
    const timer = setTimeout(run, milliseconds);
    return () => clearTimeout(timer);
  }
  const { port1, port2 } = new MessageChannel();
  port1.addEventListener("message", () => {
    port1.close();
    run();
  });
  port1.start();
  port2.postMessage(null);
  return () => port1.close();
};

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
  after: (milliseconds, run) => laterIn(document.visibilityState === "hidden", milliseconds, run),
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

export const isTunnelUrl = (url: string | URL) => {
  const parsed = typeof url === "string" ? URL.parse(url) : url;
  return parsed?.hostname.endsWith(COMPUTER_HOST_SUFFIX) === true;
};

const tabs: TabPlatform | undefined =
  typeof navigator === "undefined" || navigator.locks === undefined
    ? undefined
    : {
        locks: navigator.locks,
        channel: (name) => new BroadcastChannel(name),
        isVisible: () => document.visibilityState === "visible",
      };

const saved = async <A extends NewComputer>(name: string) =>
  (await settled((await store("readonly")).get(name))) as A | undefined;

const tunnels = new Map<string, Promise<ComputerTunnel>>();
/** Computers that this tab is joining. Its requests go over the new pair already. */
const joining = new Set<string>();
const letGo = (host: string) => {
  const old = tunnels.get(host);
  tunnels.delete(host);
  void old?.then((tunnel) => tunnel.stop()).catch(() => undefined);
};
/** Another tab may have paired anew or removed the computer; what this one has is of no use then. */
const lookAgain = async (host: string, tunnel: ComputerTunnel) => {
  if (joining.has(host)) return;
  const now = await saved<SavedComputer>(host);
  if (now?.pair.secret !== tunnel.secret && (await tunnels.get(host)) === tunnel) letGo(host);
};
const tunnelTo = (host: string) => {
  const known = tunnels.get(host);
  if (known !== undefined) return known;
  const opening = (async () => {
    const { pair, key } =
      (await saved<NewComputer>(joining.has(host) ? newNameOf(host) : host)) ?? {};
    if (pair === undefined || key === undefined)
      throw new TypeError("This browser is not paired with that computer.");
    const tunnel = new ComputerTunnel(pair, await browserIdentity(key), platform, tabs);
    const retry = () => {
      if (document.visibilityState === "visible") tunnel.retryNow();
    };
    window.addEventListener("online", retry);
    document.addEventListener("visibilitychange", retry);
    await openRelayFiles(tunnelFetch);
    return tunnel;
  })();
  tunnels.set(host, opening);
  opening.catch(() => tunnels.delete(host));
  return opening;
};

/** Pairs this browser over the relay and returns the address to use from now on. */
export const joinOverRelay = async (invitation: BrowserInvitation): Promise<string> => {
  const host = computerHost(invitation.computer);
  const name = newNameOf(host);
  const { key } = (await saved(host)) ?? (await saved(name)) ?? { key: await makeBrowserKey() };
  // Before the code is used, so that a try after a lost answer comes with the same key.
  await settled((await store("readwrite")).put({ key } satisfies NewComputer, name));
  const pair = await joinComputer({ invitation, identity: await browserIdentity(key), platform });
  await settled((await store("readwrite")).put({ pair, key } satisfies NewComputer, name));
  joining.add(host);
  letGo(host);
  return `https://${host}`;
};

/** The sign-in went through, so the new pair takes the place of the one before. */
const keepJoined = async (host: string) => {
  const joined = await saved(newNameOf(host));
  const computers = await store("readwrite");
  if (joined !== undefined) computers.put(joined, host);
  await settled(computers.delete(newNameOf(host)));
  joining.delete(host);
};

/** The person did not go on. What this browser had for that computer before stays. */
export const cancelJoin = async (address: string) => {
  const { host } = new URL(address);
  joining.delete(host);
  letGo(host);
  await settled((await store("readwrite")).delete(newNameOf(host)));
};

/** Removes the keys for a computer that was removed from this browser. */
export const forgetComputer = async (environmentId: string) => {
  const names = await settled((await store("readonly")).getAllKeys());
  for (const name of names) {
    if (typeof name !== "string") continue;
    if ((await saved<SavedComputer>(name))?.environmentId !== environmentId) continue;
    letGo(name);
    await settled((await store("readwrite")).delete(name));
  }
};

export const tunnelFetch: typeof globalThis.fetch = (input, init) => sendOverTunnel(input, init);
/** `onSent` hears how many bytes of an upload have left so far. */
export const sendOverTunnel = async (
  input: RequestInfo | URL,
  init?: RequestInit,
  onSent?: (bytes: number) => void,
): Promise<Response> => {
  const address = input instanceof Request ? input.url : input;
  if (!isTunnelUrl(address)) return globalThis.fetch(input, init);
  const request = new Request(input, init);
  const { host, pathname } = new URL(request.url);
  const tunnel = await tunnelTo(host);
  try {
    const response = await tunnel.fetch(request, onSent);
    if (joining.has(host) && response.ok && pathname === SIGN_IN_PATH) await keepJoined(host);
    return response;
  } catch (cause) {
    await lookAgain(host, tunnel).catch(() => undefined);
    request.signal.throwIfAborted();
    // What the browser's own fetch says when a host cannot be reached.
    throw new TypeError("Failed to fetch", { cause });
  }
};

/** What the computer calls itself. It is what a person can tell it by before signing in. */
export const computerName = async (address: string): Promise<string> => {
  const response = await tunnelFetch(new URL("/.well-known/t3/environment", address));
  const { label, environmentId } = (await response.json()) as Record<string, unknown>;
  if (typeof label !== "string" || label.trim() === "") throw new TypeError("It has no name.");
  const name = newNameOf(new URL(address).host);
  const joined = await saved(name);
  if (joined !== undefined && typeof environmentId === "string") {
    await settled((await store("readwrite")).put({ ...joined, environmentId }, name));
  }
  return label;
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
    const { host, pathname, search } = new URL(this.url);
    let tunnel: ComputerTunnel | undefined;
    try {
      tunnel = await tunnelTo(host);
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
      if (tunnel !== undefined) await lookAgain(host, tunnel).catch(() => undefined);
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
