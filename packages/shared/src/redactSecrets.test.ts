import { expect, it } from "vite-plus/test";

import { redactSecrets } from "./redactSecrets.ts";

it.each([
  ["Sign-in failed: API_KEY=abc123 was refused", "Sign-in failed: API_KEY=[REDACTED] was refused"],
  ["GET https://user:pw@example.com/v1?token=abc failed", "GET https://example.com/v1 failed"],
  ["Header Bearer abc.def is not valid", "Header Bearer [REDACTED] is not valid"],
  ["The build stopped in line 4", "The build stopped in line 4"],
])("keeps the reason and drops the secret: %s", (text, shown) => {
  expect(redactSecrets(text)).toBe(shown);
});
