// oxlint-disable-next-line effecttsgo/node-builtin-import -- Generates an Ed25519 fixture key.
import * as NodeCrypto from "node:crypto";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Hosts a local fixture manifest.
import * as NodeHttp from "node:http";
import { parseUpdateInfo } from "electron-updater/out/providers/Provider.js";
import { describe, expect, it } from "vite-plus/test";

import { signUpdateManifest } from "../../../../scripts/sign-release-policy.ts";

import { releaseRolloutBucket, readReleasePolicy, signReleasePolicy } from "./releasePolicy.ts";

const { publicKey, privateKey } = NodeCrypto.generateKeyPairSync("ed25519");
const pin = publicKey.export({ format: "der", type: "spki" }).toString("base64");
const signingKey = privateKey.export({ format: "pem", type: "pkcs8" }).toString();

const release = {
  version: "2.4.0",
  files: [
    { url: "Fox-2.4.0-x64.AppImage", sha512: Buffer.alloc(64, 1).toString("base64"), size: 42 },
  ],
};
const policy = {
  minimumVersion: "2.3.0",
  required: true,
  reason: "Fixes an update issue",
  installBy: "2027-01-08T12:00:00Z",
  rolloutPercentage: 20,
  withdrawn: false,
};

describe("release policy", () => {
  it("uses ordinary update defaults for historical manifests", () => {
    expect(readReleasePolicy(release)).toEqual({
      required: false,
      rolloutPercentage: 100,
      withdrawn: false,
    });
  });

  it("assigns a stable rollout bucket without a network request", () => {
    expect(releaseRolloutBucket("installation-123")).toBe(2);
  });

  it("requires authentication for policy and rejects stripped policy on a pinned feed", () => {
    const draft = { ...release, ...policy };
    const signed = { ...draft, policySignature: signReleasePolicy(draft, signingKey) };
    expect(readReleasePolicy(signed, pin)).toEqual({
      ...policy,
      installBy: "2027-01-08T12:00:00.000Z",
    });
    expect(readReleasePolicy(signed)).toBeNull();
    expect(readReleasePolicy(release, pin)).toBeNull();
    expect(readReleasePolicy({ ...signed, withdrawn: true }, pin)).toBeNull();
  });

  it("binds policy to the target version and every file in the manifest", () => {
    const draft = { ...release, ...policy };
    const signed = { ...draft, policySignature: signReleasePolicy(draft, signingKey) };
    expect(readReleasePolicy({ ...signed, version: "2.5.0" }, pin)).toBeNull();
    expect(
      readReleasePolicy(
        {
          ...signed,
          files: [{ ...release.files[0], sha512: Buffer.alloc(64, 2).toString("base64") }],
        },
        pin,
      ),
    ).toBeNull();
  });

  it("reads a signed local feed and applies withdrawal on the next check", async () => {
    const [file] = release.files;
    if (file === undefined) throw new Error("Expected an artifact");
    const manifest = [
      `version: ${release.version}`,
      "files:",
      `  - url: ${file.url}`,
      `    sha512: ${file.sha512}`,
      `    size: ${file.size}`,
      `path: ${file.url}`,
      `sha512: ${file.sha512}`,
      "releaseDate: '2027-01-01T12:00:00.000Z'",
      "",
    ].join("\n");
    let served = signUpdateManifest(manifest, {}, signingKey);
    await using server = NodeHttp.createServer((_request, response) => {
      response.setHeader("Cache-Control", "no-store");
      response.end(served);
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a local server");
    const url = new URL(`http://127.0.0.1:${address.port}/latest.yml`);
    const fetchRelease = async () =>
      // oxlint-disable-next-line effecttsgo/global-fetch -- Reads the local fixture feed.
      parseUpdateInfo(await (await fetch(url)).text(), "latest.yml", url);
    const ordinary = await fetchRelease();
    expect(readReleasePolicy(ordinary, pin)?.withdrawn).toBe(false);
    served = signUpdateManifest(served, { withdrawn: true }, signingKey);
    expect(readReleasePolicy(await fetchRelease(), pin)?.withdrawn).toBe(true);
    served = served.replace("withdrawn: true", "withdrawn: false");
    expect(readReleasePolicy(await fetchRelease(), pin)).toBeNull();
    expect(ordinary.path).toBe(file.url);
    expect(readReleasePolicy(ordinary, pin)?.withdrawn).toBe(false);
    expect(readReleasePolicy(ordinary)).toEqual(readReleasePolicy(release));
  });
});
