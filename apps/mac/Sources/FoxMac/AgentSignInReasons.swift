#if !FOX_STORE
  /// The sentences of the server about a sign-in, in the language of the person.
  /// English keeps the exact words. Other languages share one sentence for causes with the same next step.
  @MainActor enum AgentSignInReasons {
    static func text(_ sentence: String) -> String {
      let translated = NativeStrings.text(sentence)
      guard translated == sentence, NativeStrings.resolvedLanguage != "en" else { return translated }
      for (shared, sentences) in groups {
        for known in sentences where sentence.hasPrefix(known) {
          // A full sentence can be followed by what the agent printed.
          let rest = known.hasSuffix(".") ? sentence.dropFirst(known.count) : ""
          return NativeStrings.text(shared) + rest
        }
      }
      return sentence
    }

    static let direct = [
      "ChatGPT refused device code sign-in. Turn on device code sign-in for Codex in ChatGPT security settings, or use an API key.",
      "Codex is not installed. Install Codex, then sign in.",
      "Enter an address that ends in .ghe.com, such as acme.ghe.com.",
      "This sign-in returned a different ChatGPT account. Use the different-account sign-in option instead. Your saved connection is unchanged.",
      "Signed out locally. Remote revocation could not be confirmed. Disconnect the app in ChatGPT Settings.",
      "Signed in, but GitHub Copilot is still on the previous account. Try again.",
      "Google requires an eligible Antigravity subscription for this account.",
      "Grok Build signed you in but could not create an API key. Your team's settings may restrict API keys: ask a team admin, or add CURSOR_API_KEY in provider settings.",
      "Antigravity has not started after 90 seconds. Its runtime may be stuck starting on this machine.",
      "Antigravity did not respond. Its runtime may not run on this machine.",
    ]

    static let groups: KeyValuePairs<String, [String]> = [
      "The agent could not start the sign-in. Try again.": [
        "Could not prepare Claude Code sign-in.", "Could not start Claude Code sign-in.", "Could not start Codex. Try again.",
        "Could not start Google sign-in. Try again.", "Could not start sign-in. Try again.", "Could not start Grok Build sign-in. Try again.",
        "Could not start Antigravity sign-in.", "Could not load the Cursor SDK. Try signing in again.", "Could not load the ACP runtime.",
        "Could not prepare the selected ACP agent.", "Could not start the selected ACP agent.", "Could not inspect the selected ACP agent.",
        "Could not initialize the selected ACP agent.", "Could not load Antigravity's ACP support.",
        "Could not create an Antigravity setup workspace.", "Could not resolve the Antigravity profile directory.",
        "Could not start the local sign-in callback", "Could not open the provider sign-in terminal.",
        "Interactive provider login is unavailable on this environment.",
        "The T3 runtime path cannot be used to suppress Antigravity browser launches.", "Antigravity browser suppression",
        "The Antigravity profile", "Antigravity's helper process could not start", "Could not link Antigravity user configuration",
      ],
      "The agent stopped before the sign-in finished. Start again.": [
        "Claude Code sign-in stopped unexpectedly.", "Claude Code stopped before it showed a sign-in link.",
        "Codex stopped before sign-in finished. Start again.", "Antigravity exited unexpectedly", "Antigravity sign-in stopped unexpectedly.",
        "The provider login command did not finish successfully.", "The provider sign-in terminal is no longer available.",
      ],
      "The agent could not finish the sign-in. Start again.": [
        "Google sign-in failed. Start sign-in again.", "Grok Build sign-in failed. Start sign-in again.",
        "Grok Build sign-in failed or timed out. Check that this machine can reach Grok Build, then start sign-in again.",
        "GitHub Copilot sign-in failed.", "ChatGPT could not complete sign-in. Try again.", "ChatGPT sign-in could not be completed",
        "ChatGPT sign-in could not be verified. Start again.", "ChatGPT did not accept this sign-in. Try again.",
        "The ACP agent could not complete sign-in.", "The provider could not create a session after",
        "Could not deliver the sign-in response. Start sign-in again.",
        "Antigravity authenticated, but could not initialize a session or load models.",
      ],
      "The agent did not report a signed-in account. Start again.": [
        "Claude Code did not report a signed-in account. Start sign-in again.", "Codex did not report a signed-in account. Start again.",
        "Codex could not confirm the sign-in. Try again.", "GitHub Copilot did not save this sign-in, so nothing changed.",
        "ChatGPT did not return a verified identity. Sign in again.",
      ],
      "The answer to the sign-in could not be used. Start again.": [
        "Codex returned an unexpected sign-in response.", "Codex returned an invalid", "GitHub Copilot returned an invalid sign-in link.",
        "Antigravity returned an invalid Google sign-in", "Antigravity started more than one Google sign-in request.",
        "Antigravity sent a protocol line that is too large.", "ChatGPT returned a", "ChatGPT registration is incomplete. Start sign-in again.",
        "OpenAI rejected this app's client registration.", "ChatGPT sign-in configuration could not be verified.",
        "The provider did not advertise this sign-in method.", "The agent no longer advertises this sign-in method.",
        "This provider does not accept this sign-in interaction.", "This sign-in interaction is no longer available.",
        "This sign-in does not accept a redirect URL.", "This runtime does not support explicit ACP sign-in.",
        "This provider does not support sign-in in Fox.",
      ],
      "The sign-in was declined. Start again when you are ready.": [
        "ChatGPT sign-in was declined.", "The sign-in was declined on GitHub. Start again.",
      ],
      "Sign-in expired. Start again.": ["The sign-in expired. Start again.", "This sign-in code expired.", "Sign-in is no longer active."],
      "The saved sign-in no longer works. Sign in again.": [
        "Could not read the saved ChatGPT connection.", "The saved ChatGPT", "Could not read the ChatGPT sign-in registration. Try again.",
        "Your ChatGPT connection expired", "ChatGPT token sharing is no longer enabled. Sign in again.",
        "Could not read the Grok Build sign-in. Try signing in again.", "This saved connection is no longer available.",
        "The ChatGPT connection changed.",
      ],
      "Fox could not save the sign-in. Try again.": [
        "Could not save the ChatGPT", "Could not lock the ChatGPT connection for an update. Try again.",
        "Could not save the Grok Build sign-in. Try again.", "Could not clear the rejected Grok Build sign-in.",
      ],
      "The sign-in service cannot be reached. Check the connection and try again.": [
        "Could not reach ChatGPT sign-in. Try again.", "ChatGPT sign-in is temporarily unavailable. Try again.",
        "GitHub Copilot could not reach GitHub. Check the connection, then start again.", "ChatGPT cannot renew this connection yet.",
        "Could not renew the ChatGPT connection.", "Antigravity has not reached Google after 30 seconds.",
      ],
      "Another sign-in or sign-out is running. Finish or cancel it first.": [
        "Finish or cancel the existing sign-in first.", "Provider sign-in is changing.", "Provider setup is already",
        "Another provider instance is changing this shared sign-in.", "Antigravity sign-in or sign-out is in progress.",
        "Antigravity setup is already", "Grok Build sign-in or sign-out is in progress.", "Grok Build setup is already",
        "This provider's shared sign-in changed.",
      ],
      "A code was already sent. Wait a moment, or start again.": [
        "A code was already sent.", "The sign-in response was already sent.", "A sign-in response is already in progress.",
      ],
      "Wait for the sign-in page before you send the code.": ["Wait for the Google sign-in link before you send"],
      "This address belongs to another sign-in. Copy the one from the last page.": [
        "This response does not belong to the active sign-in.", "This redirect URL does not belong to the active ChatGPT sign-in.",
        "Finish signing in on the page that opened. No redirect URL is needed.",
      ],
      "Could not sign out. Try again.": [
        "Could not sign out of Claude Code.", "Codex could not sign out. Try again.", "Codex did not finish signing out in time.",
        "GitHub Copilot could not sign out. Try again.", "GitHub Copilot did not finish signing out in time.",
        "Antigravity sign-out timed out.", "Antigravity sign-out failed. Try again.", "Grok Build sign-out failed. Try again.",
        "Could not clear the Grok Build sign-in. Try again.", "Could not clear the ChatGPT connection. Try again.",
        "The ACP agent did not finish signing out in time.",
      ],
      "Fox cannot sign out of this agent. Use its own sign-out.": [
        "This Antigravity version does not support sign-out.", "This ACP agent could not sign out.",
        "GitHub Copilot cannot remove its saved login on a computer without a system keychain.",
      ],
      "Your organization does not allow this sign-in.": ["Your company does not allow this sign-in."],
      "The key was not accepted. Check it and try again.": [
        "Codex did not accept the API key.", "Enter an OpenAI API key.", "Antigravity rejected the configured credentials.",
        "Antigravity could not authenticate with the configured credentials.",
      ],
      "Add the key or the Google Cloud project in the settings of Antigravity first.": [
        "Agent Platform needs an API key", "Enter a Gemini API key in the Antigravity provider settings.",
        "Gemini Enterprise needs a Google Cloud project and region",
      ],
      "Turn the agent on before you sign in.": ["Enable Grok Build before signing in.", "Enable this provider before signing in."],
      "Remove the saved API key first.": ["Remove CURSOR_API_KEY from this provider's environment"],
      "Allow token sharing when you sign in with ChatGPT.": [
        "Token sharing was not enabled", "Signed in with ChatGPT, but token sharing is disabled.", "Token sharing is disabled.",
      ],
      "Fox could not stop the chats that use this sign-in. Try again.": [
        "Could not read the provider's active sessions. Try again.", "Could not stop all sessions for this provider. Try again.",
      ],
      "Fox could not ask the agent how to sign in. Try again.": [
        "Could not discover this agent's sign-in methods.", "The ACP agent did not advertise sign-in methods in time.",
        "Sign-in discovery was interrupted by an active provider session.", "Prepare this ACP agent before signing in.",
      ],
      "This agent is no longer available.": ["This provider instance is no longer available."],
    ]
  }
#endif
