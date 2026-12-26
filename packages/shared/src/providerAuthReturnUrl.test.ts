import { describe, expect, it } from "vite-plus/test";
import { externalPageUrl, pageUrlFromAppLink } from "./appLinks.ts";
import { providerAuthReturnUrl } from "./providerAuthReturnUrl.ts";

describe("provider auth return destinations", () => {
  it.each(["t3code", "fox-app", "fox-app-dev"])(
    "returns to %s Welcome and the selected settings instance",
    (scheme) => {
      expect(providerAuthReturnUrl(`${scheme}://app/welcome?code=secret#agents:machine-id`)).toBe(
        `${scheme}://app/welcome#agents:machine-id`,
      );
      expect(
        providerAuthReturnUrl(`${scheme}://app/settings/providers?instanceId=work&code=secret`),
      ).toBe(`${scheme}://app/settings/providers?instanceId=work`);
    },
  );
  it.each([
    "t3code://attacker/welcome",
    "fox-app://attacker/welcome",
    "t3code://app/welcome/../evil",
    "https://attacker.example/welcome",
  ])("rejects %s", (url) => expect(providerAuthReturnUrl(url)).toBeUndefined());

  it.each([
    [
      "t3code://app/settings/providers?instanceId=work",
      "fox-app://app/settings/providers?instanceId=work",
    ],
    ["t3code-dev://app/welcome#agents:machine-id", "fox-app-dev://app/welcome#agents:machine-id"],
  ])("sends the browser back to Fox, not to T3 Code, from %s", (page, link) => {
    expect(externalPageUrl(page)).toBe(link);
    expect(pageUrlFromAppLink(link)).toBe(page);
  });

  it("leaves web pages as they are and never opens another app's link", () => {
    expect(externalPageUrl("http://127.0.0.1:4000/welcome")).toBe("http://127.0.0.1:4000/welcome");
    expect(pageUrlFromAppLink("t3code://app/welcome")).toBeUndefined();
    expect(pageUrlFromAppLink("fox-app://pair/welcome")).toBeUndefined();
  });
});
