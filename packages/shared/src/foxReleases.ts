import * as Context from "effect/Context";

export const FOX_RELEASES_PAGE_URL = "https://github.com/ManavA/fox-app/releases";

/** Read by clients. Everything that downloads asks `FoxReleasesPublished`, which tests can change. */
export const FOX_RELEASES_PUBLISHED: boolean = false;

/**
 * Off for the DMG-only beta. The CLI update addresses still point to upstream, so every
 * path that downloads a server or an app asks here first, also for a mirror: T3 Code's settings may
 * name one.
 */
export const FoxReleasesPublished = Context.Reference<boolean>(
  "@t3tools/shared/foxReleases/FoxReleasesPublished",
  { defaultValue: () => FOX_RELEASES_PUBLISHED },
);

export const FOX_UPDATES_OFF =
  "Fox does not update itself yet. To get a newer version, install a newer Fox build.";
export const FOX_SERVICE_OFF =
  "Fox cannot install a background service yet, because the beta has no standalone server package. Run `fox-app serve` or keep the Fox app open instead.";
export const FOX_SSH_SETUP_OFF =
  "Fox cannot set up a server on another computer over SSH yet, because the beta has no standalone server package. Start Fox on that computer, then connect to it with a pairing link.";
