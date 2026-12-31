import { describe, expect, it } from "vite-plus/test";

import { pageAt, planViews, routesOfFiles, touchesInterface } from "./pages.ts";

describe("routesOfFiles", () => {
  it("names the pages of files whose path is their address", () => {
    expect(
      routesOfFiles([
        "app/page.tsx",
        "src/app/(shop)/prices/page.tsx",
        "app/items/[id]/page.tsx",
        "src/routes/about/+page.svelte",
        "pages/index.vue",
        "pages/api/user.tsx",
        "src/pages/blog/index.astro",
        "public/terms.html",
        "src/components/Button.tsx",
      ]),
    ).toEqual(["/", "/prices", "/about", "/blog", "/terms.html"]);
  });
});

describe("touchesInterface", () => {
  it("leaves out tests, settings and text", () => {
    expect(
      [
        "src/Button.tsx",
        "src/a.css",
        "src/Button.test.tsx",
        "vite.config.ts",
        "README.md",
        "tests/page.ts",
      ].filter(touchesInterface),
    ).toEqual(["src/Button.tsx", "src/a.css"]);
  });
});

describe("planViews", () => {
  it("keeps a run at six views, which is twelve pictures", () => {
    const pages = [
      "http://localhost/a",
      "http://localhost/b",
      "http://localhost/c",
      "http://localhost/d",
    ];
    expect(planViews(pages, { first: "light", both: true })).toHaveLength(6);
    expect(planViews(pages.slice(0, 1), { first: "light", both: true })).toEqual([
      { url: "http://localhost/a", width: 390, scheme: "light" },
      { url: "http://localhost/a", width: 1280, scheme: "light" },
      { url: "http://localhost/a", width: 390, scheme: "dark" },
      { url: "http://localhost/a", width: 1280, scheme: "dark" },
    ]);
  });
});

describe("pageAt", () => {
  it("never leaves the address that serves the project", () => {
    expect(pageAt("http://localhost:3000", "/a?b=1")?.href).toBe("http://localhost:3000/a?b=1");
    expect(pageAt("http://localhost:3000", "https://example.com/")).toBeNull();
    expect(pageAt("http://localhost:3000", "//example.com/")).toBeNull();
  });
});
