import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { expect, it } from "vite-plus/test";

import { instanceVendor } from "./dsh.ts";

const acp = (commandPath: string, commandArgs: ReadonlyArray<string>) =>
  instanceVendor({
    driver: ProviderDriverKind.make("acpRegistry"),
    config: { source: "local", commandPath, commandArgs },
  });

it("recognizes dsh however it was added, and no other local command", () => {
  expect(acp("dsh", ["--profile", "acp"])).toBe("dsh");
  expect(acp("/opt/tools/dsh", ["--verbose", "--profile=acp"])).toBe("dsh");
  expect(acp("C:\\npm\\dsh.cmd", ["acp"])).toBe("dsh");
  expect(acp("dsh", ["--profile", "web"])).toBeUndefined();
  expect(acp("dash", ["--profile", "acp"])).toBeUndefined();
});
