import { browserSignInReachesFox } from "../../cloud/publicConfig";

/** Leaves the email form, whose code the person types in. */
export const EMAIL_SIGN_IN_ONLY = {
  elements: { socialButtonsRoot: "hidden", dividerRow: "hidden" },
};

export interface ClerkSignInProps {
  forceRedirectUrl?: string;
  signUpForceRedirectUrl?: string;
  appearance?: typeof EMAIL_SIGN_IN_ONLY;
}

export function resolveClerkSignInProps(
  href: string,
  isElectron: boolean,
  browserSignIn = browserSignInReachesFox(),
): ClerkSignInProps {
  if (isElectron) {
    // Electron routes through the hash, so reset any Clerk virtual pathname without losing the T3 page.
    const redirectUrl = new URL(href);
    redirectUrl.pathname = "/";
    redirectUrl.search = "";

    return {
      forceRedirectUrl: redirectUrl.toString(),
      signUpForceRedirectUrl: redirectUrl.toString(),
      ...(browserSignIn ? {} : { appearance: EMAIL_SIGN_IN_ONLY }),
    };
  }
  // Set sign-up's redirect too; switching from sign-in otherwise falls back to the modal's opening URL.
  return { forceRedirectUrl: href, signUpForceRedirectUrl: href };
}
