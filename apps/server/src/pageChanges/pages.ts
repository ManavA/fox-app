import { isLoopbackHost } from "@t3tools/shared/preview";
import { PAGE_CHANGES_MAX_PICTURES } from "@t3tools/contracts/pageChanges";

export const PAGE_WIDTHS = [
  { width: 390, scale: 2 },
  { width: 1280, scale: 1 },
] as const;

const MAX_VIEWS = PAGE_CHANGES_MAX_PICTURES / 2;
const INTERFACE_FILE =
  /\.(?:css|scss|sass|less|styl|pcss|html?|jsx|tsx|vue|svelte|astro|mdx|hbs|ejs|pug|njk|liquid|twig|erb|php|svg|png|jpe?g|webp|avif|gif|ico|woff2?|ttf|otf|m?js|ts)$/iu;
const NOT_INTERFACE =
  /(?:^|\/)(?:node_modules|__tests__|tests?|e2e|\.github|\.storybook)\/|\.(?:test|spec|stories|d)\.[^/]+$|(?:^|\/)[^/]+\.config\.[^/]+$/iu;

/** Whether a changed file can alter how a page looks. */
export const touchesInterface = (path: string) =>
  INTERFACE_FILE.test(path) && !NOT_INTERFACE.test(path);

const cleanRoute = (route: string) => {
  const parts = route.split("/").filter((part) => part !== "" && !/^\(.*\)$/u.test(part));
  if (parts.some((part) => /[[\]$:*]|^[@_]/u.test(part))) return null;
  return `/${parts.filter((part) => part !== "index").join("/")}`;
};

/** Pages the changed files themselves are, for project types where the path of a file names its page. */
export function routesOfFiles(files: ReadonlyArray<string>): ReadonlyArray<string> {
  const routes = files.flatMap((file) => {
    const next = /(?:^|\/)app\/(?:(.*)\/)?page\.(?:[jt]sx?|mdx)$/u.exec(file);
    if (next) return cleanRoute(next[1] ?? "") ?? [];
    const svelte = /(?:^|\/)src\/routes\/(?:(.*)\/)?\+page\.svelte$/u.exec(file);
    if (svelte) return cleanRoute(svelte[1] ?? "") ?? [];
    const pages = /(?:^|\/)pages\/(.+)\.(?:[jt]sx|vue|astro|mdx)$/u.exec(file);
    if (pages) return pages[1]!.startsWith("api/") ? [] : (cleanRoute(pages[1]!) ?? []);
    const html = /^(?:public\/|static\/|src\/)?(.+\.html)$/u.exec(file);
    if (html)
      return html[1] === "index.html" ? "/" : `/${html[1]!.replace(/\/index\.html$/u, "/")}`;
    return [];
  });
  return [...new Set(routes)];
}

export function localPage(raw: string): URL | null {
  const url = URL.parse(raw);
  if (url === null || (url.protocol !== "http:" && url.protocol !== "https:")) return null;
  if (!isLoopbackHost(url.hostname)) return null;
  url.hash = "";
  url.username = "";
  url.password = "";
  return url;
}

export const pagePath = (url: URL) => `${url.pathname}${url.search}`;

/** A page an agent or a changed file names, on the address that serves the project. */
export function pageAt(origin: string, page: string): URL | null {
  const base = URL.parse(origin);
  if (base === null) return null;
  const url = URL.parse(page, origin);
  if (url === null || url.origin !== base.origin) return null;
  url.hash = "";
  return url;
}

export interface PlannedView {
  readonly url: string;
  readonly width: number;
  readonly scheme: "light" | "dark";
}

/** Every page is seen at both widths first; dark is added for the pages the limit leaves room for. */
export function planViews(
  pages: ReadonlyArray<string>,
  schemes: { readonly first: "light" | "dark"; readonly both: boolean },
): ReadonlyArray<PlannedView> {
  const other: PlannedView["scheme"] = schemes.first === "light" ? "dark" : "light";
  const shown = [...new Set(pages)].slice(0, Math.floor(MAX_VIEWS / PAGE_WIDTHS.length));
  return [
    ...shown.flatMap((url) =>
      PAGE_WIDTHS.map(({ width }) => ({ url, width, scheme: schemes.first })),
    ),
    ...(schemes.both
      ? shown.flatMap((url) => PAGE_WIDTHS.map(({ width }) => ({ url, width, scheme: other })))
      : []),
  ]
    .slice(0, MAX_VIEWS)
    .map((view): PlannedView => view);
}
