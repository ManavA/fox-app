import { describe, expect, it } from "vite-plus/test";

import { isFoxMcpServer } from "./foxMcpServer.ts";

const stdio = (command: string, args: ReadonlyArray<string> = ["mcp"]) => ({
  enabled: true,
  transport: { type: "stdio" as const, command, args, env: [] },
});

describe("isFoxMcpServer", () => {
  it.each(["fox", "/opt/bin/fox", "C:\\tools\\fox.exe", "FOX.CMD"])("takes %s", (command) => {
    expect(isFoxMcpServer(stdio(command))).toBe(true);
  });
  it("leaves other commands, other fox commands and web servers alone", () => {
    expect(isFoxMcpServer(stdio("/opt/bin/firefox"))).toBe(false);
    expect(isFoxMcpServer(stdio("fox", ["status"]))).toBe(false);
    expect(
      isFoxMcpServer({
        enabled: true,
        transport: { type: "http", url: "https://fox.example/mcp", headers: [] },
      }),
    ).toBe(false);
  });
});
