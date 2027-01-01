import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { hasSshServerArchive } from "./sshServerArchive.ts";

const release = (status: number, body: string) =>
  HttpClient.make((request) =>
    Effect.succeed(HttpClientResponse.fromWeb(request, new Response(body, { status }))),
  );
const line = (file: string) => `${"a".repeat(64)}  ${file}\n`;

it.effect("offers SSH only for a release that has a server for the other computer", () =>
  Effect.gen(function* () {
    const ask = (status: number, body: string, nodeScriptPath?: string) =>
      hasSshServerArchive({
        archiveVersion: "2.0.0-beta.6",
        releaseBaseUrl: "https://releases.example",
        ...(nodeScriptPath ? { nodeScriptPath } : {}),
      }).pipe(Effect.provideService(HttpClient.HttpClient, release(status, body)));

    assert.isTrue(yield* ask(200, line("t3-2.0.0-beta.6-linux-x64.tar.gz")));
    assert.isFalse(yield* ask(200, line("Fox-2.0.0-beta.6-arm64.dmg")));
    assert.isFalse(yield* ask(200, line("t3-2.0.0-beta.5-linux-x64.tar.gz")));
    assert.isFalse(yield* ask(404, ""));
    assert.isTrue(yield* ask(404, "", "/repo/apps/server/src/bin.ts"));
  }),
);
