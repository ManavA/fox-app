import { expect, it } from "vite-plus/test";

import { hasRules, outdated } from "./step-words.ts";

it.skipIf(!hasRules())("keeps the native step words in sync with the shared rules", async () => {
  expect(await outdated(), "Run node scripts/fox-mac/step-words.ts").toEqual([]);
});
