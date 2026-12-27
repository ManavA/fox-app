/** Schemes the browser engine loads itself; every other scheme names an app the OS opens. */
const BROWSER_PROTOCOLS = [
  "about:",
  "blob:",
  "chrome:",
  "data:",
  "devtools:",
  "file:",
  "filesystem:",
  "http:",
  "https:",
  "javascript:",
  "view-source:",
];

const browserProtocols: ReadonlySet<string> = new Set(BROWSER_PROTOCOLS);

/** The normalized URL when it is an app link, such as `obsidian:` or `mailto:`, otherwise null. */
export function appLinkUrl(rawUrl: string): string | null {
  const url = URL.parse(rawUrl);
  return url === null || browserProtocols.has(url.protocol) ? null : url.href;
}

// T3 Code opens `t3code://`, so a link that leaves Fox with a code in it must use `fox-app://`. The
// desktop page stays at `t3code://app`, which the system never sees: browser storage, Clerk and the
// CORS list of older servers are keyed by it. `externalPageUrl` turns such a page into a link.
const APP_LINK_SCHEME = "fox-app";
const PAGE_SCHEME = "t3code";

const channel = (scheme: string, development: boolean) => (development ? `${scheme}-dev` : scheme);

export const appLinkScheme = (development = false): string => channel(APP_LINK_SCHEME, development);
export const desktopPageScheme = (development = false): string => channel(PAGE_SCHEME, development);

/** An app link's `protocol`. Links from a T3 Code server are read too when the user pastes them. */
export const APP_LINK_PROTOCOL = /^(?:fox-app|t3code)(?:-[a-z]+)?:$/;

const swapOrigin = (value: string, from: typeof appLinkScheme, to: typeof appLinkScheme) => {
  for (const development of [false, true]) {
    const origin = `${from(development)}://app/`;
    if (value.startsWith(origin)) return `${to(development)}://app/${value.slice(origin.length)}`;
  }
  return undefined;
};

/** The address of a page as another program must open it. */
export const externalPageUrl = (value: string): string =>
  swapOrigin(value, desktopPageScheme, appLinkScheme) ?? value;

/** The desktop page a `fox-app://app/...` link names. */
export const pageUrlFromAppLink = (value: string): string | undefined =>
  swapOrigin(value, appLinkScheme, desktopPageScheme);
