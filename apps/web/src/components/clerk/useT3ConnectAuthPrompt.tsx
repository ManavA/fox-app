import { useClerk } from "@clerk/react";

import { useGT } from "gt-react";

import { browserSignInReachesFox } from "../../cloud/publicConfig";
import { isElectron } from "../../env";
import { resolveClerkSignInProps } from "./authRedirect";
import { toastManager } from "../ui/toast";
import { retryClerkLoad } from "./clerkLoadFailure";

export function useT3ConnectAuthPrompt() {
  const clerk = useClerk();
  const gt = useGT();
  const openAuthPrompt = () => {
    if (clerk.status === "error") {
      retryClerkLoad();
      return;
    }
    if (isElectron && !browserSignInReachesFox()) {
      toastManager.add({
        type: "info",
        title: gt`Sign in with email`,
        description: gt`GitHub and Google sign-in would open T3 Code, so Fox does not offer them. You can also connect devices with a pairing link.`,
      });
    }
    clerk.openSignIn(resolveClerkSignInProps(window.location.href, isElectron));
  };
  return { openAuthPrompt };
}
