import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import * as ApprovalSecrets from "./ApprovalSecrets.ts";

it.effect("keeps the secret out of the arguments and takes only a clear yes for one", () =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    const folder = yield* files.makeTempDirectoryScoped();
    const helper = `${folder}/helper`;
    const writeHelper = (renew: string) =>
      files.writeFileString(
        helper,
        `#!/bin/sh\necho "$@" >> "${folder}/calls"\ncase "$2" in\nrenew) cat > "${folder}/reason"; ${renew} ;;\nmatches) [ "$(cat)" = one ] ;;\n*) exit 1 ;;\nesac\n`,
      );
    yield* writeHelper("echo one");
    yield* files.chmod(helper, 0o700);
    const secrets = yield* ApprovalSecrets.make(helper);
    expect(yield* secrets.renew("super-agent", "turn it on")).toEqual({
      agreed: true,
      secret: "one",
    });
    expect(yield* files.readFileString(`${folder}/reason`)).toBe("turn it on");
    expect(yield* secrets.matches("super-agent", "one")).toBe(true);
    expect(yield* secrets.matches("super-agent", "two")).toBe(false);
    expect(yield* secrets.remove("super-agent")).toBe(false);
    expect(yield* files.readFileString(`${folder}/calls`)).toBe(
      "--approval renew super-agent\n--approval matches super-agent\n--approval matches super-agent\n--approval remove super-agent\n",
    );
    for (const [renew, agreed] of [
      ["exit 3", true],
      ["exit 1", false],
      ["echo one; exit 1", false],
      ["exit 0", false],
      ["kill -9 $$", false],
    ] as const) {
      yield* writeHelper(renew);
      expect(yield* secrets.renew("super-agent", "")).toEqual({ agreed, secret: undefined });
    }
    const missing = yield* ApprovalSecrets.make(`${folder}/none`);
    expect(yield* missing.renew("super-agent", "")).toEqual({ agreed: false, secret: undefined });
    expect(yield* missing.matches("super-agent", "one")).toBe(false);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
