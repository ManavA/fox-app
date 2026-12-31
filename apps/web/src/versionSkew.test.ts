import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const branding = vi.hoisted(() => ({ APP_VERSION: "0.0.34" }));
vi.mock("./branding", () => branding);
import { clientVersionUpdateHint, resolveVersionMismatch } from "./versionSkew";

const MISMATCH_HINT = "Update Fox on the computer running the server.";

describe("versionSkew", () => {
  beforeEach(() => {
    branding.APP_VERSION = "0.0.34";
  });

  it("returns a mismatch when the server is behind the client", () => {
    expect(resolveVersionMismatch("0.0.33")).toEqual({
      clientVersion: "0.0.34",
      serverVersion: "0.0.33",
      hint: MISMATCH_HINT,
    });
  });

  it("recognizes the Fox 2 beta server after upgrading from 0.1.18", () => {
    branding.APP_VERSION = "2.0.0-beta.1";
    expect(resolveVersionMismatch("0.1.18")).toMatchObject({ serverVersion: "0.1.18" });
    expect(resolveVersionMismatch("2.0.0-beta.1")).toBeNull();
    expect(resolveVersionMismatch("2.0.0-beta.0")).toMatchObject({ serverVersion: "2.0.0-beta.0" });
  });

  it("points to the client when a connected host is ahead", () => {
    expect(clientVersionUpdateHint("0.0.35")).toBe(
      "Update or reload this Fox app to match the host.",
    );
    expect(clientVersionUpdateHint("0.0.33")).toBeNull();
    expect(resolveVersionMismatch("0.0.35")).toBeNull();
  });

  it.each(["0.0.34-nightly.20260823.1124"])(
    "warns when nightly server %s is behind a nightly client on the same release",
    (serverVersion) => {
      branding.APP_VERSION = "0.0.34-nightly.20260824.1125";

      expect(resolveVersionMismatch(serverVersion)).toEqual({
        clientVersion: "0.0.34-nightly.20260824.1125",
        serverVersion,
        hint: MISMATCH_HINT,
      });
    },
  );
});
