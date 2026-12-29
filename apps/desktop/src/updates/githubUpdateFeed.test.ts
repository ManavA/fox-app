import * as NodeModule from "node:module";

import { GitHubProvider } from "electron-updater/out/providers/GitHubProvider.js";
import { describe, expect, it } from "vite-plus/test";

import { FoxReleaseProvider } from "./FoxReleaseProvider.ts";

type ProviderArgs = ConstructorParameters<typeof GitHubProvider>;

// electron-updater's own dependencies, which apps/desktop does not declare.
const updaterRequire = NodeModule.createRequire(
  NodeModule.createRequire(import.meta.url).resolve("electron-updater"),
);
const { createHttpError } = updaterRequire("builder-util-runtime") as {
  createHttpError: (response: never) => Error;
};
const semver = updaterRequire("semver") as {
  parse: (version: string) => ProviderArgs[1]["currentVersion"];
};

const REPO = "/pingdotgg/t3code";
const nightly = (build: number) => `v0.1.10-nightly.20261112.${build}`;

const atomFeed = (tags: ReadonlyArray<string>) =>
  `<feed xmlns="http://www.w3.org/2005/Atom">${tags
    .map(
      (tag) =>
        `<entry><link rel="alternate" type="text/html" href="https://github.com${REPO}/releases/tag/${tag}"/><title>${tag}</title><content type="html">${tag} feed notes</content></entry>`,
    )
    .join("")}</feed>`;

/**
 * The release a nightly install on 4580 is offered when GitHub serves this feed, this `update-feed`
 * pointer, and this newest nightly from the REST API scan.
 */
const offeredRelease = async (
  feedTags: ReadonlyArray<string>,
  pointerTag: string | undefined,
  listedTag?: string | Error,
  manifestError?: Error,
) => {
  let apiScans = 0;
  const request = async ({ path = "" }: { readonly path?: string | null }) => {
    if (path === `${REPO}/releases.atom`) return atomFeed(feedTags);
    if (path === `${REPO}/releases/download/update-feed/nightly.json`) {
      if (pointerTag === undefined) throw new Error("404");
      return JSON.stringify({ tag_name: pointerTag, name: pointerTag, body: "pointer notes" });
    }
    const manifest = /\/releases\/download\/v([^/]+)\/nightly\.yml$/.exec(path ?? "");
    if (manifest && manifestError) throw manifestError;
    if (manifest) return `version: ${manifest[1]}\npath: T3-Code.exe\nsha512: abc\n`;
    apiScans += 1;
    if (listedTag instanceof Error) throw listedTag;
    return JSON.stringify(listedTag ? [{ tag_name: listedTag, body: "API notes" }] : []);
  };
  const provider = new GitHubProvider(
    { provider: "github", owner: "pingdotgg", repo: "t3code" },
    // Only the four fields the provider reads; a real AppUpdater needs Electron.
    {
      allowPrerelease: true,
      channel: "nightly",
      currentVersion: semver.parse("0.1.10-nightly.20261112.4580"),
      fullChangelog: true,
    } as ProviderArgs[1],
    {
      isUseMultipleRangeRequest: false,
      platform: "win32",
      executor: { request },
    } as ProviderArgs[2],
  );
  const { tag, releaseNotes } = await provider.getLatestVersion();
  return { tag, releaseNotes, apiScans };
};

// What filled releases.atom on 2026-11-12: ten tags, none of them a nightly.
const crowdedFeed = Array.from({ length: 10 }, (_, i) => `v0.1.10-preview.20261112.${4550 + i}`);

describe("GitHubProvider nightly lookup", () => {
  it.each([
    ["other tags fill the feed", crowdedFeed],
    ["the feed's first nightly is an older one", [nightly(4603)]],
  ])("finds the newest nightly at the fixed pointer when %s", async (_case, feedTags) => {
    expect(await offeredRelease(feedTags, nightly(4606))).toEqual({
      tag: nightly(4606),
      releaseNotes: "pointer notes",
      apiScans: 0,
    });
  });

  it("still scans the API when the feed has no nightly and the pointer offers nothing new", async () => {
    expect(await offeredRelease(crowdedFeed, nightly(4580), nightly(4606))).toEqual({
      tag: nightly(4606),
      releaseNotes: "API notes",
      apiScans: 1,
    });
  });

  it.each([
    ["the feed is newer than the pointer", nightly(4603)],
    ["there is no pointer", undefined],
  ])("keeps the feed's nightly when %s", async (_case, pointerTag) => {
    expect(await offeredRelease([nightly(4606)], pointerTag)).toEqual({
      tag: nightly(4606),
      releaseNotes: [{ version: nightly(4606).slice(1), note: `${nightly(4606)} feed notes` }],
      apiScans: 0,
    });
  });

  it("reports why the nightly manifest failed instead of a missing latest manifest", async () => {
    const timeout = new Error("net::ERR_TIMED_OUT");
    await expect(offeredRelease([nightly(4606)], undefined, undefined, timeout)).rejects.toBe(
      timeout,
    );
  });
});

