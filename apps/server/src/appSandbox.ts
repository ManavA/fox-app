/**
 * The App Store edition of Fox runs in Apple's App Sandbox. Every child program inherits it, and
 * none can start a sandbox of its own or control a terminal.
 */
export const inAppSandbox = (environment: NodeJS.ProcessEnv = process.env) =>
  environment.FOX_APP_SANDBOX === "1";

export const NO_TERMINAL_DETAIL =
  "The App Store edition of Fox cannot open terminals, because macOS does not let it control them. Connect to another computer with Fox to use its terminals.";

export const NO_INSTALL_DETAIL =
  "The App Store edition of Fox cannot install or update agents. It comes with Codex. Connect to another computer with Fox to use other agents.";
