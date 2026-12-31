import { expect, it } from "vite-plus/test";

import source from "../../public/sw-relay.js?raw";
import { serveRelayFile, type RelayFileRequest } from "./relayFiles";

const FILE = "https://0a.fox-link.invalid/api/assets/token/picture.png";

/** The worker as it is shipped, with a page that answers through `serveRelayFile`. */
const load = (answer: () => Response) => {
  let onFetch: (event: unknown) => void = () => undefined;
  const page = {
    postMessage: (request: RelayFileRequest, [port]: [MessagePort]) =>
      void serveRelayFile(request, port, (async () => answer()) as unknown as typeof fetch),
  };
  const self = {
    location: { origin: "https://app.example" },
    clients: { get: async (id: string) => (id === "page" ? page : undefined) },
    addEventListener: (_type: string, listen: typeof onFetch) => void (onFetch = listen),
  };
  new Function("self", "importScripts", source)(self, () => undefined);
  return (url: string, destination = "image", clientId = "page") =>
    new Promise<Response>((resolve) =>
      onFetch({
        clientId,
        request: { url, destination, method: "GET", mode: "no-cors", headers: new Headers() },
        respondWith: (response: Promise<Response>) => void response.then(resolve),
      }),
    );
};

it("hands a picture of the computer from the page to the browser", async () => {
  const get = load(
    () =>
      new Response(new Uint8Array(100_000).fill(7), { headers: { "content-type": "image/png" } }),
  );
  const response = await get(FILE);
  expect(response.headers.get("content-type")).toBe("image/png");
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array(100_000).fill(7));
});

it("breaks off when the page can no longer read the file", async () => {
  const get = load(
    () =>
      new Response(
        new ReadableStream({
          pull: (controller) => controller.error(new Error("The computer is gone.")),
        }),
      ),
  );
  await expect(get(FILE).then((response) => response.arrayBuffer())).rejects.toThrow();
});

it("fetches no scripts, no other paths and nothing for an unknown page", async () => {
  const get = load(() => new Response("x"));
  const other = FILE.replace("/api/assets/", "/api/other/");
  for (const refused of [get(FILE, "script"), get(other), get(FILE, "image", "stranger")]) {
    expect((await refused).type).toBe("error");
  }
});
