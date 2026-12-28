import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ThreadHandoffError } from "@t3tools/contracts/peerLink";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import { AttachmentToolkit } from "../../mcp/toolkits/attachment/tools.ts";
import * as PeerForwarding from "../PeerForwarding.ts";
import * as PeerLinks from "../PeerLinks.ts";
import type { HandoffPackage } from "./HandoffGit.ts";

export const make = Effect.gen(function* () {
  const forwarding = yield* PeerForwarding.PeerForwarding;
  const links = yield* PeerLinks.PeerLinks;
  const fileSystem = yield* FileSystem.FileSystem;
  const httpClient = yield* HttpClient.HttpClient;
  return Effect.fn("PeerBundleUpload.upload")(function* (
    scope: McpInvocationContext.McpThreadInvocationScope,
    environmentId: EnvironmentId,
    packed: Pick<HandoffPackage, "bundlePath" | "bundleBytes"> & {
      readonly snapshot?: string;
    },
    beforeSend?: (attachmentId: string) => Effect.Effect<void, ThreadHandoffError>,
  ) {
    const mimeType =
      packed.snapshot === undefined ? "application/x-tar" : "application/x-git-bundle";
    const prepared = yield* forwarding
      .call(scope, AttachmentToolkit.tools.t3_attachment_prepare_upload, environmentId, {
        upload: {
          type: "file",
          name:
            packed.snapshot === undefined
              ? "scratch.tar"
              : `${packed.snapshot.slice(0, 12)}.bundle`,
          mimeType,
          sizeBytes: packed.bundleBytes,
        },
      })
      .pipe(
        Effect.mapError(
          (cause) => new ThreadHandoffError({ reason: "failed", message: cause.message, cause }),
        ),
      );
    const resolved = yield* links
      .resolve(environmentId)
      .pipe(
        Effect.mapError(
          (error) => new ThreadHandoffError({ reason: "failed", message: error.message }),
        ),
      );
    const bytes = yield* fileSystem.readFile(packed.bundlePath).pipe(
      Effect.mapError(
        (cause) =>
          new ThreadHandoffError({
            reason: "failed",
            message: "The bundle could not be read.",
            cause,
          }),
      ),
    );
    if (beforeSend) yield* beforeSend(prepared.attachmentId);
    const response = yield* httpClient
      .execute(
        HttpClientRequest.post(`${resolved.url}${prepared.relativeUrl}`).pipe(
          HttpClientRequest.setBody(HttpBody.uint8Array(bytes, mimeType)),
        ),
      )
      .pipe(
        Effect.mapError(
          () =>
            // oxlint-disable-next-line t3code/require-error-cause -- the request error names the signed upload URL
            new ThreadHandoffError({
              reason: "failed",
              message: "The linked environment stopped answering mid-upload.",
            }),
        ),
      );
    if (response.status !== 204) {
      // The route answers a refusal with its reason as text.
      const detail = (yield* response.text.pipe(Effect.orElseSucceed(() => ""))).trim();
      return yield* new ThreadHandoffError({
        reason: "failed",
        message: `The linked environment refused the upload (HTTP ${response.status})${
          detail === "" ? "." : `: ${detail.slice(0, 300)}`
        }`,
      });
    }
    return prepared.attachmentId;
  });
});
