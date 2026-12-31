import { mSource } from "gt-react";
import { expect, it } from "vite-plus/test";

import { unsentMessageReason } from "./unsentMessageReason";

type Unavailable = NonNullable<Parameters<typeof unsentMessageReason>[0]>;
const reason = (connection: Partial<Unavailable["connection"]>) =>
  unsentMessageReason(
    { label: "Workshop", connection: connection as Unavailable["connection"] },
    mSource,
  );

it("says what stops a message, and promises a reconnect only while one runs", () => {
  expect(reason({ phase: "reconnecting" })).toBe(
    "Connecting to Workshop. Try again once it is connected.",
  );
  expect(reason({ phase: "connecting", awaitingApproval: true })).toBe(
    "Workshop has not approved this device yet.",
  );
  expect(reason({ phase: "offline" })).toBe(
    "Not connected to Workshop. Reconnect, then try again.",
  );
});