describe("FoxReleaseProvider", () => {
  const offeredBeta = async (
    newest: string,
    files: ReadonlyArray<string>,
    {
      older = [],
      beta = true,
      describes,
    }: {
      readonly older?: ReadonlyArray<string>;
      readonly beta?: boolean;
      /** The version that the newest release's feed file names. */
      readonly describes?: string;
    } = {},
  ) => {
    const request = async ({ path = "" }: { readonly path?: string | null }) => {
      if (path?.endsWith("/releases.atom")) {
        return atomFeed([newest, ...older, "v2.0.0-beta.2"]);
      }
      if (path?.endsWith("/releases/latest")) return JSON.stringify({ tag_name: newest });
      const file = /\/releases\/download\/(v[^/]+)\/([^/]+)$/.exec(path ?? "");
      if (file && older.includes(file[1]!)) {
        return `version: ${file[1]!.slice(1)}\nfiles:\n  - url: Fox-${file[1]!.slice(1)}-arm64.zip\n    sha512: abc\n`;
      }
      if (file && files.includes(file[2]!)) {
        if (describes) return `version: ${describes}\nfiles:\n  - url: a.zip\n    sha512: abc\n`;
        file[1] = file[1]!.slice(1);
        const name = `Fox-${file[1]}-arm64.zip`;
        return `version: ${file[1]}\nfiles:\n  - url: ${name}\n    sha512: abc\n    size: 1\n`;
      }
      throw createHttpError({ statusCode: 404, headers: {} } as never);
    };
    const provider = new FoxReleaseProvider(
      { provider: "custom", owner: "ManavA", repo: "fox-app" } as never,
      {
        allowPrerelease: beta,
        channel: beta ? "beta" : "latest",
        currentVersion: semver.parse("2.0.0-beta.4"),
        fullChangelog: false,
      } as ProviderArgs[1],
      {
        isUseMultipleRangeRequest: false,
        platform: "darwin",
        executor: { request },
      } as ProviderArgs[2],
    );
    const info = await provider.getLatestVersion();
    return { version: info.version, url: provider.resolveFiles(info)[0]!.url.href };
  };
  const download = (version: string) =>
    `https://github.com/ManavA/fox-app/releases/download/v${version}/Fox-${version}-arm64.zip`;

  it.each([
    ["the next beta from its beta feed", "2.0.0-beta.5", "beta-mac.yml"],
    ["a newer stable version from its stable feed", "2.0.0", "latest-mac.yml"],
  ])("offers %s", async (_case, version, feed) => {
    expect(await offeredBeta(`v${version}`, [feed])).toEqual({ version, url: download(version) });
  });

  it.each([
    ["betas", true, "v2.0.0-beta.6", "2.0.0-beta.5"],
    ["stable versions", false, "v2.0.2", "2.0.1"],
  ])("skips a newest release without files for %s", async (_case, beta, newest, version) => {
    const older = [`v${version}`, "v2.0.0-beta.3"];
    expect(await offeredBeta(newest, [], { older, beta })).toEqual({
      version,
      url: download(version),
    });
  });

  it("offers a person on stable versions no older beta", async () => {
    await expect(
      offeredBeta("v2.0.2", [], { older: ["v2.0.1-beta.1"], beta: false }),
    ).rejects.toMatchObject({ code: "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND" });
  });

  it("refuses a feed file that names another version than its release", async () => {
    await expect(
      offeredBeta("v2.0.0-beta.5", ["beta-mac.yml"], { describes: "9.9.9" }),
    ).rejects.toThrow("v2.0.0-beta.5");
  });

  it("reports a release without update files by a code of its own", async () => {
    await expect(offeredBeta("v2.0.0-beta.5", [])).rejects.toMatchObject({
      code: "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND",
    });
  });
});
