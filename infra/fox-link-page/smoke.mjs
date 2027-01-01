import * as NodeAssert from "node:assert/strict";
import * as NodeHttp from "node:http";
import * as NodeHttps from "node:https";
import * as NodeStream from "node:stream";

const [url, relayPort] = process.argv.slice(2);
NodeAssert.ok(url, "Usage: node smoke.mjs <page-url> [local-relay-port]");

const origin = new URL(url).origin;
const expectedRelay = relayPort ? `ws://127.0.0.1:${relayPort}` : "wss://relay.foxapp.us";

async function read(path, init) {
  // Browser-style fetch overwrites Sec-Fetch-Mode. Send the navigation header over HTTP.
  const get = origin.startsWith("https:") ? NodeHttps.get : NodeHttp.get;
  const response = await new Promise((resolve, reject) => {
    get(new URL(path, origin), init, (incoming) => {
      const headers = new Headers();
      for (const [name, value] of Object.entries(incoming.headersDistinct)) {
        for (const entry of value) headers.append(name, entry);
      }
      resolve(
        new Response(NodeStream.Readable.toWeb(incoming), { status: incoming.statusCode, headers }),
      );
    }).on("error", reject);
  });
  NodeAssert.equal(response.headers.get("Set-Cookie"), null, path);
  NodeAssert.equal(response.headers.get("X-Content-Type-Options"), "nosniff", path);
  return response;
}

const navigation = { headers: { "Sec-Fetch-Mode": "navigate" } };
const home = await read("/", navigation);
NodeAssert.equal(home.status, 200);
NodeAssert.match(home.headers.get("Content-Type") ?? "", /^text\/html\b/);
NodeAssert.equal(home.headers.get("Cache-Control"), "no-cache");
NodeAssert.equal(home.headers.get("Referrer-Policy"), "no-referrer");
const csp = home.headers.get("Content-Security-Policy") ?? "";
NodeAssert.match(csp, /script-src 'self';/);
NodeAssert.match(csp, /frame-ancestors 'none'/);
const connectSources = csp
  .split(";")
  .find((directive) => directive.trim().startsWith("connect-src "))
  ?.trim()
  .split(/\s+/);
NodeAssert.ok(connectSources?.includes(expectedRelay));
NodeAssert.ok(connectSources.includes("https://*.fox-link.invalid"));

const html = await home.text();
for (const path of ["/pair", "/threads/example/chat"]) {
  const page = await read(path, navigation);
  NodeAssert.equal(page.status, 200, path);
  NodeAssert.equal(page.headers.get("Content-Security-Policy"), csp, path);
  NodeAssert.equal(page.headers.get("Cache-Control"), "no-cache", path);
  NodeAssert.equal(await page.text(), html, path);
}
for (const path of ["/api/example", "/assets/missing.js", "/missing.css"]) {
  NodeAssert.equal((await read(path, navigation)).status, 404, path);
}

for (const path of ["/sw.js", "/sw-relay.js"]) {
  const script = await read(path);
  NodeAssert.equal(script.status, 200, path);
  NodeAssert.match(script.headers.get("Content-Type") ?? "", /^(?:text|application)\/javascript\b/);
  NodeAssert.equal(script.headers.get("Cache-Control"), "no-cache", path);
}

async function readBundle(path, contentType) {
  NodeAssert.ok(path, `Missing asset for ${contentType}`);
  const asset = await read(path);
  NodeAssert.equal(asset.status, 200, path);
  NodeAssert.match(asset.headers.get("Content-Type") ?? "", contentType, path);
  NodeAssert.match(asset.headers.get("Cache-Control") ?? "", /\bimmutable\b/, path);
  return asset;
}

const entry = await readBundle(
  html.match(/["'](\/assets\/[^"']+\.js)["']/)?.[1],
  /^(?:text|application)\/javascript\b/,
);
const cssAsset = /["'](\/?assets\/[^"'\s]+\.css)["']/;
const stylesheet = html.match(cssAsset)?.[1] ?? (await entry.text()).match(cssAsset)?.[1];
await readBundle(stylesheet, /^text\/css\b/);

console.log("Fox Link page routing and headers passed.");
