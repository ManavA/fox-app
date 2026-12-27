import * as Context from "effect/Context";

/** Read by clients. Everything that downloads asks `FoxReleasesPublished`, which tests can change. */
export const FOX_RELEASES_PUBLISHED: boolean = false;

/**
 * Off until Fox publishes releases. The release addresses in this repository are T3 Code's, so every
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
  "Fox cannot install a background service yet, because Fox has no published releases. Run `fox-app serve` or keep the Fox app open instead.";
export const FOX_SSH_SETUP_OFF =
  "Fox cannot set up a server on another computer over SSH yet, because Fox has no published releases. Start Fox on that computer, then connect to it with a pairing link.";
