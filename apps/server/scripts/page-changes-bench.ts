// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- Standalone Node measurement.
// Measures what the page comparison finds, misses and marks wrongly on a sample project.
// Run from apps/server: node scripts/page-changes-bench.ts <chrome executable> [picture folder]
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import * as NodePath from "node:path";

import { chromium } from "playwright-core";

import { PageCamera, type PagePicture } from "../src/pageChanges/pictures.ts";

const CSS = `
/* theme */
:root { --bg: #ffffff; --ink: #111827; --muted: #6b7280; --card: #f3f4f6; --accent: #2563eb; }
@media (prefers-color-scheme: dark) {
  :root { --bg: #0b0f19; --ink: #f9fafb; --muted: #9ca3af; --card: #1f2937; }
}
* { box-sizing: border-box; }
body { margin: 0; font: 16px/1.5 sans-serif; background: var(--bg); color: var(--ink); }
header, main, footer { max-width: 1040px; margin: 0 auto; padding: 24px; }
.hero h1 { font-size: 40px; line-height: 1.1; margin: 0 0 16px; }
.hero p { color: var(--muted); margin: 0 0 24px; }
.button { display: inline-block; padding: 12px 20px; border: 0; border-radius: 8px; background: var(--accent); color: #ffffff; font: inherit; }
.button:hover { background: #1d4ed8; }
.quiet { background: var(--card); color: var(--ink); margin-inline-start: 8px; }
.cards { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; margin-top: 32px; }
.card { background: var(--card); border-radius: 12px; padding: 20px; box-shadow: 0 1px 2px rgb(0 0 0 / 0.2); }
.card h2 { font-size: 18px; margin: 0 0 8px; }
.card p { margin: 0; }
.live { display: flex; gap: 16px; margin-top: 32px; color: var(--muted); }
.spin { width: 16px; height: 16px; border: 2px solid var(--muted); border-top-color: transparent; border-radius: 50%; animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
input { font: inherit; padding: 8px; width: 240px; }
@media (max-width: 600px) { .cards { grid-template-columns: 1fr; } .hero h1 { font-size: 32px; } }
`;

const HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Sample shop</title>
<meta name="description" content="A sample"><link rel="stylesheet" href="/style.css"></head>
<body>
<header><strong>Sample shop</strong></header>
<main>
<section class="hero"><h1>Good tools for small workshops</h1>
<p class="lead">Order before noon and the parcel leaves the same day, with every part checked.</p>
<button class="button main">Start an order</button><button class="button quiet">See prices</button></section>
<section class="cards">
<article class="card"><h2>Saws</h2><p>Sharp for years.</p></article>
<article class="card"><h2>Planes</h2><p>Flat to a hair.</p></article>
<article class="card"><h2>Clamps</h2><p>Hold what you glue.</p></article>
</section>
<section class="live"><span class="spin"></span><span id="time"></span><span id="offer"></span><span id="count">0</span></section>
<p><img src="/logo.svg" width="48" height="48" alt="Logo"> <input autofocus placeholder="Search tools"></p>
</main>
<footer><a href="/terms">Terms</a> <a class="jobs" href="/jobs">Jobs</a></footer>
<script src="/app.js"></script>
</body></html>`;

const JS = `
document.querySelector("#time").textContent = new Date().toLocaleTimeString("en-US");
const offers = ["Ten off saws", "Free glue", "Two for one", "New planes", "Old stock", "Late hours"];
document.querySelector("#offer").textContent = offers[Math.floor(Math.random() * offers.length)];
let count = 0;
setInterval(() => { count += 1; document.querySelector("#count").textContent = String(count); }, 37);
`;

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><circle cx="24" cy="24" r="20" fill="#16a34a"/></svg>`;

const BASE = { "/": HTML, "/style.css": CSS, "/app.js": JS, "/logo.svg": SVG };
type Site = Record<keyof typeof BASE, string>;

const edit = (file: keyof Site, from: string, to: string) => (site: Site) => {
  if (!site[file].includes(from)) throw new Error(`The sample has no ${from}`);
  return { ...site, [file]: site[file].replace(from, to) };
};
const add = (file: keyof Site, text: string) => (site: Site) => ({
  ...site,
  [file]: site[file] + text,
});

const VISIBLE: Record<string, (site: Site) => Site> = {
  "1 pixel shift": add("/style.css", ".main { position: relative; left: 1px; }"),
  "slightly other blue": edit("/style.css", "--accent: #2563eb", "--accent: #2763eb"),
  "text cut at phone width": add(
    "/style.css",
    "@media (max-width: 600px) { .lead { white-space: nowrap; overflow: hidden; } }",
  ),
  "missing button": edit("/", `<button class="button quiet">See prices</button>`, ""),
  "fault only in dark": add(
    "/style.css",
    "@media (prefers-color-scheme: dark) { .card p { color: #1f2937; } }",
  ),
  "heavier card title": add("/style.css", ".card h2 { font-weight: 400; }"),
  "smaller corner": edit("/style.css", "border-radius: 8px", "border-radius: 6px"),
  "other heading text": edit("/", "Good tools", "Fine tools"),
  "page 1 pixel longer": edit(
    "/style.css",
    "margin-top: 32px; }\n.card",
    "margin-top: 33px; }\n.card",
  ),
  "other picture": edit("/logo.svg", "#16a34a", "#15a34a"),
  "shadow gone": edit("/style.css", "box-shadow: 0 1px 2px rgb(0 0 0 / 0.2);", ""),
  "link gone at desktop width": add(
    "/style.css",
    "@media (min-width: 601px) { .jobs { display: none; } }",
  ),
};

