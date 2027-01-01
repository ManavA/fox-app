import {
  CLI_RELEASE_CHECKSUMS_FILE,
  cliArchiveFileName,
  cliReleaseAssetUrl,
  parseChecksums,
} from "@t3tools/shared/cliRelease";
import type { RemoteT3RunnerOptions } from "@t3tools/ssh/tunnel";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

const SSH_HOST_PLATFORMS = ["darwin-arm64", "linux-arm64", "linux-x64"] as const;

/**
 * Whether this version was released with a server that Fox can put on another computer. A release
 * without one, or one that cannot be reached, leaves nothing to set up there.
 */
export const hasSshServerArchive = Effect.fn("desktop.ssh.hasServerArchive")(
  function* ({ archiveVersion, nodeScriptPath, releaseBaseUrl }: RemoteT3RunnerOptions) {
    if (nodeScriptPath) return true;
    if (!archiveVersion) return false;
    const client = yield* HttpClient.HttpClient;
    const checksums = yield* client
      .get(
        cliReleaseAssetUrl(archiveVersion, CLI_RELEASE_CHECKSUMS_FILE, releaseBaseUrl ?? undefined),
      )
      .pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap((response) => response.text),
        Effect.timeout("10 seconds"),
      );
    const files = parseChecksums(checksums);
    return SSH_HOST_PLATFORMS.some((key) => files.has(cliArchiveFileName(archiveVersion, key)));
  },
  Effect.orElseSucceed(() => false),
);
