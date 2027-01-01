import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import worker from "./worker.mjs";

NodeTest.test("serves the shell for app navigation and rejects missing resources", async () => {
  const assets = [];
  const env = {
    ASSETS: {
      fetch(request) {
        assets.push([request.method, new URL(request.url).pathname]);
        return new Response(request.method === "HEAD" ? null : "app shell", {
          headers: { "Content-Type": "text/html" },
        });
      },
    },
  };

  for (const path of ["/pair", "/threads/env/chat", "/settings/general", "/e/env/chat/"]) {
    const response = await worker.fetch(
      new Request(`https://link.foxapp.us${path}`, {
        headers: { "Sec-Fetch-Mode": "navigate" },
      }),
      env,
    );
    NodeAssert.equal(response.status, 200, path);
    NodeAssert.equal(await response.text(), "app shell", path);
  }

  const head = await worker.fetch(
    new Request("https://link.foxapp.us/pair", {
      method: "HEAD",
      headers: { Accept: "text/html" },
    }),
    env,
  );
  NodeAssert.equal(head.status, 200);
  NodeAssert.equal(await head.text(), "");

  for (const [path, init] of [
    ["/assets/missing.js"],
    ["/assets/missing"],
    ["/missing.js"],
    ["/missing%2ejs"],
    ["/sw-relay.js"],
    ["/api"],
    ["/api/asset"],
    ["/ws"],
    ["/oauth/callback"],
    ["/.well-known/assetlinks.json"],
    ["/__t3code/session"],
    ["/pair", { method: "POST" }],
    ["/pair", { headers: { Accept: "*/*", "Sec-Fetch-Mode": "cors" } }],
  ]) {
    const response = await worker.fetch(
      new Request(`https://link.foxapp.us${path}`, {
        headers: { "Sec-Fetch-Mode": "navigate" },
        ...init,
      }),
      env,
    );
    NodeAssert.equal(response.status, 404, path);
    NodeAssert.equal(response.headers.get("X-Content-Type-Options"), "nosniff", path);
  }

  NodeAssert.deepEqual(assets, [
    ["GET", "/"],
    ["GET", "/"],
    ["GET", "/"],
    ["GET", "/"],
    ["HEAD", "/"],
  ]);
});