const INVISIBLE: Record<string, (site: Site) => Site> = {
  "stylesheet comment": edit("/style.css", "/* theme */", "/* colours */"),
  "class renamed": (site) => ({
    ...site,
    "/": site["/"].replaceAll("lead", "intro"),
    "/style.css": site["/style.css"].replaceAll("lead", "intro"),
  }),
  "colour written as rgb": edit("/style.css", "#2563eb", "rgb(37 99 235)"),
  "other hover colour": edit("/style.css", "#1d4ed8", "#be123c"),
  "unused rule": add("/style.css", ".nowhere { color: red; }"),
  "rules in other order": (site) => ({
    ...site,
    "/style.css": `input { font: inherit; }${site["/style.css"]}`,
  }),
  "label for screen readers": edit(
    "/",
    `class="button main"`,
    `class="button main" aria-label="Order"`,
  ),
  "data attribute": edit(
    "/",
    `<section class="cards">`,
    `<section class="cards" data-kind="list">`,
  ),
  "other description": edit("/", `content="A sample"`, `content="A better sample"`),
  "space between tags": edit(
    "/",
    '</section>\n<section class="live">',
    '</section>\n\n\n<section class="live">',
  ),
  "script tidied": edit("/app.js", "count += 1;", "count = count + 1;"),
  "log line": add("/app.js", `console.log("ready");`),
};

const [executablePath, folder] = process.argv.slice(2);
if (!executablePath) throw new Error("Name the Chrome executable.");

let site: Site = BASE;
const server = NodeHttp.createServer((request, response) => {
  const path = (request.url ?? "/") as keyof Site;
  const body = site[path];
  const type = path.endsWith(".css")
    ? "text/css"
    : path.endsWith(".js")
      ? "text/javascript"
      : path.endsWith(".svg")
        ? "image/svg+xml"
        : "text/html";
  response.writeHead(body === undefined ? 404 : 200, { "content-type": type });
  response.end(body);
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${(server.address() as NodeNet.AddressInfo).port}/`;

const browser = await chromium.launch({ executablePath, args: ["--disable-gpu"] });
const VIEWS = [
  { width: 390, scale: 2 },
  { width: 1280, scale: 1 },
] as const;

async function pictures(clock: number) {
  const taken = await Promise.all(
    VIEWS.map(async ({ width, scale }) => {
      const context = await browser.newContext({ deviceScaleFactor: scale });
      const camera = await PageCamera.open(context, { scale, clock });
      const shots = [];
      for (const scheme of ["light", "dark"] as const) {
        const shot = await camera.take({ url, width, scheme });
        if (shot.state !== "taken") throw new Error(JSON.stringify(shot));
        shots.push({ name: `${width}-${scheme}`, camera, shot });
      }
      return { context, shots };
    }),
  );
  return {
    views: taken.flatMap(({ shots }) => shots),
    close: () => Promise.all(taken.map(({ context }) => context.close())),
  };
}

const clock = Date.UTC(2026, 0, 2, 9, 30);
const totals = { found: 0, missed: [] as string[], falseAlarms: [] as string[] };
const times: number[] = [];
const sizes: number[] = [];
for (const [expected, changes] of [
  [true, VISIBLE],
  [false, INVISIBLE],
] as const) {
  for (const [name, change] of Object.entries(changes)) {
    site = BASE;
    const started = performance.now();
    const before = await pictures(clock);
    site = change(BASE);
    const after = await pictures(clock);
    const changed: string[] = [];
    for (const [index, view] of after.views.entries()) {
      const old: PagePicture = before.views[index]!.shot;
      const regions = await view.camera.compare(old, view.shot);
      if (regions.length === 0) continue;
      const area = regions[0]!.after;
      const element = area ? await view.camera.elementAt(area) : null;
      changed.push(`${view.name}: ${regions.length} (${element?.selector ?? "gone"})`);
      if (folder) {
        const file = NodePath.join(folder, `${name.replaceAll(" ", "-")}-${view.name}`);
        NodeFS.writeFileSync(`${file}-before.png`, old.png);
        NodeFS.writeFileSync(`${file}-after.png`, view.shot.png);
      }
    }
    times.push(performance.now() - started);
    sizes.push(
      [...before.views, ...after.views].reduce((sum, view) => sum + view.shot.png.length, 0),
    );
    await before.close();
    await after.close();
    if (expected && changed.length > 0) totals.found += 1;
    if (expected && changed.length === 0) totals.missed.push(name);
    if (!expected && changed.length > 0) totals.falseAlarms.push(name);
    console.log(`${name}: ${changed.join(", ") || "same"}`);
  }
}
const median = (values: number[]) =>
  values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)]!;
console.log(
  JSON.stringify({
    ...totals,
    medianMs: Math.round(median(times)),
    slowestMs: Math.round(Math.max(...times)),
    medianKiB: Math.round(median(sizes) / 1024),
  }),
);
await browser.close();
server.close();
