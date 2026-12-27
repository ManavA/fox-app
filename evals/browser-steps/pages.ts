// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- A plain page server; no Effect runs in it.
// The practice pages the local cases use. They need no network and behave the same on every run.
import * as NodeHttp from "node:http";

const page = (title: string, body: string) =>
  `<!doctype html><html lang="en"><head><title>${title}</title></head><body><h1>${title}</h1>${body}</body></html>`;

const article = "<p>This paragraph stands for the text a reader came for.</p>".repeat(12);

const pages: Record<string, string> = {
  "/form": page(
    "Order",
    `<form onsubmit="event.preventDefault(); result.textContent = 'Saved for ' + who.value + ', ' + size.value + (gift.checked ? ', gift' : '')">
      <label>Name <input id="who"></label>
      <label>Street <input id="street"></label>
      <label>City <input id="city"></label>
      <label>Size <select id="size"><option>Small</option><option>Large</option></select></label>
      <label><input type="checkbox" id="gift"> Gift wrap</label>
      <button>Save order</button>
    </form><p id="result" role="status"></p>${article}`,
  ),
  // An image that never arrives holds back the page's load event, as a slow advert does.
  "/slow-image": page(
    "News",
    `<img src="/never" alt="Advert">${article}<a href="/story">Read the full story</a>`,
  ),
  "/story": page("Full story", article),
  "/app": `<!doctype html><title>Notes</title><div id="root">Loading</div><script>
    const root = document.getElementById("root");
    const show = async (path) => {
      const { html } = await (await fetch("/api" + path)).json();
      root.innerHTML = html;
    };
    addEventListener("click", (event) => {
      const link = event.target.closest("a[href]");
      if (!link) return;
      event.preventDefault();
      history.pushState(null, "", link.getAttribute("href"));
      void show(link.getAttribute("href"));
    });
    void show("/app");
  </script>`,
  "/list": page(
    "Tasks",
    `<ul>${Array.from(
      { length: 40 },
      (_, i) =>
        `<li>Task ${i + 1} <button aria-label="Delete task ${i + 1}" onclick="this.parentElement.remove()">Delete</button></li>`,
    ).join("")}</ul>`,
  ),
  "/wizard/1": page("Step 1", `${article}<a href="/wizard/2">Next</a>`),
  "/wizard/2": page("Step 2", `${article}<a href="/wizard/3">Next</a>`),
  "/wizard/3": page("Step 3", `${article}<a href="/wizard/done">Finish</a>`),
  "/wizard/done": page("All done", article),
};

const api: Record<string, string> = {
  "/api/app": `<h1>Notes</h1>${article}<a href="/app/new">New note</a>`,
  "/api/app/new": `<h1>New note</h1><label>Title <input id="t"></label>
    <button onclick="saved.textContent = 'Saved ' + t.value">Save note</button><p id="saved" role="status"></p>`,
};

const API_DELAY_MS = 150;

export const makePagesServer = () =>
  NodeHttp.createServer((request, response) => {
    const path = request.url ?? "/";
    const html = pages[path];
    if (html !== undefined) {
      response.setHeader("content-type", "text/html; charset=utf-8");
      response.end(html);
      return;
    }
    const answer = api[path];
    if (answer !== undefined) {
      setTimeout(() => {
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ html: answer }));
      }, API_DELAY_MS);
      return;
    }
    if (path === "/never") return;
    response.statusCode = 404;
    response.end();
  });
