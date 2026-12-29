import { parseSemver, compareSemverVersions } from "@t3tools/shared/semver";
import type { AppUpdater } from "electron-updater";
import { GitHubProvider } from "electron-updater/out/providers/GitHubProvider.js";
import { parseUpdateInfo } from "electron-updater/out/providers/Provider.js";

type Release = Awaited<ReturnType<GitHubProvider["getLatestVersion"]>>;

const hasNoFeedFile = (cause: unknown) =>
  cause instanceof Error && "code" in cause && cause.code === "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND";

const isNotFound = (cause: unknown) =>
  cause instanceof Error && "statusCode" in cause && cause.statusCode === 404;

const checked = (release: Release) => {
  if (release.tag !== `v${release.version}`) {
    throw new Error(`The release ${release.tag} describes version ${release.version}.`);
  }
  return release;
};

/** Fox's releases on GitHub. A release without files for this system does not hide an older one. */
export class FoxReleaseProvider extends GitHubProvider {
  readonly #updater: AppUpdater;

  constructor(...args: ConstructorParameters<typeof GitHubProvider>) {
    super(...args);
    this.#updater = args[1];
  }

  override async getLatestVersion(): Promise<Release> {
    try {
      return checked(await super.getLatestVersion());
    } catch (cause) {
      if (!hasNoFeedFile(cause) || this.#updater.channel === "nightly") throw cause;
      const older = await this.#newestWithFiles();
      if (older === null) throw cause;
      return older;
    }
  }

  async #newestWithFiles(): Promise<Release | null> {
    const releases = `/${this.options.owner}/${this.options.repo}/releases`;
    const feed = await this.httpRequest(new URL(`${releases}.atom`, this.baseUrl), {
      accept: "application/atom+xml",
    });
    const versions = [...(feed ?? "").matchAll(/\/releases\/tag\/v([^"/]+)"/g)]
      .map((match) => match[1]!)
      .filter((version) => {
        const prerelease = parseSemver(version)?.prerelease;
        return (
          prerelease !== undefined &&
          (prerelease.length === 0 ||
            (this.#updater.allowPrerelease && prerelease[0] === "beta")) &&
          compareSemverVersions(version, this.#updater.currentVersion.version) > 0
        );
      })
      .toSorted((left, right) => compareSemverVersions(right, left));
    for (const version of new Set(versions)) {
      const tag = `v${version}`;
      const channel = version.includes("-")
        ? this.getCustomChannelName("beta")
        : this.getDefaultChannelName();
      const url = new URL(`${releases}/download/${tag}/${channel}.yml`, this.baseUrl);
      try {
        const contents = await this.httpRequest(url);
        return checked({ tag, ...parseUpdateInfo(contents, `${channel}.yml`, url) });
      } catch (cause) {
        if (!isNotFound(cause)) throw cause;
      }
    }
    return null;
  }
}
