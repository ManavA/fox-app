export function inAppSandbox(environment: NodeJS.ProcessEnv): boolean {
  return environment.FOX_APP_SANDBOX === "1";
}
