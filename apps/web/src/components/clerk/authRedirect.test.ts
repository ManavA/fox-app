import { describe, expect, it } from "vite-plus/test";

import { resolveClerkSignInProps } from "./authRedirect";

describe("resolveClerkSignInProps", () => {
  it("removes a Clerk virtual pathname and callback params while preserving the desktop route", () => {
    expect(
      resolveClerkSignInProps(
        "t3code://app/CLERK-ROUTER/VIRTUAL/sign-up?__clerk_status=complete#/settings/connections",
        true,
      ),
    ).toEqual({
      forceRedirectUrl: "t3code://app/#/settings/connections",
      signUpForceRedirectUrl: "t3code://app/#/settings/connections",
    });
  });

  it("offers no browser sign-in in the desktop app when it would return to T3 Code", () => {
    const hidden = { elements: { socialButtonsRoot: "hidden", dividerRow: "hidden" } };
    expect(resolveClerkSignInProps("t3code://app/", true, false).appearance).toEqual(hidden);
    expect(resolveClerkSignInProps("https://x.example/", false, false).appearance).toBeUndefined();
  });
});
