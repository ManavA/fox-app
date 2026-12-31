import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";

import { readChromiumLocalStorage } from "../../apps/desktop/src/app/chromiumLocalStorage.ts";

const path = process.argv[2];
if (!path) process.exit(1);
const keys = new Set([
  "t3code:composer-drafts:v1",
  "t3code:theme",
  "t3code:theme-appearance-mode",
  "t3code:theme-follow-system",
  "t3code:theme-halves:v1",
  "t3code.hiddenNavigationEntries",
  "t3.pullRequests.preferences",
  "t3code:usage-page-preferences:v1",
  "t3code:client-settings:v1",
]);
const items = await Effect.runPromise(
  readChromiumLocalStorage(
    path,
    "t3code://app",
    (key) => keys.has(key) || key.startsWith("t3code:composer-draft-image:v1:"),
  ).pipe(Effect.provide(NodeServices.layer)),
);
process.stdout.write(JSON.stringify(Object.fromEntries(items)));
