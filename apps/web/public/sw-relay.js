// For a browser whose computer is in another network. Everything of sw.js, and the pictures, sound
// and files of chats: they have an address that only the open page can reach, so it is asked.
// The page's side: apps/web/src/connection/relayFiles.ts.

importScripts("/sw.js");

const HOST_SUFFIX = ".fox-link.invalid";
const PATH = "/api/assets/";
/** Nothing that could run or be a page of its own. */
const SHOWN_AS = new Set(["", "image", "audio", "video", "track"]);
const ANSWER_WITHIN_MS = 30_000;
/** A chat full of pictures loads a few at a time, and the others wait their turn. */
const TURN_WITHIN_MS = 10 * 60_000;
/** An address that names a chat: `/threads/a/b` or `/a/b`. */
const CHAT_PATH = /^\/(?:threads\/)?[^/.]+\/[^/.]+\/?$/;
const NOT_THE_APP = /^\/(?:api|oauth|ws|assets|__t3code)\//;

self.addEventListener("fetch", (event) => {
  const { request, clientId } = event;
  const url = new URL(request.url);
  if (url.hostname.endsWith(HOST_SUFFIX)) {
    event.respondWith(overRelay(request, url, clientId).catch(() => Response.error()));
    return;
  }
  const opensChat =
    request.mode === "navigate" &&
    url.origin === self.location.origin &&
    CHAT_PATH.test(url.pathname) &&
    !NOT_THE_APP.test(url.pathname);
  // The app is the same at every address, so its server need not learn which chat is opened.
  if (opensChat) event.respondWith(fetch("/"));
});

async function overRelay(request, url, clientId) {
  const reads = request.method === "GET" || request.method === "HEAD";
  if (!reads || !url.pathname.startsWith(PATH) || !SHOWN_AS.has(request.destination)) {
    return Response.error();
  }
  const page = await self.clients.get(clientId);
  if (page === undefined) return Response.error();
  const { port1: port, port2 } = new MessageChannel();
  // The page keeps a place for this file until it hears that nobody wants it any more.
  const stop = () => {
    port.postMessage("stop");
    port.close();
  };
  const next = (withinMs = ANSWER_WITHIN_MS) =>
    new Promise((resolve, reject) => {
      const late = setTimeout(() => {
        stop();
        reject(new Error("The page did not answer."));
      }, withinMs);
      port.onmessage = ({ data }) => {
        clearTimeout(late);
        resolve(data);
      };
    });
  const turn = next(TURN_WITHIN_MS);
  page.postMessage(
    {
      type: "fox-relay-file",
      url: url.href,
      method: request.method,
      range: request.headers.get("range"),
    },
    [port2],
  );
  const begun = await turn;
  const { status, headers } = begun.started ? await next() : begun;
  if (status === undefined) return Response.error();
  const body = new ReadableStream(
    {
      pull: async (controller) => {
        const part = next();
        port.postMessage("more");
        const { bytes, failed } = await part;
        if (failed) {
          port.close();
          throw new Error("The file broke off.");
        }
        if (bytes === undefined) {
          controller.close();
          port.close();
        } else controller.enqueue(bytes);
      },
      cancel: stop,
    },
    { highWaterMark: 0 },
  );
  const bare = status === 204 || status === 304 || request.method === "HEAD";
  return new Response(bare ? null : body, { status, headers });
}
